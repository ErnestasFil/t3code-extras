// The "T3 Code Extras" settings (Settings > T3 Code Extras, or Settings > Labs), running inside T3 Code.
// Injected with Function.prototype.toString, so it must stay self-contained: T3's section, row and
// switch come in through `getPage()` (found by locate.mjs), the switches through `flags` and the list
// of features through `config` ({ switches: [{ id, title, description, available, notNeeded }],
// restart: { route, available }, reviews, about, update, header, page }).
//
// The extras have their own entry in T3's settings sidebar, right under Labs (config.page, see
// sidebar.mjs and Route below); where it couldn't be added to this T3 Code build they sit on the Labs
// page, below T3's own Labs switches (Section). Either way: a header section (title, the
// t3code-extras build that patched T3 Code with its GitHub and release notes links, a newer release
// when there is one, and a tab bar), then the chosen tab's sections, all in T3's own section and row
// components:
//
//   Overview       one switch per feature, with a link to its tab if it has one
//   Reviews        the Review reminders switch, then Sidebar, Pop-ups, Schedule and Projects (one
//                  row per GitHub repository, with its own interval, My PRs and provider)
//   Quick actions  its switch, then every action, one T3 section per scope (all projects, each project)
//   Usage          Usage per account, Custom time ranges
//   Updates        the installed build, Update notice with Check now, Install updates automatically,
//                  Restart T3 Code (how and when)
//
// The tab is remembered on this device. Every feature listens to its switch (the flags announce a
// change to every patched chunk and to other windows), so a change applies right away; nothing
// needs a reload. A feature that could not be added to this T3 Code build (`available` false,
// decided when the patch was made) gets a switch that is off and disabled, with the reason. One that
// T3 Code does by itself now (`notNeeded`) has no switch; what was saved for it stays. The
// extras have no switch of their own, so they can't be hidden from themselves.
//
// "Restart T3 Code" is not a feature flag: the launch agent, which runs outside T3 Code and can't
// read localStorage, needs it. It lives in ~/.t3code-extras/config.json, read and written by T3's
// main process (the update service) through T3's app protocol (`route`), which also tells what the
// launch agent is doing about a restart. Where the main process doesn't answer (T3 Code in a
// browser), the row is disabled.
//
// The Reviews options (config.reviews: { available, route }): `reviewSettings`
// (review-reminders/settings-store.js) keeps them, `reviewViews` (views.js) draws the timer style
// previews exactly as the sidebar does, `reviewRules` (rules.js) checks the working hours picked.
// The projects found and where the working hours come from are asked from the review service in
// T3's main process.
//
// `picker` (picker.js): the dropdown of the many-choice settings (New thread provider, the working
// hours' time zone and times), which looks like T3's own select and has a search field. Without
// it, those settings are native selects.
//
// `actionStore` (quick-actions/store.js) keeps the quick actions and `actionEditor`
// (quick-actions/editor.js) is the dialog that edits them, both shared with the thread panel.
//
// `choices` (provider-choices.js): the names, options and checks of New thread provider, shared with the
// sidebar's Reviews and New branch.
//
// `createT3Fit` (update-notice/t3-fit.js) puts in words whether the extras work with the T3 Code build T3's
// updater offers, as the sidebar does.
export function createSettingsClient(
  getPage,
  flags,
  config,
  reviewSettings,
  reviewViews,
  reviewRules,
  picker,
  actionStore,
  actionEditor,
  createT3Fit,
  choices,
) {
  const SECTION_ID = "t3code-extras";
  const TITLE = "T3 Code Extras";

  let page = null;
  const bindings = () => (page ??= getPage());

  // All switches as one string ("1" on, "0" off per feature): a value useSyncExternalStore can
  // compare, so the section re-renders only when a switch changes.
  const snapshot = () => config.switches.map((item) => (flags.isEnabled(item.id) ? "1" : "0")).join("");

  // ---------------------------------------------------------------- the restart setting
  // { loaded, values, launchAgent, restartState, unreachable, error }: from the main process,
  // replaced on every change. values: the restart options of config.json (src/tool-config.js);
  // launchAgent: whether the background job that restarts T3 Code is installed; restartState: what
  // it is doing about this T3 Code ({ needed, pendingSince, waiting, gaveUp, askAgainAt }).
  const RESTART_DEFAULTS = {
    autoInstall: false,
    restartMode: "never",
    restartIdleMinutes: 3,
    restartWindow: "any",
    restartWindowFrom: "18:00",
    restartWindowTo: "08:00",
    restartWorkingHours: null,
    restartGiveUpHours: 1,
  };
  const restartValues = (answer) => {
    const values = { ...RESTART_DEFAULTS };
    for (const key of Object.keys(RESTART_DEFAULTS))
      if (answer && Object.hasOwn(answer, key) && answer[key] !== undefined) values[key] = answer[key];
    // An older main process knows only the switch.
    if (answer && !Object.hasOwn(answer, "restartMode")) values.restartMode = answer.autoRestart ? "auto" : "never";
    return values;
  };
  // What came of installing by itself: { on, paused, installing, attempt, installed } (service.js).
  const autoInstallStateOf = (answer) =>
    answer?.autoInstallState && typeof answer.autoInstallState === "object" ? answer.autoInstallState : null;
  const restartStateOf = (answer) =>
    answer?.restartState && typeof answer.restartState === "object" ? answer.restartState : null;
  let tool = {
    loaded: false,
    values: { ...RESTART_DEFAULTS },
    launchAgent: true,
    restartState: null,
    autoInstallState: null,
    unreachable: false,
    error: null,
  };
  const toolListeners = new Set();
  const setTool = (next) => {
    tool = next;
    for (const listener of [...toolListeners]) listener();
  };
  const subscribeTool = (listener) => {
    toolListeners.add(listener);
    return () => toolListeners.delete(listener);
  };
  const getTool = () => tool;

  // The main process's answer, or null: T3's own handler answers unknown paths with its index page.
  async function request(method, body) {
    const response = await globalThis.fetch(`${config.restart.route}settings`, {
      method,
      cache: "no-store",
      headers: { "x-t3code-extras": "1", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return null;
    const answer = await response.json();
    return answer?.t3codeExtrasSettings === 1 ? answer : null;
  }

  async function loadTool() {
    try {
      const answer = await request("GET");
      setTool({
        loaded: true,
        values: restartValues(answer),
        launchAgent: answer?.launchAgent !== false,
        restartState: restartStateOf(answer),
        autoInstallState: autoInstallStateOf(answer),
        unreachable: !answer,
        error: null,
      });
    } catch {
      setTool({ ...tool, loaded: true, unreachable: true, error: null });
    }
  }

  // Saves some restart options; the controls follow the change at once.
  async function saveRestart(changes) {
    const before = tool;
    setTool({ ...before, values: { ...before.values, ...changes }, error: null });
    try {
      const answer = await request("POST", changes);
      if (!answer) throw new Error("no answer from T3 Code");
      setTool({
        ...before,
        values: restartValues(answer),
        launchAgent: answer.launchAgent !== false,
        restartState: restartStateOf(answer) ?? before.restartState,
        autoInstallState: autoInstallStateOf(answer) ?? before.autoInstallState,
        error: null,
      });
    } catch (error) {
      setTool({ ...before, error: `Could not save: ${error?.message ?? error}` });
    }
  }
  // Switched on: the main process is asked for its update right away, so one that already waits is
  // installed now (it starts one only when asked, see service.js), and the sidebar's notice follows.
  async function saveAutoInstall(on) {
    await saveRestart({ autoInstall: on });
    if (!on || tool.error) return;
    await loadUpdate();
    tellNotice();
    await loadTool();
  }
  // The old switch: on is "auto", off is "never".
  const saveAutoRestart = (on) => saveRestart({ restartMode: on ? "auto" : "never" });

  // "Outside working hours" needs the hours, which live on this device (Review reminders): the
  // launch agent gets a copy, refreshed whenever they change here or the Updates tab is shown.
  function restartHours() {
    if (!reviewsReady()) return null;
    const { timeZone, workingHours } = effectiveHours(reviewSettings.get(), getReviewStatus());
    return { timeZone, workingHours };
  }
  function syncRestartHours() {
    const t = getTool();
    if (!t.loaded || t.unreachable || t.values.restartWindow !== "outside-working-hours") return;
    const hours = restartHours();
    if (JSON.stringify(hours) !== JSON.stringify(t.values.restartWorkingHours))
      void saveRestart({ restartWorkingHours: hours });
  }

  // ---------------------------------------------------------------- the header: version and links
  // config.about (about.mjs, baked in when the patch was made): which t3code-extras build patched
  // this T3 Code, and its GitHub pages. config.update ({ available, openEvent, checkedEvent }):
  // whether the update notice was patched in; the newer release it knows of comes from the update
  // service (`route`).
  //
  // Links open in the system browser: T3's main window sends a target=_blank link to the system
  // browser rather than opening it in the app. Only this repository's pages are linked.
  function allowedLink(url) {
    const repository = config.about?.repository;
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

  const releaseNotesOf = (version) =>
    typeof version === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
      ? allowedLink(`https://github.com/${config.about?.repository}/releases/tag/v${version}`)
      : null;

  // { status, latest, check, checking, checkNow, retryAt } from the update service, or null. Asked
  // once per visit of the page, only while the update notice is on (while it's off, no update check
  // is made). check: { checkedAt, failed, limitedUntil }; checkNow: the answer to the last "Check
  // now" ("checked" or "too-soon", then retryAt).
  let update = null;
  const updateListeners = new Set();
  const subscribeUpdate = (listener) => {
    updateListeners.add(listener);
    return () => updateListeners.delete(listener);
  };
  const getUpdate = () => update;
  const setUpdate = (next) => {
    update = next;
    for (const listener of [...updateListeners]) listener();
  };
  const updateUsable = () => config.update?.available === true && flags.isEnabled("update-notice");
  async function loadUpdate() {
    if (!updateUsable()) return;
    try {
      const response = await globalThis.fetch(`${config.restart.route}status`, {
        cache: "no-store",
        headers: { "x-t3code-extras": "1" },
      });
      if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return;
      const answer = await response.json();
      if (answer?.t3codeExtrasUpdate === 1)
        // An old "Check now" answer no longer applies; one in flight keeps its "checking…".
        setUpdate({
          checking: update?.checking === true,
          status: answer.status,
          latest: answer.latest,
          check: answer.check ?? null,
          t3Check: answer.t3Check ?? null,
        });
    } catch {
      // offline, or not the desktop app: no update shown
    }
  }

  // Has the sidebar's notice ask the main process again.
  function tellNotice() {
    const { checkedEvent } = config.update ?? {};
    if (checkedEvent && typeof globalThis.dispatchEvent === "function" && typeof globalThis.Event === "function")
      globalThis.dispatchEvent(new globalThis.Event(checkedEvent));
  }

  // "Check now": the update service asks GitHub at once (at most every 30 seconds, see service.js),
  // then the sidebar's notice is told to ask the service again.
  async function checkUpdateNow() {
    if (!updateUsable() || update?.checking) return;
    setUpdate({ ...update, checking: true, checkNow: null });
    try {
      const response = await globalThis.fetch(`${config.restart.route}check`, {
        method: "POST",
        cache: "no-store",
        headers: { "x-t3code-extras": "1" },
      });
      const answer = (response.headers.get("content-type") ?? "").includes("application/json")
        ? await response.json()
        : null;
      if (answer?.t3codeExtrasUpdate !== 1) throw new Error("no answer");
      setUpdate({
        status: answer.status,
        latest: answer.latest,
        check: answer.check ?? null,
        t3Check: answer.t3Check ?? null,
        checking: false,
        checkNow: answer.checkNow === "too-soon" ? "too-soon" : "checked",
        retryAt: Number.isFinite(answer.retryAt) ? answer.retryAt : null,
      });
      tellNotice();
    } catch {
      setUpdate({ ...update, checking: false, checkNow: "unreachable" });
    }
  }

  // "3 min ago", "just now", "at 14:57" (older than a day: the date).
  function ago(time, now = Date.now()) {
    if (!Number.isFinite(time) || time <= 0) return null;
    const minutes = Math.floor((now - time) / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const date = new Date(time);
    const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    return minutes < 24 * 60 ? `at ${clock}` : `on ${date.toLocaleDateString()}`;
  }

  // What the Check now row says: { text, tone } (tone: null, "warn").
  function checkText(u, now = Date.now()) {
    if (!u) return { text: "Not checked yet.", tone: null };
    if (u.checking) return { text: "Checking GitHub for a newer release…", tone: null };
    if (u.checkNow === "unreachable") return { text: "T3 Code didn't answer. Try again in a moment.", tone: "warn" };
    const parts = [];
    const when = ago(u.check?.checkedAt, now);
    if (when) parts.push(`Checked ${when}`);
    if (u.check?.failed) {
      const until = u.check.limitedUntil > now ? new Date(u.check.limitedUntil) : null;
      parts.push(
        until
          ? `GitHub's rate limit is used up; it can be asked again at ${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}`
          : "GitHub couldn't be reached; it's asked again in half an hour",
      );
    } else if (updateText(u)) parts.push(updateText(u));
    else if (u.check?.checkedAt) parts.push("t3code-extras is up to date");
    if (u.checkNow === "too-soon" && u.retryAt > now) {
      const seconds = Math.max(1, Math.ceil((u.retryAt - now) / 1000));
      parts.push(`you can check again in ${seconds} s`);
    }
    return { text: parts.length ? `${parts.join(" · ")}.` : "Not checked yet.", tone: u.check?.failed ? "warn" : null };
  }

  const REFRESH_ICON = ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"];
  // Update notice's second row: when GitHub was last asked, and Check now.
  function CheckRow() {
    const { React, jsx, jsxs, Row } = bindings();
    const on = React.useSyncExternalStore(flags.subscribe, updateUsable, updateUsable);
    const u = React.useSyncExternalStore(subscribeUpdate, getUpdate, getUpdate);
    // Re-rendered every few seconds, so "just now" and "try again in 20 s" stay true.
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
      if (on) loadUpdate();
    }, [on]);
    React.useEffect(() => {
      if (!on || typeof globalThis.setInterval !== "function") return undefined;
      const timer = globalThis.setInterval(() => setNow(Date.now()), 5000);
      return () => globalThis.clearInterval(timer);
    }, [on]);
    if (config.update?.available !== true) return null;
    const { text, tone } = on
      ? checkText(u, Math.max(now, Date.now()))
      : { text: "Update notice is off, so no update check is made.", tone: null };
    const busy = Boolean(u?.checking);
    const icon = jsx("svg", {
      className: busy ? "t3x-x-ico t3x-x-spin" : "t3x-x-ico",
      viewBox: "0 0 24 24",
      width: 12,
      height: 12,
      "aria-hidden": true,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      children: REFRESH_ICON.map((d, i) => jsx("path", { d }, i)),
    });
    return jsx(Row, {
      title: "Update check",
      description: jsx("span", {
        className: tone === "warn" ? "t3x-x-warn" : undefined,
        "data-t3code-extras-check-text": "",
        children: text,
      }),
      control: jsxs("button", {
        type: "button",
        className: "t3x-x-btn",
        disabled: !on || busy,
        "aria-busy": busy,
        onClick: () => void checkUpdateNow(),
        "data-t3code-extras-check-now": busy ? "checking" : (u?.checkNow ?? ""),
        children: [icon, busy ? "checking…" : "Check now"],
      }),
      "data-t3code-extras-check-row": "",
    });
  }

  // While T3 Code's updater offers a build: whether the extras work with it, in the words of the line in the
  // sidebar button's tooltip. Nothing when that isn't known.
  const t3Fit = createT3Fit?.(flags) ?? null;
  function t3Verdict(u) {
    try {
      return t3Fit?.verdict(u?.t3Check) ?? null;
    } catch {
      return null;
    }
  }
  function T3UpdateRow() {
    const { React, jsx, Row } = bindings();
    const on = React.useSyncExternalStore(flags.subscribe, updateUsable, updateUsable);
    const u = React.useSyncExternalStore(subscribeUpdate, getUpdate, getUpdate);
    const verdict = on ? t3Verdict(u) : null;
    if (!verdict) return null;
    return jsx(Row, {
      title: `T3 Code build ${verdict.build}`,
      description: jsx("span", {
        className: verdict.asks ? "t3x-x-warn" : undefined,
        "data-t3code-extras-t3-fit": verdict.state,
        children: `${verdict.line}.`,
      }),
    });
  }

  // "v0.4.1 available" (or "installed", waiting for a restart), or null.
  function updateText(u) {
    if (!u || typeof u.latest !== "string" || !releaseNotesOf(u.latest)) return null;
    if (["available", "installing", "failed"].includes(u.status)) return `v${u.latest} available`;
    if (["restart", "restarting"].includes(u.status)) return `v${u.latest} installed`;
    return null;
  }

  // Asks the sidebar's update notice to open its dialog. True when it did; false when nothing is
  // there to answer (the sidebar isn't shown), and the link opens the release page instead.
  function openUpdateDialog() {
    const { openEvent } = config.update ?? {};
    if (!openEvent || typeof globalThis.dispatchEvent !== "function" || typeof globalThis.Event !== "function")
      return false;
    return !globalThis.dispatchEvent(new globalThis.Event(openEvent, { cancelable: true }));
  }

  const LINK = "text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";
  const link = (jsx, href, children, attribute) =>
    href
      ? jsx(
          "a",
          {
            href,
            target: "_blank",
            rel: "noreferrer",
            className: LINK,
            "data-t3code-extras-link": attribute,
            children,
          },
          attribute,
        )
      : null;

  function About() {
    const { React, jsx, jsxs } = bindings();
    const on = React.useSyncExternalStore(flags.subscribe, updateUsable, updateUsable);
    const u = React.useSyncExternalStore(subscribeUpdate, getUpdate, getUpdate);
    React.useEffect(() => {
      if (on) loadUpdate();
    }, [on]);
    const about = config.about;
    if (!about) return null;
    const newer = on ? updateText(u) : null;
    return jsxs("span", {
      className: "ms-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-normal",
      "data-t3code-extras-about": about.release ? "release" : "dev",
      children: [
        jsx(
          "span",
          {
            title: about.tooltip,
            className:
              "rounded-sm border border-border px-1.5 py-px font-mono text-[11px] leading-4 text-muted-foreground",
            "data-t3code-extras-version": about.release ? about.version : about.codeHash,
            children: about.label,
          },
          "version",
        ),
        newer
          ? jsx(
              "a",
              {
                href: releaseNotesOf(u.latest),
                target: "_blank",
                rel: "noreferrer",
                title: "Open the update dialog",
                className:
                  "rounded-full bg-primary/10 px-1.5 py-px text-[11px] leading-4 font-medium text-primary underline-offset-2 hover:underline",
                "data-t3code-extras-link": "update",
                onClick: (event) => {
                  if (openUpdateDialog()) event.preventDefault();
                },
                children: newer,
              },
              "update",
            )
          : null,
        link(jsx, allowedLink(about.github), "GitHub", "github"),
        about.release ? link(jsx, releaseNotesOf(about.version), "Release notes", "release-notes") : null,
      ],
    });
  }

  // T3's section shows `titleAction` right after its title (config.header: "titleAction"). Where
  // that couldn't be confirmed when the patch was made, the version goes into the title itself.
  function header() {
    const { jsxs } = bindings();
    const about = safely(About, {}, "about");
    if (config.header === "titleAction") return { title: TITLE, titleAction: about };
    return {
      title: jsxs("span", { className: "inline-flex flex-wrap items-center gap-x-1", children: [TITLE, about] }),
    };
  }

  // ---------------------------------------------------------------- dropdowns
  // A choice of many: `picker` (picker.js), a dropdown that looks like T3's own select, with a
  // search field. Without it (or when it can't be made), a native select of the same options, with
  // an optgroup per group. Props: those of picker.js's Picker ({ value, options, onChange(value),
  // label, search, placeholder, invalid, disabled, className, title, data-* }).
  let Picker;
  function pickerComponent() {
    if (Picker === undefined) {
      try {
        Picker = typeof picker?.make === "function" ? picker.make(bindings) : null;
      } catch (error) {
        console.warn("[t3code-extras settings] the dropdown could not be made", error);
        Picker = null;
      }
    }
    return Picker;
  }
  function dropdown(props) {
    const { jsx } = bindings();
    const Component = pickerComponent();
    if (Component) return jsx(Component, props);
    const { value, options = [], onChange, label, invalid, disabled, className } = props;
    const passed = Object.fromEntries(
      Object.entries(props).filter(([key]) => key.startsWith("data-") || key === "title"),
    );
    const text = (item) => {
      const shown = item.display ?? item.label;
      return item.hint ? `${shown} (${item.hint})` : shown;
    };
    const option = (item, key) =>
      jsx("option", { value: item.value, disabled: Boolean(item.disabled), children: text(item) }, key);
    return jsx("select", {
      ...passed,
      className: `t3x-rr-sel${className ? ` ${className}` : ""}`,
      value,
      disabled,
      "aria-label": label,
      "aria-invalid": Boolean(invalid),
      onChange: (e) => onChange?.(String(e.target.value)),
      children: options.map((item, i) =>
        Array.isArray(item.items)
          ? jsx(
              "optgroup",
              {
                label: item.hint ? `${item.group} (${item.hint})` : item.group,
                children: item.items.map((inner, j) => option(inner, `${j}`)),
              },
              `group:${i}`,
            )
          : option(item, `item:${i}`),
      ),
    });
  }

  // ---------------------------------------------------------------- error boundary
  let Boundary = null;
  function safely(Component, props, key) {
    const { React, jsx } = bindings();
    Boundary ??= class extends React.Component {
      constructor(boundaryProps) {
        super(boundaryProps);
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      // An error hides this section; the rest of the page keeps working.
      componentDidCatch(error) {
        console.warn("[t3code-extras settings]", error);
      }
      render() {
        return this.state.failed ? null : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props }, key);
  }

  // ---------------------------------------------------------------- review reminders' options
  // { loaded, projects, hours, gh, unreachable }: from the review service.
  let reviewStatus = { loaded: false, projects: [], hours: null, gh: true, unreachable: false };
  const reviewListeners = new Set();
  const subscribeReviews = (listener) => {
    reviewListeners.add(listener);
    return () => reviewListeners.delete(listener);
  };
  const getReviewStatus = () => reviewStatus;
  async function loadReviewStatus() {
    let next;
    try {
      const response = await globalThis.fetch(`${config.reviews.route}status`, {
        cache: "no-store",
        headers: { "x-t3code-extras": "1" },
      });
      const answer = (response.headers.get("content-type") ?? "").includes("application/json")
        ? await response.json()
        : null;
      next =
        answer?.t3codeExtrasReviews === 1
          ? {
              loaded: true,
              projects: answer.projects ?? [],
              hours: answer.hours ?? null,
              gh: answer.gh !== false,
              unreachable: false,
            }
          : { loaded: true, projects: [], hours: null, gh: true, unreachable: true };
    } catch {
      next = { loaded: true, projects: [], hours: null, gh: true, unreachable: true };
    }
    reviewStatus = next;
    for (const listener of [...reviewListeners]) listener();
    syncRestartHours();
  }

  // ---- working hours: Labs (if set) > Worky's VS Code settings > Mon–Fri 09:00–17:00
  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const systemZone = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  };
  const isTimeZone = (zone) => {
    try {
      return typeof zone === "string" && zone !== "" && Boolean(new Intl.DateTimeFormat("en-US", { timeZone: zone }));
    } catch {
      return false;
    }
  };

  // The hours in use, as every field of the editor: { source: labs|vscode|default, timeZone, workingHours }.
  function effectiveHours(prefs, status) {
    if (prefs.hours) return { source: "labs", ...prefs.hours };
    const vscode = status.hours?.found ? status.hours : null;
    const s = reviewRules.schedule(vscode ? { workingHours: vscode.workingHours, timeZone: vscode.timeZone } : {});
    // Worky's settings as written; a day they don't name is a day off (as the countdown has it).
    const written = vscode?.workingHours && typeof vscode.workingHours === "object" ? vscode.workingHours : null;
    const workingHours = Object.fromEntries(
      WEEKDAYS.map((day) => [
        day,
        written ? (typeof written[day] === "string" ? written[day] : "") : reviewRules.DEFAULT_HOURS[day],
      ]),
    );
    return { source: s.source === "vscode" ? "vscode" : "default", timeZone: s.timeZone, workingHours };
  }

  // What the user is typing: { timeZone, workingHours, errors: { [day or "timeZone"]: message } }.
  // Saved (and applied everywhere at once) whenever every field is valid; an invalid field shows its
  // error and leaves the last valid hours in use.
  let hoursDraft = null;
  const draftListeners = new Set();
  const subscribeDraft = (listener) => {
    draftListeners.add(listener);
    return () => draftListeners.delete(listener);
  };
  const getDraft = () => hoursDraft;
  function setDraft(next) {
    hoursDraft = next;
    for (const listener of [...draftListeners]) listener();
  }

  // ---- the editor's values: a day is Worky's text ("09:00-12:00, 13:00-17:00", empty: a day off),
  // edited as ranges of two clock times each.
  const pad2 = (n) => String(n).padStart(2, "0");
  const clockOf = (minutes) => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
  // A clock time as minutes from midnight (00:00–24:00), NaN for anything else (09:75, 25:00).
  const minutesOf = (clock) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(clock ?? "").trim());
    if (!match || Number(match[2]) > 59) return NaN;
    const minutes = Number(match[1]) * 60 + Number(match[2]);
    return minutes > 24 * 60 ? NaN : minutes;
  };
  // "9:00" as "09:00"; anything else as it is, so an impossible time stays visible as written.
  const tidyClock = (clock) =>
    Number.isNaN(minutesOf(clock)) ? String(clock ?? "").trim() : clockOf(minutesOf(clock));

  const RANGE = /^\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\s*$/;
  // A day's text as its ranges [{ start, end }], as written: not checked (an end before its start
  // stays, so the editor can show it). Parts that aren't two clock times are left out: see unreadableOf.
  function rangesOf(text) {
    return String(text ?? "")
      .split(",")
      .map((part) => RANGE.exec(part))
      .filter(Boolean)
      .map((match) => ({ start: tidyClock(match[1]), end: tidyClock(match[2]) }));
  }
  // The stored text, when part of it can't be shown as times ("1300-1700"), else null.
  const unreadableOf = (text) =>
    String(text ?? "")
      .split(",")
      .some((part) => part.trim() !== "" && !RANGE.test(part))
      ? String(text).trim()
      : null;
  // What a working day shows: its ranges, or the default day's where none can be read.
  const shownRanges = (text) => {
    const ranges = rangesOf(text);
    return ranges.length ? ranges : rangesOf(reviewRules.DEFAULT_HOURS.monday);
  };
  const textOfRanges = (ranges) => ranges.map((range) => `${range.start}-${range.end}`).join(", ");
  const endsBeforeStart = (range) => !(minutesOf(range.end) > minutesOf(range.start));

  const badClock = (clock) => Number.isNaN(minutesOf(clock));
  // What's wrong with a day's text, in a few words shown under its times; null when nothing is.
  function dayError(text) {
    const unreadable = unreadableOf(text);
    if (unreadable) return `Saved as "${unreadable}", which can't be read. Pick the hours to replace it`;
    const ranges = rangesOf(text);
    const impossible = ranges.flatMap((range) => [range.start, range.end]).find(badClock);
    if (impossible) return `${impossible} isn't a time`;
    const backwards = ranges.find(endsBeforeStart);
    if (backwards) return `End must be after start (${backwards.start})`;
    try {
      reviewRules.parseRanges(text);
    } catch (error) {
      return /overlap/.test(error.message) ? "These hours overlap" : String(error.message);
    }
    return null;
  }

  function validateHours({ timeZone, workingHours }) {
    const errors = {};
    if (!isTimeZone(timeZone)) errors.timeZone = `"${timeZone}" isn't a time zone. Pick one from the list`;
    for (const day of WEEKDAYS) {
      const error = dayError(workingHours[day]);
      if (error) errors[day] = error;
    }
    if (!Object.keys(errors).length && WEEKDAYS.every((day) => workingHours[day].trim() === ""))
      errors.all = "Every day is a day off: add hours to at least one day";
    return errors;
  }

  // Changes some fields at once ({ timeZone?, [day]? }); saved when every field is valid.
  function editHoursMany(base, changes) {
    const current = hoursDraft ?? { timeZone: base.timeZone, workingHours: { ...base.workingHours } };
    const { timeZone = current.timeZone, ...days } = changes;
    const next = { timeZone, workingHours: { ...current.workingHours, ...days } };
    const errors = validateHours(next);
    setDraft({ ...next, errors });
    if (Object.keys(errors).length === 0) {
      reviewSettings.set({
        hours: {
          timeZone: next.timeZone,
          workingHours: Object.fromEntries(WEEKDAYS.map((day) => [day, next.workingHours[day].trim()])),
        },
      });
      syncRestartHours();
    }
  }
  const editHours = (base, field, value) => editHoursMany(base, { [field]: value });
  const hoursNow = (base) => (hoursDraft ?? base).workingHours;

  // A day switched off keeps its hours here, so switching it on again brings them back.
  const offHours = {};
  function switchDay(base, day, on) {
    const text = hoursNow(base)[day];
    if (on) return editHours(base, day, offHours[day] || reviewRules.DEFAULT_HOURS.monday);
    if (text.trim()) offHours[day] = text;
    editHours(base, day, "");
  }
  function editRange(base, day, index, key, clock) {
    const ranges = shownRanges(hoursNow(base)[day]);
    if (!ranges[index]) return;
    ranges[index] = { ...ranges[index], [key]: clock };
    editHours(base, day, textOfRanges(ranges));
  }
  // More hours after the day's latest range (a break of an hour, then an hour), if the day has
  // room. The latest, not the last written: ranges may be saved in any order.
  function nextRange(ranges) {
    const ends = ranges.map((range) => minutesOf(range.end));
    if (!ends.length || ends.some(Number.isNaN)) return null;
    const last = Math.max(...ends);
    if (last + 75 > 24 * 60) return null;
    const start = last + 60;
    return { start: clockOf(start), end: clockOf(Math.min(start + 60, 24 * 60)) };
  }
  function addRange(base, day) {
    const ranges = shownRanges(hoursNow(base)[day]);
    const more = nextRange(ranges);
    if (more) editHours(base, day, textOfRanges([...ranges, more]));
  }
  function removeRange(base, day, index) {
    const ranges = shownRanges(hoursNow(base)[day]);
    if (ranges.length > 1) editHours(base, day, textOfRanges(ranges.filter((_, i) => i !== index)));
  }
  const COPY_TO = ["tuesday", "wednesday", "thursday", "friday"];
  function copyMonday(base) {
    const monday = hoursNow(base).monday;
    editHoursMany(base, Object.fromEntries(COPY_TO.map((day) => [day, monday])));
  }

  function resetHours() {
    for (const day of Object.keys(offHours)) delete offHours[day];
    setDraft(null);
    reviewSettings.set({ hours: null });
    syncRestartHours();
  }

  // ---- the choices: time zones with their UTC offset now, clock times in 15-minute steps
  // "UTC+2", "UTC-3:30", "UTC" (from Intl's "GMT+2"); "" where Intl can't say. Offsets change
  // with daylight saving time, so they are worked out again every hour.
  let offsets = { hour: -1, zones: new Map() };
  function utcOffset(zone, now = Date.now()) {
    const hour = Math.floor(now / 3600000);
    if (offsets.hour !== hour) offsets = { hour, zones: new Map() };
    if (!offsets.zones.has(zone)) {
      let text = "";
      try {
        const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
          .formatToParts(new Date(now))
          .find((part) => part.type === "timeZoneName")?.value;
        const match = /^(?:GMT|UTC)([+-]\d{1,2}(?::\d{2})?)?$/.exec(String(name ?? ""));
        if (match) text = /^[+-]0?0?(?::00)?$/.test(match[1] ?? "") ? "UTC" : `UTC${match[1]}`;
      } catch {
        text = "";
      }
      offsets.zones.set(zone, text);
    }
    return offsets.zones.get(zone);
  }

  // The picker's options: a saved zone that isn't one (marked invalid, so the trigger still shows
  // what is saved), this Mac's zone, UTC, a saved zone Intl doesn't list, then every zone under its
  // region ("Europe", "America", …). A zone is found by its name with spaces for
  // the underscores ("new york"), its region, or its offset ("utc+2").
  let zoneCache = { key: null, options: [] };
  function zoneOptions(current) {
    const here = systemZone();
    const key = `${here}\0${current}\0${Math.floor(Date.now() / 3600000)}`;
    if (zoneCache.key === key) return zoneCache.options;
    let zones = [];
    try {
      zones = Intl.supportedValuesOf?.("timeZone") ?? [];
    } catch {
      zones = [];
    }
    const spaced = (zone) => zone.replaceAll("_", " ");
    const item = (zone, label) => {
      const offset = utcOffset(zone);
      const name = zone === here ? `${zone} (this Mac)` : zone;
      return {
        value: zone,
        label,
        display: offset ? `${name} · ${offset}` : name,
        hint: offset || undefined,
        keywords: [zone, spaced(zone), offset].filter(Boolean),
      };
    };
    const top = [...new Set([here, "UTC", current].filter((zone) => isTimeZone(zone)))].filter(
      (zone) => zone === here || zone === "UTC" || !zones.includes(zone),
    );
    const regions = new Map();
    for (const zone of [...zones].sort((a, b) => a.localeCompare(b))) {
      const at = zone.indexOf("/");
      if (at < 0) {
        if (!top.includes(zone)) top.push(zone);
        continue;
      }
      const region = zone.slice(0, at);
      if (!regions.has(region)) regions.set(region, []);
      regions.get(region).push(item(zone, spaced(zone.slice(at + 1)).replaceAll("/", " / ")));
    }
    const unusable =
      typeof current === "string" && current !== "" && !isTimeZone(current)
        ? [{ value: current, label: current, hint: "not a time zone", invalid: true, keywords: [current] }]
        : [];
    const options = [
      ...unusable,
      ...top.map((zone) => item(zone, zone === here ? `${zone} (this Mac)` : zone)),
      ...[...regions].map(([region, items]) => ({ group: region, items })),
    ];
    zoneCache = { key, options };
    return options;
  }

  const TIME_STEP = 15;
  const lengthText = (minutes) =>
    minutes < 60 ? `${minutes}m` : minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
  // Start times 00:00–23:45, end times 00:15–24:00, each with how long the range would be; a saved
  // time between the steps (08:50) is kept in its place.
  function timeOptions(kind, value, start) {
    const from = kind === "start" ? 0 : TIME_STEP;
    const to = kind === "start" ? 24 * 60 - TIME_STEP : 24 * 60;
    const minutes = [];
    for (let m = from; m <= to; m += TIME_STEP) minutes.push(m);
    const own = minutesOf(value);
    if (!Number.isNaN(own) && own >= 0 && own <= 24 * 60 && !minutes.includes(own)) {
      minutes.push(own);
      minutes.sort((a, b) => a - b);
    }
    const startMinutes = minutesOf(start);
    const options = minutes.map((m) => {
      const clock = clockOf(m);
      const length = kind === "end" && m > startMinutes ? lengthText(m - startMinutes) : null;
      return { value: clock, label: clock, hint: length ?? undefined, keywords: [clock.replace(":", "")] };
    });
    // A saved time that isn't one (09:75) stays first, marked, so the trigger shows it.
    const shown = String(value ?? "").trim();
    if (shown !== "" && Number.isNaN(own))
      options.unshift({ value: shown, label: shown, hint: "not a time", invalid: true });
    return options;
  }

  // An invalid field's message, as T3's settings forms show one: a short line in the destructive
  // colour right under the field (T3's own classes), announced to screen readers. `as`: "span"
  // where a block can't go (inside a label).
  function fieldError(jsx, message, { as = "p", className = "", key } = {}) {
    return jsx(
      as,
      {
        role: "alert",
        className: `text-xs text-destructive${className ? ` ${className}` : ""}`,
        "data-t3code-extras-field-error": "",
        children: message,
      },
      key,
    );
  }

  function lineIcon(jsx, paths) {
    return jsx("svg", {
      viewBox: "0 0 24 24",
      width: 14,
      height: 14,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
      children: paths.map((d) => jsx("path", { d }, d)),
    });
  }
  const PLUS = ["M12 5v14", "M5 12h14"];
  const CROSS = ["M18 6 6 18", "M6 6l12 12"];

  function HoursEditor({ base, vscodeFound }) {
    const { React, jsx, jsxs, Switch, scopedSwitch } = bindings();
    const draft = React.useSyncExternalStore(subscribeDraft, getDraft, getDraft);
    const values = draft ?? { timeZone: base.timeZone, workingHours: base.workingHours };
    // What is saved can be wrong too (Worky's settings as written, an old saved time zone).
    const errors = draft ? (draft.errors ?? {}) : validateHours(values);
    const pending = Boolean(draft) && Object.keys(errors).length > 0;
    const iconButton = (key, label, paths, onClick, disabled = false) =>
      jsx(
        "button",
        {
          type: "button",
          className: "t3x-rr-ibtn",
          title: label,
          "aria-label": label,
          disabled,
          onClick,
          "data-t3code-extras-hours-action": key,
          children: lineIcon(jsx, paths),
        },
        key,
      );
    const clock = (day, name, index, kind, range, invalid) =>
      dropdown({
        value: range[kind],
        options: timeOptions(kind, range[kind], range.start),
        onChange: (picked) => editRange(base, day, index, kind, picked),
        label: `${name}: ${kind === "start" ? "from" : "to"}`,
        title: `${name}: ${kind === "start" ? "from" : "to"}`,
        placeholder: "Type a time…",
        empty: "No such time",
        invalid,
        minWidth: kind === "end" ? 150 : 120,
        className: "t3x-rr-clock",
        "data-t3code-extras-hours-time": `${day}:${index}:${kind}`,
      });

    function dayRow(day, i) {
      const name = DAY_NAMES[i];
      const text = values.workingHours[day];
      const on = text.trim() !== "";
      const ranges = shownRanges(text);
      const more = nextRange(ranges);
      const hours = on
        ? jsxs("div", {
            className: "t3x-rr-ranges",
            children: [
              ...ranges.map((range, index) =>
                jsxs(
                  "div",
                  {
                    className: "t3x-rr-range",
                    children: [
                      jsxs(
                        "span",
                        {
                          className: "t3x-rr-span",
                          children: [
                            clock(day, name, index, "start", range, badClock(range.start)),
                            jsx("span", { className: "t3x-rr-to", children: "to" }),
                            clock(
                              day,
                              name,
                              index,
                              "end",
                              range,
                              badClock(range.end) || (!badClock(range.start) && endsBeforeStart(range)),
                            ),
                          ],
                        },
                        "span",
                      ),
                      ranges.length > 1
                        ? iconButton(`remove:${index}`, `${name}: remove ${range.start}–${range.end}`, CROSS, () =>
                            removeRange(base, day, index),
                          )
                        : null,
                      index === ranges.length - 1
                        ? iconButton(
                            "add",
                            more ? `${name}: add more hours` : `${name}: no room for more hours`,
                            PLUS,
                            () => addRange(base, day),
                            !more,
                          )
                        : null,
                    ],
                  },
                  `range:${index}`,
                ),
              ),
              errors[day] ? fieldError(jsx, errors[day], { key: "error" }) : null,
            ],
          })
        : jsx("span", { className: "t3x-rr-dayoff", children: "Day off" });
      return jsxs(
        "div",
        {
          className: `t3x-rr-day${on ? "" : " t3x-rr-day-off"}${errors[day] ? " t3x-rr-day-bad" : ""}`,
          role: "group",
          "aria-label": name,
          "data-t3code-extras-hours-day": day,
          children: [
            jsx("span", {
              className: "t3x-rr-day-sw",
              children: jsx(Switch, {
                ...(scopedSwitch ? { settingKeys: [] } : {}),
                checked: on,
                onCheckedChange: (checked) => switchDay(base, day, checked),
                "aria-label": `${name}: a working day`,
              }),
            }),
            jsx("span", { className: "t3x-rr-day-name", children: name }),
            hours,
          ],
        },
        day,
      );
    }

    const monday = values.workingHours.monday;
    const canCopy =
      !errors.monday && monday.trim() !== "" && COPY_TO.some((day) => values.workingHours[day] !== monday);
    return jsxs("div", {
      className: "t3x-rr t3x-rr-hours",
      "data-t3code-extras-hours-editor": "",
      children: [
        jsxs(
          "div",
          {
            className: `t3x-rr-zone${errors.timeZone ? " t3x-rr-day-bad" : ""}`,
            children: [
              jsx("span", { className: "t3x-rr-zone-label", children: "Time zone" }, "label"),
              jsxs(
                "div",
                {
                  className: "t3x-rr-zone-field",
                  children: [
                    dropdown({
                      value: values.timeZone,
                      options: zoneOptions(values.timeZone),
                      onChange: (zone) => editHours(base, "timeZone", zone),
                      label: "Time zone",
                      title: "Time zone",
                      placeholder: "Search a city, region or UTC+2…",
                      empty: "No time zone found",
                      invalid: Boolean(errors.timeZone),
                      minWidth: 320,
                      className: "t3x-rr-zone-pick",
                      "data-t3code-extras-hours-time-zone": "",
                    }),
                    errors.timeZone ? fieldError(jsx, errors.timeZone, { key: "error" }) : null,
                  ],
                },
                "field",
              ),
            ],
          },
          "zone",
        ),
        jsx("div", { className: "t3x-rr-days", children: WEEKDAYS.map(dayRow) }, "days"),
        jsxs(
          "div",
          {
            className: "t3x-rr-hours-foot",
            children: [
              errors.all
                ? fieldError(jsx, errors.all, { key: "all" })
                : jsx(
                    "div",
                    {
                      className: "t3x-rr-sub",
                      "data-t3code-extras-hours-pending": pending ? "" : undefined,
                      children: pending
                        ? "Not saved until the hours are fixed."
                        : "+ adds more hours later in the day, e.g. after a lunch break.",
                    },
                    "hint",
                  ),
              jsx("span", { className: "t3x-rr-sp" }),
              jsx("button", {
                type: "button",
                className: "t3x-rr-btn",
                disabled: !canCopy,
                onClick: () => copyMonday(base),
                "data-t3code-extras-hours-action": "copy-monday",
                children: "Copy Monday to Tue–Fri",
              }),
              jsx("button", {
                type: "button",
                className: "t3x-rr-btn",
                disabled: base.source !== "labs" && !draft,
                onClick: resetHours,
                "data-t3code-extras-hours-action": "reset",
                children: vscodeFound ? "Reset to Worky's settings" : "Reset to default",
              }),
            ],
          },
          "foot",
        ),
      ],
    });
  }

  const minutesText = (m) => (m < 60 ? `${m}m` : `${m / 60}h`);

  function Segmented({ value, options, onChange, label }) {
    const { jsx } = bindings();
    return jsx("div", {
      className: "t3x-rr-seg",
      role: "radiogroup",
      "aria-label": label,
      children: options.map((option) =>
        jsx(
          "button",
          {
            type: "button",
            role: "radio",
            "aria-checked": option.value === value,
            className: option.value === value ? "t3x-rr-seg-on" : "",
            onClick: () => onChange(option.value),
            children: option.label,
          },
          String(option.value),
        ),
      ),
    });
  }

  // ---- the check intervals and the projects
  // Typed minutes: { [field]: { text, error } } while a field holds something not saved.
  let minuteDrafts = {};
  const minuteListeners = new Set();
  const subscribeMinutes = (listener) => {
    minuteListeners.add(listener);
    return () => minuteListeners.delete(listener);
  };
  const getMinuteDrafts = () => minuteDrafts;
  function setMinuteDraft(field, draft) {
    minuteDrafts = { ...minuteDrafts };
    if (draft) minuteDrafts[field] = draft;
    else delete minuteDrafts[field];
    for (const listener of [...minuteListeners]) listener();
  }
  // Saves `text` when it is a valid number of minutes (an empty project field: back to the default).
  function editMinutes(field, text, save, { optional = false } = {}) {
    const parsed = reviewSettings.parseMinutes(text);
    if (parsed.error || (parsed.value === null && !optional)) {
      setMinuteDraft(field, { text, error: parsed.error ?? "From 1 to 120 minutes" });
      return false;
    }
    setMinuteDraft(field, null);
    save(parsed.value);
    return true;
  }

  // `placeholder`: the default's minutes, shown (with "default") while there's no value of its own.
  function MinutesField({ field, value, placeholder, label, save, optional, disabled = false }) {
    const { React, jsx, jsxs } = bindings();
    const drafts = React.useSyncExternalStore(subscribeMinutes, getMinuteDrafts, getMinuteDrafts);
    const draft = drafts[field];
    const own = draft ? draft.text !== "" : value !== null && value !== undefined;
    return jsxs("label", {
      className: "t3x-rr-min",
      title: label,
      children: [
        jsx("input", {
          className: "t3x-rr-sel",
          type: "text",
          inputMode: "numeric",
          size: 3,
          placeholder: placeholder ?? "",
          value: draft ? draft.text : value === null || value === undefined ? "" : String(value),
          "aria-label": label,
          title: label,
          disabled,
          "aria-invalid": Boolean(draft?.error),
          onChange: (e) => editMinutes(field, e.target.value, save, { optional }),
        }),
        jsx("span", { children: "min" }),
        optional && !own ? jsx("span", { className: "t3x-rr-hint", children: "default" }) : null,
        draft?.error ? fieldError(jsx, draft.error, { as: "span", className: "t3x-rr-min-err" }) : null,
      ],
    });
  }

  // Settings are per GitHub repository (every T3 project of it, worktree projects included).
  const projectKeyOf = (p) => p.repo;
  const isWorktree = (p) => Boolean(p.worktree) || /\/worktrees\//.test(p.root ?? "");
  // T3's projects -> one entry per repository: the main checkout gives the name and the source.
  function reposOf(projects) {
    const byRepo = new Map();
    const ordered = [...projects].sort(
      (a, b) => isWorktree(a) - isWorktree(b) || String(a.root).length - String(b.root).length,
    );
    for (const p of ordered) {
      if (!p.repo) continue;
      const key = p.repo.toLowerCase();
      const entry = byRepo.get(key);
      if (!entry) byRepo.set(key, { ...p, count: 1, broken: p.error ? 1 : 0 });
      else {
        entry.count++;
        if (p.error) entry.broken++;
        // The main checkout without review time, a worktree with it: the repository has it.
        if (!entry.config && p.config) Object.assign(entry, { config: p.config, source: p.source });
        if (entry.error && !p.error) entry.error = null;
      }
    }
    return [...byRepo.values()];
  }
  const initialsOf = (name) =>
    String(name ?? "")
      .split(/[/\s_-]+/)
      .filter(Boolean)
      .slice(-2)
      .map((w) => w[0].toUpperCase())
      .join("")
      .slice(0, 2);
  const sourceText = (p) =>
    p.config
      ? `worky.json · ${p.config.reviewTimeHours}h${p.source && p.source !== "working tree" ? ` from ${p.source}` : ""}`
      : "no review time";

  // A project's effective settings: its own from Labs, else its group's defaults.
  function projectEffective(p, prefs) {
    const key = Object.keys(prefs.projects ?? {}).find((k) => k.toLowerCase() === String(p.repo).toLowerCase());
    const own = (key && prefs.projects[key]) || {};
    const groupMinutes = p.config ? prefs.intervalMinutes : prefs.otherIntervalMinutes;
    return {
      own,
      enabled: typeof own.enabled === "boolean" ? own.enabled : Boolean(p.config) || prefs.others,
      groupMinutes,
      intervalMinutes: own.intervalMinutes ?? groupMinutes,
      mine: typeof own.mine === "boolean" ? own.mine : prefs.mine,
    };
  }

  // ---- the provider of a new thread from a row
  // T3's provider instances, as the sidebar's Reviews client reads them (globalThis.
  // __t3xReviewProviders, review-reminders/client.js): [{ instanceId, name, available, models }].
  // Empty without it (the sidebar's patch or T3's provider list not found). New instances show up
  // on their own: the list is read on every render.
  function providerChoices() {
    try {
      const list = globalThis.__t3xReviewProviders?.();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  const { T3_DEFAULT } = choices;
  // The global choice (prefs.newThreadModel): { value, saved, missing, text } — text is what a new
  // thread gets with it ("T3 default" when there is none, or it is gone).
  function providerState(prefs, providers = providerChoices()) {
    const saved = prefs.newThreadModel ?? null;
    if (!saved) return { value: "", providers, saved, missing: false, text: T3_DEFAULT };
    const missing = !choices.usable(saved, providers);
    return {
      value: choices.valueOf(saved),
      providers,
      saved,
      missing,
      text: missing ? T3_DEFAULT : choices.nameOf(saved, providers),
    };
  }
  // A repository's choice (its own `model`): "" follows the global one, "t3" is T3's default.
  function repoProviderState(prefs, repo, providers = providerChoices()) {
    const global = providerState(prefs, providers);
    const own = reviewSettings.projectOf?.(repo, prefs)?.model ?? null;
    if (!own) return { value: "", providers, saved: null, missing: false, global, text: global.text };
    if (own === "t3") return { value: "t3", providers, saved: null, missing: false, global, text: T3_DEFAULT };
    const missing = !choices.usable(own, providers);
    return {
      value: choices.valueOf(own),
      providers,
      saved: own,
      missing,
      global,
      text: missing ? global.text : choices.nameOf(own, providers),
    };
  }
  function providerSelect({ state, first, label, title = label, onPick }) {
    const { value, missing } = state;
    return dropdown({
      value,
      options: choices.options({ state, first }),
      label,
      title,
      invalid: missing,
      placeholder: "Search providers and models…",
      className: "t3x-x-provider",
      "data-t3code-extras-review-provider": missing
        ? "unavailable"
        : value === ""
          ? "default"
          : value === "t3"
            ? "t3"
            : "chosen",
      onChange: (picked) => {
        if (picked === "" || picked === "t3") return onPick(picked);
        onPick(choices.fromValue(picked, state.saved, state.providers) ?? "");
      },
    });
  }
  // The reasoning of the choice next to it; nothing where there is none to choose.
  function ReasoningSelect({ state: { saved, providers }, label, onPick }) {
    const { jsx, jsxs } = bindings();
    const reasoning = choices.reasoning(saved, providers);
    if (!reasoning) return null;
    const { value, options, missing } = reasoning;
    return jsxs("span", {
      className: "t3x-x-reasoning",
      children: [
        jsx("span", { className: "t3x-x-label", children: "Reasoning" }, "label"),
        dropdown({
          value,
          options,
          label,
          search: false,
          minWidth: 180,
          invalid: missing,
          "data-t3code-extras-review-reasoning": missing ? "unavailable" : value === "" ? "default" : "chosen",
          onChange: (level) => onPick(choices.withLevel(saved, level, providers)),
        }),
      ],
    });
  }
  // What is said when a saved level is gone, or null.
  function reasoningNote({ saved, providers }) {
    const reasoning = choices.reasoning(saved, providers);
    return reasoning?.missing ? `Reasoning unavailable: ${reasoning.text} is used` : null;
  }
  function ProviderSelect({ prefs }) {
    return providerSelect({
      state: providerState(prefs),
      first: [["", T3_DEFAULT]],
      label: "New thread provider",
      onPick: (picked) => reviewSettings.set({ newThreadModel: typeof picked === "object" ? picked : null }),
    });
  }
  function RepoProviderSelect({ prefs, repo }) {
    const state = repoProviderState(prefs, repo);
    const { saved, missing, providers, text } = state.global;
    const defaultText = `Default (${text})`;
    const defaultKeep = saved && !missing ? `${choices.modelPart(saved, providers)})` : undefined;
    // The trigger has the same width in every row and cuts a long instance name (never the model):
    // the tooltip has all of it.
    const own = state.saved && choices.nameOf(state.saved, state.providers);
    const reasoning = choices.reasoning(saved, providers);
    const level = reasoning?.value && !reasoning.missing ? ` · ${reasoning.text}` : "";
    const shown = state.value === "" ? `Default (${text}${level})` : (own ?? T3_DEFAULT);
    return providerSelect({
      state,
      first: [
        ["", defaultText, defaultKeep],
        ["t3", T3_DEFAULT],
      ],
      label: `New thread provider for ${repo}`,
      title: shown,
      onPick: (picked) => reviewSettings.setProject(repo, { model: picked === "" ? undefined : picked }),
    });
  }

  // ---- a repository: one T3 row each, its switches and fields under its name
  function ProjectRow({ project: p, prefs }) {
    const { jsx, jsxs, Row, Switch, scopedSwitch } = bindings();
    const e = projectEffective(p, prefs);
    const key = projectKeyOf(p);
    const name = p.repo.split("/").at(-1);
    const toggle = (checked, label, onChange, disabled = false) =>
      jsx(Switch, {
        ...(scopedSwitch ? { settingKeys: [] } : {}),
        checked,
        disabled,
        onCheckedChange: onChange,
        "aria-label": label,
        title: label,
      });
    const field = (id, label, control, note) =>
      jsxs(
        "div",
        {
          className: `t3x-x-field t3x-x-col-${id}`,
          "data-t3code-extras-review-field": id,
          children: [
            jsx("span", { className: "t3x-x-label", children: label }),
            control,
            note ? jsx("span", { className: "t3x-rr-hint", children: note }) : null,
          ],
        },
        id,
      );
    const provider = repoProviderState(prefs, key);
    const sub = [
      p.repo,
      sourceText(p),
      p.count > 1 ? `${p.count} T3 projects` : null,
      e.enabled ? null : "hidden",
    ].filter(Boolean);
    return jsx(Row, {
      title: jsxs("span", {
        className: "t3x-rr t3x-x-repo",
        children: [jsx("span", { className: "t3x-rr-ic", children: initialsOf(name) }), name],
      }),
      description: sub.join(" · "),
      control: toggle(e.enabled, `Show ${p.repo} in Reviews and My PRs`, (on) =>
        reviewSettings.setProject(key, { enabled: on }),
      ),
      className: e.enabled ? undefined : "t3x-x-off",
      "data-t3code-extras-review-project": key,
      children: jsxs("div", {
        className: `t3x-rr t3x-x-fields t3x-x-cols${e.enabled ? "" : " t3x-x-fields-off"}`,
        children: [
          field(
            "interval",
            "Check every",
            jsx(MinutesField, {
              field: `project:${key}`,
              value: e.own.intervalMinutes ?? null,
              placeholder: String(e.groupMinutes),
              label: `Check ${p.repo} every … minutes (empty: the default, ${e.groupMinutes})`,
              optional: true,
              disabled: !e.enabled,
              save: (minutes) => reviewSettings.setProject(key, { intervalMinutes: minutes ?? undefined }),
            }),
          ),
          field(
            "mine",
            "My PRs",
            toggle(
              e.enabled && e.mine,
              `My PRs for ${p.repo}`,
              (on) => reviewSettings.setProject(key, { mine: on }),
              !e.enabled,
            ),
          ),
          field(
            "provider",
            "New thread provider",
            jsxs("span", {
              className: "t3x-x-choice",
              children: [
                jsx(RepoProviderSelect, { prefs, repo: key }, "provider"),
                jsx(
                  ReasoningSelect,
                  {
                    state: provider,
                    label: `Reasoning for ${p.repo}`,
                    onPick: (model) => reviewSettings.setProject(key, { model }),
                  },
                  "reasoning",
                ),
              ],
            }),
            provider.missing ? `Unavailable: ${provider.text} is used` : reasoningNote(provider),
          ),
        ],
      }),
    });
  }

  // ---- the Reviews tab: its switch, then one T3 section per group of options
  function reviewsReady() {
    return Boolean(config.reviews?.available && reviewSettings && reviewViews && reviewRules);
  }

  function ReviewSections() {
    const { React, jsx, jsxs, Section, Row, Switch, scopedSwitch } = bindings();
    const on = React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled("review-reminders"),
      () => flags.isEnabled("review-reminders"),
    );
    const prefs = React.useSyncExternalStore(reviewSettings.subscribe, reviewSettings.get, reviewSettings.get);
    const status = React.useSyncExternalStore(subscribeReviews, getReviewStatus, getReviewStatus);
    // Loaded on open and every 30 s while open, so a project added in T3 shows up.
    React.useEffect(() => {
      void loadReviewStatus();
      const again = globalThis.setInterval(() => void loadReviewStatus(), 30 * 1000);
      return () => globalThis.clearInterval(again);
    }, []);
    if (!on) return null;
    const set = (key) => (value) => reviewSettings.set({ [key]: value });
    const toggle = (key, title, description, disabled = false) =>
      jsx(
        Row,
        {
          title,
          description,
          control: jsx(Switch, {
            ...(scopedSwitch ? { settingKeys: [] } : {}),
            checked: !disabled && prefs[key] === true,
            disabled,
            onCheckedChange: (checked) => reviewSettings.set({ [key]: checked }),
            "aria-label": title,
          }),
          "data-t3code-extras-review-option": key,
        },
        key,
      );
    const choice = (key, title, description, options) =>
      jsx(
        Row,
        {
          title,
          description,
          control: jsx(Segmented, { value: prefs[key], options, onChange: set(key), label: title }),
          "data-t3code-extras-review-option": key,
        },
        key,
      );
    const section = (id, title, description, children) =>
      jsx(Section, { id: `${SECTION_ID}-reviews-${id}`, title, description, children }, id);
    const repos = reposOf(status.projects);
    const usable = repos.filter((p) => !p.error);
    const timed = usable.filter((p) => p.config);
    const others = usable.filter((p) => !p.config);
    const broken = status.projects.filter((p) => p.error);
    const projectsText = !status.loaded
      ? "Looking for projects…"
      : status.unreachable
        ? "Only in the T3 Code desktop app."
        : usable.length === 0
          ? "No T3 project with a GitHub repository yet."
          : [
              `${timed.length} with review time · ${others.length} without`,
              broken.length ? ` · ${broken.length} with a worky.json error` : "",
              status.gh ? "" : ". The GitHub CLI (gh) isn't installed",
              ".",
            ].join("");
    const h = { jsx, jsxs };
    const previews = jsx("div", {
      className: "t3x-rr t3x-rr-styles",
      role: "radiogroup",
      "aria-label": "Timer style",
      children: reviewViews.STYLES.map((style) =>
        jsxs(
          "button",
          {
            type: "button",
            role: "radio",
            "aria-checked": prefs.style === style.id,
            className: `t3x-rr-opt${prefs.style === style.id ? " t3x-rr-opt-on" : ""}`,
            onClick: () => reviewSettings.set({ style: style.id }),
            "data-t3code-extras-review-style": style.id,
            children: [
              jsxs("span", {
                className: "t3x-rr-opt-nm",
                children: [
                  jsx("span", { children: style.title }),
                  jsx("span", { children: prefs.style === style.id ? "●" : "○" }),
                ],
              }),
              ...reviewViews.SAMPLES.map((sample) =>
                jsx(
                  "span",
                  {
                    style: { display: "block" },
                    children: reviewViews.row(h, sample, style.id, { tabIndex: -1, role: "presentation" }),
                  },
                  sample.key,
                ),
              ),
            ],
          },
          style.id,
        ),
      ),
    });
    const hours = effectiveHours(prefs, status);
    const hoursSource =
      hours.source === "labs"
        ? "In use: set here."
        : hours.source === "vscode"
          ? "In use: Worky's VS Code settings (worky.reviews.workingHours)."
          : "In use: the default.";
    const global = providerState(prefs);
    return jsxs(Fragment(), {
      children: [
        jsx("style", { children: reviewViews.CSS }, "css"),
        section("sidebar", "Sidebar", "How Reviews and My PRs look at the top of the sidebar.", [
          jsx(
            Row,
            {
              title: "Timer style",
              description: "Changes right away, no restart.",
              children: previews,
              "data-t3code-extras-review-option": "style",
            },
            "style",
          ),
          choice("team", "Team requests", "PRs that ask your team, not you.", [
            { value: "rows", label: "Rows" },
            { value: "folded", label: "Folded" },
            { value: "hide", label: "Hide" },
          ]),
          toggle(
            "mine",
            "Show my PRs",
            "Your own open PRs that need you: changes requested, new comments, CI failing, merge conflicts, approved.",
          ),
          toggle(
            "mineWaiting",
            "Also show PRs waiting for review",
            "Your PRs with nothing for you to do yet, waiting on a reviewer.",
            !prefs.mine,
          ),
        ]),
        section("popups", "Pop-ups", null, [
          toggle("popups", "Pop-ups", "A toast, and a macOS notification while T3 Code is in the background."),
          toggle(
            "popupsReviews",
            "Pop-ups for reviews",
            "When a review is requested, when it turns amber and when it's overdue.",
            !prefs.popups,
          ),
          toggle(
            "popupsMine",
            "Pop-ups for my PRs",
            "When a review or a comment arrives.",
            !prefs.popups || !prefs.mine,
          ),
        ]),
        section("schedule", "Schedule", "When the countdowns run and how often GitHub is asked.", [
          jsx(
            Row,
            {
              title: "Working hours",
              description: `${reviewRules.schedule(hours, hours.source).text}. ${hoursSource} Used for the countdowns; changes apply right away.`,
              children: jsx(HoursEditor, { base: hours, vscodeFound: Boolean(status.hours?.found) }),
              "data-t3code-extras-hours-source": hours.source,
              "data-t3code-extras-review-option": "hours",
            },
            "hours",
          ),
          choice(
            "warnMinutes",
            "Warn earlier",
            "When the stripe turns amber.",
            reviewSettings.CHOICES.warnMinutes.map((m) => ({ value: m, label: `${minutesText(m)} left` })),
          ),
          jsx(
            Row,
            {
              title: "Check GitHub every",
              description:
                "Whole minutes, 1 to 120. Only while T3 Code is in front (then every 15 minutes at most), when it comes back to the front, and on ⟳. One gh call covers every project that is due. A repository below can have its own.",
              children: jsxs("div", {
                className: "t3x-rr t3x-rr-mins",
                children: [
                  jsxs("span", {
                    children: [
                      "Projects with review time (worky.json) ",
                      jsx(MinutesField, {
                        field: "intervalMinutes",
                        value: prefs.intervalMinutes,
                        label: "Projects with review time: check every",
                        save: (minutes) => reviewSettings.set({ intervalMinutes: minutes }),
                      }),
                    ],
                  }),
                  jsxs("span", {
                    children: [
                      "Other projects ",
                      jsx(MinutesField, {
                        field: "otherIntervalMinutes",
                        value: prefs.otherIntervalMinutes,
                        label: "Other projects: check every",
                        save: (minutes) => reviewSettings.set({ otherIntervalMinutes: minutes }),
                      }),
                    ],
                  }),
                ],
              }),
              "data-t3code-extras-review-option": "intervalMinutes",
            },
            "intervalMinutes",
          ),
        ]),
        section("projects", "Projects", `${projectsText} One row per GitHub repository.`, [
          toggle(
            "others",
            "Include projects without worky.json",
            "The default for repositories without review time, new ones included (each can be changed below). Their requests show how long ago they were asked, in grey, without a countdown.",
          ),
          jsx(
            Row,
            {
              title: "New thread provider",
              description: global.missing
                ? "The provider or model chosen here is gone or off, so a new thread gets T3's default. Pick another one."
                : (reasoningNote(global) ??
                  "The provider and model of a thread made from a Reviews or My PRs row, for every repository set to Default. T3 default: what T3 picks for any new thread."),
              control: jsxs("span", {
                className: "t3x-x-choice t3x-x-choice-end",
                children: [
                  jsx(ProviderSelect, { prefs }, "provider"),
                  jsx(
                    ReasoningSelect,
                    {
                      state: global,
                      label: "Reasoning for new threads",
                      onPick: (model) => reviewSettings.set({ newThreadModel: model }),
                    },
                    "reasoning",
                  ),
                ],
              }),
              "data-t3code-extras-review-option": "newThreadModel",
            },
            "newThreadModel",
          ),
          ...[...timed, ...others].map((project) => jsx(ProjectRow, { project, prefs }, project.repo)),
        ]),
      ],
    });
  }

  // ---------------------------------------------------------------- UI
  // T3's fragment (the page's own children are already in one).
  const Fragment = () => bindings().Fragment ?? "div";

  const unavailableText = "Not added to this T3 Code version. Its status command says why.";
  const notNeededText = "T3 Code does this by itself now, so there is nothing to switch on.";
  const itemOf = (id) => config.switches.find((item) => item.id === id) ?? null;

  // A feature's switch, as a T3 row. `more`: a link to its tab (on the Overview tab).
  function SwitchRow({ id, more }) {
    const { React, jsx, jsxs, Row, Switch, scopedSwitch } = bindings();
    const states = React.useSyncExternalStore(flags.subscribe, snapshot, snapshot);
    const index = config.switches.findIndex((item) => item.id === id);
    const item = config.switches[index];
    if (!item) return null;
    return jsx(Row, {
      title: item.title,
      description: more
        ? jsxs("span", {
            children: [
              item.description,
              " ",
              jsx("button", {
                type: "button",
                className: "t3x-x-more",
                onClick: () => setTab(more),
                "data-t3code-extras-tab-link": more,
                children: "Settings ›",
              }),
            ],
          })
        : item.description,
      status: item.available ? null : item.notNeeded ? notNeededText : unavailableText,
      control: item.notNeeded
        ? null
        : jsx(Switch, {
            // T3's scoped switch reflects server settings; ours live on this device, so none.
            ...(scopedSwitch ? { settingKeys: [] } : {}),
            checked: item.available && states[index] === "1",
            disabled: !item.available,
            onCheckedChange: (checked) => flags.setEnabled(item.id, checked),
            "aria-label": item.title,
          }),
      "data-t3code-extras-switch": item.id,
    });
  }

  // ---- the restart row: how (a choice), and for "Automatically" when, as fields under it
  const RESTART_TITLE = "Restart T3 Code";
  const RESTART_MODES = [
    { value: "auto", label: "Automatically" },
    { value: "ask", label: "Ask first" },
    { value: "never", label: "Never" },
  ];
  const RESTART_IDLE = [3, 5, 10, 30];
  const RESTART_WINDOWS = [
    { value: "any", label: "Any time" },
    { value: "outside-working-hours", label: "Outside working hours" },
    { value: "custom", label: "Between" },
  ];
  const RESTART_GIVE_UP = [
    { value: 1, label: "1 hour" },
    { value: 4, label: "4 hours" },
    { value: 24, label: "A day" },
  ];
  const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

  const timeOf = (ms, now = Date.now()) => {
    const date = new Date(ms);
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return new Date(now).toDateString() === date.toDateString()
      ? time
      : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
  };

  // What the background job is doing about this T3 Code, in words; null when nothing is due.
  function restartStateText(values, state, now = Date.now()) {
    if (!state?.needed) return null;
    if (state.gaveUp && values.restartMode === "auto") {
      const h = values.restartGiveUpHours;
      const tried = h === 24 ? "a day" : h === 1 ? "an hour" : `${h} hours`;
      return `Gave up after trying for ${tried}: restart T3 Code to load the new extras.`;
    }
    if (state.gaveUp || values.restartMode === "never")
      return "T3 Code still runs the previous extras: restart it to load the new ones.";
    const waiting = state.waiting;
    const why =
      waiting === "you are using T3 Code"
        ? "waiting until you're idle"
        : waiting === "threads are running"
          ? "waiting for threads to finish"
          : waiting === "a command is running in one of its terminals"
            ? "waiting for a terminal command to finish"
            : waiting === "you chose Later"
              ? `you chose Later${Number.isFinite(state.askAgainAt) ? `; asking again at ${timeOf(state.askAgainAt, now)}` : ""}`
              : waiting === "you are away"
                ? "it asks once you're back"
                : waiting
                  ? waiting.startsWith("it waits ")
                    ? `waiting ${waiting.slice("it waits ".length)}`
                    : `waiting: ${waiting}`
                  : values.restartMode === "ask"
                    ? "it asks within two minutes"
                    : "checked within two minutes";
    return Number.isFinite(state.pendingSince)
      ? `Restart pending since ${timeOf(state.pendingSince, now)} — ${why}.`
      : `Restart needed — ${why}.`;
  }

  const RESTART_DESCRIPTIONS = {
    auto: "Quits and reopens T3 Code after the extras are re-applied or updated, once no thread or terminal command is running and you've been away for the time below. While a restart waits, this is checked every two minutes.",
    ask: "After the extras are re-applied or updated, a dialog asks: Restart now, Later (asked again in an hour) or Don't ask again. Only while no thread or terminal command is running.",
    never: "T3 Code is never restarted for you; a notification says when a restart is needed to load the extras.",
  };

  // ---- the switch above it: install new versions without a click
  const AUTO_INSTALL_TITLE = "Install updates automatically";
  // The two settings together: this one installs, Restart T3 Code decides when it loads.
  const AUTO_INSTALL_THEN = {
    auto: "With Restart T3 Code on Automatically, T3 Code then restarts by itself once idle.",
    ask: "With Restart T3 Code on Ask first, a dialog then asks you.",
    never: "With Restart T3 Code on Never, you restart it when it suits you.",
  };

  // What it did last, or why it doesn't: { text, failed } or null.
  function autoInstallText(state, now = Date.now()) {
    if (!state) return null;
    const { attempt, installed } = state;
    const reason = String(attempt?.reason ?? "").replace(/\.$/, "");
    if (state.on && state.paused)
      return {
        text:
          state.paused === "reverted"
            ? "Paused: the extras were reverted. Run the install command to turn it back on."
            : "Paused: the background job isn't installed. Run the install command again.",
      };
    if (state.installing) return { text: `Installing v${state.installing}…` };
    if (attempt?.state === "failed") {
      const again = attempt.retryAt > now ? ` Next try at ${timeOf(attempt.retryAt, now)}.` : "";
      return {
        text: `Could not install v${attempt.version}: ${reason}.${again} You can also use the update button in the sidebar.`,
        failed: true,
      };
    }
    if (attempt?.state === "blocked")
      return {
        text: `v${attempt.version} was not installed automatically: ${reason}. To install it anyway, use the update button in the sidebar.`,
      };
    if (installed)
      return {
        text: `v${installed.version} was installed automatically (${timeOf(installed.at, now)})${
          installed.loaded ? "." : " and loads when T3 Code restarts."
        }`,
      };
    return null;
  }

  function AutoInstallRow() {
    const { React, jsx, Row, Switch, scopedSwitch } = bindings();
    const t = React.useSyncExternalStore(subscribeTool, getTool, getTool);
    const notice = React.useSyncExternalStore(flags.subscribe, updateUsable, updateUsable);
    // RestartRow, on the same tab, loads the settings and looks again while the tab is shown.
    const available = config.restart.available && config.update?.available === true;
    const loaded = available && t.loaded && !t.unreachable;
    const state = loaded ? autoInstallText(t.autoInstallState) : null;
    const status = !available
      ? unavailableText
      : t.unreachable
        ? "Only in the T3 Code desktop app."
        : !notice
          ? "Update notice is off, so no new version is found or installed."
          : state?.failed
            ? fieldError(jsx, state.text, { as: "span" })
            : (state?.text ?? null);
    return jsx(Row, {
      title: AUTO_INSTALL_TITLE,
      description: `New versions install in the background and load the next time T3 Code restarts. The download is still checked, but a bad release would reach you without asking. ${
        AUTO_INSTALL_THEN[t.values.restartMode] ?? AUTO_INSTALL_THEN.never
      }`,
      status,
      control: jsx(Switch, {
        ...(scopedSwitch ? { settingKeys: [] } : {}),
        checked: loaded && t.values.autoInstall === true,
        disabled: !loaded || !notice,
        onCheckedChange: (checked) => void saveAutoInstall(checked),
        "aria-label": AUTO_INSTALL_TITLE,
      }),
      "data-t3code-extras-switch": "auto-install",
    });
  }

  function RestartRow() {
    const { React, jsx, jsxs, Row } = bindings();
    const t = React.useSyncExternalStore(subscribeTool, getTool, getTool);
    React.useEffect(() => {
      if (!config.restart.available) return undefined;
      if (!getTool().loaded) loadTool();
      else syncRestartHours();
      if (reviewsReady() && !getReviewStatus().loaded) void loadReviewStatus();
      // What the background job is doing changes on its own: looked at again while shown.
      const again = globalThis.setInterval?.(() => void loadTool(), 30 * 1000);
      return () => globalThis.clearInterval?.(again);
    }, []);
    const usable = config.restart.available && t.loaded && !t.unreachable;
    const v = t.values;
    const mode = usable ? v.restartMode : "never";
    const status = !config.restart.available
      ? unavailableText
      : t.unreachable
        ? "Only in the T3 Code desktop app."
        : t.error
          ? fieldError(jsx, t.error, { as: "span" })
          : mode !== "never" && !t.launchAgent
            ? "The background job that restarts T3 Code isn't installed. Run the install command again."
            : usable
              ? restartStateText(v, t.restartState)
              : null;
    // The same dropdown as New thread provider (picker.js), without a search: the lists are short.
    const select = (key, label, options, value, onPick, attribute = key) =>
      dropdown({
        value: String(value),
        options: options.map((o) => ({ value: String(o.value), label: o.label })),
        search: false,
        minWidth: 180,
        label,
        title: label,
        disabled: !usable,
        className: "t3x-x-restart-sel",
        "data-t3code-extras-restart": attribute,
        "data-value": String(value),
        onChange: (picked) => {
          const option = options.find((o) => String(o.value) === String(picked));
          if (option && String(option.value) !== String(getTool().values[key])) onPick(option.value);
        },
      });
    const clock = (key, label) =>
      jsx(
        "input",
        {
          className: "t3x-x-sel t3x-x-time",
          type: "time",
          defaultValue: v[key],
          disabled: !usable,
          "aria-label": label,
          title: label,
          "data-t3code-extras-restart": key,
          onChange: (e) => {
            const value = String(e.target.value);
            if (CLOCK.test(value) && value !== getTool().values[key]) void saveRestart({ [key]: value });
          },
        },
        `${key}-${v[key]}`,
      );
    const field = (id, label, control, extra = null) =>
      jsxs(
        "div",
        {
          className: "t3x-x-field",
          "data-t3code-extras-restart-field": id,
          children: [jsx("span", { className: "t3x-x-label", children: label }), control, extra],
        },
        id,
      );
    const pickWindow = (value) =>
      void saveRestart(
        value === "outside-working-hours"
          ? { restartWindow: value, restartWorkingHours: restartHours() }
          : { restartWindow: value },
      );
    const fields =
      mode === "auto"
        ? jsxs("div", {
            className: "t3x-x-fields",
            children: [
              field(
                "idle",
                "After you've been away for",
                select(
                  "restartIdleMinutes",
                  "Restart after you've been away for",
                  RESTART_IDLE.map((m) => ({ value: m, label: `${m} min` })),
                  v.restartIdleMinutes,
                  (m) => void saveRestart({ restartIdleMinutes: m }),
                ),
              ),
              field(
                "window",
                "When",
                select("restartWindow", "Restart when", RESTART_WINDOWS, v.restartWindow, pickWindow),
                v.restartWindow === "custom"
                  ? jsxs(
                      "span",
                      {
                        className: "t3x-x-field",
                        children: [
                          clock("restartWindowFrom", "From"),
                          jsx("span", { className: "t3x-x-label", children: "to" }),
                          clock("restartWindowTo", "To"),
                        ],
                      },
                      "range",
                    )
                  : v.restartWindow === "outside-working-hours"
                    ? jsx("span", { className: "t3x-x-label", children: hoursHint() }, "hours")
                    : null,
              ),
              field(
                "give-up",
                "Keep trying for",
                select(
                  "restartGiveUpHours",
                  "Keep trying for",
                  RESTART_GIVE_UP,
                  v.restartGiveUpHours,
                  (h) => void saveRestart({ restartGiveUpHours: h }),
                ),
              ),
            ],
          })
        : null;
    return jsx(Row, {
      title: RESTART_TITLE,
      description: RESTART_DESCRIPTIONS[mode] ?? RESTART_DESCRIPTIONS.never,
      status: status || null,
      control: select(
        "restartMode",
        RESTART_TITLE,
        RESTART_MODES,
        mode,
        (m) => void saveRestart({ restartMode: m }),
        "mode",
      ),
      children: fields,
      "data-t3code-extras-switch": "auto-restart",
      "data-t3code-extras-restart-mode": mode,
    });
  }

  // The working hours in use, short: "Mon–Fri 09:00–17:00 · Europe/Vilnius (Reviews tab)".
  function hoursHint() {
    const hours = restartHours();
    if (!hours) return "Mon–Fri 09:00–17:00 on this Mac's clock";
    return `${reviewRules.schedule(hours, "labs").text} (set on the Reviews tab)`;
  }

  // The installed build, for the Updates tab: the same version and links as the header.
  function VersionRow() {
    const { jsx, Row } = bindings();
    const about = config.about;
    if (!about) return null;
    return jsx(Row, {
      title: "Installed",
      description: about.release
        ? `t3code-extras ${about.label} patched this T3 Code. Every T3 Code update gets the extras again on its own.`
        : `A development build (${about.label}) patched this T3 Code.`,
      control: safely(About, {}, "about"),
      "data-t3code-extras-version-row": "",
    });
  }

  // ---- the Quick actions tab: every action, also those of projects whose threads aren't open
  // One T3 section per scope: all projects, each project with actions of its own, then actions left
  // without a project. An action of several projects is in each of their sections.
  let ActionEditor = null;
  function ActionSections() {
    const { React, jsx, jsxs, Section, Row, useProjects } = bindings();
    React.useSyncExternalStore(actionStore.subscribe, actionStore.get, actionStore.get);
    const [editing, setEditing] = React.useState(null);
    const projects = typeof useProjects === "function" ? useProjects() : null;
    const entries = actionStore.projectEntries(projects);
    const groups = actionStore.grouped(entries);
    const button = (label, onClick, attributes) =>
      jsx("button", { type: "button", className: "t3x-x-btn", onClick, ...attributes, children: label }, label);
    const remove = (action, where) => {
      if (globalThis.confirm?.(`Remove the "${action.label}" quick action${where}?`) === false) return;
      actionStore.removeAction(action.id);
    };
    const actionRow = (action, groupKey) => {
      const own = actionStore.isGlobal(action) ? null : actionStore.projectsOf(action, entries);
      const others = (own ?? []).filter((p) => p.key !== groupKey);
      const hiddenIn = actionStore.exceptionsOf(action, entries);
      const where = own === null ? " from all projects" : own.length ? ` from ${actionEditor.listNames(own)}` : "";
      return jsx(
        Row,
        {
          title: action.label,
          description: jsxs("span", {
            className: "t3x-x-prompt",
            title: action.prompt,
            children: [others.length ? `Also in ${actionEditor.listNames(others)} · ` : null, action.prompt],
          }),
          control: jsxs("span", {
            className: "t3x-x-repo",
            children: [
              button("Edit", () => setEditing({ ...action, isNew: false }), { "aria-label": `Edit "${action.label}"` }),
              button("Remove", () => remove(action, where), { "aria-label": `Remove "${action.label}"` }),
            ],
          }),
          "data-t3code-extras-action": action.id,
          children: hiddenIn.length
            ? jsxs("div", {
                className: "t3x-x-hidden",
                "data-t3code-extras-hidden-in": action.id,
                children: [
                  jsx("span", { className: "t3x-x-label", children: "Hidden in" }, "label"),
                  ...hiddenIn.map((project) => hiddenChip(action, project)),
                ],
              })
            : null,
        },
        action.id,
      );
    };
    const showAgain = (event, action, { key, name }) => {
      const chips = event.currentTarget.closest("[data-t3code-extras-hidden-in]");
      const at = [...chips.querySelectorAll("button")].indexOf(event.currentTarget);
      const row = chips.closest("[data-t3code-extras-action]");
      // A project T3 doesn't know any more has no entry.
      actionStore.setHidden(action.id, entries.find((e) => e.key === key) ?? { key, name, keys: [key] }, false);
      // The chip with the focus is gone: on to the next one, or to Edit after the last.
      setTimeout(() => {
        const left = chips.isConnected ? [...chips.querySelectorAll("button")] : [];
        (left[at] ?? left.at(-1) ?? row?.querySelector("button"))?.focus();
      }, 0);
    };
    const hiddenChip = (action, project) =>
      jsxs(
        "span",
        {
          className: "t3x-x-chip",
          children: [
            jsx("span", {
              title: project.name,
              children: project.known || entries.length === 0 ? project.name : `${project.name} (not in T3 Code)`,
            }),
            jsx("button", {
              type: "button",
              title: `Show in ${project.name} again`,
              "aria-label": `Show "${action.label}" in ${project.name} again`,
              onClick: (event) => showAgain(event, action, project),
              children: jsxs("svg", {
                width: 12,
                height: 12,
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: 2,
                strokeLinecap: "round",
                strokeLinejoin: "round",
                "aria-hidden": true,
                children: [
                  jsx("path", { d: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" }, "eye"),
                  jsx("circle", { cx: 12, cy: 12, r: 3 }, "pupil"),
                ],
              }),
            }),
          ],
        },
        project.key,
      );
    const group = (key, title, description, actions, more) =>
      jsx(
        Section,
        {
          id: `${SECTION_ID}-actions-${key.replace(/[^\w-]+/g, "-")}`,
          title,
          description,
          children: [...actions.map((action) => actionRow(action, key)), ...(more ?? [])],
        },
        `actions:${key}`,
      );
    const add = () => setEditing({ id: `custom-${Date.now().toString(36)}`, label: "", prompt: "", isNew: true });
    const controls = jsxs(
      "div",
      {
        className: "t3x-x-actions",
        children: [
          button("+ Add action", add, { "data-t3code-extras-add-action": "" }),
          button("Restore default actions", () => actionStore.askToRestore(), {
            disabled: !actionStore.globalsChanged(),
            "data-t3code-extras-restore-actions": "",
          }),
          jsx("p", {
            className: "t3x-x-actions-note",
            children: 'Restoring only affects "All projects". Actions of single projects stay.',
          }),
        ],
      },
      "controls",
    );
    const none = jsx(Row, { title: "No actions for all projects", "data-t3code-extras-no-actions": "" }, "none");
    if (editing && !ActionEditor)
      ActionEditor = actionEditor.make({
        getBindings: bindings,
        store: actionStore,
        Picker: { Component: pickerComponent() ?? dropdown, CSS: picker?.CSS },
      });
    return jsxs(Fragment(), {
      children: [
        group(
          "all",
          "All projects",
          groups.global.some((action) => action.except)
            ? "Shown in every thread, except in the projects an action is hidden in."
            : "Shown in every thread.",
          groups.global,
          groups.global.length ? null : [none],
        ),
        ...groups.projects.map((p) =>
          group(
            p.key,
            p.name,
            // Without T3's projects (or before they are loaded) nothing is known about it.
            p.known || entries.length === 0
              ? "Shown in this project's threads."
              : "This project is not in T3 Code now. Its actions are kept: edit one to move it to another project.",
            p.actions,
          ),
        ),
        groups.nowhere.length
          ? group("none", "No project", "Not shown anywhere. Edit one to choose its projects.", groups.nowhere)
          : null,
        controls,
        editing ? jsx(ActionEditor, { editing, projects, onChange: setEditing }, "editor") : null,
      ],
    });
  }

  // ---- the tabs
  // [id, label, the switches it holds]. The choice is kept on this device.
  const TABS = [
    { id: "overview", label: "Overview" },
    { id: "reviews", label: "Reviews", switches: ["review-reminders"] },
    { id: "quick-actions", label: "Quick actions", switches: ["quick-actions"] },
    { id: "usage", label: "Usage", switches: ["usage-accounts", "usage-ranges", "usage-projects"] },
    { id: "updates", label: "Updates", switches: ["update-notice"] },
  ];
  const TAB_KEY = "t3code-extras:labs:tab";
  const tabOfSwitch = (id) => TABS.find((tab) => tab.switches?.includes(id))?.id ?? null;
  let tab = null;
  const tabListeners = new Set();
  const subscribeTab = (listener) => {
    tabListeners.add(listener);
    return () => tabListeners.delete(listener);
  };
  function getTab() {
    if (tab === null) {
      let saved = null;
      try {
        saved = globalThis.localStorage?.getItem(TAB_KEY) ?? null;
      } catch {
        saved = null;
      }
      tab = TABS.some((t) => t.id === saved) ? saved : "overview";
    }
    return tab;
  }
  function setTab(next) {
    if (!TABS.some((t) => t.id === next)) return;
    tab = next;
    try {
      globalThis.localStorage?.setItem(TAB_KEY, next);
    } catch {
      // not kept: still shown until the page closes
    }
    for (const listener of [...tabListeners]) listener();
  }

  function TabBar() {
    const { React, jsx } = bindings();
    const current = React.useSyncExternalStore(subscribeTab, getTab, getTab);
    return jsx("div", {
      className: "t3x-x-tabs",
      role: "tablist",
      "aria-label": TITLE,
      children: TABS.map((t) =>
        jsx(
          "button",
          {
            type: "button",
            role: "tab",
            id: `${SECTION_ID}-tab-${t.id}`,
            "aria-selected": t.id === current,
            "aria-controls": `${SECTION_ID}-panel`,
            className: t.id === current ? "t3x-x-tab t3x-x-tab-on" : "t3x-x-tab",
            onClick: () => setTab(t.id),
            "data-t3code-extras-tab": t.id,
            children: t.label,
          },
          t.id,
        ),
      ),
    });
  }

  // One tab's T3 sections.
  function tabSections(id) {
    const { jsx, Section } = bindings();
    const switchRow = (switchId, more) => jsx(SwitchRow, { id: switchId, more }, switchId);
    const section = (key, title, description, children) =>
      jsx(Section, { id: `${SECTION_ID}-${key}`, title, description, children }, key);
    if (id === "reviews") {
      const parts = [
        section(
          "reviews",
          "Review reminders",
          "Changes apply right away, in every window, and are saved on this device.",
          [switchRow("review-reminders")],
        ),
      ];
      if (itemOf("review-reminders")?.available && reviewsReady())
        parts.push(safely(ReviewSections, {}, "review-options"));
      return parts;
    }
    if (id === "quick-actions") {
      const parts = [section("quick-actions", "Quick actions", null, [switchRow("quick-actions")])];
      if (itemOf("quick-actions")?.available && actionStore && actionEditor)
        parts.push(safely(ActionSections, {}, "actions"));
      return parts;
    }
    if (id === "usage")
      return [
        section("usage", "Usage page", "Extras on T3 Code's Usage page.", [
          switchRow("usage-accounts"),
          switchRow("usage-ranges"),
          switchRow("usage-projects"),
        ]),
      ];
    if (id === "updates")
      return [
        section("updates", "Updates", null, [
          jsx(VersionRow, {}, "version"),
          switchRow("update-notice"),
          jsx(CheckRow, {}, "check"),
          safely(T3UpdateRow, {}, "t3-update"),
          jsx(AutoInstallRow, {}, "auto-install"),
          jsx(RestartRow, {}, "auto-restart"),
        ]),
      ];
    return [
      section(
        "features",
        "Features",
        "One switch per feature. Changes apply right away, in every window, and are saved on this device.",
        config.switches.map((item) => switchRow(item.id, tabOfSwitch(item.id))),
      ),
    ];
  }

  // Our own few styles: the tab bar and a repository's fields.
  const CSS = `
.t3x-x-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:8px 12px}
.t3x-x-tab{border:0;background:none;color:var(--muted-foreground);font:inherit;font-size:13px;font-weight:500;padding:4px 10px;border-radius:6px;cursor:pointer}
.t3x-x-tab:hover{color:var(--foreground);background:var(--accent)}
.t3x-x-tab-on,.t3x-x-tab-on:hover{color:var(--foreground);background:var(--secondary);box-shadow:inset 0 0 0 1px var(--border)}
.t3x-x-more{border:0;background:none;padding:0;font:inherit;color:var(--foreground);text-decoration:underline;text-underline-offset:2px;cursor:pointer;white-space:nowrap}
.t3x-x-repo{display:inline-flex;align-items:center;gap:8px}
.t3x-x-fields{display:flex;flex-wrap:wrap;align-items:center;gap:10px 28px;padding:6px 0 2px;font-size:12.5px}
.t3x-x-field{display:inline-flex;align-items:center;gap:8px;min-width:0}
.t3x-x-label{color:var(--muted-foreground)}
.t3x-x-provider .t3x-pk-trigger,select.t3x-x-provider{max-width:18rem}
.t3x-x-choice{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;min-width:0}
.t3x-x-choice-end{flex-direction:column;align-items:flex-end}
.t3x-x-reasoning{display:inline-flex;align-items:center;gap:8px;min-width:0;font-size:12.5px}
.t3x-x-reasoning .t3x-pk-trigger{min-width:7rem;max-width:12rem}
.t3x-x-sel{background:var(--secondary);color:inherit;border:1px solid var(--border);border-radius:6px;padding:3px 8px;font:inherit;font-size:12px}
.t3x-x-sel:disabled{opacity:.5}
.t3x-x-time{font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:var(--foreground)}
.t3x-x-fields-off .t3x-x-field:not(:last-child){opacity:.5}
.t3x-x-off .t3x-x-repo{opacity:.6}
.t3x-x-cols{align-items:flex-start}
.t3x-x-cols .t3x-x-field{flex:0 0 auto;max-width:100%;min-height:28px}
.t3x-x-cols .t3x-x-col-interval{width:13rem;flex-wrap:wrap}
.t3x-x-cols .t3x-x-col-interval .t3x-rr-min{flex-wrap:wrap}
.t3x-x-cols .t3x-x-col-mine{width:5.5rem}
.t3x-x-cols .t3x-x-col-provider{flex:1 1 26rem;flex-wrap:wrap;align-items:flex-start;min-width:0}
.t3x-x-cols .t3x-x-col-provider>.t3x-x-label{line-height:28px}
.t3x-x-cols .t3x-x-choice{flex:1 1 17rem}
.t3x-x-cols .t3x-x-col-provider .t3x-x-provider{display:flex;flex:1 1 17rem;min-width:0;max-width:22rem}
.t3x-x-cols .t3x-x-provider .t3x-pk-trigger{width:100%;min-width:0;max-width:none}
.t3x-x-fields-off .t3x-x-col-provider>.t3x-x-label{opacity:.5}
.t3x-x-btn{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;background:var(--secondary);color:var(--foreground);border:1px solid var(--border);border-radius:6px;padding:3px 10px;font:inherit;font-size:12px;cursor:pointer}
.t3x-x-btn:hover:not(:disabled){background:color-mix(in srgb,var(--foreground) 8%,var(--secondary))}
.t3x-x-btn:focus-visible{outline:2px solid var(--ring,var(--primary));outline-offset:1px}
.t3x-x-btn:disabled{opacity:.6;cursor:default}
.t3x-x-ico{flex:none}
.t3x-x-actions{display:flex;flex-wrap:wrap;gap:8px;padding:0 4px}
.t3x-x-actions-note{flex:1 0 100%;margin:0;font-size:12px;color:var(--muted-foreground)}
.t3x-x-hidden{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 0 10px;font-size:12px}
.t3x-x-chip{display:inline-flex;align-items:center;gap:2px;min-width:0;max-width:100%;padding-left:8px;border-radius:6px;background:var(--secondary);box-shadow:inset 0 0 0 1px var(--border)}
.t3x-x-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t3x-x-chip button{display:inline-flex;flex:none;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:none;color:var(--muted-foreground);cursor:pointer}
.t3x-x-chip button:hover{color:var(--foreground)}
.t3x-x-chip button:focus-visible{outline:2px solid var(--ring,var(--primary));outline-offset:-1px}
.t3x-x-prompt{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
.t3x-x-spin{animation:t3x-x-spin 1s linear infinite}
@keyframes t3x-x-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.t3x-x-spin{animation:none}}
.t3x-x-warn{display:inline-block;border-left:2px solid var(--warning);padding-left:6px}
@media (min-width:640px){.t3x-x-tabs{padding:8px 16px}}
`;

  // The header: title, version and links, the tab bar.
  function Extras() {
    const { jsx, jsxs, Section } = bindings();
    return jsx(Section, {
      id: SECTION_ID,
      ...header(),
      description: "Added by t3code-extras. Changes apply right away, in every window, and are saved on this device.",
      children: jsxs("div", {
        children: [jsx("style", { children: CSS + (picker?.CSS ?? "") }, "css"), jsx(TabBar, {}, "tabs")],
      }),
    });
  }

  // The header, then the chosen tab's sections.
  function Page() {
    const { React, jsx, jsxs } = bindings();
    const current = React.useSyncExternalStore(subscribeTab, getTab, getTab);
    return jsxs(Fragment(), {
      children: [jsx(Extras, {}, "header"), ...tabSections(current)],
    });
  }

  // ---------------------------------------------------------------- a page of their own
  // config.page ({ path }), when Settings has a "T3 Code Extras" entry (sidebar.mjs): its route is
  // drawn by the Labs route's component, wrapped by Route. The router's location is read from the
  // window (T3's desktop app keeps it in the hash, a browser in the path); the route remounts its
  // component on the way in and out, so this is read once per visit.
  function onExtrasPage(location = globalThis.location) {
    if (!config.page?.path || !location) return false;
    try {
      const hash = String(location.hash ?? "").split("#")[1] ?? "";
      const path = hash.startsWith("/") ? hash.split("?")[0] : String(location.pathname ?? "");
      return path === config.page.path || path.startsWith(`${config.page.path}/`);
    } catch {
      return false;
    }
  }

  // The Labs route's component: the extras in T3's settings page container on their route, T3's
  // Labs page (`Labs`, unchanged) everywhere else, and wherever anything is missing.
  function Route(Labs, props) {
    const { jsx, PageWrapper } = bindings();
    if (!PageWrapper || !onExtrasPage()) return jsx(Labs, props ?? {});
    return jsx(PageWrapper, { children: safely(Page, {}, "t3code-extras") });
  }

  // Our page's address for a plain link, kept where the router keeps it (see onExtrasPage), with the
  // query T3's settings pages share. In the hash, following it is a navigation T3's router sees.
  function pageAddress(location = globalThis.location) {
    const hash = String(location?.hash ?? "").replace(/^#/, "");
    const [, query] = hash.split("?");
    return hash.startsWith("/")
      ? `#${config.page.path}${query ? `?${query}` : ""}`
      : `${config.page.path}${location?.search ?? ""}`;
  }

  // On the Labs page, when the extras have their own: one row leading there, by T3's navigate hook or link
  // where its Labs chunk has one, else by a plain link.
  function LabsLink() {
    const { jsx, Section, Row, useNavigate, Link } = bindings();
    const hook = typeof useNavigate === "function";
    const navigate = hook ? useNavigate() : null;
    const look = {
      className: "text-sm font-medium text-primary underline-offset-2 hover:underline",
      children: "Open \u203a",
    };
    const open = (event) => {
      event?.preventDefault?.();
      void Promise.resolve(navigate({ to: config.page.path })).catch(() => {});
    };
    return jsx(Section, {
      id: `${SECTION_ID}-link`,
      title: TITLE,
      children: jsx(Row, {
        title: "T3 Code Extras settings",
        description: "Usage, Quick actions, Reviews and Updates have their own page in Settings.",
        "data-t3code-extras-page-link": "",
        control: hook
          ? jsx("button", { type: "button", onClick: open, ...look })
          : Link
            ? jsx(Link, { to: config.page.path, ...look })
            : jsx("a", { href: pageAddress(), ...look }),
      }),
    });
  }

  return {
    Section: (props) => (config.page?.path ? safely(LabsLink, props, "link") : safely(Page, props)),
    Route,
    internals: {
      Page,
      onExtrasPage,
      pageAddress,
      LabsLink,
      Extras,
      TabBar,
      TABS,
      getTab,
      setTab,
      tabSections,
      SwitchRow,
      About,
      allowedLink,
      updateText,
      checkText,
      checkUpdateNow,
      CheckRow,
      T3UpdateRow,
      loadUpdate,
      getUpdate,
      openUpdateDialog,
      AutoInstallRow,
      autoInstallText,
      saveAutoInstall,
      RestartRow,
      VersionRow,
      ReviewSections,
      ActionSections,
      HoursEditor,
      ProjectRow,
      RepoProviderSelect,
      ProviderSelect,
      providerOptions: choices.options,
      dropdown,
      providerState,
      repoProviderState,
      reposOf,
      MinutesField,
      editMinutes,
      getMinuteDrafts,
      projectEffective,
      snapshot,
      loadTool,
      saveAutoRestart,
      saveRestart,
      restartStateText,
      syncRestartHours,
      getTool,
      loadReviewStatus,
      effectiveHours,
      editHours,
      editHoursMany,
      switchDay,
      editRange,
      addRange,
      removeRange,
      copyMonday,
      rangesOf,
      zoneOptions,
      timeOptions,
      utcOffset,
      resetHours,
      getDraft,
    },
  };
}
