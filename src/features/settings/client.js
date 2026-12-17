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
export function createSettingsClient(getPage, flags, config) {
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
      // An error hides this section; the rest of the Labs page keeps working.
      componentDidCatch(error) {
        console.warn("[t3code-extras settings]", error);
      }
      render() {
        return this.state.failed ? null : jsx(this.props.component, this.props.props);
      }
    };
    return jsx(Boundary, { component: Component, props });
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
    internals: { Extras, RestartRow, snapshot, loadTool, saveAutoRestart, getTool },
  };
}
