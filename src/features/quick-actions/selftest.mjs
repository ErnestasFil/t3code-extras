// Self-test of a patched chat chunk with the Quick actions block. `apply` writes nothing unless it
// passes. It runs the emitted client with stand-ins for React, the composer's draft store and the
// page, and checks the actions, saving, the block and sending (including when T3 refuses a message).
import assert from "node:assert/strict";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT } from "./locate.mjs";

const jsx = (type, props, key) => ({ type, props, key });
const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: () => {},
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

// A composer form that behaves like T3's: its text box shows the store's prompt only after a render
// (`renderDelay`), and the send handler submits a copy of the prompt that is updated `refLag` after
// that render (T3 keeps it in a ref updated by an effect). `submitted` records what was sent.
// accept: T3 takes the message and clears the composer; visible: the composer is on screen.
export function fakeComposer(store, target, { accept = true, visible = true, renderDelay = 20, refLag = 10 } = {}) {
  const key = store.key(target);
  let shown = store.drafts[key]?.prompt ?? "";
  let submittedCopy = shown;
  store.listen((changed) => {
    if (changed !== key) return;
    const value = store.drafts[key]?.prompt ?? "";
    setTimeout(() => {
      shown = value;
      setTimeout(() => (submittedCopy = value), refLag);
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

export function loadClient(patchedSource, plan, store) {
  const b = plan.bindings;
  const stubs = new Map([
    [b.jsx, { jsx, jsxs: jsx }],
    [b.React, fakeReact],
    [b.Section, function Section() {}],
    [b.store, store],
    [b.ReactDOM, null],
  ]);
  return evaluatePrelude(patchedSource, CLIENT, stubs);
}

export async function selfTest(patchedSource, plan) {
  const report = [];
  report.push(`emitted code: ${checkInsertedProps(patchedSource, CLIENT)} inserted block wired correctly`);
  await withStorage(async (storage) => {
    let store = fakeDraftStore();
    let client = loadClient(patchedSource, plan, store);
    const { DEFAULT_ACTIONS, STORAGE_KEY } = client.internals;
    assert.deepEqual(client.internals.actions(), DEFAULT_ACTIONS, "defaults until the list is changed");

    // add, edit, remove, restore; saved for the next start (a new client = app restart)
    client.internals.saveAction({ id: "custom-1", label: "  Deploy  ", prompt: "deploy it" });
    client.internals.saveAction({ id: "review", label: "Review", prompt: "my own review prompt" });
    client.internals.removeAction("open-pr");
    client = loadClient(patchedSource, plan, store);
    const labels = client.internals.actions().map((a) => a.label);
    assert.deepEqual(labels, ["Implement", "Review", "Address PR comments", "Deploy"], "changes kept after a restart");
    assert.equal(client.internals.actions().find((a) => a.id === "review").prompt, "my own review prompt");
    client.internals.restoreDefaults();
    assert.equal(storage.has(STORAGE_KEY), false, "restoring the defaults removes the saved list");
    storage.set(STORAGE_KEY, JSON.stringify({ actions: [{ id: 1 }, null, { id: "ok", label: "Ok", prompt: "p" }] }));
    client = loadClient(patchedSource, plan, store);
    assert.deepEqual(
      client.internals.actions().map((a) => a.id),
      ["ok"],
      "broken saved entries are ignored",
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

    // sending
    const target = { environmentId: "env", threadId: "t1" };
    const sendWith = async (initial, options = {}) => {
      const draftStore = fakeDraftStore(initial);
      const composer = fakeComposer(draftStore, target, options);
      const sender = loadClient(patchedSource, plan, draftStore);
      const result = await sender.internals.send(target, "hello world", {
        doc: composer.doc,
        win: composer.win,
        showTimeout: 400,
        sendTimeout: 300,
      });
      return { result, composer, draftStore };
    };
    // T3's copy of the text lags the screen by more than two looks (50 ms each): submitting as soon as the
    // composer shows the prompt would send the old, empty text.
    let run = await sendWith({}, { refLag: 120 });
    assert.deepEqual(run.result, { sent: true });
    assert.deepEqual(run.composer.form.submitted, ["hello world"], "the prompt, not the text from before T3 caught up");
    assert.equal(run.composer.form.reloadPrevented, true, "the browser's own form submission is blocked");

    run = await sendWith({ "env/t1": "my private notes" });
    assert.equal(run.result.sent, false);
    assert.deepEqual(run.composer.form.submitted, [], "a draft in the composer is never sent along");
    assert.equal(run.draftStore.drafts["env/t1"].prompt, "my private notes", "and left as it was");

    run = await sendWith({ "env/t1": { prompt: "", images: [{ id: "screenshot" }] } });
    assert.equal(run.result.sent, false, "pasted images count as a draft too");
    assert.deepEqual(run.composer.form.submitted, []);

    run = await sendWith({}, { accept: false });
    assert.deepEqual(run.result, { sent: false, unconfirmed: true });
    assert.equal(run.composer.form.submitted.length, 1, "submitted once, never again");
    assert.equal(
      run.draftStore.drafts["env/t1"].prompt,
      "hello world",
      "an unconfirmed send leaves the composer alone",
    );

    run = await sendWith({}, { visible: false });
    assert.equal(run.result.sent, false);
    assert.deepEqual(run.composer.form.submitted, [], "no composer on screen: nothing is submitted");
    assert.equal(run.draftStore.drafts["env/t1"].prompt, "", "and the prompt is taken out again");

    const draftStore = fakeDraftStore();
    const composer = fakeComposer(draftStore, "draft-1");
    const result = await loadClient(patchedSource, plan, draftStore).internals.send("draft-1", "x y z", {
      doc: composer.doc,
      win: composer.win,
      sendTimeout: 300,
    });
    assert.equal(result.sent, true, "a new (draft) thread");
    report.push("sending: ok");
  });
  return report;
}
