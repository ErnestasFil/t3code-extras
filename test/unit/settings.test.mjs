// The "T3 Code Extras" section in Settings > Labs, on a small stand-in for T3 Code's Labs chunk (the
// real chunk is covered by test/app/settings.test.mjs when the app is installed).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { SWITCHES, buildSettingsPatch } from "../../src/features/settings/index.mjs";
import { CLIENT, planSettings } from "../../src/features/settings/locate.mjs";
import {
  fakeSettingsService,
  pageOn,
  pageStubs,
  switchOf,
  withFetch,
  withStorage,
} from "../../src/features/settings/selftest.mjs";
import { elements } from "../../src/features/review-reminders/selftest.mjs";

// The feature switches on the Overview tab.
const overviewRows = (client) =>
  pageOn(client, "overview")
    .flatMap((s) => s.rows)
    .filter((row) => row.props["data-t3code-extras-switch"]);

const ALL = ["usage", "quick-actions", "update-service", "update-notice", "review-service", "review-reminders"];

// T3's Labs page in miniature: its section (R), row (B), plain switch (W) and scoped switch (F),
// one row rendering each, and the page (L) around the Beta section. `page` replaces the page.
const chunk = ({
  page = "return (0, K.jsx)(L, { children: (0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [(0, K.jsx)(A, {}), (0, K.jsx)(S, {})] }) });",
  plainSwitch = true,
  scopedSwitch = true,
  row = true,
} = {}) => `
import { j as K, r as G } from "./react.js";
import { R, B, L } from "./settingsLayout.js";
import { W } from "./main.js";
import { F } from "./ScopedSwitch.js";
function A() {
  const [on, set] = (0, G.useState)(false);
  const control = ${plainSwitch ? "(0, K.jsx)(W, { checked: on, onCheckedChange: set })" : "null"};
  return ${row ? "(0, K.jsx)(B, { title: `A`, description: `About A`, control })" : "null"};
}
function S() {
  const u = ${scopedSwitch ? "(0, K.jsx)(F, { settingKeys: [`s`], checked: true, onCheckedChange: () => {} })" : "null"};
  return ${row ? "(0, K.jsx)(B, { title: `S`, description: `About S`, control: u })" : "null"};
}
function Page() {
  ${page}
}
`;

afterEach(() => delete globalThis.window);

test("the section goes right after T3's Beta section, inside the Labs page", () => {
  const { edits, bindings, page } = planSettings(chunk());
  assert.deepEqual(bindings, {
    useNavigate: null,
    jsx: "K",
    React: "G",
    Section: "R",
    Row: "B",
    Switch: "W",
    scopedSwitch: false,
    PageWrapper: "L",
  });
  assert.equal(page, "L");
  const source = chunk();
  const patched = [...edits].reverse().reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), source);
  assert.ok(
    patched.includes(
      "(0, K.jsx)(L, { children: (0,K.jsxs)(K.Fragment,{children:[(0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [(0, K.jsx)(A, {}), (0, K.jsx)(S, {})] }),(0,K.jsx)(__t3xSettings.Section,{})]}) })",
    ),
    patched,
  );
});

test("a section kept in a local first (memoized) is found too", () => {
  const page =
    "let v = (0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] }); return (0, K.jsx)(L, { children: v });";
  const { edits } = planSettings(chunk({ page }));
  assert.equal(edits[0].start, chunk({ page }).indexOf("children: v") + "children: ".length);
});

test("without T3's plain switch its scoped switch is used, with no settings of its own", async () => {
  const { plan, code } = await buildSettingsPatch(chunk({ plainSwitch: false }), { built: ALL });
  assert.equal(plan.bindings.Switch, "F");
  assert.equal(plan.bindings.scopedSwitch, true);
  withStorage(() => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    for (const row of overviewRows(client)) assert.deepEqual(switchOf(row).props.settingKeys, []);
  });
});

test("refused when T3's settings parts or the page can't be found", () => {
  assert.throws(() => planSettings(chunk({ row: false })), /locate: the settings row component/);
  assert.throws(
    () => planSettings(chunk({ plainSwitch: false, scopedSwitch: false })),
    /locate: the switch of the settings rows/,
  );
  assert.throws(
    () => planSettings(chunk({ page: "return (0, K.jsx)(`div`, { id: `x`, title: `y`, children: null });" })),
    /locate: the settings section component/,
  );
  // The section exists elsewhere, but no page holds it.
  const loose = "return [(0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] })];";
  assert.throws(() => planSettings(chunk({ page: loose })), /Labs page around its settings section found 0x/);
  // Two pages: which one is Labs is unclear, so nothing is patched.
  const section = "(0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] })";
  const twice = `return [(0, K.jsx)(L, { children: ${section} }), (0, K.jsx)(L, { children: ${section} })];`;
  assert.throws(() => planSettings(chunk({ page: twice })), /found 2x/);
});

test("a row per feature; a feature not applied to this build is off, disabled and says so", async () => {
  const { plan, code, report } = await buildSettingsPatch(chunk(), {
    built: ["quick-actions", "update-service", "update-notice"],
  });
  assert.ok(report.includes("switching: ok"), report.join("\n"));
  withStorage(() => {
    const rows = overviewRows(evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)));
    const byId = Object.fromEntries(rows.map((row) => [row.props["data-t3code-extras-switch"], row]));
    for (const id of ["usage-accounts", "usage-ranges"]) {
      assert.equal(switchOf(byId[id]).props.checked, false);
      assert.equal(switchOf(byId[id]).props.disabled, true);
      assert.match(byId[id].props.status, /Not added to this T3 Code version/);
    }
    assert.equal(switchOf(byId["quick-actions"]).props.checked, true);
    assert.equal(byId["quick-actions"].props.status, null);
  });
  // The update notice needs both of its patches.
  const { code: half } = await buildSettingsPatch(chunk(), { built: ["usage", "quick-actions", "update-notice"] });
  withStorage(() => {
    const rows = overviewRows(evaluatePrelude(half, CLIENT, pageStubs(plan.bindings)));
    assert.equal(
      switchOf(rows.find((row) => row.props["data-t3code-extras-switch"] === "update-notice")).props.disabled,
      true,
    );
  });
});

test("a switch reaches the features in other chunks right away, and follows changes made elsewhere", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  // One window shared by the chunks, as in the app.
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    dispatchEvent: (event) => (listeners.get(event.type) ?? []).forEach((fn) => fn(event)),
  };
  withStorage(() => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const quickActionsChunk = createFeatureFlags();
    let notified = 0;
    quickActionsChunk.subscribe(() => notified++);
    const row = () => overviewRows(client).find((r) => r.props["data-t3code-extras-switch"] === "quick-actions");

    switchOf(row()).props.onCheckedChange(false);
    assert.equal(quickActionsChunk.isEnabled("quick-actions"), false, "the feature's chunk sees it");
    assert.equal(notified, 1, "and re-renders");

    quickActionsChunk.setEnabled("quick-actions", true);
    assert.equal(switchOf(row()).props.checked, true, "the section follows");
  });
});

test("every switch is a flag its feature reads, and every feature flag has a switch", () => {
  const sources = ["usage", "quick-actions", "update-notice", "review-reminders"].map((dir) =>
    fs.readFileSync(new URL(`../../src/features/${dir}/client.js`, import.meta.url), "utf8"),
  );
  // The constants the clients pass to flags.isEnabled / useFlag / whenEnabled, and their values.
  const flagIds = sources.flatMap((source) =>
    [...source.matchAll(/(?:isEnabled|useFlag|whenEnabled)\(([A-Z]+)\b/g)].map(
      ([, name]) => source.match(new RegExp(`const ${name} = "([a-z-]+)";`))[1],
    ),
  );
  assert.deepEqual(SWITCHES.map((s) => s.id).sort(), [...new Set(flagIds)].sort());
});

test("an error in the section hides only the section", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage(() => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const element = client.Section({});
    assert.equal(element.props.component, client.internals.Page);
    const Boundary = element.type;
    assert.deepEqual(Boundary.getDerivedStateFromError(new Error("x")), { failed: true });
    const boundary = new Boundary(element.props);
    boundary.state = { failed: true };
    assert.equal(boundary.render(), null);
  });
});

const modeOf = (row) => row.props.control.props;
// A segmented control's choice, clicked.
const pick = (control, value) =>
  control.props.children.find((button) => button.props["data-value"] === String(value)).props.onClick();

test("the restart row: disabled without the update service, in a browser, and shows a failed save", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ["usage", "quick-actions", "update-notice"] });
  const without = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
  assert.equal(modeOf(without.RestartRow())["aria-disabled"], true);
  assert.match(without.RestartRow().props.status, /Not added to this T3 Code version/);

  const { code: full } = await buildSettingsPatch(chunk(), { built: ALL });
  // T3's own handler answers an unknown path with its index page: no service there.
  const page = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  await withFetch(page, async () => {
    const client = evaluatePrelude(full, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    assert.equal(modeOf(client.RestartRow())["aria-disabled"], true);
    assert.match(client.RestartRow().props.status, /Only in the T3 Code desktop app/);
  });

  const service = fakeSettingsService({ restartMode: "auto" });
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(full, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    assert.equal(modeOf(client.RestartRow())["data-value"], "auto", "reads the saved setting");
    assert.equal(client.RestartRow().props.status, null);
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await withFetch(offline, () => client.saveRestart({ restartMode: "never" }));
    const row = client.RestartRow();
    assert.equal(modeOf(row)["data-value"], "auto", "back to what is saved");
    assert.match(row.props.status, /Could not save: fetch failed/);
  });
});

test("the restart row: an older main process with only the switch is read as Automatically or Never", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  for (const [autoRestart, mode] of [
    [true, "auto"],
    [false, "never"],
  ]) {
    const service = fakeSettingsService({ autoRestart });
    await withFetch(service.fetch, async () => {
      const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
      await client.loadTool();
      assert.equal(modeOf(client.RestartRow())["data-value"], mode);
    });
  }
});

test("the restart row: how, then for Automatically the idle time, a time window and how long to keep trying", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const service = fakeSettingsService({ restartMode: "auto" });
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    const controls = () =>
      Object.fromEntries(
        elements(client.RestartRow().props.children)
          .filter((e) => e.props?.["data-t3code-extras-restart"])
          .map((e) => [e.props["data-t3code-extras-restart"], e]),
      );
    assert.deepEqual(Object.keys(controls()), ["restartIdleMinutes", "restartWindow", "restartGiveUpHours"]);
    assert.deepEqual(
      controls().restartIdleMinutes.props.children.map((o) => o.props["data-value"]),
      ["3", "5", "10", "30"],
    );
    assert.equal(controls().restartIdleMinutes.props["data-value"], "3", "today's 3 minutes by default");
    assert.equal(controls().restartGiveUpHours.props["data-value"], "1", "today's hour by default");
    pick(controls().restartIdleMinutes, 10);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.saved.restartIdleMinutes, 10, "a number, not a string");
    pick(controls().restartWindow, "custom");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.saved.restartWindow, "custom");
    const c = controls();
    assert.ok(c.restartWindowFrom && c.restartWindowTo, "a from–to range");
    c.restartWindowFrom.props.onChange({ target: { value: "7:00" } });
    c.restartWindowFrom.props.onChange({ target: { value: "22:30" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.saved.restartWindowFrom, "22:30", "only a valid time is saved");
    pick(controls().restartWindow, "outside-working-hours");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.saved.restartWindow, "outside-working-hours");
    assert.equal(typeof service.saved.restartWorkingHours?.timeZone, "string", "the working hours are copied");
    assert.equal(service.saved.restartWorkingHours.workingHours.monday, "09:00-17:00");
    pick(client.RestartRow().props.control, "ask");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(service.saved.restartMode, "ask");
    assert.equal(client.RestartRow().props.children, null, "timing only for Automatically");
  });
});

test("the restart row shows what the background job is doing", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
  const now = new Date(2026, 11, 18, 15, 30).getTime();
  const since = new Date(2026, 11, 18, 14, 57).getTime();
  const auto = { restartMode: "auto" };
  const text = (values, state) => client.restartStateText(values, state, now);
  assert.equal(text(auto, { needed: false }), null);
  assert.equal(text(auto, null), null);
  const pending = text(auto, { needed: true, pendingSince: since, waiting: "you are using T3 Code" });
  assert.match(pending, /^Restart pending since .*57.* — waiting until you're idle\.$/);
  assert.match(text(auto, { needed: true, pendingSince: since, waiting: "threads are running" }), /threads to finish/);
  assert.match(
    text(auto, { needed: true, pendingSince: since, waiting: "it waits until your working hours are over" }),
    /— waiting until your working hours are over\.$/,
  );
  assert.match(text(auto, { needed: true, waiting: "it waits for 18:00–08:00" }), /— waiting for 18:00–08:00\.$/);
  assert.equal(
    text({ ...auto, restartGiveUpHours: 24 }, { needed: true, gaveUp: true }),
    "Gave up after trying for a day: restart T3 Code to load the new extras.",
  );
  assert.match(text({ restartMode: "ask" }, { needed: true, gaveUp: true }), /restart it to load/);
  assert.match(text({ restartMode: "never" }, { needed: true }), /restart it to load/);
  assert.match(
    text(
      { restartMode: "ask" },
      { needed: true, pendingSince: since, waiting: "you chose Later", askAgainAt: now + 1 },
    ),
    /you chose Later; asking again at/,
  );
});

test("the restart row warns when it restarts but the background job that restarts T3 Code isn't installed", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const service = fakeSettingsService({ restartMode: "auto", launchAgent: false });
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    assert.match(client.RestartRow().props.status, /background job .* isn't installed/);
    await client.saveRestart({ restartMode: "never" });
    assert.equal(client.RestartRow().props.status, null, "nothing to warn about with Never");
  });
});

test("working hours editor: a time zone and a field per day, errors shown as typed, reset", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage((storage) => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const { HoursEditor, effectiveHours, editHours } = client.internals;
    const base = effectiveHours({ hours: null }, { hours: { found: false } });
    assert.equal(base.source, "default");
    assert.equal(base.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone, "the system's zone by default");
    const all = (node, out = []) => {
      if (Array.isArray(node)) node.forEach((n) => all(n, out));
      else if (node && typeof node === "object" && "props" in node) {
        out.push(node);
        all(node.props.children, out);
      }
      return out;
    };
    let editor = all(HoursEditor({ base, vscodeFound: false }));
    assert.equal(editor.filter((e) => e.type === "input").length, 7, "Mon–Sun");
    const select = editor.find((e) => e.type === "select");
    assert.ok(select.props.children.some((o) => o.props.value === "UTC"));
    const reset = editor.find((e) => e.type === "button");
    assert.equal(reset.props.children, "Reset to default");
    assert.equal(reset.props.disabled, true, "nothing to reset");
    editor
      .find((e) => e.props["aria-label"] === "Saturday working hours")
      .props.onChange({ target: { value: "10:00-" } });
    editor = all(HoursEditor({ base, vscodeFound: true }));
    assert.match(editor.find((e) => e.props.role === "alert").props.children, /Saturday: "10:00-" is not a time range/);
    assert.equal(editor.find((e) => e.type === "button").props.children, "Reset to Worky's settings");
    assert.equal(editor.find((e) => e.type === "button").props.disabled, false);
    editHours(base, "saturday", "10:00-14:00");
    const saved = JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
    assert.equal(saved.workingHours.saturday, "10:00-14:00");
    assert.equal(saved.workingHours.monday, "09:00-17:00");
    for (const day of ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]) editHours(base, day, "");
    assert.match(client.internals.getDraft().errors.all, /Every day is a day off/);
    editHours(base, "sunday", "08:00-24:00");
    assert.deepEqual(client.internals.getDraft().errors, {});
  });
});
