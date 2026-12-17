// The "T3 Code Extras" section of Settings > Labs, running inside T3 Code. Injected with
// Function.prototype.toString, so it must stay self-contained: T3's section, row and switch come in
// through `getPage()` (found by locate.mjs), the switches through `flags` and the list of features
// through `config` ({ switches: [{ id, title, description, available }], restart: { route,
// available } }).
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

  function MinutesField({ field, value, placeholder, label, save, optional }) {
    const { React, jsx, jsxs } = bindings();
    const drafts = React.useSyncExternalStore(subscribeMinutes, getMinuteDrafts, getMinuteDrafts);
    const draft = drafts[field];
    return jsxs("label", {
      className: `t3x-rr-min${draft?.error ? " t3x-rr-hours-bad" : ""}`,
      children: [
        jsx("input", {
          className: "t3x-rr-sel",
          type: "text",
          inputMode: "numeric",
          size: 4,
          placeholder: placeholder ?? "",
          value: draft ? draft.text : value === null || value === undefined ? "" : String(value),
          "aria-label": label,
          "aria-invalid": Boolean(draft?.error),
          onChange: (e) => editMinutes(field, e.target.value, save, { optional }),
        }),
        jsx("span", { children: "min" }),
        draft?.error ? jsx("span", { className: "t3x-rr-err", role: "alert", children: draft.error }) : null,
      ],
    });
  }

  const projectKeyOf = (p) => `${p.repo}|${p.root}`;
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
    const own = prefs.projects?.[projectKeyOf(p)] ?? {};
    const groupMinutes = p.config ? prefs.intervalMinutes : prefs.otherIntervalMinutes;
    return {
      own,
      enabled: typeof own.enabled === "boolean" ? own.enabled : Boolean(p.config) || prefs.others,
      groupMinutes,
      intervalMinutes: own.intervalMinutes ?? groupMinutes,
      mine: typeof own.mine === "boolean" ? own.mine : prefs.mine,
    };
  }

  function ProjectRow({ project: p, prefs }) {
    const { jsx, jsxs, Switch, scopedSwitch } = bindings();
    const e = projectEffective(p, prefs);
    const key = projectKeyOf(p);
    const name = p.title || p.root.split("/").at(-1);
    const sw = (checked, label, onChange, disabled = false) =>
      jsx(Switch, {
        ...(scopedSwitch ? { settingKeys: [] } : {}),
        checked,
        disabled,
        onCheckedChange: onChange,
        "aria-label": label,
      });
    return jsxs("div", {
      className: "t3x-rr-prow",
      "data-t3code-extras-review-project": key,
      children: [
        jsx("span", { className: "t3x-rr-ic", children: initialsOf(p.repo.split("/").at(-1)) }),
        jsxs("div", {
          className: "t3x-rr-pname",
          children: [
            jsx("b", { children: name }),
            jsx("span", { className: "t3x-rr-sub", children: `${p.repo} · ${sourceText(p)}` }),
          ],
        }),
        jsxs("div", {
          className: "t3x-rr-pctl",
          children: [
            jsx(MinutesField, {
              field: `project:${key}`,
              value: e.own.intervalMinutes ?? null,
              placeholder: `Default (${e.groupMinutes})`,
              label: `Check ${name} every`,
              optional: true,
              save: (minutes) => reviewSettings.setProject(key, { intervalMinutes: minutes ?? undefined }),
            }),
            jsxs("label", {
              className: "t3x-rr-min",
              children: [
                jsx("span", { children: "My PRs" }),
                sw(e.mine, `My PRs for ${name}`, (on) => reviewSettings.setProject(key, { mine: on }), !e.enabled),
              ],
            }),
            sw(e.enabled, `Include ${name}`, (on) => reviewSettings.setProject(key, { enabled: on })),
          ],
        }),
      ],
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
    const usable = status.projects.filter((p) => !p.error && p.repo);
    const timed = usable.filter((p) => p.config);
    const others = usable.filter((p) => !p.config);
    const broken = status.projects.filter((p) => p.error);
    const names = (list) => list.map((p) => p.repo).join(", ") || "none";
    const projectsText = !status.loaded
      ? "Looking for projects…"
      : status.unreachable
        ? "Only in the T3 Code desktop app."
        : usable.length === 0
          ? "No T3 project with a GitHub repository yet."
          : `With review time: ${names(timed)}. Other: ${names(others)}.${broken.length ? ` ${broken.length} with a worky.json error.` : ""}${status.gh ? "" : " The GitHub CLI (gh) isn't installed."}`;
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
        jsx(
          Row,
          {
            title: "Projects",
            description: `${projectsText} Each can be switched off, checked on its own interval and have My PRs or not.`,
            children: usable.length
              ? jsx("div", {
                  className: "t3x-rr t3x-rr-plist",
                  children: [...timed, ...others].map((project) =>
                    jsx(ProjectRow, { project, prefs }, `${project.repo}|${project.root}`),
                  ),
                })
              : null,
            "data-t3code-extras-review-option": "projects",
          },
          "projects",
        ),
        toggle(
          "others",
          "Include projects without worky.json",
          "Their review requests show without a countdown: how long ago they were asked, in grey.",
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
        toggle("mine", "Show my PRs", "Your own open PRs: changes requested, new comments, approved, CI."),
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
      title: "T3 Code Extras",
      description: "Added by t3code-extras. Changes apply right away, in every window, and are saved on this device.",
      children: rows,
    });
  }

  return {
    Section: (props) => safely(Extras, props),
    internals: {
      Extras,
      RestartRow,
      ReviewOptions,
      HoursEditor,
      ProjectRow,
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
