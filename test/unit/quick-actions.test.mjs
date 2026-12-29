import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createQuickActionsClient } from "../../src/features/quick-actions/client.js";
import { createQuickActionsEditor } from "../../src/features/quick-actions/editor.js";
import { createQuickActionsStore } from "../../src/features/quick-actions/store.js";
import { createPicker } from "../../src/features/settings/picker.js";
import {
  fakeComposer,
  fakeDraftStore,
  fakeProjects,
  fakeReact,
  shownIn,
} from "../../src/features/quick-actions/selftest.mjs";

const jsx = (type, props, key) => ({ type, props, key });
const flagsWith = (on) => ({ isEnabled: () => on, subscribe: () => () => {} });

let storage;
beforeEach(() => {
  storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
});
afterEach(() => delete globalThis.localStorage);

function client({ store = fakeDraftStore(), on = true, projects, ...page } = {}) {
  return createQuickActionsClient(
    () => ({
      jsx,
      jsxs: jsx,
      React: fakeReact,
      Section: function Section() {},
      store,
      ReactDOM: null,
      useProjects: projects && (() => projects),
      canShowAgain: true,
      ...page,
    }),
    flagsWith(on),
    createQuickActionsStore(),
    createQuickActionsEditor(),
    createPicker(),
  );
}

test("the default actions are generic and complete", () => {
  const { DEFAULT_ACTIONS } = client().internals.store;
  assert.deepEqual(
    DEFAULT_ACTIONS.map((a) => a.label),
    ["Implement", "Review", "Open PR", "Address PR comments"],
  );
  for (const action of DEFAULT_ACTIONS) assert.ok(action.prompt.length > 80, `${action.label} has a real prompt`);
});

test("actions can be added, edited, removed and restored, and survive a restart", () => {
  let c = client();
  c.internals.store.saveAction({ id: "custom-1", label: "", prompt: "p" });
  assert.equal(c.internals.store.actions().at(-1).label, "Untitled", "an empty name gets a placeholder");
  c.internals.store.saveAction({ id: "custom-1", label: "Deploy", prompt: "deploy" });
  c.internals.store.removeAction("implement");
  c = client();
  assert.deepEqual(
    c.internals.store.actions().map((a) => a.id),
    ["review", "open-pr", "address-comments", "custom-1"],
  );
  c.internals.store.restoreDefaults();
  assert.equal(client().internals.store.actions().length, 4);
});

test("switched off in Settings, the block renders nothing", () => {
  assert.equal(client({ on: false }).Block({ environmentId: "e", threadId: "t" }), null);
  assert.ok(client({ on: true }).Block({ environmentId: "e", threadId: "t" }));
});

test("the block is left out of the panel's height like Automations, so it can't shrink the panel's layout", () => {
  for (const Section of [function Section() {}, null]) {
    const block = client({ Section }).internals.QuickActions({ environmentId: "e", threadId: "t" });
    assert.equal(block.props["data-thread-automations-panel"], true, Section ? "panel section" : "own section");
  }
});

test("without the panel's section component the block still renders, as its own section", () => {
  const block = client({ Section: null }).internals.QuickActions({ environmentId: "e", threadId: "t" });
  assert.equal(block.type, "section");
  assert.equal(block.props["data-t3code-extras"], "quick-actions");
});

test("clicking an action sends its prompt and shows the result for that thread only", async () => {
  const store = fakeDraftStore();
  const c = client({ store });
  const target = { environmentId: "e", threadId: "t" };
  const composer = fakeComposer(store, target);
  globalThis.document = composer.doc;
  globalThis.window = composer.win;
  try {
    const block = c.internals.QuickActions({ environmentId: "e", threadId: "t" });
    const implement = block.props.children.props.children.find(
      (r) => r?.props?.["data-t3code-extras-action"] === "implement",
    );
    await implement.props.children[0].props.onClick();
    const implementPrompt = c.internals.store.DEFAULT_ACTIONS[0].prompt;
    assert.deepEqual(composer.form.submitted, [implementPrompt]);
    assert.deepEqual(c.internals.getState().status["e/t"], { text: "Implement sent", ok: true });
    assert.equal(c.internals.getState().status["e/other"], undefined);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});

test("with a draft in the composer, a click explains instead of sending", async () => {
  const store = fakeDraftStore({ "e/t": "notes I am writing" });
  const c = client({ store });
  const block = c.internals.QuickActions({ environmentId: "e", threadId: "t" });
  await block.props.children.props.children[0].props.children[0].props.onClick();
  assert.match(c.internals.getState().status["e/t"].text, /not sent: the composer has a draft; send or clear it first/);
  assert.equal(store.drafts["e/t"].prompt, "notes I am writing");
});

test("the editor offers Reset only for a changed default action, and Remove for existing ones", () => {
  const c = client();
  const buttonsOf = (editing) => {
    const footer = c.internals
      .editorComponent()({ editing, projects: null, onChange() {} })
      .props.children.at(-1);
    const labels = [];
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "button") labels.push(node.props.children);
      for (const child of [].concat(node.props?.children ?? [])) collect(child);
    };
    collect(footer);
    return labels;
  };
  const review = c.internals.store.DEFAULT_ACTIONS.find((a) => a.id === "review");
  assert.deepEqual(buttonsOf({ ...review, isNew: false }), ["Remove", "Reset", "Cancel", "Save"]);
  assert.deepEqual(buttonsOf({ id: "custom-1", label: "Mine", prompt: "x", isNew: false }), [
    "Remove",
    "Cancel",
    "Save",
  ]);
  assert.deepEqual(buttonsOf({ id: "custom-2", label: "", prompt: "", isNew: true }), ["Cancel", "Add"]);
});

// A composer form whose text box renders the target's prompt through `render` (like T3's editor:
// chips for mentions, one line per paragraph), a moment after the store changes.
function renderingComposer(store, target, render) {
  let shown = "";
  store.listen((key) => key === store.key(target) && setTimeout(() => (shown = render(store.drafts[key].prompt)), 20));
  const form = {
    submitted: [],
    querySelector: () => ({ innerText: shown }),
    requestSubmit() {
      this.submitted.push(store.drafts[store.key(target)].prompt);
      store.getState().setPrompt(target, "");
    },
  };
  return form;
}
const quietWindow = { addEventListener() {}, removeEventListener() {} };

test("prompts are sent whatever the composer makes of them: chips, several lines, only a command", async () => {
  const chipsAndLines = (prompt) =>
    prompt
      .replace(/@\S*\//g, "")
      .replace(/\$(\S+)/g, "$1")
      .replace(/\n/g, "\n\n");
  for (const prompt of ["Review @src/app.ts with $careful-review", "Fix the bug\nthen run the tests", "/review"]) {
    const store = fakeDraftStore();
    const target = { environmentId: "e", threadId: "t" };
    const form = renderingComposer(store, target, chipsAndLines);
    const result = await client({ store }).internals.send(target, prompt, {
      doc: { querySelectorAll: () => [form] },
      win: quietWindow,
      sendTimeout: 300,
    });
    assert.deepEqual(result, { sent: true }, prompt);
    assert.deepEqual(form.submitted, [prompt]);
  }
});

test("with two composers on screen (split view), the one that changes is used, not the other one's draft", async () => {
  const store = fakeDraftStore();
  const target = { environmentId: "e", threadId: "right" };
  const other = {
    submitted: [],
    querySelector: () => ({ innerText: "Review please, my own draft" }),
    requestSubmit() {
      this.submitted.push("draft");
    },
  };
  const ours = renderingComposer(store, target, (prompt) => prompt);
  const result = await client({ store }).internals.send(target, "Review please", {
    doc: { querySelectorAll: () => [other, ours] },
    win: quietWindow,
    sendTimeout: 300,
  });
  assert.deepEqual(result, { sent: true });
  assert.deepEqual(other.submitted, [], "the other pane's draft is never submitted");
  assert.deepEqual(ours.submitted, ["Review please"]);
});

test("two composers changing at the same time: nothing is submitted and the prompt is taken out again", async () => {
  const store = fakeDraftStore();
  const target = { environmentId: "e", threadId: "t" };
  const ours = renderingComposer(store, target, (prompt) => prompt);
  let otherText = "";
  setTimeout(() => (otherText = "someone typing"), 20);
  const other = {
    submitted: [],
    querySelector: () => ({ innerText: otherText }),
    requestSubmit() {
      this.submitted.push(otherText);
    },
  };
  const result = await client({ store }).internals.send(target, "Review please", {
    doc: { querySelectorAll: () => [ours, other] },
    win: quietWindow,
    showTimeout: 300,
  });
  assert.equal(result.sent, false);
  assert.deepEqual([ours.submitted, other.submitted], [[], []]);
  assert.equal(store.drafts["e/t"].prompt, "");
});

test("a composer that mounts while waiting (e.g. a draft thread's) is still found", async () => {
  const store = fakeDraftStore();
  const target = "draft-1";
  const late = renderingComposer(store, target, (prompt) => prompt);
  let forms = [];
  setTimeout(() => (forms = [late]), 30);
  const result = await client({ store }).internals.send(target, "Implement it", {
    doc: { querySelectorAll: () => forms },
    win: quietWindow,
    sendTimeout: 300,
  });
  assert.deepEqual(result, { sent: true });
  assert.deepEqual(late.submitted, ["Implement it"]);
});

test("in a thread Review reminders locked while its setup script runs, the actions are off", async () => {
  const { createSetupLockStore } = await import("../../src/features/review-reminders/setup-lock-store.js");
  const store = fakeDraftStore();
  const c = client({ store });
  const buttons = (props) =>
    c.internals
      .QuickActions(props)
      .props.children.props.children.filter((r) => r?.props?.["data-t3code-extras-action"])
      .map((r) => r.props.children[0].props);
  assert.ok(
    buttons({ environmentId: "e", threadId: "t" }).every((b) => !b["aria-disabled"]),
    "no store: nothing locked",
  );
  globalThis.__t3xSetupLockStore = createSetupLockStore();
  try {
    globalThis.__t3xSetupLockStore.set({ threadId: "t", draftId: "d1", environmentId: "e" });
    for (const props of [{ environmentId: "e", threadId: "t" }, { draftId: "d1" }]) {
      const locked = buttons(props);
      assert.ok(
        locked.every((b) => b["aria-disabled"] && /Running setup/.test(b.title)),
        JSON.stringify(props),
      );
      await locked[0].onClick();
      assert.deepEqual(c.internals.getState().status, {}, "a click sends nothing");
    }
    assert.ok(
      buttons({ environmentId: "e", threadId: "other" }).every((b) => !b["aria-disabled"]),
      "other threads aren't",
    );
    globalThis.__t3xSetupLockStore.release("t");
    assert.ok(
      buttons({ environmentId: "e", threadId: "t" }).every((b) => !b["aria-disabled"]),
      "unlocked",
    );
  } finally {
    delete globalThis.__t3xSetupLockStore;
  }
});

// ---------------------------------------------------------------- actions of single projects
const KEY = "t3code-extras:quick-actions:v1";
const WEB = { key: "repo:github.com/acme/web", name: "acme/web" };
const MOBILE = { key: "repo:github.com/acme/mobile", name: "acme/mobile" };
const saveList = (actions) => storage.set(KEY, JSON.stringify({ actions }));
const savedList = () => JSON.parse(storage.get(KEY)).actions;
const mine = { id: "review", label: "My review", prompt: "Line one\n  line two  " };

test("a list saved before actions had projects is for all projects, and is written back unchanged", () => {
  const before = [mine, { id: "custom-1", label: "Deploy", prompt: "deploy" }];
  saveList(before);
  const raw = storage.get(KEY);
  const c = client({ projects: fakeProjects() });
  assert.deepEqual(shownIn(c, { projectId: "web" }), { actions: ["review", "custom-1"], groups: [] });
  assert.equal(storage.get(KEY), raw, "reading it writes nothing");
  c.internals.store.saveAction({ id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] });
  assert.deepEqual(savedList(), [...before, { id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] }]);
  // An older build reads { id, label, prompt } of every entry of `actions`.
  assert.ok(savedList().every((a) => ["id", "label", "prompt"].every((k) => typeof a[k] === "string")));
});

test("an action can move between all projects and some, in place", () => {
  const { store } = client({ projects: fakeProjects() }).internals;
  store.saveAction({ ...store.defaultOf("review"), projects: [WEB, MOBILE] });
  assert.equal(savedList()[1].id, "review");
  assert.deepEqual(savedList()[1].projects, [WEB, MOBILE]);
  store.saveAction({ ...store.defaultOf("review") });
  assert.equal("projects" in savedList()[1], false);
});

test("a repository counts as one project whatever the case, its worktree projects and environments", () => {
  const projects = fakeProjects();
  projects.push({
    id: "web",
    environmentId: "laptop",
    title: "web",
    repositoryIdentity: { canonicalKey: "GitHub.com/Acme/Web" },
  });
  const c = client({ projects });
  c.internals.store.saveAction({ id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] });
  for (const props of [{ projectId: "web" }, { projectId: "web-fix" }, { environmentId: "laptop", projectId: "web" }])
    assert.deepEqual(shownIn(c, props).groups, ["all", "project"], JSON.stringify(props));
  assert.deepEqual(shownIn(c, { projectId: "web", threadId: undefined, draftId: "d1" }).groups, ["all", "project"]);
  assert.equal(c.internals.store.projectEntries(projects).length, 3);
});

test("a project without a remote keeps its actions when it gets one", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  store.saveAction({ id: "tidy", label: "Tidy", prompt: "t", projects: [{ key: "project:env:notes", name: "notes" }] });
  projects[3].repositoryIdentity = { canonicalKey: "github.com/acme/notes", displayName: "acme/notes" };
  assert.deepEqual(shownIn(client({ projects }), { projectId: "notes" }).actions.at(-1), "tidy");
  assert.deepEqual(store.projectsOf(store.actions().at(-1), store.projectEntries(projects)), [
    { key: "repo:github.com/acme/notes", name: "acme/notes", known: true },
  ]);
});

test("actions of a project T3 no longer has, or without a usable project, show nowhere but stay listed", () => {
  const gone = { key: "repo:github.com/acme/old", name: "acme/old" };
  saveList([mine, { ...mine, id: "a", projects: [gone] }, { ...mine, id: "b", projects: [{ key: 1 }] }]);
  const c = client({ projects: fakeProjects() });
  assert.deepEqual(shownIn(c, { projectId: "web" }).actions, ["review"]);
  const groups = c.internals.store.grouped(c.internals.store.projectEntries(fakeProjects()));
  assert.deepEqual(
    groups.projects.map((p) => [p.name, p.known, p.actions.map((a) => a.id)]),
    [["acme/old", false, ["a"]]],
  );
  assert.deepEqual(
    groups.nowhere.map((a) => a.id),
    ["b"],
  );
});

test("Restore default actions replaces only the all-projects ones, and says what it removes", () => {
  const { store } = client({ projects: fakeProjects() }).internals;
  assert.equal(store.globalsChanged(), false);
  store.saveAction({ id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] });
  assert.equal(store.globalsChanged(), false, "a project's action is no reason to restore");
  store.saveAction({ ...mine, projects: [MOBILE] }); // a default moved to one project
  store.saveAction({ id: "custom-1", label: "Deploy", prompt: "deploy" });
  assert.equal(store.globalsChanged(), true);
  let question;
  globalThis.confirm = (text) => ((question = text), false);
  try {
    assert.equal(store.askToRestore(), false);
    assert.match(question, /removes "Deploy"/);
    assert.match(question, /single projects stay/);
    assert.ok(store.actions().some((a) => a.id === "custom-1"));
    globalThis.confirm = () => true;
    assert.equal(store.askToRestore(), true);
  } finally {
    delete globalThis.confirm;
  }
  const after = store.actions();
  assert.deepEqual(after.slice(0, 4), store.DEFAULT_ACTIONS);
  assert.deepEqual(after.slice(4), [
    { ...mine, id: "review-1", projects: [MOBILE] },
    { id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] },
  ]);
  assert.equal(new Set(after.map((a) => a.id)).size, after.length);
});

test("other windows and chunks follow a change, and a change starts from what another window saved", () => {
  const target = new EventTarget();
  globalThis.window = target;
  try {
    const [panel, settings] = [createQuickActionsStore(), createQuickActionsStore()];
    let heard = 0;
    panel.actions();
    panel.subscribe(() => heard++);
    settings.saveAction({ id: "custom-1", label: "Deploy", prompt: "d" });
    assert.equal(heard, 1);
    assert.equal(panel.actions().at(-1).id, "custom-1");
    // Another window saved: its storage event has not arrived yet.
    saveList([{ id: "x", label: "X", prompt: "x" }]);
    panel.saveAction({ id: "y", label: "Y", prompt: "y" });
    assert.deepEqual(
      savedList().map((a) => a.id),
      ["x", "y"],
    );
    saveList([mine]);
    target.dispatchEvent(Object.assign(new Event("storage"), { key: KEY }));
    assert.deepEqual(settings.actions(), [mine]);
    assert.equal(settings.get(), settings.get(), "the same value until something changes");
  } finally {
    delete globalThis.window;
  }
});

test("when saving fails, the change still applies in this window", () => {
  const warn = console.warn;
  console.warn = () => {};
  globalThis.localStorage.setItem = () => {
    throw new Error("full");
  };
  try {
    const store = createQuickActionsStore();
    store.saveAction(mine);
    store.saveAction({ id: "b", label: "B", prompt: "b" });
    assert.equal(store.actions().length, 5);
  } finally {
    console.warn = warn;
  }
});

test("the dialog: scope, projects and the note on where the action applies", () => {
  const projects = fakeProjects();
  projects.push({ id: "scratch", environmentId: "env", title: "Scratch", isScratch: true });
  const c = client({ projects });
  c.internals.QuickActions({ environmentId: "env", threadId: "t", projectId: "web" });
  const find = (node, test, out = []) => {
    if (Array.isArray(node)) node.forEach((n) => find(n, test, out));
    else if (node && typeof node === "object" && node.props) {
      if (test(node)) out.push(node);
      find(node.props.children, test, out);
    }
    return out;
  };
  let editing;
  const render = () => c.internals.editorComponent()({ editing, projects, onChange: (next) => (editing = next) });
  const view = () => {
    const dialog = render();
    const [all, selected] = find(dialog, (n) => n.props.role === "radio").map((n) => n.props);
    return {
      all,
      selected,
      note: find(dialog, (n) => "data-t3code-extras-scope-note" in n.props)[0].props.children,
      chips: find(dialog, (n) => n.props["data-t3code-extras-chosen-project"]),
      picker: find(dialog, (n) => n.type?.name === "Picker")[0]?.props,
      submit: find(dialog, (n) => n.type === "button" && ["Add", "Save"].includes(n.props.children))[0].props,
    };
  };

  // New: all projects at first; "Selected projects" starts with the thread's project.
  const block = c.internals.QuickActions({ environmentId: "env", threadId: "t", projectId: "web-fix" });
  block.props.children.props.children.find((n) => n?.props?.children === "+ Add action").props.onClick();
  editing = { ...c.internals.getState().editing, label: "Migrate", prompt: "run migrations" };
  assert.equal(view().all["aria-checked"], true);
  assert.match(view().note, /Shown in every project/);
  view().selected.onClick();
  assert.match(view().note, /Shown only in acme\/web threads/);
  assert.deepEqual(
    view().picker.options.map((o) => o.label),
    ["acme/mobile", "notes"],
    "the others, not scratch",
  );
  view().picker.onChange(MOBILE.key);
  assert.match(view().note, /acme\/web and acme\/mobile threads/);
  // To all projects and back: the choice is kept.
  view().all.onClick();
  view().selected.onClick();
  assert.equal(view().chips.length, 2);
  for (const chip of [0, 0]) view().chips[chip].props.children[1].props.onClick();
  assert.match(view().note, /Choose at least one project/);
  assert.equal(view().submit.disabled, true);
  view().picker.onChange(WEB.key);
  view().submit.onClick();
  assert.equal(editing, null);
  const saved = savedList().at(-1);
  assert.deepEqual(saved, { id: saved.id, label: "Migrate", prompt: "run migrations", projects: [WEB] });

  // An all-projects action says that a change applies everywhere, and what moving it does.
  editing = { ...c.internals.store.defaultOf("review"), isNew: false, suggested: WEB.key };
  assert.match(view().note, /Used in every project: your changes apply everywhere/);
  view().selected.onClick();
  assert.match(view().note, /no longer get it/);
  editing = { ...saved, isNew: false };
  view().all.onClick();
  assert.match(view().note, /will show in every project/);
});

test("without T3's projects only all projects can be chosen, but a project's action stays one", () => {
  const c = client();
  saveList([{ ...mine, projects: [WEB] }]);
  assert.deepEqual(shownIn(c, { projectId: "web" }).actions, []);
  let editing = { ...c.internals.store.actions()[0], isNew: false };
  const Editor = c.internals.editorComponent();
  const buttons = Editor({ editing, projects: null, onChange: (next) => (editing = next) }).props.children.at(-1);
  buttons.props.children.at(-1).props.onClick();
  assert.deepEqual(savedList(), [{ ...mine, projects: [WEB] }]);
});

// ---------------------------------------------------------------- hidden in one project
const elementsOf = (node, test, out = []) => {
  if (Array.isArray(node)) node.forEach((n) => elementsOf(n, test, out));
  else if (node && typeof node === "object" && node.props) {
    if (test(node)) out.push(node);
    elementsOf(node.props.children, test, out);
  }
  return out;
};
const entryFor = (store, projects, id) => store.entryOf(store.projectEntries(projects), "env", id);
const idsIn = (store, projects, id) => store.shownIn(entryFor(store, projects, id)).map((a) => a.id);

test("an action hidden in one project shows in every other one, and nothing else of the list changes", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  store.saveAction({ id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] });
  store.setHidden("review", entryFor(store, projects, "web-fix"), true);
  store.setHidden("review", entryFor(store, projects, "web"), true); // twice is once
  store.setHidden("migrate", entryFor(store, projects, "web"), true); // not for all projects: left alone
  assert.deepEqual(savedList(), [
    ...store.DEFAULT_ACTIONS.map((a) => (a.id === "review" ? { ...a, except: [WEB] } : a)),
    { id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] },
  ]);
  const without = ["implement", "open-pr", "address-comments"];
  assert.deepEqual(idsIn(store, projects, "web"), [...without, "migrate"]);
  assert.deepEqual(idsIn(store, projects, "web-fix"), [...without, "migrate"]);
  const all = store.DEFAULT_ACTIONS.map((a) => a.id);
  assert.deepEqual(idsIn(store, projects, "mobile"), all);
  assert.deepEqual(
    store.shownIn(null).map((a) => a.id),
    all,
    "a project that isn't known",
  );
  store.removeAction("migrate");
  store.setHidden("review", entryFor(store, projects, "web"), false);
  assert.equal(storage.has(KEY), false, "the defaults again: nothing is saved");
});

test("an action hidden before the project got a remote stays hidden, and can be shown again", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  store.setHidden("review", entryFor(store, projects, "notes"), true);
  assert.deepEqual(savedList()[1].except, [{ key: "project:env:notes", name: "notes" }]);
  projects[3].repositoryIdentity = { canonicalKey: "github.com/acme/notes", displayName: "acme/notes" };
  assert.ok(!idsIn(store, projects, "notes").includes("review"));
  assert.deepEqual(store.exceptionsOf(store.actions()[1], store.projectEntries(projects)), [
    { key: "repo:github.com/acme/notes", name: "acme/notes", known: true },
  ]);
  store.setHidden("review", entryFor(store, projects, "notes"), false);
  assert.ok(idsIn(store, projects, "notes").includes("review"));
});

test("exceptions are only on actions for all projects, and unusable ones are dropped", () => {
  saveList([
    { ...mine, id: "a", except: [{ key: 1 }, null, WEB] },
    { ...mine, id: "b", except: [{}] },
    { ...mine, id: "c", except: "x" },
    { ...mine, id: "d", projects: [WEB], except: [WEB] },
  ]);
  assert.deepEqual(client().internals.store.actions(), [
    { ...mine, id: "a", except: [WEB] },
    { ...mine, id: "b" },
    { ...mine, id: "c" },
    { ...mine, id: "d", projects: [WEB] },
  ]);
});

test("two windows: both follow, and saving an edit keeps what the other one hid or showed meanwhile", () => {
  const projects = fakeProjects();
  const target = new EventTarget();
  globalThis.window = target;
  try {
    const [one, other] = [createQuickActionsStore(), createQuickActionsStore()];
    one.setHidden("review", entryFor(one, projects, "web"), true);
    assert.ok(!idsIn(other, projects, "web").includes("review"));
    const editing = { ...one.actions()[1], isNew: false };
    // The other window's storage event has not arrived here yet.
    saveList(savedList().map((a) => (a.id === "review" ? { ...a, except: [MOBILE] } : a)));
    one.saveAction({ ...editing, label: "My review" });
    assert.deepEqual([savedList()[1].label, savedList()[1].except], ["My review", [MOBILE]]);
    one.saveAction({ ...editing, exceptChanges: { add: [WEB, MOBILE], remove: [] } });
    assert.deepEqual(savedList()[1].except, [MOBILE, WEB]);
    one.saveAction({ ...editing, projects: [WEB] });
    assert.equal("except" in savedList()[1], false);
  } finally {
    delete globalThis.window;
  }
});

test("Restore default actions also brings back hidden ones, and says so", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  store.setHidden("review", entryFor(store, projects, "web"), true);
  assert.equal(store.globalsChanged(), true, "a default with only an exception counts as changed");
  let question;
  globalThis.confirm = (text) => ((question = text), true);
  try {
    store.askToRestore();
    assert.match(question, /hidden in a project show there again/);
    assert.equal(storage.has(KEY), false);
    store.saveAction({ id: "custom-1", label: "Deploy", prompt: "deploy" });
    store.askToRestore();
    assert.doesNotMatch(question, /hidden/);
  } finally {
    delete globalThis.confirm;
  }
});

test("the panel: hide with one click, and Undo for the last one", () => {
  const projects = fakeProjects();
  const c = client({ projects });
  const { store } = c.internals;
  const panel = (projectId = "web", threadId = "t") => {
    const block = c.internals.QuickActions({ environmentId: "env", threadId, projectId });
    const one = (test) => elementsOf(block, test)[0]?.props;
    const { project, action, undo, close } = one((n) => n.type === c.internals.UndoLine) ?? {};
    return {
      ids: shownIn(c, { projectId }),
      eye: (id) => one((n) => n.props["data-t3code-extras-action"] === id).children[1]?.props,
      line: action && `${action.id} in ${project.name}`,
      undo,
      close,
      said: one((n) => "data-t3code-extras-said" in n.props).children,
      hint: one((n) => "data-t3code-extras-all-hidden" in n.props)?.children,
      add: one((n) => n.props.children === "+ Add action"),
    };
  };
  const click = { detail: 1 };
  assert.deepEqual([panel().line, panel().hint], [undefined, undefined]);
  assert.deepEqual(
    [panel().eye("review")["aria-label"], panel().eye("review").title],
    ["Hide in acme/web", "Hide in acme/web"],
  );
  assert.equal(panel("gone").eye("review"), undefined, "not in a thread whose project isn't known");
  store.saveAction({ id: "migrate", label: "Migrate", prompt: "m", projects: [WEB] });
  assert.equal(panel().eye("migrate"), undefined, "not on the project's own");

  panel().eye("review").onClick(click);
  assert.deepEqual(panel().ids.actions, ["implement", "open-pr", "address-comments", "migrate"]);
  assert.equal(panel().line, "review in acme/web");
  assert.equal(panel().said, '"Review" is hidden in acme/web');
  assert.deepEqual([panel("web", "other").line, panel("web", "other").said], [undefined, ""], "in this thread only");
  assert.equal(panel("mobile").ids.actions.length, 4);
  const first = panel();
  panel().eye("open-pr").onClick({ detail: 2 });
  assert.equal(panel().line, "review in acme/web", "the second click of a double click hides nothing");

  // A second one takes the first one's place, and the end of the first line doesn't end it.
  panel().eye("open-pr").onClick(click);
  first.close();
  assert.equal(panel().line, "open-pr in acme/web");
  panel().undo();
  assert.deepEqual(panel().ids.actions, ["implement", "open-pr", "address-comments", "migrate"], "in its old place");
  assert.deepEqual([panel().line, panel().said], [undefined, '"Open PR" shows in acme/web again']);

  panel().eye("implement").onClick(click);
  panel().close();
  assert.equal(panel().line, undefined, "after a while");
  panel().eye("open-pr").onClick(click);
  store.setHidden("open-pr", entryFor(store, projects, "web"), false);
  assert.equal(panel().line, undefined, "shown again elsewhere: nothing to undo");

  // Every one hidden: no label, the rest stays.
  for (const id of ["open-pr", "address-comments"]) panel().eye(id).onClick(click);
  assert.deepEqual([panel().ids, panel().hint], [{ actions: ["migrate"], groups: ["project"] }, undefined]);
  store.removeAction("migrate");
  assert.deepEqual(panel().ids, { actions: [], groups: [] });
  assert.match(panel().hint, /^All actions are hidden in acme\/web\. Show them again in Settings/);
  assert.ok(panel().add);
});

test("without settings to show an action again, the panel offers no eye", () => {
  const projects = fakeProjects();
  const c = client({ projects, canShowAgain: false });
  const { store } = c.internals;
  const block = () => c.internals.QuickActions({ environmentId: "env", threadId: "t", projectId: "web" });
  assert.deepEqual(
    elementsOf(block(), (n) => /^Hide in/.test(n.props["aria-label"])),
    [],
  );
  for (const { id } of store.actions()) store.setHidden(id, entryFor(store, projects, "web"), true);
  const [hint] = elementsOf(block(), (n) => "data-t3code-extras-all-hidden" in n.props);
  assert.equal(hint.props.children, "All actions are hidden in acme/web.");
});

test("a low title line of its own only where T3's section can leave out its own", () => {
  const titles = (compactSection) => {
    const block = client({ compactSection }).internals.QuickActions({ environmentId: "e", threadId: "t" });
    return [block.props.title, block.props.showHeading, elementsOf(block, (n) => n.type === "h3").length];
  };
  assert.deepEqual(titles(true), ["Quick actions", false, 1]);
  assert.deepEqual(titles(false), ["Quick actions", undefined, 0]);
});

test("the dialog: Except in, for an action for all projects", () => {
  const projects = fakeProjects();
  const gone = { key: "repo:github.com/acme/old", name: "acme/old" };
  saveList([{ ...mine, except: [gone] }]);
  const c = client({ projects });
  const { store } = c.internals;
  let editing = { ...store.actions()[0], isNew: false, suggested: WEB.key };
  const view = () => {
    const dialog = c.internals.editorComponent()({ editing, projects, onChange: (next) => (editing = next) });
    const [all, selected] = elementsOf(dialog, (n) => n.props.role === "radio").map((n) => n.props);
    const [except] = elementsOf(dialog, (n) => "data-t3code-extras-except" in n.props);
    const chips = elementsOf(except, (n) => n.props["data-t3code-extras-chosen-project"]);
    return {
      all,
      selected,
      chips: chips.map((n) => n.props.children[0].props.children),
      drop: (i) => chips[i].props.children[1].props.onClick(),
      picker: elementsOf(except, (n) => n.type?.name === "Picker")[0]?.props,
      note: elementsOf(dialog, (n) => "data-t3code-extras-scope-note" in n.props)[0].props.children,
      button: (text) => elementsOf(dialog, (n) => n.type === "button" && n.props.children === text)[0].props,
    };
  };
  assert.deepEqual(view().chips, ["acme/old (not in T3 Code)"]);
  assert.deepEqual(
    view().picker.options.map((o) => o.label),
    ["acme/mobile", "acme/web", "notes"],
  );
  view().picker.onChange(WEB.key);
  view().drop(0);
  assert.deepEqual(view().chips, ["acme/web"]);
  assert.match(view().note, /^Shows in all projects except acme\/web\. /);

  // To some projects and back: the exceptions are back too.
  view().selected.onClick();
  assert.deepEqual([view().chips, view().picker], [[], undefined]);
  view().all.onClick();
  assert.deepEqual(view().chips, ["acme/web"]);

  // Hidden somewhere else while the dialog is open: it follows, and saving keeps both.
  store.setHidden("review", entryFor(store, projects, "mobile"), true);
  assert.deepEqual(view().chips, ["acme/mobile", "acme/web"]);
  view().button("Reset").onClick();
  assert.deepEqual(view().chips, ["acme/mobile", "acme/web"], "Reset is for the name and the prompt");
  view().button("Save").onClick();
  assert.deepEqual(savedList(), [{ ...store.defaultOf("review"), except: [MOBILE, WEB] }]);

  // Switched and saved: the exceptions are gone.
  editing = { ...store.actions()[0], isNew: false, suggested: WEB.key };
  view().selected.onClick();
  view().button("Save").onClick();
  assert.deepEqual(savedList(), [{ ...store.defaultOf("review"), projects: [WEB] }]);

  // A new action can have exceptions, too; an exception put in and taken out again leaves nothing.
  editing = { id: "custom-1", label: "Deploy", prompt: "d", isNew: true };
  view().picker.onChange(WEB.key);
  view().picker.onChange(MOBILE.key);
  view().drop(0);
  view().button("Add").onClick();
  assert.deepEqual(savedList().at(-1), { id: "custom-1", label: "Deploy", prompt: "d", except: [MOBILE] });
});

// ---------------------------------------------------------------- their order
const order = (store) => store.actions().map((a) => a.id);
const listOf = (spec) =>
  Object.entries(spec).map(([id, projects]) => ({ id, label: id, prompt: id, ...(projects ? { projects } : {}) }));

test("an action takes the place of another one, up or down, and only what is saved now is changed", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  const entries = store.projectEntries(projects);
  store.moveAction("review", "address-comments", entries);
  assert.deepEqual(order(store), ["implement", "open-pr", "address-comments", "review"]);
  assert.ok(
    savedList().every((a) => Object.keys(a).join() === "id,label,prompt"),
    "nothing new is saved",
  );
  store.moveAction("review", "implement", entries);
  assert.deepEqual(order(store), ["review", "implement", "open-pr", "address-comments"]);
  store.moveAction("implement", "review", entries);
  assert.equal(storage.has(KEY), false, "the defaults again: nothing is saved");

  // Another window removed one of the two, or put another one there: this one's list is not written back.
  saveList(listOf({ x: null, y: null, web: [WEB] }));
  const raw = storage.get(KEY);
  for (const [id, over] of [
    ["review", "x"],
    ["x", "review"],
    ["x", "x"],
    ["x", "web"], // another group
    ["web", "x"],
  ]) {
    store.moveAction(id, over, entries);
    assert.equal(storage.get(KEY), raw, `${id} to ${over}`);
  }
  store.moveAction("y", "x", entries);
  assert.deepEqual(order(store), ["y", "x", "web"]);
});

test("sorting in one project leaves the order in the others alone, whatever lies in between", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  const entries = store.projectEntries(projects);
  const NOTES = { key: "project:env:notes", name: "notes" };
  const moved = (spec, id, over) => {
    saveList(listOf(spec));
    store.moveAction(id, over, entries);
    return order(store).join(" ");
  };
  // m (mobile) shows with the shared one only: that is passed around m, not m around it.
  assert.equal(moved({ shared: [WEB, MOBILE], m: [MOBILE], w: [WEB] }, "shared", "w"), "w shared m");
  assert.equal(moved({ w: [WEB], m: [MOBILE], shared: [WEB, MOBILE] }, "shared", "w"), "m shared w");
  assert.equal(moved({ w: [WEB], m: [MOBILE], shared: [WEB, MOBILE] }, "w", "shared"), "m shared w");
  // Only the two that are swapped change their order for mobile; it can't be kept here.
  assert.equal(moved({ a: [WEB, MOBILE], m: [MOBILE], b: [WEB, MOBILE] }, "a", "b"), "m b a");
  // All-projects actions and those of other projects are never carried along.
  assert.equal(moved({ a: [WEB], g: null, n: [NOTES], b: [WEB] }, "a", "b"), "b a g n");
  assert.equal(moved({ g: null, a: [WEB], n: [NOTES], h: null }, "h", "g"), "a n h g");
});

test("no order of any project changes needlessly, and no action is lost (every small list)", () => {
  const projects = fakeProjects();
  const kinds = [null, [WEB], [MOBILE], [WEB, MOBILE]];
  for (let n = 0; n < kinds.length ** 4; n++) {
    const spec = Object.fromEntries([..."abcd"].map((id, i) => [id, kinds[Math.floor(n / kinds.length ** i) % 4]]));
    for (const id of "abcd")
      for (const over of "abcd") {
        saveList(listOf(spec));
        const store = createQuickActionsStore();
        const seen = (project) => {
          const own = entryFor(store, projects, project);
          return store.shownIn(own).map((a) => a.id);
        };
        const before = { web: seen("web"), mobile: seen("mobile") };
        store.moveAction(id, over, store.projectEntries(projects));
        const about = `${JSON.stringify(spec)}: ${id} to ${over}`;
        assert.equal(order(store).sort().join(""), "abcd", about);
        for (const [project, other] of [
          ["web", "mobile"],
          ["mobile", "web"],
        ]) {
          const list = before[project];
          const [from, to] = [list.indexOf(id), list.indexOf(over)];
          const same = Array.isArray(spec[id]) === Array.isArray(spec[over]);
          if (from < 0 || to < 0 || !same) continue;
          const expected = list.filter((x) => x !== id);
          expected.splice(to, 0, id);
          assert.deepEqual(seen(project), expected, about);
          // Without the moved one, nothing changes for the other project.
          const rest = (ids) => ids.filter((x) => x !== id);
          assert.deepEqual(rest(seen(other)), rest(before[other]), about);
          const passed = list.slice(Math.min(from, to), Math.max(from, to) + 1).filter((x) => x !== id);
          if (!passed.some((x) => before[other].includes(x))) assert.deepEqual(seen(other), before[other], about);
        }
      }
  }
});

test("a hidden action keeps its place among its neighbours, whether it is shown or not", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  const entries = store.projectEntries(projects);
  store.setHidden("review", entryFor(store, projects, "web"), true);
  store.moveAction("implement", "open-pr", entries);
  assert.deepEqual(order(store), ["review", "open-pr", "implement", "address-comments"]);
  assert.deepEqual(store.actions()[0].except, [WEB]);
  store.moveAction("review", "implement", entries);
  assert.deepEqual(order(store), ["open-pr", "implement", "review", "address-comments"]);
});

test("a project saved under its key from before it had a remote is still the same project", () => {
  const projects = fakeProjects();
  projects[3].repositoryIdentity = { canonicalKey: "github.com/acme/notes", displayName: "acme/notes" };
  const { store } = client({ projects }).internals;
  saveList(
    listOf({
      old: [{ key: "project:env:notes", name: "notes" }],
      now: [{ key: "repo:github.com/acme/notes", name: "acme/notes" }],
    }),
  );
  store.moveAction("now", "old", store.projectEntries(projects));
  assert.deepEqual(order(store), ["now", "old"]);
});

test("all-projects actions come first wherever they are saved, as New branch lists them too", () => {
  const projects = fakeProjects();
  saveList(listOf({ w: [WEB], a: null, b: null }));
  const { store } = client({ projects }).internals;
  assert.deepEqual(idsIn(store, projects, "web"), ["a", "b", "w"]);
});

test("Restore default actions is offered when only the order was changed, and puts it back", () => {
  const projects = fakeProjects();
  const { store } = client({ projects }).internals;
  const entries = store.projectEntries(projects);
  store.saveAction({ id: "w1", label: "w1", prompt: "p", projects: [WEB] });
  store.saveAction({ id: "w2", label: "w2", prompt: "p", projects: [WEB] });
  store.moveAction("w2", "w1", entries);
  assert.equal(store.globalsChanged(), false, "not for the order of a project's own");
  store.moveAction("review", "implement", entries);
  assert.equal(store.globalsChanged(), true);
  store.restoreDefaults();
  assert.deepEqual(order(store), [...store.DEFAULT_ACTIONS.map((a) => a.id), "w2", "w1"]);
});

test("Alt with an arrow moves the row within its group and says its new place", () => {
  const projects = fakeProjects();
  const c = client({ projects });
  const { store } = c.internals;
  for (const id of ["w1", "w2"]) store.saveAction({ id, label: id, prompt: "p", projects: [WEB] });
  const panel = () => c.internals.QuickActions({ environmentId: "env", threadId: "t", projectId: "web" });
  const press = (id, key, more) => {
    const event = { key, altKey: true, preventDefault: () => (event.used = true), stopPropagation() {}, ...more };
    elementsOf(panel(), (n) => n.props["data-t3code-extras-action"] === id)[0].props.onKeyDown(event);
    return Boolean(event.used);
  };
  const said = () => elementsOf(panel(), (n) => "data-t3code-extras-said" in n.props)[0].props.children;
  assert.equal(said(), "");
  press("implement", "ArrowDown");
  assert.equal(said(), "Implement: 2 of 4");
  press("w1", "ArrowUp"); // the first of its group: stays there
  press("address-comments", "ArrowDown");
  assert.deepEqual(order(store), ["review", "implement", "open-pr", "address-comments", "w1", "w2"]);
  press("w1", "ArrowDown");
  assert.equal(said(), "w1: 2 of 2");
  assert.deepEqual(order(store).slice(-2), ["w2", "w1"]);
  for (const more of [{ altKey: false }, { metaKey: true }, { shiftKey: true }])
    assert.equal(press("w1", "ArrowUp", more), false, "other keys are left alone");
  assert.equal(press("w1", "Enter"), false);
});
