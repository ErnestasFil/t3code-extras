// The "T3 Code Extras" section of Settings > Labs, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: T3's section, row and switch come in
// through `getPage()` (found by locate.mjs), the switches through `flags` and the list of features
// through `config` ({ switches: [{ id, title, description, available }], restart: { route,
// available }, reviews, about, update, header }).
//
// The section's header names the t3code-extras build that patched T3 Code ("v0.4.0", or "dev build
// <hash>" from a checkout), links to GitHub and that release's notes, and says when a newer release
// is out; clicking that opens the sidebar's update dialog.
//
// One row per feature, in T3's own settings style. Every feature listens to its switch (the flags
// announce a change to every patched chunk and to other windows), so a change applies right away;
// nothing needs a reload. A feature that could not be added to this T3 Code build (`available`
// false, decided when the patch was made) gets a switch that is off and disabled, with the reason.
// This section has no switch of its own, so it can't be hidden from itself.
//
// The last row, "Restart T3 Code automatically", is not a feature flag: the launch agent, which runs
// outside T3 Code and can't read localStorage, needs it. It lives in ~/.t3code-extras/config.json,
// read and written by T3's main process (the update service) through T3's app protocol (`route`).
// Where the main process doesn't answer (T3 Code in a browser), the row is disabled.
//
// Under the "Review reminders" switch come its options (config.reviews: { available, route }):
// `reviewSettings` (review-reminders/settings-store.js) keeps them, `reviewViews` (views.js) draws
// the timer style previews exactly as the sidebar does, `reviewRules` (rules.js) checks the working
// hours typed in. The projects found and where the working
// hours come from are asked from the review service in T3's main process.
export function createSettingsClient(getPage, flags, config, reviewSettings, reviewViews, reviewRules) {
  const SECTION_ID = "t3code-extras";
  const TITLE = "T3 Code Extras";

  let page = null;
  const bindings = () => (page ??= getPage());

  // All switches as one string ("1" on, "0" off per feature): a value useSyncExternalStore can
  // compare, so the section re-renders only when a switch changes.
  const snapshot = () => config.switches.map((item) => (flags.isEnabled(item.id) ? "1" : "0")).join("");

  // ---------------------------------------------------------------- the restart setting
  // { loaded, autoRestart, launchAgent, unreachable, error }: from the main process, replaced on
  // every change. launchAgent: whether the background job that restarts T3 Code is installed.
  let tool = { loaded: false, autoRestart: false, launchAgent: true, unreachable: false, error: null };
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
        autoRestart: answer?.autoRestart === true,
        launchAgent: answer?.launchAgent !== false,
        unreachable: !answer,
        error: null,
      });
    } catch {
      setTool({ loaded: true, autoRestart: false, launchAgent: true, unreachable: true, error: null });
    }
  }

  async function saveAutoRestart(on) {
    const before = tool;
    setTool({ ...before, autoRestart: on, error: null }); // the switch follows the click at once
    try {
      const answer = await request("POST", { autoRestart: on });
      if (!answer) throw new Error("no answer from T3 Code");
      setTool({
        ...before,
        autoRestart: answer.autoRestart === true,
        launchAgent: answer.launchAgent !== false,
        error: null,
      });
    } catch (error) {
      setTool({ ...before, error: `Could not save: ${error?.message ?? error}` });
    }
  }

  // ---------------------------------------------------------------- the header: version and links
  // config.about (about.mjs, baked in when the patch was made): which t3code-extras build patched
  // this T3 Code, and its GitHub pages. config.update ({ available, openEvent }): whether the update
  // notice was patched in; the newer release it knows of comes from the update service (`route`).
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

  // { status, latest } from the update service, or null. Asked once per visit of the page, only
  // while the update notice is on (while it's off, no update check is made).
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
      if (answer?.t3codeExtrasUpdate === 1) setUpdate({ status: answer.status, latest: answer.latest });
    } catch {
      // offline, or not the desktop app: no update shown
    }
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
      // An error hides this section; the rest of the Labs page keeps working.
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

  function validateHours({ timeZone, workingHours }) {
    const errors = {};
    if (!isTimeZone(timeZone)) errors.timeZone = `"${timeZone}" is not a time zone`;
    WEEKDAYS.forEach((day, i) => {
      try {
        reviewRules.parseRanges(workingHours[day]);
      } catch (error) {
        errors[day] = `${DAY_NAMES[i]}: ${error.message}`;
      }
    });
    if (!Object.keys(errors).length && WEEKDAYS.every((day) => workingHours[day].trim() === ""))
      errors.all = "Every day is a day off: add working hours to at least one day.";
    return errors;
  }

  function editHours(base, field, value) {
    const current = hoursDraft ?? { timeZone: base.timeZone, workingHours: { ...base.workingHours } };
    const next =
      field === "timeZone"
        ? { ...current, timeZone: value }
        : { ...current, workingHours: { ...current.workingHours, [field]: value } };
    const errors = validateHours(next);
    setDraft({ ...next, errors });
    if (Object.keys(errors).length === 0)
      reviewSettings.set({
        hours: {
          timeZone: next.timeZone,
          workingHours: Object.fromEntries(WEEKDAYS.map((day) => [day, next.workingHours[day].trim()])),
        },
      });
  }

  function resetHours() {
    setDraft(null);
    reviewSettings.set({ hours: null });
  }

  function zoneChoices(current) {
    let zones = [];
    try {
      zones = Intl.supportedValuesOf?.("timeZone") ?? [];
    } catch {
      zones = [];
    }
    return [...new Set([systemZone(), "UTC", current, ...zones].filter(Boolean))].sort((a, b) =>
      a === systemZone() ? -1 : b === systemZone() ? 1 : a.localeCompare(b),
    );
  }

  function HoursEditor({ base, vscodeFound }) {
    const { React, jsx, jsxs } = bindings();
    const draft = React.useSyncExternalStore(subscribeDraft, getDraft, getDraft);
    const values = draft ?? { timeZone: base.timeZone, workingHours: base.workingHours, errors: {} };
    const errors = values.errors ?? {};
    const messages = [errors.timeZone, ...WEEKDAYS.map((day) => errors[day]), errors.all].filter(Boolean);
    const field = (key, label, input) =>
      jsxs(
        "label",
        {
          className: `t3x-rr-hours-field${errors[key] ? " t3x-rr-hours-bad" : ""}`,
          children: [jsx("span", { children: label }), input],
        },
        key,
      );
    return jsxs("div", {
      className: "t3x-rr t3x-rr-hours",
      "data-t3code-extras-hours-editor": "",
      children: [
        field(
          "timeZone",
          "Time zone",
          jsx("select", {
            className: "t3x-rr-sel",
            value: values.timeZone,
            "aria-invalid": Boolean(errors.timeZone),
            onChange: (e) => editHours(base, "timeZone", e.target.value),
            children: zoneChoices(values.timeZone).map((zone) =>
              jsx("option", { value: zone, children: zone === systemZone() ? `${zone} (this Mac)` : zone }, zone),
            ),
          }),
        ),
        ...WEEKDAYS.map((day, i) =>
          field(
            day,
            DAY_NAMES[i],
            jsx("input", {
              className: "t3x-rr-sel",
              type: "text",
              spellCheck: false,
              placeholder: "day off",
              value: values.workingHours[day],
              "aria-invalid": Boolean(errors[day]),
              "aria-label": `${DAY_NAMES[i]} working hours`,
              onChange: (e) => editHours(base, day, e.target.value),
            }),
          ),
        ),
        jsxs("div", {
          className: "t3x-rr-hours-foot",
          children: [
            messages.length
              ? jsx("div", {
                  className: "t3x-rr-err",
                  role: "alert",
                  children: `${messages.join(" · ")}. Not saved yet.`,
                })
              : jsx("div", {
                  className: "t3x-rr-sub",
                  children: 'Like Worky: "09:00-12:00, 13:00-17:00"; empty is a day off.',
                }),
            jsx("span", { className: "t3x-rr-sp" }),
            jsx("button", {
              type: "button",
              className: "t3x-rr-btn",
              disabled: base.source !== "labs" && !draft,
              onClick: resetHours,
              children: vscodeFound ? "Reset to Worky's settings" : "Reset to default",
            }),
          ],
        }),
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
      className: `t3x-rr-min${draft?.error ? " t3x-rr-hours-bad" : ""}`,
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
        draft?.error ? jsx("span", { className: "t3x-rr-err", role: "alert", children: draft.error }) : null,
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

  // The column titles over the rows.
  function ProjectHeader() {
    const { jsx, jsxs } = bindings();
    return jsxs("div", {
      className: "t3x-rr-prow t3x-rr-phead",
      role: "row",
      children: [
        jsx("span", { className: "t3x-rr-pname", children: "Project" }),
        jsx("span", { className: "t3x-rr-pcol t3x-rr-pcol-min", children: "Check every" }),
        jsx("span", { className: "t3x-rr-pcol", children: "My PRs" }),
        jsx("span", { className: "t3x-rr-pcol", children: "Show" }),
      ],
    });
  }

  function ProjectRow({ project: p, prefs }) {
    const { jsx, jsxs, Switch, scopedSwitch } = bindings();
    const e = projectEffective(p, prefs);
    const key = projectKeyOf(p);
    const name = p.repo.split("/").at(-1);
    const sw = (checked, label, onChange, disabled = false) =>
      jsx("span", {
        className: "t3x-rr-pcol",
        title: label,
        children: jsx(Switch, {
          ...(scopedSwitch ? { settingKeys: [] } : {}),
          checked,
          disabled,
          onCheckedChange: onChange,
          "aria-label": label,
          title: label,
        }),
      });
    const sub = [
      p.repo,
      sourceText(p),
      p.count > 1 ? `${p.count} T3 projects` : null,
      e.enabled ? null : "hidden",
    ].filter(Boolean);
    return jsxs("div", {
      className: `t3x-rr-prow${e.enabled ? "" : " t3x-rr-prow-off"}`,
      "data-t3code-extras-review-project": key,
      children: [
        jsx("span", { className: "t3x-rr-ic", children: initialsOf(name) }),
        jsxs("div", {
          className: "t3x-rr-pname",
          children: [jsx("b", { children: name }), jsx("span", { className: "t3x-rr-sub", children: sub.join(" · ") })],
        }),
        jsx("span", {
          className: "t3x-rr-pcol t3x-rr-pcol-min",
          children: jsx(MinutesField, {
            field: `project:${key}`,
            value: e.own.intervalMinutes ?? null,
            placeholder: String(e.groupMinutes),
            label: `Check ${p.repo} every … minutes (empty: the default, ${e.groupMinutes})`,
            optional: true,
            disabled: !e.enabled,
            save: (minutes) => reviewSettings.setProject(key, { intervalMinutes: minutes ?? undefined }),
          }),
        }),
        sw(
          e.enabled && e.mine,
          `My PRs for ${p.repo}`,
          (on) => reviewSettings.setProject(key, { mine: on }),
          !e.enabled,
        ),
        sw(e.enabled, `Show ${p.repo} in Reviews and My PRs`, (on) => reviewSettings.setProject(key, { enabled: on })),
      ],
    });
  }

  // ---- the provider of a new thread from a row
  // T3's provider instances, as the sidebar's Reviews client reads them (globalThis.
  // __t3xReviewProviders, review-reminders/client.js): [{ instanceId, name, available, models }].
  // Empty without it (the sidebar's patch or T3's provider list not found).
  function providerChoices() {
    try {
      const list = globalThis.__t3xReviewProviders?.();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  const SEP = "\u0000";
  // { value, providers, saved, missing }: the select's value and whether the saved choice is gone.
  function providerState(prefs, providers = providerChoices()) {
    const saved = prefs.newThreadModel ?? null;
    if (!saved) return { value: "", providers, saved, missing: false };
    const p = providers.find((x) => x.instanceId === saved.instanceId);
    const missing = !p || !p.available || !p.models.some((m) => m.slug === saved.model);
    return { value: `${saved.instanceId}${SEP}${saved.model}`, providers, saved, missing };
  }
  function ProviderSelect({ prefs }) {
    const { jsx } = bindings();
    const { value, providers, saved, missing } = providerState(prefs);
    const label = "New thread provider";
    const options = [jsx("option", { value: "", children: "T3 default" }, "default")];
    if (saved && missing)
      options.push(jsx("option", { value, children: `${saved.instanceId} · ${saved.model} (unavailable)` }, "missing"));
    for (const p of providers)
      options.push(
        jsx(
          "optgroup",
          {
            label: p.available ? p.name : `${p.name} (unavailable)`,
            children: p.models.map((m) =>
              jsx(
                "option",
                {
                  value: `${p.instanceId}${SEP}${m.slug}`,
                  disabled: !p.available,
                  children: `${p.name} · ${m.name}`,
                },
                m.slug,
              ),
            ),
          },
          p.instanceId,
        ),
      );
    return jsx("select", {
      className: "t3x-rr-sel",
      value,
      "aria-label": label,
      title: label,
      "aria-invalid": missing,
      "data-t3code-extras-review-provider": missing ? "unavailable" : value === "" ? "default" : "chosen",
      onChange: (e) => {
        const [instanceId, model] = String(e.target.value).split(SEP);
        reviewSettings.set({ newThreadModel: instanceId && model ? { instanceId, model } : null });
      },
      children: options,
    });
  }

  function ReviewOptions() {
    const { React, jsx, jsxs, Row, Switch, scopedSwitch } = bindings();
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
    return jsxs("div", {
      "data-t3code-extras-review-options": "",
      children: [
        jsx("style", { children: reviewViews.CSS }, "css"),
        toggle(
          "others",
          "Include projects without worky.json",
          "The default for repositories without review time, new ones included (each can be changed below). Their requests show how long ago they were asked, in grey, without a countdown.",
        ),
        jsx(
          Row,
          {
            title: "Projects",
            description: `${projectsText} One row per GitHub repository.`,
            children: usable.length
              ? jsx("div", {
                  className: "t3x-rr t3x-rr-plist",
                  role: "table",
                  children: [
                    jsx(ProjectHeader, {}, "head"),
                    ...[...timed, ...others].map((project) => jsx(ProjectRow, { project, prefs }, project.repo)),
                  ],
                })
              : null,
            "data-t3code-extras-review-option": "projects",
          },
          "projects",
        ),
        jsx(
          Row,
          {
            title: "New thread provider",
            description: providerState(prefs).missing
              ? "The provider or model chosen here is gone or off, so a new thread gets T3's default. Pick another one."
              : "The provider and model of a thread made from a Reviews or My PRs row. T3 default: what T3 picks for any new thread.",
            control: jsx(ProviderSelect, { prefs }),
            "data-t3code-extras-review-option": "newThreadModel",
          },
          "newThreadModel",
        ),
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
        toggle("popups", "Pop-ups", "A toast, and a macOS notification while T3 Code is in the background."),
        toggle(
          "popupsReviews",
          "Pop-ups for reviews",
          "When a review is requested, when it turns amber and when it's overdue.",
          !prefs.popups,
        ),
        toggle("popupsMine", "Pop-ups for my PRs", "When a review or a comment arrives.", !prefs.popups || !prefs.mine),
        choice(
          "warnMinutes",
          "Warn earlier",
          "When the stripe turns amber.",
          reviewSettings.CHOICES.warnMinutes.map((m) => ({ value: m, label: `${minutesText(m)} left` })),
        ),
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
        jsx(
          Row,
          {
            title: "Check GitHub every",
            description:
              "Whole minutes, 1 to 120. Only while T3 Code is in front (then every 15 minutes at most), when it comes back to the front, and on ⟳. One gh call covers every project that is due.",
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
      ],
    });
  }

  // ---------------------------------------------------------------- UI
  const RESTART_TITLE = "Restart T3 Code automatically";
  function RestartRow() {
    const { React, jsx, Row, Switch, scopedSwitch } = bindings();
    const t = React.useSyncExternalStore(subscribeTool, getTool, getTool);
    React.useEffect(() => {
      if (config.restart.available && !getTool().loaded) loadTool();
    }, []);
    const usable = config.restart.available && t.loaded && !t.unreachable;
    const status = !config.restart.available
      ? "Not added to this T3 Code version. Its status command says why."
      : t.unreachable
        ? "Only in the T3 Code desktop app."
        : (t.error ??
          (t.autoRestart && !t.launchAgent
            ? "The background job that restarts T3 Code isn't installed. Run the install command again."
            : null));
    return jsx(Row, {
      title: RESTART_TITLE,
      description:
        "Quits and reopens T3 Code after the extras are re-applied, once no thread or terminal command is running and you're idle. Checked every two minutes; gives up after an hour.",
      status: status || null,
      control: jsx(Switch, {
        ...(scopedSwitch ? { settingKeys: [] } : {}),
        checked: usable && t.autoRestart,
        disabled: !usable,
        onCheckedChange: (checked) => void saveAutoRestart(checked),
        "aria-label": RESTART_TITLE,
      }),
      "data-t3code-extras-switch": "auto-restart",
    });
  }

  function Extras() {
    const { React, jsx, Section, Row, Switch, scopedSwitch } = bindings();
    const states = React.useSyncExternalStore(flags.subscribe, snapshot, snapshot);
    const rows = config.switches.map((item, index) =>
      jsx(
        Row,
        {
          title: item.title,
          description: item.description,
          status: item.available ? null : "Not added to this T3 Code version. Its status command says why.",
          control: jsx(Switch, {
            // T3's scoped switch reflects server settings; ours live on this device, so none.
            ...(scopedSwitch ? { settingKeys: [] } : {}),
            checked: item.available && states[index] === "1",
            disabled: !item.available,
            onCheckedChange: (checked) => flags.setEnabled(item.id, checked),
            "aria-label": item.title,
          }),
          "data-t3code-extras-switch": item.id,
        },
        item.id,
      ),
    );
    // The review reminders' options, right under their switch.
    const reviewIndex = config.switches.findIndex((item) => item.id === "review-reminders" && item.available);
    if (reviewIndex >= 0 && config.reviews?.available && reviewSettings && reviewViews && reviewRules)
      rows.splice(reviewIndex + 1, 0, safely(ReviewOptions, {}, "review-options"));
    rows.push(jsx(RestartRow, {}, "auto-restart"));
    return jsx(Section, {
      id: SECTION_ID,
      ...header(),
      description: "Added by t3code-extras. Changes apply right away, in every window, and are saved on this device.",
      children: rows,
    });
  }

  return {
    Section: (props) => safely(Extras, props),
    internals: {
      Extras,
      About,
      allowedLink,
      updateText,
      loadUpdate,
      getUpdate,
      openUpdateDialog,
      RestartRow,
      ReviewOptions,
      HoursEditor,
      ProjectRow,
      ProjectHeader,
      reposOf,
      MinutesField,
      editMinutes,
      getMinuteDrafts,
      projectEffective,
      snapshot,
      loadTool,
      saveAutoRestart,
      getTool,
      loadReviewStatus,
      effectiveHours,
      editHours,
      resetHours,
      getDraft,
    },
  };
}
