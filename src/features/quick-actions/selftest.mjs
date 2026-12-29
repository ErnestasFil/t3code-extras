// Self-test of a patched chat chunk with the Quick actions block. `apply` writes nothing unless it
// passes. It runs the emitted client with stand-ins for React, the composer's draft store and the
// page, and checks the actions, saving, the block and sending (including when T3 refuses a message).
// Sending runs on a virtual clock: `apply --auto` runs as a background process, where macOS may
// delay timers by far more than the few milliseconds these checks are about.
import assert from "node:assert/strict";
import { applyEdits, getProperty, parseModule, walk } from "../../ast.mjs";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT, SECTION_ID, SECTION_LABEL } from "./locate.mjs";

const jsx = (type, props, key) => ({ type, props, key });
export const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: () => {},
  useRef: (current = null) => ({ current }),
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};

// The composer's draft store: drafts by thread (a draft id, or "environment/thread"). Listeners
// hear every change, like React components subscribed to the real store.
export function fakeDraftStore(initial = {}) {
  const drafts = {};
  for (const [key, value] of Object.entries(initial))
    drafts[key] = typeof value === "string" ? { prompt: value } : value;
  const listeners = new Set();
  const key = (target) => (typeof target === "string" ? target : `${target.environmentId}/${target.threadId}`);
  const api = {
    getComposerDraft: (target) => drafts[key(target)] ?? null,
    setPrompt: (target, prompt) => {
      drafts[key(target)] = { ...(drafts[key(target)] ?? {}), prompt };
      for (const listener of [...listeners]) listener(key(target));
    },
  };
  return { drafts, key, listen: (fn) => listeners.add(fn), getState: () => api };
}

// Virtual time: timers run in order of their due time (then of scheduling), each one once the code
// before it has settled, however long that takes in real time.
//   setTimer(fn, ms)  schedules like setTimeout
//   run(promise)      fires timers until `promise` settles, and returns it
export function virtualClock() {
  let now = 0;
  let scheduled = 0;
  const timers = [];
  const setTimer = (fn, ms = 0) => {
    timers.push({ at: now + Math.max(0, ms), order: scheduled++, fn });
  };
  async function run(promise) {
    let settled = false;
    promise.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (;;) {
      // setImmediate runs after every pending promise reaction: the code has done all it can.
      await new Promise((resolve) => setImmediate(resolve));
      if (settled) return promise;
      if (timers.length === 0) throw new Error("self-test: sending waits for something that never happens");
      timers.sort((a, b) => a.at - b.at || a.order - b.order);
      const next = timers.shift();
      now = next.at;
      next.fn();
    }
  }
  return { setTimer, run };
}

// A composer form that behaves like T3's: its text box shows the store's prompt only after a render
// (`renderDelay`), and the send handler submits a copy of the prompt that is updated `refLag` after
// that render (T3 keeps it in a ref updated by an effect). `submitted` records what was sent.
// accept: T3 takes the message and clears the composer; visible: the composer is on screen;
// setTimer: the clock its delays run on.
export function fakeComposer(
  store,
  target,
  { accept = true, visible = true, renderDelay = 20, refLag = 10, setTimer = setTimeout } = {},
) {
  const key = store.key(target);
  let shown = store.drafts[key]?.prompt ?? "";
  let submittedCopy = shown;
  store.listen((changed) => {
    if (changed !== key) return;
    const value = store.drafts[key]?.prompt ?? "";
    setTimer(() => {
      shown = value;
      setTimer(() => (submittedCopy = value), refLag);
    }, renderDelay);
  });
  const listeners = [];
  const editor = {
    get innerText() {
      return shown;
    },
  };
  const form = {
    submitted: [],
    querySelector: (selector) => (selector.includes("composer-editor") ? editor : null),
    requestSubmit() {
      const event = {
        target: form,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const listener of listeners) listener(event);
      form.reloadPrevented = event.defaultPrevented;
      form.submitted.push(submittedCopy);
      if (accept) store.getState().setPrompt(target, "");
    },
  };
  return {
    form,
    doc: { querySelectorAll: (selector) => (selector === "form[data-chat-composer-form]" && visible ? [form] : []) },
    win: {
      addEventListener: (_type, fn) => listeners.push(fn),
      removeEventListener: (_type, fn) => listeners.splice(listeners.indexOf(fn), 1),
    },
  };
}

// Runs `fn` with a fresh in-memory localStorage, restoring the real one (if any) afterwards.
async function withStorage(fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
  });
  try {
    return await fn(data);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
}

// `projects`: what T3's list of projects gives, when this build's was found.
export function loadClient(patchedSource, plan, store, projects = []) {
  const b = plan.bindings;
  const stubs = new Map([
    [b.jsx, { jsx, jsxs: jsx }],
    [b.React, fakeReact],
    [b.Section, function Section() {}],
    [b.store, store],
    [b.ReactDOM, null],
    [b.useProjects, () => projects],
  ]);
  return evaluatePrelude(patchedSource, CLIENT, stubs);
}

// With its own section: the panel's sections object has a SECTION_ID entry (next to automations)
// that shows the block, so T3 Code's sortable list gives it a grip like the others.
function checkOwnSection(patchedSource) {
  const entries = [];
  walk.simple(parseModule(patchedSource), {
    ObjectExpression(node) {
      const entry = getProperty(node, SECTION_ID);
      if (entry && getProperty(node, "automations")) entries.push(entry);
    },
  });
  assert.equal(
    entries.length,
    1,
    `self-test: the panel's sections have ${entries.length} Quick actions entries (need 1)`,
  );
  const shown = patchedSource.slice(entries[0].value.start, entries[0].value.end);
  assert.ok(shown.includes(`${CLIENT}.Block`), "self-test: the Quick actions section would not show the block");
  return "section: Quick actions has its own entry in the panel's sortable sections: ok";
}

// Two T3 projects of one repository (one is a worktree's), another repository, and one without a
// remote. Without this build's list of projects, only the all-projects actions show.
export const fakeProjects = () => {
  const repository = (name) => ({ canonicalKey: `github.com/acme/${name}`, displayName: `acme/${name}` });
  return [
    { id: "web", environmentId: "env", title: "web", repositoryIdentity: repository("web") },
    { id: "web-fix", environmentId: "env", title: "fix-412", repositoryIdentity: repository("web") },
    { id: "mobile", environmentId: "env", title: "mobile", repositoryIdentity: repository("mobile") },
    { id: "notes", environmentId: "env", title: "notes", repositoryIdentity: null },
  ];
};

// The ids of the actions a thread shows, and its groups.
export function shownIn(client, props) {
  const children = client.internals.QuickActions({ environmentId: "env", threadId: "t1", ...props }).props.children
    .props.children;
  const values = (attribute) => children.map((c) => c?.props?.[attribute]).filter(Boolean);
  return { actions: values("data-t3code-extras-action"), groups: values("data-t3code-extras-action-group") };
}

// Actions of single projects show in the threads of those projects only.
function checkProjects(patchedSource, plan, store) {
  const client = loadClient(patchedSource, plan, store, fakeProjects());
  const actions = client.internals.store;
  const defaults = actions.DEFAULT_ACTIONS.map((a) => a.id);
  const saveFor = (id, key) => actions.saveAction({ id, label: id, prompt: id, projects: [{ key, name: key }] });
  saveFor("migrate", "repo:github.com/acme/web");
  saveFor("tidy", "project:env:notes");
  const only = "self-test: an action of one project would show in another project, or not in its own";
  const entryOf = (id) => actions.entryOf(actions.projectEntries(fakeProjects()), "env", id);
  if (!plan.bindings.useProjects) {
    actions.setHidden("review", entryOf("web"), true);
    assert.deepEqual(shownIn(client, { projectId: "web" }), { actions: defaults, groups: [] }, only);
    return "projects: not known here, only the all-projects actions show: ok";
  }
  for (const [projectId, own] of [
    ["web", ["migrate"]],
    ["web-fix", ["migrate"]],
    ["notes", ["tidy"]],
    ["mobile", []],
    ["gone", []],
    [undefined, []],
  ]) {
    const groups = own.length ? ["all", "project"] : [];
    assert.deepEqual(shownIn(client, { projectId }), { actions: [...defaults, ...own], groups }, only);
  }
  actions.setHidden("review", entryOf("web-fix"), true);
  const hiddenOnly = "self-test: an action hidden in one project would show there, or be gone from another one";
  const without = defaults.filter((id) => id !== "review");
  assert.deepEqual(shownIn(client, { projectId: "web" }).actions, [...without, "migrate"], hiddenOnly);
  assert.deepEqual(shownIn(client, { projectId: "mobile" }).actions, defaults, hiddenOnly);
  actions.removeAction("open-pr");
  actions.restoreDefaults();
  assert.deepEqual(shownIn(client, { projectId: "web" }).actions, [...defaults, "migrate"], hiddenOnly);
  assert.deepEqual(
    actions.actions().map((a) => a.id),
    [...defaults, "migrate", "tidy"],
    "self-test: restoring the defaults would remove the actions of single projects",
  );
  return "projects: a thread shows its own project's actions and the all-projects ones not hidden there: ok";
}

export async function selfTest(patchedSource, plan) {
  const report = [];
  report.push(`emitted code: ${checkInsertedProps(patchedSource, CLIENT)} inserted block wired correctly`);
  if (plan.ownSection) report.push(checkOwnSection(patchedSource));
  await withStorage(async (storage) => {
    let store = fakeDraftStore();
    let client = loadClient(patchedSource, plan, store);
    const { DEFAULT_ACTIONS, STORAGE_KEY } = client.internals.store;
    assert.deepEqual(client.internals.store.actions(), DEFAULT_ACTIONS, "defaults until the list is changed");

    // add, edit, remove, restore; saved for the next start (a new client = app restart)
    client.internals.store.saveAction({ id: "custom-1", label: "  Deploy  ", prompt: "deploy it" });
    client.internals.store.saveAction({ id: "review", label: "Review", prompt: "my own review prompt" });
    client.internals.store.removeAction("open-pr");
    client = loadClient(patchedSource, plan, store);
    const labels = client.internals.store.actions().map((a) => a.label);
    assert.deepEqual(labels, ["Implement", "Review", "Address PR comments", "Deploy"], "changes kept after a restart");
    assert.equal(client.internals.store.actions().find((a) => a.id === "review").prompt, "my own review prompt");
    client.internals.store.moveAction("custom-1", "review", []);
    assert.deepEqual(
      client.internals.store.actions().map((a) => a.id),
      ["implement", "custom-1", "review", "address-comments"],
      "self-test: moving a quick action would lose one, or put it in the wrong place",
    );
    client.internals.store.restoreDefaults();
    assert.equal(storage.has(STORAGE_KEY), false, "restoring the defaults removes the saved list");
    storage.set(STORAGE_KEY, JSON.stringify({ actions: [{ id: 1 }, null, { id: "ok", label: "Ok", prompt: "p" }] }));
    client = loadClient(patchedSource, plan, store);
    assert.deepEqual(client.internals.store.actions(), [{ id: "ok", label: "Ok", prompt: "p" }]);
    assert.ok(
      client.internals.store.actions().every(client.internals.store.isGlobal),
      "self-test: actions saved before they could belong to a project would not show in every project",
    );
    storage.clear();
    report.push("actions and saving: ok");

    // the block: a section with every action and an add button
    client = loadClient(patchedSource, plan, store);
    const block = client.internals.QuickActions({ environmentId: "env", threadId: "t1" });
    assert.equal(block.props.title, "Quick actions");
    const children = block.props.children.props.children;
    assert.equal(children.filter((c) => c?.props?.["data-t3code-extras-action"]).length, DEFAULT_ACTIONS.length);
    assert.ok(children.some((c) => c?.props?.children === "+ Add action"));
    report.push("block: ok");
    report.push(checkProjects(patchedSource, plan, store));
    storage.clear();

    // sending
    const target = { environmentId: "env", threadId: "t1" };
    const sendWith = async (initial, options = {}) => {
      const clock = virtualClock();
      const draftStore = fakeDraftStore(initial);
      const composer = fakeComposer(draftStore, target, { ...options, setTimer: clock.setTimer });
      const sender = loadClient(patchedSource, plan, draftStore);
      const result = await clock.run(
        sender.internals.send(target, "hello world", {
          doc: composer.doc,
          win: composer.win,
          showTimeout: 400,
          sendTimeout: 300,
          setTimer: clock.setTimer,
        }),
      );
      return { result, composer, draftStore };
    };
    // T3's copy of the text lags the screen by more than two looks (50 ms each): submitting as soon as the
    // composer shows the prompt would send the old, empty text.
    // Each message is shown as the reason the feature was skipped, so it says what would go wrong.
    let run = await sendWith({}, { refLag: 120 });
    assert.deepEqual(run.result, { sent: true }, "self-test: a quick action was not sent");
    assert.deepEqual(
      run.composer.form.submitted,
      ["hello world"],
      "self-test: a quick action would send the composer's old text instead of its prompt (it submits before T3 has taken the prompt in)",
    );
    assert.equal(
      run.composer.form.reloadPrevented,
      true,
      "self-test: sending a quick action would reload the page (the form's own submission is not blocked)",
    );

    run = await sendWith({ "env/t1": "my private notes" });
    const draftSentAlong = "self-test: a quick action would send the user's unsent draft along with its prompt";
    assert.equal(run.result.sent, false, draftSentAlong);
    assert.deepEqual(run.composer.form.submitted, [], draftSentAlong);
    assert.equal(
      run.draftStore.drafts["env/t1"].prompt,
      "my private notes",
      "self-test: a quick action would change the user's unsent draft",
    );

    run = await sendWith({ "env/t1": { prompt: "", images: [{ id: "screenshot" }] } });
    const imagesSentAlong =
      "self-test: a quick action would send images pasted into the composer along with its prompt";
    assert.equal(run.result.sent, false, imagesSentAlong);
    assert.deepEqual(run.composer.form.submitted, [], imagesSentAlong);

    run = await sendWith({}, { accept: false });
    assert.deepEqual(
      run.result,
      { sent: false, unconfirmed: true },
      "self-test: a quick action T3 did not accept would be reported as sent",
    );
    assert.equal(
      run.composer.form.submitted.length,
      1,
      "self-test: a quick action T3 did not accept would be submitted again",
    );
    assert.equal(
      run.draftStore.drafts["env/t1"].prompt,
      "hello world",
      "self-test: a quick action T3 did not accept would be taken out of the composer (it may still be sent)",
    );

    run = await sendWith({}, { visible: false });
    const offScreen = "self-test: a quick action would be submitted with no composer on screen";
    assert.equal(run.result.sent, false, offScreen);
    assert.deepEqual(run.composer.form.submitted, [], offScreen);
    assert.equal(
      run.draftStore.drafts["env/t1"].prompt,
      "",
      "self-test: a quick action that could not be sent would leave its prompt in the composer",
    );

    const clock = virtualClock();
    const draftStore = fakeDraftStore();
    const composer = fakeComposer(draftStore, "draft-1", { setTimer: clock.setTimer });
    const result = await clock.run(
      loadClient(patchedSource, plan, draftStore).internals.send("draft-1", "x y z", {
        doc: composer.doc,
        win: composer.win,
        sendTimeout: 300,
        setTimer: clock.setTimer,
      }),
    );
    assert.equal(result.sent, true, "self-test: a quick action would not be sent in a new (draft) thread");
    report.push("sending: ok");
  });
  return report;
}

// Runs T3 Code's patched list of thread panel sections (a module: its imports are replaced by a
// stand-in) and returns its { sections, normalize, move } (see planSectionList).
export function loadSectionList(patchedSource, plan) {
  return loadItemsChunk(patchedSource, { sections: plan.sections, normalize: plan.normalize, move: plan.move });
}

// Runs the chunk of T3's thread panel items (a module: its imports are replaced by a stand-in) and
// returns the module-level names in `names` ({ key: name }). `global`: what the code sees as
// globalThis (the switches' localStorage), so a self-test never touches the real one.
export function loadItemsChunk(patchedSource, names, global = {}) {
  const ast = parseModule(patchedSource);
  const imported = [];
  const edits = [];
  for (const node of ast.body) {
    if (node.type === "ImportDeclaration") {
      imported.push(...node.specifiers.map((s) => s.local.name));
      edits.push({ start: node.start, end: node.end, text: "" });
    } else if (node.type === "ExportNamedDeclaration" && !node.declaration)
      edits.push({ start: node.start, end: node.end, text: "" });
    else if (node.type.startsWith("Export")) throw new Error(`self-test: unexpected ${node.type} in the section list`);
  }
  const body = applyEdits(patchedSource, edits);
  // What the chunk imports: T3's message helper (a string, or an object used as a template tag)
  // and arrayMove(list, from, to).
  const stub = (value, from, to) => {
    if (Array.isArray(value) && Number.isInteger(from) && Number.isInteger(to)) {
      const moved = [...value];
      moved.splice(to, 0, ...moved.splice(from, 1));
      return moved;
    }
    return value !== null && typeof value === "object" ? (strings) => strings.join("") : value;
  };
  const result = Object.entries(names).map(([key, name]) => `${key}: ${name}`);
  return new Function("globalThis", ...imported, `${body}\nreturn { ${result.join(", ")} };`)(
    global,
    ...imported.map(() => stub),
  );
}

// Self-test of the patched section list: Quick actions is a section T3 Code can move and remembers.
// `originalSource`: the unpatched chunk, i.e. T3 Code without t3code-extras.
export function selfTestSectionList(patchedSource, plan, originalSource) {
  const { sections, normalize, move } = loadSectionList(patchedSource, plan);
  const ids = sections.map((s) => s.id);
  const others = ids.filter((id) => id !== SECTION_ID);
  const entry = sections.find((s) => s.id === SECTION_ID);
  assert.ok(entry, "self-test: Quick actions is not in the list of panel sections");
  assert.equal(entry.group, null, "self-test: Quick actions would not be a section of its own (no grip of its own)");
  assert.equal(entry.label, SECTION_LABEL, "self-test: Quick actions would be named wrongly by its grip");
  assert.equal(new Set(ids).size, ids.length, "self-test: a panel section would be listed twice");
  const after = (order, id) => order[order.indexOf(id) + 1];
  const settings = (threadDetailsOrder) => ({
    threadDetailsItems: {},
    threadDetailsOrder,
    threadDetailsUsageEnabled: false,
  });

  // No saved order yet: right after Automations, where it was before it could be moved.
  assert.equal(
    after(normalize(settings([])), "automations"),
    SECTION_ID,
    "self-test: Quick actions would move by default",
  );
  // An order saved before (without Quick actions): every section stays where the user put it.
  const saved = [others.at(-1), ...others.slice(0, -1)];
  const shown = normalize(settings(saved));
  assert.deepEqual(
    shown.filter((id) => id !== SECTION_ID),
    saved,
    "self-test: the order of the other sections saved before would be changed",
  );
  assert.equal(after(shown, "automations"), SECTION_ID);
  // Dragged to the top: saved like any section and read back the same (after a restart).
  const dragged = move(shown, SECTION_ID, shown[0]);
  assert.equal(dragged[0], SECTION_ID, "self-test: dragging Quick actions would not move it");
  assert.deepEqual(normalize(settings(dragged)), dragged, "self-test: the moved Quick actions would not be remembered");
  // Another section dragged: Quick actions keeps its place relative to the rest.
  const draggedOther = move(dragged, others[0], others.at(-1));
  assert.equal(draggedOther[0], SECTION_ID, "self-test: moving another section would move Quick actions");
  // Without t3code-extras, T3 reads an order with an id it doesn't know: it drops that id and keeps
  // the others where they were.
  const withoutExtras = loadSectionList(originalSource, plan).normalize(settings(dragged));
  assert.deepEqual(
    withoutExtras,
    dragged.filter((id) => id !== SECTION_ID),
    "self-test: without t3code-extras, the order saved with Quick actions would break the other sections' order",
  );
  return [`section list: Quick actions is a movable section (${ids.length} sections), its place is saved: ok`];
}

// localStorage for the switches in a self-test.
export function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

const SWITCHES_KEY = "t3code-extras:features:v1";

// Self-test of the "Quick actions" item of T3's "Show in thread details" menu (planVisibility): it
// is listed after Automations and shown by default, it is the extras' Quick actions switch both ways,
// "Reset to default" turns it back on, and T3's other items work as before.
// `originalSource`: the chunk before this feature, i.e. T3 Code without it.
export function selfTestVisibility(patchedSource, plan, originalSource) {
  const names = { items: plan.items, visible: plan.visible, set: plan.set, defaults: plan.defaults };
  const storage = fakeStorage();
  const patched = loadItemsChunk(patchedSource, names, { localStorage: storage });
  const original = loadItemsChunk(originalSource, names, { localStorage: fakeStorage() });
  const switchOn = () => JSON.parse(storage.getItem(SWITCHES_KEY) ?? "{}")["quick-actions"] !== false;
  const settings = (threadDetailsItems = {}) => ({
    threadDetailsItems,
    threadDetailsOrder: [],
    threadDetailsUsageEnabled: false,
  });

  const ids = patched.items.map((item) => item.id);
  const entry = patched.items.find((item) => item.id === SECTION_ID);
  assert.ok(entry, "self-test: Quick actions is not in the Show in thread details menu");
  assert.equal(entry.label, SECTION_LABEL, "self-test: the menu item would be named wrongly");
  assert.equal(entry.defaultVisible, true, "self-test: Quick actions would be hidden by default");
  assert.equal(
    ids[ids.indexOf("automations") + 1],
    SECTION_ID,
    "self-test: the menu item would not follow Automations",
  );
  assert.equal(new Set(ids).size, ids.length, "self-test: a menu item would be listed twice");
  assert.deepEqual(
    ids.filter((id) => id !== SECTION_ID),
    original.items.map((item) => item.id),
    "self-test: T3's own menu items would change",
  );

  // Shown by default; T3's own items as before.
  const others = (visible) => Object.fromEntries(Object.entries(visible).filter(([id]) => id !== SECTION_ID));
  const shown = patched.visible(settings());
  assert.equal(shown[SECTION_ID], true, "self-test: Quick actions would not be checked by default");
  assert.deepEqual(others(shown), original.visible(settings()), "self-test: T3's other items would show differently");

  // Unchecked in the menu: the switch turns off, T3's settings change (so the open menu redraws)
  // and the item reads unchecked. Checked again: back on.
  const item = (id) => patched.items.find((i) => i.id === id);
  const off = patched.set(settings({ automations: false }), entry, false);
  assert.equal(switchOn(), false, "self-test: unchecking the menu item would leave the Quick actions switch on");
  assert.equal(off.automations, false, "self-test: the menu item would drop T3's other saved items");
  assert.notDeepEqual(off, { automations: false }, "self-test: unchecking would not change T3's settings");
  assert.equal(patched.visible(settings(off))[SECTION_ID], false, "self-test: the unchecked item would read checked");
  const on = patched.set(settings(off), entry, true);
  assert.equal(switchOn(), true, "self-test: checking the menu item would leave the Quick actions switch off");
  assert.notDeepEqual(on, off, "self-test: checking would not change T3's settings");
  assert.equal(patched.visible(settings(on))[SECTION_ID], true);

  // The extras' switch turned off on the settings page: the menu item reads unchecked.
  storage.setItem(SWITCHES_KEY, JSON.stringify({ "quick-actions": false }));
  const flagged = loadItemsChunk(patchedSource, names, { localStorage: storage });
  assert.equal(flagged.visible(settings())[SECTION_ID], false, "self-test: the menu would ignore the extras' switch");
  // Reset to default saves T3's defaults: the switch is on again, and T3's defaults are unchanged.
  const reset = { ...flagged.defaults };
  assert.equal(switchOn(), true, "self-test: Reset to default would leave Quick actions hidden");
  assert.deepEqual(reset, { ...original.defaults }, "self-test: T3's defaults would change");

  // T3's own items are set as before.
  for (const [id, checked] of [
    ["automations", false],
    ["tasks", true],
  ])
    if (item(id))
      assert.deepEqual(
        patched.set(settings(), item(id), checked),
        original.set(
          settings(),
          original.items.find((i) => i.id === id),
          checked,
        ),
        `self-test: the menu would save ${id} differently`,
      );
  // Without t3code-extras, T3 reads settings with Quick actions saved in them as before.
  assert.deepEqual(original.visible(settings(off)), original.visible(settings({ automations: false })));
  return [`menu: Quick actions is an item of Show in thread details (${ids.length} items), the extras' switch: ok`];
}
