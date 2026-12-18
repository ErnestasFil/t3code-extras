// The update notice in T3 Code's sidebar, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: page bindings come in through
// `getPage()` (found by locate.mjs), the on/off switch through `flags` and the repository through
// `config` ({ repository, openEvent }).
//
// When a newer t3code-extras release exists, an update button like T3 Code's own sits next to it at
// the bottom of the sidebar. Clicking it opens a dialog in the style of T3's "Update N machines?";
// Update asks the main process (service.js) to download, verify and install the release. Nothing is
// installed without that click. Once installed, the same dialog offers Restart T3 Code, which asks
// the main process to relaunch the app the way T3 relaunches itself after some settings changes. Page and main
// process talk through T3's app protocol (`ROUTE`);
// where it isn't there (T3 Code in a browser, or the service could not be patched in), the requests
// fail and nothing is shown.
//
// Other chunks can open the dialog: the extras settings' "v0.4.1 available" sends `config.openEvent` on
// the window, cancelable. A mounted notice with something to show answers by opening its dialog
// and cancelling the event, so the sender knows it was handled (and only one notice answers).
export function createUpdateNoticeClient(getPage, flags, config) {
  const FEATURE = "update-notice";
  const ROUTE = "/__t3code-extras/update/";
  // Asking the main process is local and cheap: it answers from its cache, and checks GitHub only
  // when asked and at most every 10 minutes. With a 5-minute refresh, a new release shows up 10–15
  // minutes after it is published.
  const REFRESH_MS = 5 * 60 * 1000;
  // The main process offers Restart again if T3 Code hasn't quit after a minute; look a little later
  // so the button comes back without waiting for the next refresh.
  const RESTART_RECHECK_MS = 65 * 1000;

  let page = null;
  const bindings = () => (page ??= getPage());

  // ---------------------------------------------------------------- state from the main process
  // { status: none|available|installing|failed|restart|restarting, current, latest, url, machine, error }
  // or null
  let state = null;
  const listeners = new Set();
  const setState = (next) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const getState = () => state;

  // The main process's answer, or null for anything else: T3's own handler answers unknown paths
  // with its index page. A refusal from the service ({ error }) is thrown, so its reason can be shown.
  async function request(action, method = "GET") {
    const response = await globalThis.fetch(ROUTE + action, {
      method,
      cache: "no-store",
      headers: { "x-t3code-extras": "1" },
    });
    if (!(response.headers.get("content-type") ?? "").includes("application/json")) return null;
    const body = await response.json();
    if (!response.ok) {
      if (typeof body?.error === "string") throw new Error(body.error);
      return null;
    }
    return body?.t3codeExtrasUpdate === 1 ? body : null;
  }

  async function refresh() {
    try {
      const next = await request("status");
      if (next) setState(next);
    } catch {
      // offline, or not the desktop app: show nothing new
    }
  }

  // One poll for the page, however many indicators are mounted (T3 may render the sidebar twice,
  // e.g. while switching layouts); it stops when the last one unmounts.
  let timer = null;
  let mounted = 0;
  function start() {
    mounted++;
    if (timer !== null) return;
    refresh();
    timer = globalThis.setInterval(refresh, REFRESH_MS);
  }
  function stop() {
    mounted = Math.max(0, mounted - 1);
    if (mounted > 0) return;
    globalThis.clearInterval(timer);
    timer = null;
  }

  // Only this repository's release pages are linked.
  const releasePage = (url) =>
    typeof url === "string" && url.startsWith(`https://github.com/${config.repository}/`) ? url : null;

  async function install() {
    if (!state || state.status === "installing") return;
    const before = state;
    setState({ ...before, status: "installing", error: null });
    try {
      setState((await request("install", "POST")) ?? { ...before, status: "failed", error: "No answer from T3 Code." });
    } catch (error) {
      setState({ ...before, status: "failed", error: String(error?.message ?? error) });
    }
  }

  // The main process answers first and quits a moment later; the page goes away with the app. When
  // it refuses (nothing waits for a restart, or it can't relaunch), the dialog says why and the
  // button stays.
  async function restartApp() {
    if (!state || state.status !== "restart") return;
    const before = state;
    setState({ ...before, status: "restarting", error: null });
    try {
      setState((await request("restart", "POST")) ?? { ...before, error: "No answer from T3 Code." });
      // unref (Node only, as in the tests): a pending re-check alone must not keep a process alive.
      globalThis.setTimeout(refresh, RESTART_RECHECK_MS)?.unref?.();
    } catch (error) {
      setState({ ...before, error: String(error?.message ?? error) });
    }
  }

  // ---------------------------------------------------------------- UI
  let Boundary = null;
  function safely(Component, props) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(boundaryProps) {
        super(boundaryProps);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      // An error hides the notice; the rest of the sidebar keeps working.
      componentDidCatch(error) {
        console.warn("[t3code-extras update notice]", error);
      }
      render() {
        return this.state.failed ? null : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props });
  }

  const SHOWN = ["available", "installing", "failed", "restart", "restarting"];
  const RESTART_STATES = ["restart", "restarting"];

  // The words for a state: { tooltip, title, message }.
  function texts(s) {
    const latest = `t3code-extras v${s.latest}`;
    if (RESTART_STATES.includes(s.status))
      return {
        tooltip: s.status === "restarting" ? "Restarting T3 Code…" : `${latest} installed. Restart T3 Code to load it`,
        title: "Restart T3 Code to finish",
        message: `${latest} is installed. T3 Code loads it the next time it starts, like after a T3 Code update.`,
        // T3's quit stops whatever runs in it; worth saying before the click, not after.
        warning: "Restarting stops running agents and commands in T3 Code's terminals.",
      };
    return {
      tooltip: s.status === "installing" ? `Installing ${latest}…` : `${latest} available`,
      title: "Update t3code-extras?",
      message:
        "Downloads the release, checks its SHA-256 checksum and reinstalls t3code-extras. T3 Code needs a restart afterwards to load it, like after a T3 Code update.",
    };
  }

  function Dialog({ open, onOpenChange, s }) {
    const { jsx, jsxs, Dialog: D, Button } = bindings();
    const { title, message, warning } = texts(s);
    const busy = s.status === "installing" || s.status === "restarting";
    const restart = RESTART_STATES.includes(s.status);
    const cell = (children, className) => jsx("span", { role: "cell", className, children });
    const header = (children) => jsx("span", { role: "columnheader", children });
    const table = jsxs("div", {
      role: "table",
      // T3's own table classes: its stylesheet only has the classes T3 itself uses.
      className:
        "grid grid-cols-[minmax(4rem,max-content)_max-content_minmax(min-content,1fr)_max-content] gap-x-4 text-sm",
      children: [
        jsxs("div", {
          role: "row",
          className: "col-span-full grid grid-cols-subgrid border-b pb-1.5 text-muted-foreground text-xs",
          children: [header("Machine"), header("t3code-extras"), header("Release"), header(null)],
        }),
        jsxs("div", {
          role: "row",
          className: "col-span-full grid grid-cols-subgrid py-1.5",
          children: [
            cell(s.machine || "This Mac", "max-w-32 min-w-0 truncate"),
            cell(
              jsxs("span", { className: "font-mono text-xs", children: [s.current, " → ", s.latest] }),
              "whitespace-nowrap",
            ),
            cell(
              releasePage(s.url)
                ? jsx("a", {
                    href: releasePage(s.url),
                    target: "_blank",
                    rel: "noreferrer",
                    className: "underline underline-offset-2 hover:text-foreground",
                    children: "Release notes",
                  })
                : null,
              "text-muted-foreground",
            ),
            cell(null),
          ],
        }),
      ],
    });
    const line = (className, children) =>
      jsx("p", { className: `self-center text-sm max-sm:order-1 max-sm:text-center sm:flex-1 ${className}`, children });
    const status =
      s.status === "failed"
        ? line("text-destructive", `Could not update: ${s.error ?? "unknown error"}`)
        : s.status === "restart" && s.error
          ? line("text-destructive", `Could not restart: ${s.error}`)
          : s.status === "installing"
            ? line("text-muted-foreground", "Downloading and installing…")
            : s.status === "restarting"
              ? line("text-muted-foreground", "Restarting T3 Code…")
              : null;
    const content = [
      jsxs(D.Header, {
        className: "shrink-0",
        children: [
          jsx(D.Title, { children: title }),
          jsxs(D.Description, {
            children: ["t3code-extras ", jsx("span", { className: "font-mono text-xs", children: s.latest })],
          }),
        ],
      }),
      jsxs("div", {
        className: "flex flex-col gap-3 px-6 pb-4",
        children: [
          table,
          jsx("p", { className: "text-muted-foreground text-sm", children: message }),
          warning ? jsx("p", { className: "text-muted-foreground text-sm", children: warning }) : null,
        ],
      }),
      jsxs(D.Footer, {
        children: [
          status,
          jsx(D.Close, {
            render: jsx(Button, { variant: "outline", disabled: busy }),
            children: restart ? "Close" : "Cancel",
          }),
          restart
            ? jsx(Button, { disabled: busy, onClick: () => void restartApp(), children: "Restart T3 Code" })
            : jsx(Button, {
                disabled: busy,
                onClick: () => void install(),
                children: s.status === "failed" ? "Try again" : "Update",
              }),
        ],
      }),
    ];
    return jsx(D.Root, {
      open,
      onOpenChange,
      children: jsxs(D.Popup, { className: "sm:max-w-xl", children: content }),
    });
  }

  // Answers an "open the update dialog" event: true when `open` was called.
  function answerOpen(event, open) {
    const s = getState();
    if (event.defaultPrevented || !flags.isEnabled(FEATURE) || !s || !SHOWN.includes(s.status) || !s.latest)
      return false;
    event.preventDefault();
    open();
    return true;
  }

  function Notice() {
    const { React, jsx, jsxs, Item, Icon, Tooltip } = bindings();
    const on = React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled(FEATURE),
      () => flags.isEnabled(FEATURE),
    );
    const s = React.useSyncExternalStore(subscribe, getState, getState);
    const [open, setOpen] = React.useState(false);
    React.useEffect(() => {
      if (!on) return undefined;
      start();
      return stop;
    }, [on]);
    React.useEffect(() => {
      if (!on || !config.openEvent || typeof globalThis.addEventListener !== "function") return undefined;
      const listener = (event) => answerOpen(event, () => setOpen(true));
      globalThis.addEventListener(config.openEvent, listener);
      return () => globalThis.removeEventListener(config.openEvent, listener);
    }, [on]);
    if (!on || !s || !SHOWN.includes(s.status) || !s.latest) return null;

    const { tooltip } = texts(s);
    // T3's own update icon: an arrow in a circle when available, its "downloaded" look once installed.
    const icon = jsx(Icon, {
      status: RESTART_STATES.includes(s.status) ? "downloaded" : "available",
      downloadPercent: null,
      isCheckAnimating: false,
      onCheckAnimationIteration: () => {},
    });
    const button = jsx("button", {
      type: "button",
      "aria-label": tooltip,
      title: Tooltip ? undefined : tooltip,
      "data-t3code-extras-update": s.status,
      className:
        "inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-sidebar-control-surface text-sidebar-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset",
      onClick: () => setOpen(true),
      children: icon,
    });
    const trigger = Tooltip
      ? jsxs(Tooltip.Root, {
          children: [
            jsx(Tooltip.Trigger, { render: button }),
            jsx(Tooltip.Popup, { side: "top", align: "center", children: tooltip }),
          ],
        })
      : button;
    // Next to T3's own update item (`[[data-sidebar-update]+&]` drops the gap between the two).
    return jsxs(Item, {
      "data-sidebar-update": "",
      className: "ms-auto shrink-0 [[data-sidebar-update]+&]:ms-0",
      children: [trigger, jsx(Dialog, { open, onOpenChange: setOpen, s })],
    });
  }

  return {
    Indicator: (props) => safely(Notice, props),
    internals: {
      Notice,
      Dialog,
      answerOpen,
      texts,
      refresh,
      install,
      restartApp,
      setState,
      getState,
      start,
      stop,
      isPolling: () => timer !== null,
      ROUTE,
    },
  };
}
