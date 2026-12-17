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
// the timer style previews exactly as the sidebar does. The projects found and where the working
// hours come from are asked from the review service in T3's main process.
export function createSettingsClient(getPage, flags, config, reviewSettings, reviewViews) {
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

  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  // Worky's working hours as one line: "Mon–Fri 09:00–17:00 · Europe/London".
  function hoursText(hours) {
    const zone =
      (hours?.found && typeof hours.timeZone === "string" && hours.timeZone) ||
      Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!hours?.found) return `Mon–Fri 09:00–17:00 · ${zone}`;
    const days = WEEKDAYS.map((day) => String(hours.workingHours?.[day] ?? "").trim());
    const parts = [];
    for (let i = 0; i < 7;) {
      let j = i;
      while (j + 1 < 7 && days[j + 1] === days[i]) j++;
      if (days[i])
        parts.push(`${SHORT_DAYS[i]}${j > i ? `–${SHORT_DAYS[j]}` : ""} ${days[i].replace(/\s*-\s*/g, "–")}`);
      i = j + 1;
    }
    return `${parts.join(", ") || "no working hours"} · ${zone}`;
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

  function ReviewOptions() {
    const { React, jsx, jsxs, Row, Switch, scopedSwitch } = bindings();
    const on = React.useSyncExternalStore(
      flags.subscribe,
      () => flags.isEnabled("review-reminders"),
      () => flags.isEnabled("review-reminders"),
    );
    const prefs = React.useSyncExternalStore(reviewSettings.subscribe, reviewSettings.get, reviewSettings.get);
    const status = React.useSyncExternalStore(subscribeReviews, getReviewStatus, getReviewStatus);
    React.useEffect(() => {
      if (!getReviewStatus().loaded) void loadReviewStatus();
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
    const found = status.projects.filter((p) => !p.error).map((p) => p.repo ?? p.root.split("/").at(-1));
    const broken = status.projects.filter((p) => p.error);
    const projectsText = !status.loaded
      ? "Looking for projects…"
      : status.unreachable
        ? "Only in the T3 Code desktop app."
        : `${found.length ? `${found.length} project${found.length === 1 ? "" : "s"} found: ${found.join(", ")}` : "No project has a worky.json with reviewTimeHours yet."}${broken.length ? ` · ${broken.length} with a worky.json error` : ""}${status.gh ? "" : " · the GitHub CLI (gh) isn't installed"}`;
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
    const hoursSource = status.hours?.found
      ? "From Worky's VS Code settings (worky.reviews.workingHours)."
      : "The default. Set worky.reviews.workingHours and worky.reviews.timeZone in VS Code to change it.";
    return jsxs("div", {
      "data-t3code-extras-review-options": "",
      children: [
        jsx("style", { children: reviewViews.CSS }, "css"),
        jsx(
          Row,
          { title: "Projects", description: projectsText, "data-t3code-extras-review-option": "projects" },
          "projects",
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
            description: `${hoursText(status.hours)}. ${hoursSource}`,
            "data-t3code-extras-review-option": "hours",
          },
          "hours",
        ),
        choice(
          "intervalMinutes",
          "Check GitHub every",
          "Also when T3 Code's window comes back to the front, and on ⟳.",
          reviewSettings.CHOICES.intervalMinutes.map((m) => ({ value: m, label: `${m} min` })),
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
    if (reviewIndex >= 0 && config.reviews?.available && reviewSettings && reviewViews)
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
      snapshot,
      loadTool,
      saveAutoRestart,
      getTool,
      loadReviewStatus,
      hoursText,
    },
  };
}
