import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createQuickActionsClient } from "../../src/features/quick-actions/client.js";
import { fakeComposer, fakeDraftStore } from "../../src/features/quick-actions/selftest.mjs";

const jsx = (type, props, key) => ({ type, props, key });
const fakeReact = { useSyncExternalStore: (_s, get) => get(), useEffect: () => {}, Component: class {} };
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

function client({ store = fakeDraftStore(), on = true, Section = function Section() {} } = {}) {
  return createQuickActionsClient(
    () => ({ jsx, jsxs: jsx, React: fakeReact, Section, store, ReactDOM: null }),
    flagsWith(on),
  );
}

test("the default actions are generic and complete", () => {
  const { DEFAULT_ACTIONS } = client().internals;
  assert.deepEqual(
    DEFAULT_ACTIONS.map((a) => a.label),
    ["Implement", "Review", "Open PR", "Address PR comments"],
  );
  for (const action of DEFAULT_ACTIONS) assert.ok(action.prompt.length > 80, `${action.label} has a real prompt`);
});

test("actions can be added, edited, removed and restored, and survive a restart", () => {
  let c = client();
  c.internals.saveAction({ id: "custom-1", label: "", prompt: "p" });
  assert.equal(c.internals.actions().at(-1).label, "Untitled", "an empty name gets a placeholder");
  c.internals.saveAction({ id: "custom-1", label: "Deploy", prompt: "deploy" });
  c.internals.removeAction("implement");
  c = client();
  assert.deepEqual(
    c.internals.actions().map((a) => a.id),
    ["review", "open-pr", "address-comments", "custom-1"],
  );
  c.internals.restoreDefaults();
  assert.equal(client().internals.actions().length, 4);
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
    const implementPrompt = c.internals.DEFAULT_ACTIONS[0].prompt;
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

test("'Restore default actions' shows only after the list was changed", () => {
  const c = client();
  const hasRestore = () =>
    c.internals
      .QuickActions({ environmentId: "e", threadId: "t" })
      .props.children.props.children.some((r) => r?.props?.children === "Restore default actions");
  assert.equal(hasRestore(), false);
  c.internals.removeAction("implement");
  assert.equal(hasRestore(), true);
});

test("the editor offers Reset only for a changed default action, and Remove for existing ones", () => {
  const c = client();
  const buttonsOf = (editing) => {
    c.internals.setState({ editing });
    const dialog = c.internals.Editor();
    const footer = dialog.props.children.props.children.at(-1);
    const labels = [];
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "button") labels.push(node.props.children);
      for (const child of [].concat(node.props?.children ?? [])) collect(child);
    };
    collect(footer);
    return labels;
  };
  const review = c.internals.DEFAULT_ACTIONS.find((a) => a.id === "review");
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
    buttons({ environmentId: "e", threadId: "t" }).every((b) => !b.disabled),
    "no store: nothing locked",
  );
  globalThis.__t3xSetupLockStore = createSetupLockStore();
  try {
    globalThis.__t3xSetupLockStore.set({ threadId: "t", draftId: "d1", environmentId: "e" });
    for (const props of [{ environmentId: "e", threadId: "t" }, { draftId: "d1" }]) {
      const locked = buttons(props);
      assert.ok(
        locked.every((b) => b.disabled && /Running setup/.test(b.title)),
        JSON.stringify(props),
      );
      await locked[0].onClick();
      assert.deepEqual(c.internals.getState().status, {}, "a click sends nothing");
    }
    assert.ok(
      buttons({ environmentId: "e", threadId: "other" }).every((b) => !b.disabled),
      "other threads aren't",
    );
    globalThis.__t3xSetupLockStore.release("t");
    assert.ok(
      buttons({ environmentId: "e", threadId: "t" }).every((b) => !b.disabled),
      "unlocked",
    );
  } finally {
    delete globalThis.__t3xSetupLockStore;
  }
});
