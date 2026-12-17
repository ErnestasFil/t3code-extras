// Self-test of the patched Labs chunk. `apply` writes nothing unless it passes.
//
// Runs the emitted client with stand-ins for React and T3's section, row and switch, and checks that
// every feature gets a row whose switch reads and writes that feature's flag, and that the restart
// row reads and saves its setting through the main process (a stand-in for fetch).
import assert from "node:assert/strict";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT } from "./locate.mjs";

const STORAGE_KEY = "t3code-extras:features:v1";

const jsx = (type, props, key) => ({ type, props, key });
const component = (name) => Object.defineProperty(function () {}, "name", { value: name });

export const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: () => {},
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};

export function pageStubs(bindings) {
  return new Map([
    [bindings.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [bindings.React, fakeReact],
    [bindings.Section, component("Section")],
    [bindings.Row, component("Row")],
    [bindings.Switch, component("Switch")],
  ]);
}

// Runs `fn(storage)` with an in-memory localStorage (and no window, so flag changes apply at once).
export function withStorage(fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    return fn(data);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
}

export const switchOf = (row) => row.props.control;

// A main process keeping the restart setting: answers GET and POST like the update service.
export function fakeSettingsService(initial = { autoRestart: false }) {
  const saved = { ...initial };
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method, header: options.headers?.["x-t3code-extras"] });
    if (options.method === "POST") Object.assign(saved, JSON.parse(options.body));
    return new Response(JSON.stringify({ t3codeExtrasSettings: 1, ...saved }), {
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, saved, requests };
}

export async function withFetch(fetch, fn) {
  const saved = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = saved;
  }
}

export async function selfTest(patchedSource, plan, switches, { restartAvailable = true } = {}) {
  const report = [];
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one section on the Labs page");
  report.push(`emitted code: ${inserted} inserted section wired correctly`);

  withStorage((storage) => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const section = client.internals.Extras();
    assert.equal(section.type.name, "Section", "T3's settings section");
    assert.equal(section.props.title, "T3 Code Extras");
    const rows = section.props.children.slice(0, -1);
    assert.deepEqual(
      rows.map((row) => row.key),
      switches.map((item) => item.id),
      "a row per feature",
    );
    assert.equal(section.props.children.at(-1).key, "auto-restart", "then the restart row");
    for (const [index, row] of rows.entries()) {
      const item = switches[index];
      assert.equal(row.type.name, "Row", "T3's settings row");
      assert.ok(row.props.title && row.props.description, `${item.id}: a title and a description`);
      const control = switchOf(row);
      assert.equal(control.type.name, "Switch", "T3's switch");
      assert.equal(control.props.checked, item.available, `${item.id}: on by default when available`);
      assert.equal(control.props.disabled, !item.available);
      assert.equal(Boolean(row.props.status), !item.available, `${item.id}: a note only when unavailable`);
    }
    report.push(`rows: ${rows.length} switches`);

    // Turning one off saves its flag and the row follows; the other switches stay on.
    const index = switches.findIndex((item) => item.available);
    if (index >= 0) {
      const { id } = switches[index];
      switchOf(client.internals.Extras().props.children[index]).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], false, "the flag is saved");
      const after = client.internals.Extras().props.children.slice(0, -1);
      assert.equal(switchOf(after[index]).props.checked, false, "the switch shows it");
      for (const [i, row] of after.entries())
        if (i !== index) assert.equal(switchOf(row).props.checked, switches[i].available, "others unchanged");
      switchOf(after[index]).props.onCheckedChange(true);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], true);
      report.push("switching: ok");
    }
  });

  // The restart row: read from and saved by the main process (when its service was patched in).
  if (!restartAvailable) return report;
  const service = fakeSettingsService();
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const { RestartRow, loadTool, saveAutoRestart } = client.internals;
    assert.equal(switchOf(RestartRow()).props.disabled, true, "disabled until the main process answered");
    await loadTool();
    assert.equal(switchOf(RestartRow()).props.checked, false, "off by default");
    await saveAutoRestart(true);
    assert.equal(service.saved.autoRestart, true, "saved by the main process");
    assert.equal(switchOf(RestartRow()).props.checked, true);
    assert.ok(service.requests.every((r) => r.url.endsWith("/settings") && r.header === "1"));
  });
  report.push("restart setting: ok");
  return report;
}
