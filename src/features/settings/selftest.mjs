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
// For an async `fn`, use withStorageAsync.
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

export async function withStorageAsync(fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    return await fn(data);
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

export async function selfTest(
  patchedSource,
  plan,
  switches,
  { restartAvailable = true, reviewsAvailable = false } = {},
) {
  const report = [];
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one section on the Labs page");
  report.push(`emitted code: ${inserted} inserted section wired correctly`);

  withStorage((storage) => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const section = client.internals.Extras();
    assert.equal(section.type.name, "Section", "T3's settings section");
    assert.equal(section.props.title, "T3 Code Extras");
    const switchRows = (children) => children.slice(0, -1).filter((row) => row.key !== "review-options");
    const rows = switchRows(section.props.children);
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
      switchOf(switchRows(client.internals.Extras().props.children)[index]).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], false, "the flag is saved");
      const after = switchRows(client.internals.Extras().props.children);
      assert.equal(switchOf(after[index]).props.checked, false, "the switch shows it");
      for (const [i, row] of after.entries())
        if (i !== index) assert.equal(switchOf(row).props.checked, switches[i].available, "others unchanged");
      switchOf(after[index]).props.onCheckedChange(true);
      assert.equal(JSON.parse(storage.get(STORAGE_KEY))[id], true);
      report.push("switching: ok");
    }
  });

  if (reviewsAvailable) report.push(...(await selfTestReviewOptions(patchedSource, plan)));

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

// The review reminders' options under their switch: saved in the review settings, the projects and
// working hours from the review service (a stand-in for fetch).
export async function selfTestReviewOptions(patchedSource, plan) {
  const report = [];
  const status = {
    t3codeExtrasReviews: 1,
    gh: true,
    hours: { found: true, timeZone: "Europe/London", workingHours: { monday: "09:00-17:00", tuesday: "09:00-17:00" } },
    projects: [
      { key: "a", root: "/work/storefront", repo: "acme/storefront", error: null, source: "origin/development" },
      { key: "b", root: "/work/billing", repo: null, error: { message: "worky.json has an error on line 3" } },
    ],
  };
  const fetch = async (url) => {
    assert.match(String(url), /\/reviews\/status$/);
    return new Response(JSON.stringify(status), { headers: { "content-type": "application/json" } });
  };
  await withFetch(fetch, () =>
    withStorageAsync(async (storage) => {
      const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      const children = client.internals.Extras().props.children;
      const at = children.findIndex((row) => row.key === "review-options");
      assert.equal(children[at - 1]?.key, "review-reminders", "the options come right under their switch");
      await client.internals.loadReviewStatus();
      const { ReviewOptions } = client.internals;
      const options = ReviewOptions();
      const rows = options.props.children.filter((child) => child.type?.name === "Row");
      const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
      for (const key of [
        "projects",
        "style",
        "team",
        "mine",
        "popups",
        "popupsReviews",
        "popupsMine",
        "warnMinutes",
        "hours",
        "intervalMinutes",
      ])
        assert.ok(byKey[key], `a ${key} row`);
      assert.match(
        byKey.projects.props.description,
        /1 project found: acme\/storefront \(worky\.json from origin\/development\) · 1 with a worky.json error/,
      );
      assert.match(byKey.hours.props.description, /Mon–Fri 09:00–17:00 · Europe\/London\. In use: Worky's VS Code/);
      assert.equal(byKey.hours.props["data-t3code-extras-hours-source"], "vscode");
      // Four previews; picking one saves it.
      const previews = byKey.style.props.children.props.children;
      assert.deepEqual(
        previews.map((p) => p.key),
        ["stripe", "deadline", "pill", "bar"],
      );
      previews[2].props.onClick();
      assert.equal(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).style, "pill");
      const interval = byKey.intervalMinutes.props.control;
      assert.equal(interval.props.value, 5, "GitHub is checked every 5 minutes by default");
      interval.props.onChange(1);
      assert.equal(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).intervalMinutes, 1);
      // Working hours set here: checked as typed, saved when every field is valid, then in use.
      const saved = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
      const { editHours, resetHours, getDraft, effectiveHours } = client.internals;
      const base = effectiveHours(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")), {
        hours: status.hours,
      });
      assert.deepEqual(base.workingHours.monday, "09:00-17:00");
      assert.equal(base.workingHours.wednesday, "09:00-17:00", "a day Worky doesn't name keeps the default");
      editHours(base, "friday", "9-5");
      assert.match(getDraft().errors.friday, /Friday: "9-5" is not a time range like 09:00-17:00/);
      assert.equal(saved(), null, "not saved while invalid");
      editHours(base, "friday", "09:00-12:00, 13:00-15:00");
      assert.deepEqual(getDraft().errors, {});
      assert.equal(saved().workingHours.friday, "09:00-12:00, 13:00-15:00");
      assert.equal(saved().timeZone, "Europe/London");
      editHours(base, "timeZone", "Mars/Olympus");
      assert.match(getDraft().errors.timeZone, /not a time zone/);
      editHours(base, "timeZone", "Asia/Tokyo");
      assert.equal(saved().timeZone, "Asia/Tokyo");
      const labs = Object.fromEntries(
        ReviewOptions()
          .props.children.filter((child) => child.type?.name === "Row")
          .map((row) => [row.key, row]),
      ).hours;
      assert.equal(labs.props["data-t3code-extras-hours-source"], "labs");
      assert.match(labs.props.description, /Fri 09:00–12:00, 13:00–15:00 · Asia\/Tokyo\. In use: set here/);
      const editor = labs.props.children;
      assert.equal(editor.type.name, "HoursEditor");
      resetHours();
      assert.equal(saved(), null, "reset: Worky's settings again");
      assert.equal(getDraft(), null);
      switchOf(byKey.mine).props.onCheckedChange(false);
      assert.equal(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).mine, false);
      // Review reminders switched off: no options.
      storage.set(STORAGE_KEY, JSON.stringify({ "review-reminders": false }));
      const off = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
      assert.equal(off.internals.ReviewOptions(), null);
    }),
  );
  report.push("review reminders' options: ok");
  return report;
}
