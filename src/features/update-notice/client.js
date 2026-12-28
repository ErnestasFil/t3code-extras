// The update notice in T3 Code's sidebar, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: page bindings come in through
// `getPage()` (found by locate.mjs), the on/off switch through `flags` and the repository through
// `config` ({ repository, openEvent }).
//
// When a newer t3code-extras release exists, an update button like T3 Code's own sits next to it at
// the bottom of the sidebar. Clicking it opens a dialog in the style of T3's "Update N machines?";
// Update asks the main process (service.js) to download, verify and install the release. Nothing is
// installed without that click, unless "Install updates automatically" is on: then the main process
// installs it, and the dialog says so (`auto` in its answer). Once installed, the same dialog offers Restart T3 Code, which asks
// the main process to relaunch the app the way T3 relaunches itself after some settings changes. Page and main
// process talk through T3's app protocol (`ROUTE`);
// where it isn't there (T3 Code in a browser, or the service could not be patched in), the requests
// fail and nothing is shown.
//
// Other chunks can open the dialog: the extras settings' "v0.4.1 available" sends `config.openEvent` on
// the window, cancelable. A mounted notice with something to show answers by opening its dialog
// and cancelling the event, so the sender knows it was handled (and only one notice answers).
// After the settings' "Check now", `config.checkedEvent` tells the notice to ask the main process
// again, so a release found there shows up in the sidebar at once.
//
// What's new: the dialog lists the notes of every release after the running one (from the main
// process, which keeps them with the update check), newest first, drawn like T3's own release notes
// next to its update button. The notes are GitHub Markdown; only a small part of it is drawn
// (headings, bullets, paragraphs, **bold**, `code`, links), always as text, never as HTML. Links go
// only to this repository on github.com ("#23" links to pull request 23); others stay plain text.
//
// Before a T3 Code update (`config.t3Update`, when locate.mjs found T3's button and install function): whether
// the extras installed here work with the build T3's updater offers. The main process knows (`t3Check` in its
// answer), `createFit` (t3-fit.js) puts it in words. T3's button gets a line in its tooltip and, when
// something would be missing, a dot and a question before the install. See "before a T3 Code update" below.
export function createUpdateNoticeClient(getPage, flags, config, createFit) {
  const FEATURE = "update-notice";
  const ROUTE = "/__t3code-extras/update/";
  // Asking the main process is local and cheap: it answers from its cache, and checks GitHub only
  // when asked and at most every 10 minutes. With a 5-minute refresh, a new release shows up 10–15
  // minutes after it is published.
  const REFRESH_MS = 5 * 60 * 1000;
  // The main process offers Restart again if T3 Code hasn't quit after a minute; look a little later
  // so the button comes back without waiting for the next refresh.
  const RESTART_RECHECK_MS = 65 * 1000;
  // While the main process installs by itself (or for another window), its end is looked for sooner.
  const INSTALLING_RECHECK_MS = 10 * 1000;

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
  async function request(action, method = "GET", payload = undefined) {
    const response = await globalThis.fetch(ROUTE + action, {
      method,
      cache: "no-store",
      headers: { "x-t3code-extras": "1" },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!(response.headers.get("content-type") ?? "").includes("application/json")) return null;
    const body = await response.json();
    if (!response.ok) {
      if (typeof body?.error === "string") throw new Error(body.error);
      return null;
    }
    return body?.t3codeExtrasUpdate === 1 ? body : null;
  }

  let timer = null;
  let recheck = null;
  let mounted = 0;
  async function refresh() {
    try {
      const next = await request(`status${offerQuery()}`);
      if (next) {
        setState(next);
        afterAnswer();
      }
      if (next?.status === "installing" && mounted > 0 && recheck === null) {
        recheck = globalThis.setTimeout(() => {
          recheck = null;
          void refresh();
        }, INSTALLING_RECHECK_MS);
        recheck?.unref?.();
      }
    } catch {
      // offline, or not the desktop app: show nothing new
    }
  }

  // One poll for the page, however many indicators are mounted (T3 may render the sidebar twice,
  // e.g. while switching layouts); it stops when the last one unmounts.
  function start() {
    mounted++;
    if (timer !== null) return;
    watchOffer();
    refresh();
    timer = globalThis.setInterval(refresh, REFRESH_MS);
  }
  function stop() {
    mounted = Math.max(0, mounted - 1);
    if (mounted > 0) return;
    globalThis.clearInterval(timer);
    globalThis.clearTimeout(recheck);
    timer = recheck = null;
    unwatchOffer();
  }

  // Only this repository's release pages are linked.
  const releasePage = (url) =>
    typeof url === "string" && url.startsWith(`https://github.com/${config.repository}/`) ? url : null;

  // A link in the release notes: only https://github.com/<this repository>/..., else null. The same
  // rule as the links in the extras settings' header.
  function allowedLink(url) {
    const repository = config.repository;
    if (typeof url !== "string" || typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repository))
      return null;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const home = `/${repository}`;
    const inRepository = parsed.pathname === home || parsed.pathname.startsWith(`${home}/`);
    return parsed.protocol === "https:" &&
      parsed.host === "github.com" &&
      !parsed.username &&
      !parsed.password &&
      inRepository
      ? parsed.href
      : null;
  }

  // ---------------------------------------------------------------- release notes (Markdown)
  // One line of text -> [{ text } | { code } | { strong } | { text, href }]. Anything that looks like
  // HTML is only text (React escapes it); tags are dropped, their text kept.
  const INLINE =
    /(`+)([^`]+?)\1|\*\*([^*]+)\*\*|(!?)\[([^\]]+)\]\(([^)\s]+)\)|(https:\/\/[^\s<>()]*[^\s<>().,;:!?'"])|(?<![\w&#/])#(\d{1,7})(?!\w)/g;
  function parseInline(line) {
    const text = String(line).replace(/<\/?[a-z][^>]*>/gi, "");
    const out = [];
    const plain = (value) => {
      if (!value) return;
      const last = out.at(-1);
      if (last && Object.keys(last).length === 1 && "text" in last) last.text += value;
      else out.push({ text: value });
    };
    let at = 0;
    for (const m of text.matchAll(INLINE)) {
      plain(text.slice(at, m.index));
      at = m.index + m[0].length;
      const [, , code, strong, image, label, target, bare, pr] = m;
      if (code !== undefined) out.push({ code: code.trim() });
      else if (strong !== undefined) out.push({ strong });
      else if (label !== undefined) {
        const href = image ? null : allowedLink(target);
        if (href) out.push({ text: label, href });
        else plain(label);
      } else if (bare !== undefined) {
        const href = allowedLink(bare);
        // As GitHub shows them: "#23" for a pull request or issue, else the path.
        const number = href ? /\/(?:pull|issues)\/(\d+)(?:[/#?]|$)/.exec(new URL(href).pathname)?.[1] : null;
        if (href) out.push({ text: number ? `#${number}` : bare.replace(/^https:\/\/github\.com\//, ""), href });
        else plain(bare);
      } else if (pr !== undefined) {
        const href = allowedLink(`https://github.com/${config.repository}/pull/${pr}`);
        if (href) out.push({ text: `#${pr}`, href });
        else plain(`#${pr}`);
      }
    }
    plain(text.slice(at));
    return out;
  }

  // A release's body -> [{ heading, level } | { list: [inline[]] } | { paragraph }] (inline: as
  // parseInline). Comments are dropped; so is a first heading that only says "What's new", which the
  // dialog's own title already says. Only what's new is kept: the "Install or update" section every
  // release ends with (.github/release-notes.md) and anything after it are cut, as the dialog has
  // its own Update button. The cached notes stay as GitHub wrote them.
  function parseNotes(body) {
    const lines = String(body ?? "")
      .replace(/<!--[\s\S]*?(-->|$)/g, "")
      .split("\n");
    const blocks = [];
    let paragraph = null;
    let list = null;
    let item = null;
    const close = () => {
      paragraph = null;
      item = null;
    };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, "");
      if (!line.trim()) {
        close();
        continue;
      }
      const heading = /^\s{0,3}(#{1,6})\s+(.*?)(\s+#+)?$/.exec(line);
      const bullet = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
      if (heading) {
        close();
        list = null;
        const text = heading[2].trim();
        if (/^install\s+(?:or|and|&|\/)\s+update\b/i.test(text)) break;
        if (!blocks.some((block) => block.heading) && /^what['\u2019]?s (new|changed)\b/i.test(text)) continue;
        if (text) blocks.push({ heading: parseInline(text), level: heading[1].length });
      } else if (bullet) {
        paragraph = null;
        if (!list) blocks.push((list = { list: [] }));
        item = [bullet[1].trim()];
        list.list.push(item);
      } else if (item && /^\s+/.test(line)) {
        item.push(line.trim());
      } else if (paragraph) {
        paragraph.push(line.trim());
      } else {
        item = null;
        list = null;
        paragraph = [line.trim()];
        blocks.push({ paragraph });
      }
    }
    return blocks.map((block) =>
      block.list
        ? { list: block.list.map((lines) => parseInline(lines.join(" "))) }
        : block.paragraph
          ? { paragraph: parseInline(block.paragraph.join(" ")) }
          : block,
    );
  }

  // The plain text of parsed inline parts (for the tooltip's peek).
  const plainText = (parts) => parts.map((part) => part.text ?? part.code ?? part.strong ?? "").join("");

  // "today", "3d ago", as T3's release notes say it; null without a date.
  function released(iso, now = Date.now()) {
    const time = Date.parse(iso ?? "");
    if (!Number.isFinite(time)) return null;
    const day = (t) => Math.floor(t / 864e5);
    const days = day(now) - day(time);
    return days <= 0 ? "today" : `${days}d ago`;
  }

  // The notes the main process sent, only those that look right.
  const notesOf = (s) =>
    (Array.isArray(s?.notes) ? s.notes : []).filter(
      (note) => note && typeof note.version === "string" && /^\d+\.\d+\.\d+$/.test(note.version),
    );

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

  // ---------------------------------------------------------------- before a T3 Code update
  // Fail open: without a verdict, with one for another build, or when anything here throws, T3's button and
  // its install do exactly what they do without us.
  const fit = config.t3Update && createFit ? createFit(flags) : null;

  // What T3's updater says about itself, from the desktop bridge its own button uses.
  let updater = null;
  let unwatch = null;
  function watchOffer() {
    if (!fit || unwatch) return;
    try {
      const bridge = globalThis.desktopBridge;
      if (typeof bridge?.onUpdateState !== "function") return;
      let told = false;
      const take = (next) => {
        const before = offeredBuild();
        updater = next && typeof next === "object" ? next : null;
        if (offeredBuild() === before) return;
        void refresh();
        for (const listener of [...listeners]) listener();
      };
      const off = bridge.onUpdateState((next) => {
        told = true;
        take(next);
      });
      unwatch = typeof off === "function" ? off : () => {};
      Promise.resolve(bridge.getUpdateState?.()).then(
        (next) => told || take(next),
        () => {},
      );
    } catch {
      // not the desktop app
    }
  }
  function unwatchOffer() {
    try {
      unwatch?.();
    } catch {
      // T3's own affair
    }
    unwatch = updater = null;
  }

  // The version T3 would install, or null. ("manual": T3 can't install it here.)
  function offeredBuild() {
    if (!updater || updater.enabled !== true || ["manual", "disabled"].includes(updater.status)) return null;
    const version = updater.downloadedVersion ?? updater.availableVersion;
    return typeof version === "string" && version !== updater.currentVersion ? version : null;
  }
  const offerQuery = () => (fit && updater ? `?offered=${encodeURIComponent(offeredBuild() ?? "")}` : "");

  function currentVerdict() {
    try {
      if (!fit || !flags.isEnabled(FEATURE)) return null;
      const offered = offeredBuild();
      return offered && state?.t3Check?.offered === offered ? fit.verdict(state.t3Check) : null;
    } catch {
      return null;
    }
  }

  // The question, while it is open: { verdict, answer(boolean) }.
  let question = null;
  let hosts = 0; // mounted Questions: without one nobody could answer
  const setQuestion = (next) => {
    question = next;
    for (const listener of [...listeners]) listener();
  };
  const getQuestion = () => question;
  function answer(goOn) {
    const asked = question;
    if (!asked) return;
    setQuestion(null);
    asked.answer(goOn);
  }

  // May `version` be installed? Answered at once, unless something would be missing: then by the user.
  function ask(version) {
    const verdict = currentVerdict();
    if (!verdict?.asks || verdict.t3 !== version || hosts === 0) return true;
    question?.answer(false); // a second click while it is open: the last one counts
    return new Promise((resolve) => setQuestion({ verdict, answer: resolve }));
  }
  async function mayInstall(version) {
    try {
      return (await ask(version)) !== false;
    } catch {
      return true;
    }
  }

  // T3's install function runs through `installing`, its "Install update … and restart?" through
  // `confirming`, so that ours comes first and is asked once. `go`: what T3 does.
  let approved = null;
  async function installing(version, go, refused) {
    return version === approved || (await mayInstall(version)) ? go() : refused;
  }
  async function confirming(updateState, go) {
    const version = updateState?.downloadedVersion;
    if (!(await mayInstall(version))) return undefined;
    approved = version ?? null;
    try {
      return await go();
    } finally {
      approved = null;
    }
  }

  // "Wait for the fix" is remembered on this device until the extras work with the build offered then:
  // { build, from }: the build waited with, and the T3 Code that was running; told: the last build the toast
  // was for.
  const WAIT_KEY = "t3code-extras:t3-update-wait:v1";
  function readWait() {
    try {
      const saved = JSON.parse(globalThis.localStorage.getItem(WAIT_KEY));
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  }
  function saveWait(next) {
    try {
      globalThis.localStorage.setItem(WAIT_KEY, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }
  const waitFor = (verdict) =>
    saveWait({ build: verdict.t3, from: updater?.currentVersion ?? null, told: readWait().told ?? null });

  function tellWhenFixed() {
    const waiting = readWait();
    if (typeof waiting.build !== "string") return;
    // Updated by another way since: nothing to wait for.
    if (updater && waiting.from !== (updater.currentVersion ?? null)) {
      saveWait({ told: waiting.told ?? null });
      return;
    }
    const verdict = currentVerdict();
    const { toasts } = bindings();
    if (verdict?.state !== "works" || !toasts || globalThis.document?.visibilityState === "hidden") return;
    // Saved before it is shown, so it never comes twice: not from another window, not after a restart.
    if (!saveWait({ told: verdict.t3 }) || waiting.told === verdict.t3) return;
    toasts.add({
      type: "success",
      title: "You can update T3 Code now",
      description: `Extras v${verdict.installed} is installed and works with build ${verdict.build}.`,
    });
  }

  // After every answer: the toast, and our words for the native question of T3's menu.
  function afterAnswer() {
    if (!fit) return;
    try {
      tellWhenFixed();
      const verdict = currentVerdict();
      const body = verdict?.asks ? { version: verdict.t3, text: `T3 Code Extras: ${verdict.line}.` } : {};
      if (updater) request("t3-note", "POST", body).catch(() => {});
    } catch {
      // the next answer tries again
    }
  }

  const FIT_CSS = `
.t3x-un-dot{position:relative;width:0;height:0;align-self:center}
.t3x-un-dot::after{content:"";position:absolute;left:1px;top:-12px;width:8px;height:8px;border-radius:50%;background:var(--warning);box-shadow:0 0 0 2px var(--sidebar,var(--background))}
.t3x-un-line{display:flex;gap:6px;align-items:flex-start;max-width:17rem;margin-top:4px;font-size:12px;line-height:16px;text-align:left;white-space:normal;text-wrap:pretty}
.t3x-un-notes{display:flex;flex-direction:column;min-height:0;max-height:calc(var(--available-height,100vh) - .5rem)}
.t3x-un-notes>.t3x-un-line{flex:none;max-width:24rem;margin:6px 4px 2px}
.t3x-un-question{margin-top:-8px}
.t3x-un-lost{margin:0;padding-left:18px;list-style:disc;font-size:14px;line-height:20px}`;

  const useVerdict = () => {
    const { React } = bindings();
    React.useSyncExternalStore(flags.subscribe, () => flags.isEnabled(FEATURE));
    // A string, as useSyncExternalStore compares: the verdict is made anew each time.
    const key = () => JSON.stringify(currentVerdict());
    return JSON.parse(React.useSyncExternalStore(subscribe, key, key));
  };

  function Dot() {
    const verdict = useVerdict();
    return verdict?.asks ? bindings().jsx("span", { className: "t3x-un-dot", "aria-hidden": true }) : null;
  }

  function Line() {
    const { jsx, jsxs } = bindings();
    const verdict = useVerdict();
    if (!verdict) return null;
    return jsxs("div", {
      className: "t3x-un-line",
      "data-t3code-extras-t3-fit": verdict.state,
      children: [fit.icon({ jsx, jsxs }, verdict.tone), jsx("span", { children: verdict.line })],
    });
  }

  // T3's own icon, tooltip text or release notes, with ours next to it.
  const beside = (wrap) => (own) => {
    try {
      return wrap(own, bindings()) ?? own;
    } catch {
      return own;
    }
  };
  const mark = beside((own, { jsxs, Fragment }) => jsxs(Fragment, { children: [own, safely(Dot, {})] }));
  const tip = beside((own, { jsxs, Fragment }) => jsxs(Fragment, { children: [own, safely(Line, {})] }));
  const notes = beside((own, { jsxs }) =>
    jsxs("div", { className: "t3x-un-notes", children: [own, safely(Line, {})] }),
  );

  // Always there with the sidebar's button: our styles, the line for screen readers (T3's button points to
  // it) and the question.
  function Question() {
    const { React, jsx, jsxs, Fragment } = bindings();
    const verdict = useVerdict();
    const asked = React.useSyncExternalStore(subscribe, getQuestion, getQuestion);
    React.useEffect(() => {
      hosts++;
      return () => {
        hosts = Math.max(0, hosts - 1);
        // Went away unanswered: nothing is installed. A moment later, as after an error `questionFailed`
        // answers instead.
        globalThis.setTimeout(() => hosts === 0 && answer(false), 0);
      };
    }, []);
    return jsxs(Fragment, {
      children: [
        jsx("style", { children: FIT_CSS }),
        verdict ? jsx("span", { id: config.t3Update.descriptionId, hidden: true, children: verdict.line }) : null,
        asked ? jsx(QuestionDialog, { verdict: asked.verdict }) : null,
      ],
    });
  }

  function QuestionDialog({ verdict }) {
    const { React, jsx, jsxs, Dialog: D, Button } = bindings();
    const primary = React.useRef(null);
    const first = verdict.state === "extras-first";
    const without = verdict.lost.length ? "you'd be without:" : "something in Extras may not work.";
    const intro = first
      ? `T3 Code Extras v${verdict.newer} works with T3 Code build ${verdict.build}, your v${verdict.installed} doesn't fully. Update T3 Code Extras to v${verdict.newer} first, then T3 Code. Otherwise ${without}`
      : `T3 Code build ${verdict.build} works, but T3 Code Extras doesn't fully work with it yet. Until a fix is out, ${without}`;
    const comeBack = first
      ? ""
      : verdict.lost.length
        ? " The missing features come back with the next Extras release."
        : " A fix comes with the next Extras release.";
    // Closing it in any way installs nothing. "Wait for the fix" also remembers to say when it is there.
    const onPrimary = () => {
      if (!first) waitFor(verdict);
      answer(false);
      if (first) openOwnDialog();
    };
    return jsx(D.Root, {
      open: true,
      onOpenChange: (open) => {
        if (!open) answer(false);
      },
      children: jsxs(D.Popup, {
        initialFocus: primary,
        "data-t3code-extras-t3-question": verdict.state,
        children: [
          jsxs(D.Header, {
            children: [jsx(D.Title, { children: "Update T3 Code now?" }), jsx(D.Description, { children: intro })],
          }),
          jsxs("div", {
            className: "t3x-un-question flex flex-col gap-3 px-6 pb-4",
            children: [
              verdict.lost.length
                ? jsx("ul", {
                    className: "t3x-un-lost",
                    children: verdict.lost.map((what) => jsx("li", { children: what }, what)),
                  })
                : null,
              jsx("p", {
                className: "text-muted-foreground text-sm",
                children: `Your settings are kept.${comeBack}`,
              }),
            ],
          }),
          jsxs(D.Footer, {
            children: [
              jsx(Button, {
                variant: "outline",
                onClick: () => {
                  saveWait({ told: readWait().told ?? null });
                  answer(true);
                },
                children: "Update anyway",
              }),
              jsx(Button, {
                ref: primary,
                onClick: onPrimary,
                children: first ? "Update Extras first" : "Wait for the fix",
              }),
            ],
          }),
        ],
      }),
    });
  }

  // Extras' own update dialog, which the notice next to T3's button opens (the same event as from Settings).
  function openOwnDialog() {
    if (config.openEvent && typeof globalThis.dispatchEvent === "function")
      globalThis.dispatchEvent(new globalThis.Event(config.openEvent, { cancelable: true }));
  }

  // The question can't be drawn: whoever waits for an answer goes on as without us.
  function questionFailed() {
    hosts = 0;
    answer(true);
  }

  // ---------------------------------------------------------------- UI
  let Boundary = null;
  function safely(Component, props, onError) {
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
        this.props.onError?.();
      }
      render() {
        return this.state.failed ? null : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props, onError });
  }

  const SHOWN = ["available", "installing", "failed", "restart", "restarting"];
  const RESTART_STATES = ["restart", "restarting"];

  // "at 15:20", or "tomorrow at 15:20" when it isn't today any more.
  function clockTime(ms, now = Date.now()) {
    const date = new Date(ms);
    const two = (n) => String(n).padStart(2, "0");
    const today = new Date(now).toDateString() === date.toDateString();
    return `${today ? "" : "tomorrow "}at ${two(date.getHours())}:${two(date.getMinutes())}`;
  }

  // The words for a state: { tooltip, title, message }.
  function texts(s) {
    const latest = `t3code-extras v${s.latest}`;
    const attempt = s.auto?.on && s.auto.attempt?.version === s.latest ? s.auto.attempt : null;
    const byItself = s.auto?.installed?.version === s.latest;
    if (RESTART_STATES.includes(s.status))
      return {
        tooltip: s.status === "restarting" ? "Restarting T3 Code…" : `${latest} installed. Restart T3 Code to load it`,
        title: "Restart T3 Code to finish",
        message: `${latest} ${byItself ? "was installed automatically" : "is installed"}. T3 Code loads it the next time it starts, like after a T3 Code update.`,
        // T3's quit stops whatever runs in it; worth saying before the click, not after.
        warning: "Restarting stops running agents and commands in T3 Code's terminals.",
      };
    return {
      tooltip:
        s.status === "installing"
          ? `Installing ${latest}…`
          : attempt?.state === "failed"
            ? `Could not install ${latest}`
            : `${latest} available`,
      title: "Update t3code-extras?",
      message:
        "Downloads the release, checks its SHA-256 checksum and reinstalls t3code-extras. T3 Code needs a restart afterwards to load it, like after a T3 Code update.",
      note: attempt?.state === "blocked" ? `Not installed automatically: ${attempt.reason.replace(/\.$/, "")}.` : null,
      retry:
        attempt?.state === "failed" && attempt.retryAt > Date.now() ? ` Next try ${clockTime(attempt.retryAt)}.` : "",
    };
  }

  // T3's external-link arrow (its "Read more" and "View release on GitHub" links), drawn as an SVG.
  function externalIcon(jsx, jsxs) {
    return jsxs("svg", {
      "aria-hidden": "true",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      className: "size-3 shrink-0",
      children: [
        jsx("path", { d: "M15 3h6v6" }, "a"),
        jsx("path", { d: "M10 14 21 3" }, "b"),
        jsx("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }, "c"),
      ],
    });
  }

  const NOTE_LINK = "underline underline-offset-2 hover:text-foreground";
  // Inline parts as elements: links open in the system browser (T3's window sends target=_blank there).
  function inline(parts) {
    const { jsx } = bindings();
    return parts.map((part, i) =>
      part.href
        ? jsx(
            "a",
            { href: part.href, target: "_blank", rel: "noreferrer", className: NOTE_LINK, children: part.text },
            i,
          )
        : part.code !== undefined
          ? jsx("code", { className: "rounded-sm bg-muted px-1 font-mono text-[11px]", children: part.code }, i)
          : part.strong !== undefined
            ? jsx("strong", { className: "font-semibold", children: part.strong }, i)
            : part.text,
    );
  }

  // "What's new in v…": a section per release, newest first, in the classes of T3's own release
  // notes (its update button's popover). Long notes scroll; "Full release notes" stays below them.
  function WhatsNew({ s }) {
    const { jsx, jsxs } = bindings();
    const notes = notesOf(s);
    if (!notes.length) return null;
    const sections = notes.map((note, index) => {
      const blocks = parseNotes(note.body);
      const when = released(note.publishedAt);
      const body = blocks.length
        ? blocks.map((block, i) =>
            block.heading
              ? jsx(
                  "h4",
                  {
                    className: "mt-2 mb-1 text-xs leading-4 font-medium text-muted-foreground",
                    children: inline(block.heading),
                  },
                  i,
                )
              : block.list
                ? jsx(
                    "ul",
                    {
                      className: "space-y-1.5 pl-4 text-xs leading-5 text-popover-foreground/90",
                      children: block.list.map((parts, j) =>
                        jsx("li", { className: "list-disc break-words", children: inline(parts) }, j),
                      ),
                    },
                    i,
                  )
                : jsx(
                    "p",
                    {
                      className: "break-words text-xs leading-5 text-popover-foreground",
                      children: inline(block.paragraph),
                    },
                    i,
                  ),
          )
        : [
            jsx(
              "p",
              {
                className: "text-xs leading-5 text-muted-foreground",
                children: "No notes were written for this release.",
              },
              "none",
            ),
          ];
      return jsxs(
        "section",
        {
          className: index > 0 ? "mt-4" : undefined,
          "data-t3code-extras-notes-version": note.version,
          children: [
            jsxs("h3", {
              className: "mb-2 text-foreground text-xs leading-4 font-semibold",
              children: [
                `What's new in v${note.version}`,
                when
                  ? jsx("span", { className: "font-normal text-muted-foreground", children: ` · ${when}` }, "when")
                  : null,
              ],
            }),
            ...body,
          ],
        },
        note.version,
      );
    });
    const all = releasePage(s.releases) ?? releasePage(s.url);
    return jsxs("div", {
      className: "flex min-h-0 flex-col border-t pt-3",
      "data-t3code-extras-notes": String(notes.length),
      children: [
        jsx("div", {
          className: "min-h-0 max-h-72 overflow-y-auto pe-1",
          tabIndex: 0,
          role: "region",
          "aria-label": "What's new",
          children: sections,
        }),
        all
          ? jsxs("a", {
              href: all,
              target: "_blank",
              rel: "noreferrer",
              className:
                "mt-2 inline-flex items-center gap-1 self-start rounded-sm text-xs leading-5 text-muted-foreground underline-offset-2 outline-none transition-colors hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              "data-t3code-extras-link": "all-release-notes",
              children: ["Full release notes", externalIcon(jsx, jsxs)],
            })
          : null,
      ],
    });
  }

  function Dialog({ open, onOpenChange, s }) {
    const { jsx, jsxs, Dialog: D, Button } = bindings();
    const { title, message, warning, note, retry } = texts(s);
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
        ? line(
            "text-destructive",
            `Could not update: ${retry ? `${String(s.error).replace(/\.$/, "")}.${retry}` : (s.error ?? "unknown error")}`,
          )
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
          note
            ? jsx("p", { className: "text-sm", role: "status", "data-t3code-extras-blocked": "", children: note })
            : null,
          jsx(WhatsNew, { s }, "notes"),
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

  // The tooltip, and while an update waits: the first changes of the newest release, as a peek.
  const PEEK_ITEMS = 3;
  function Peek({ s, tooltip }) {
    const { jsx, jsxs } = bindings();
    const newest = notesOf(s)[0];
    if (!newest || s.status !== "available") return tooltip;
    const items = parseNotes(newest.body).flatMap((block) => block.list ?? []);
    if (!items.length) return tooltip;
    // Every change not shown here, in this release and the older ones it brings.
    const total = notesOf(s).reduce(
      (sum, note) => sum + parseNotes(note.body).reduce((n, block) => n + (block.list?.length ?? 0), 0),
      0,
    );
    const more = total - Math.min(PEEK_ITEMS, items.length);
    return jsxs("div", {
      className: "flex max-w-64 flex-col gap-1 text-left",
      "data-t3code-extras-peek": "",
      children: [
        jsx("div", { className: "font-medium", children: tooltip }, "title"),
        jsx(
          "ul",
          {
            className: "space-y-1 pl-4 text-xs leading-4 opacity-80",
            children: items
              .slice(0, PEEK_ITEMS)
              // The bullet sits outside the item, so only the text inside is cut short.
              .map((parts, i) =>
                jsx(
                  "li",
                  {
                    className: "list-disc",
                    children: jsx("span", { className: "block truncate", children: plainText(parts) }),
                  },
                  i,
                ),
              ),
          },
          "items",
        ),
        jsx(
          "div",
          {
            className: "text-xs leading-4 opacity-80",
            children:
              more > 0
                ? `${more} more ${more === 1 ? "change" : "changes"}. Click to see all.`
                : "Click to see what's new.",
          },
          "more",
        ),
      ],
    });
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
    React.useEffect(() => {
      if (!on || !config.checkedEvent || typeof globalThis.addEventListener !== "function") return undefined;
      const listener = () => void refresh();
      globalThis.addEventListener(config.checkedEvent, listener);
      return () => globalThis.removeEventListener(config.checkedEvent, listener);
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
            jsx(Tooltip.Popup, { side: "top", align: "center", children: Peek({ s, tooltip }) }),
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

  // Next to T3's update button: the notice, and what is asked before a T3 Code update.
  function Indicator(props) {
    const { jsxs, Fragment } = bindings();
    const notice = safely(Notice, props);
    return fit ? jsxs(Fragment, { children: [notice, safely(Question, {}, questionFailed)] }) : notice;
  }

  return {
    Indicator,
    mark,
    tip,
    notes,
    installing,
    confirming,
    internals: {
      Notice,
      Dialog,
      WhatsNew,
      Peek,
      parseNotes,
      parseInline,
      allowedLink,
      released,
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
      Question,
      QuestionDialog,
      Line,
      Dot,
      currentVerdict,
      getQuestion,
      answer,
      WAIT_KEY,
      ROUTE,
    },
  };
}
