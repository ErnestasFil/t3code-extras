// The "T3 Code Extras" section in Settings > Labs, on a small stand-in for T3 Code's Labs chunk (the
// real chunk is covered by test/app/settings.test.mjs when the app is installed).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { SWITCHES, buildSettingsPatch, isLabsChunk } from "../../src/features/settings/index.mjs";
import { CLIENT, OWN_ROW, OWN_SWITCH, planSettings } from "../../src/features/settings/locate.mjs";
import {
  fakeSettingsService,
  pageOn,
  pageStubs,
  switchOf,
  withFetch,
  withStorageAsync,
  withStorage,
} from "../../src/features/settings/selftest.mjs";
import { elements } from "../../src/features/review-reminders/selftest.mjs";
import { createOwnRow, createOwnSwitch } from "../../src/features/settings/own-parts.js";
import { createPicker } from "../../src/features/settings/picker.js";
import { labsPage } from "../helpers/labs-page.mjs";

// The feature switches on the Overview tab.
const overviewRows = (client) =>
  pageOn(client, "overview")
    .flatMap((s) => s.rows)
    .filter((row) => row.props["data-t3code-extras-switch"]);

const ALL = [
  "usage",
  "quick-actions",
  "update-service",
  "update-notice",
  "review-service",
  "review-reminders",
  "new-branch",
  "new-branch-service",
  "pinned-drag",
];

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
    Link: null,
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

// Applies planSettings' edits, for looking at where our section goes.
const placed = (source, { edits } = planSettings(source)) =>
  [...edits].reverse().reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), source);
const SECTION = "(0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] })";
const WITH_OURS = `(0,K.jsxs)(K.Fragment,{children:[${SECTION},(0,K.jsx)(${CLIENT}.Section,{})]})`;

// T3's page container takes a banner since 0.1.18-nightly.20261223.6656.
test("small changes around T3's Beta section: ours still goes right after it, in T3's page", () => {
  for (const [what, page] of [
    ["another prop", "(0, K.jsx)(L, { banner: n, children: HERE })"],
    ["the props in another order", "(0, K.jsx)(L, { children: HERE, banner: n })"],
    ["a wrapper inside the page", "(0, K.jsx)(L, { children: (0, K.jsx)(`div`, { className: `x`, children: HERE }) })"],
    ["a wrapper around the page", "(0, K.jsx)(W, { fallback: n, children: (0, K.jsx)(L, { children: HERE }) })"],
  ]) {
    const source = chunk({ page: `return ${page.replace("HERE", SECTION)};` });
    assert.equal(planSettings(source).bindings.PageWrapper, "L", what);
    assert.ok(placed(source).includes(page.replace("HERE", WITH_OURS)), what);
  }
});

// Since 0.1.19-nightly.20261230.7019 the page also draws a section for hidden settings, a component of its own.
test("more than the Beta section on T3's page: ours goes below all of it, once", () => {
  const beta = SECTION.replace("children: []", "children: [(0, K.jsx)(S, {})]");
  const inline = "(0, K.jsx)(R, { ...o, children: (0, K.jsx)(S, {}) })";
  for (const [what, list, name = "beta"] of [
    ["a component after it", `[${beta}, (0, K.jsx)(A, {})]`],
    ["a component before it", `[(0, K.jsx)(A, {}), ${beta}]`],
    ["another section with rows", `[${beta}, ${inline}]`],
    ["a component after it, and T3 renamed the section", `[${beta}, (0, K.jsx)(A, {})]`, "labs"],
  ]) {
    const page = `(0, K.jsxs)(L, { banner: n, children: ${list} })`.replace("`beta`", `\`${name}\``);
    const source = `${chunk({ page: `return ${page};` })}export { Page as component };`;
    const { all, page: drawn } = labsPage(placed(source), { PageWrapper: "L", Section: "R" });
    assert.equal(all, 1, what);
    assert.equal(drawn.length, 3, what);
    assert.equal(drawn.at(-1), "ours", what);
    assert.equal(planSettings(source).bindings.PageWrapper, "L", what);
  }
});

test("when T3's page container can't be told for sure, the extras have no page of their own", () => {
  const pageOf = (page) => {
    const source = chunk({ page: `return ${page.replace("HERE", SECTION)};` });
    assert.ok(placed(source).includes(WITH_OURS), "still on the Labs page, right after the Beta section");
    return planSettings(source).bindings.PageWrapper;
  };
  // The only element around the section is the page, from whichever module.
  assert.equal(pageOf("(0, K.jsx)(W, { banner: n, children: HERE })"), "W");
  assert.equal(pageOf("(0, K.jsx)(`div`, { banner: n, children: HERE })"), null);
  // Two of the settings layout's components, or two of other modules: not guessed between.
  assert.equal(pageOf("(0, K.jsx)(L, { children: (0, K.jsx)(B, { children: HERE }) })"), null);
  assert.equal(pageOf("(0, K.jsx)(W, { children: (0, K.jsx)(F, { children: HERE }) })"), null);
});

test("two candidates for a settings part: the settings layout's own counts, otherwise ours is used", () => {
  const extra = (body) => chunk().replace("function Page()", `function Extra() { ${body} }\nfunction Page()`);
  const row = (type) => `return (0, K.jsx)(${type}, { description: \`x\`, control: null });`;
  assert.equal(planSettings(extra(row("W"))).bindings.Row, "B", "a component of another module isn't T3's row");
  assert.equal(planSettings(extra(row("L"))).bindings.Row, OWN_ROW);
  const control = "(0, K.jsx)(F, { checked: true, onCheckedChange: x })";
  const two = extra(`return (0, K.jsx)(B, { description: \`x\`, control: ${control} });`);
  assert.equal(planSettings(two).bindings.Switch, OWN_SWITCH);
  const section = "return (0, K.jsx)(L, { id: `beta`, title: `x`, children: null });";
  assert.throws(() => planSettings(extra(section)), /locate: T3's settings section on the Labs page found 2x/);
  // Another component with an id and a title is not the Beta section.
  assert.equal(planSettings(extra(section.replace("beta", "other"))).bindings.Section, "R");
});

test("a switch inside another element of the row's control is found", () => {
  const wrapped = chunk().replace(
    "(0, K.jsx)(W, { checked: on, onCheckedChange: set })",
    "(0, K.jsxs)(`div`, { children: [null, (0, K.jsx)(W, { checked: on, onCheckedChange: set })] })",
  );
  assert.equal(planSettings(wrapped).bindings.Switch, "W");
});

test("a section kept in a local first (memoized) is found too", () => {
  const page =
    "let v = (0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] }); return (0, K.jsx)(L, { children: v });";
  const { edits } = planSettings(chunk({ page }));
  assert.equal(edits[0].start, chunk({ page }).indexOf("children: v") + "children: ".length);
});

// Since 0.1.19-nightly.20261228.6911: <SettingsSection {...subsection("beta")}>, as T3's compiler writes it.
test("the Beta section with its id and title spread from a call is found", () => {
  const rows = "children: [(0, K.jsx)(A, {}), (0, K.jsx)(S, {})]";
  for (const [what, before, spread] of [
    [
      "kept by the compiler",
      "let e = c(3), t = z(), r; e[1] === t ? r = e[2] : (r = t(`beta`), e[1] = t, e[2] = r);",
      "r",
    ],
    ["in place", "let t = z();", "t(`beta`)"],
  ]) {
    const section = `(0, K.jsxs)(R, { ...${spread}, ${rows} })`;
    const source = chunk({ page: `${before} return (0, K.jsx)(L, { banner: n, children: ${section} });` });
    const { bindings } = planSettings(source);
    assert.deepEqual([bindings.Section, bindings.PageWrapper], ["R", "L"], what);
    const ours = `(0,K.jsxs)(K.Fragment,{children:[${section},(0,K.jsx)(${CLIENT}.Section,{})]})`;
    assert.ok(placed(source).includes(`{ banner: n, children: ${ours} }`), what);
    assert.ok(isLabsChunk(`${source}export { Page as component };`), what);
    // Another section's name, or two Beta sections of different kinds: skip.
    assert.throws(
      () => planSettings(source.replace("`beta`", "`other`")),
      /settings section on the Labs page found 0x/,
    );
    const two = source.replace(
      "function Page()",
      `function X() { let t = z(); return (0, K.jsx)(W, { ...t(\`beta\`), children: 1 }); }\nfunction Page()`,
    );
    assert.throws(() => planSettings(two), /settings section on the Labs page found 2x/);
  }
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

test("without T3's settings row or switch, our own are used and the page still works", async () => {
  for (const [without, name, own] of [
    [{ row: false }, "Row", OWN_ROW],
    [{ plainSwitch: false, scopedSwitch: false }, "Switch", OWN_SWITCH],
  ]) {
    const { plan, code, report } = await buildSettingsPatch(chunk(without), { built: ALL });
    assert.equal(plan.bindings[name], own);
    assert.ok(code.includes(`var ${own}=(`), own);
    assert.ok(report.includes("switching: ok"), report.join("\n"));
  }
  const jsx = (type, props) => ({ type, props });
  const row = createOwnRow(() => ({ jsx, jsxs: jsx }))({ title: "A", status: "Not added", control: "C", "data-x": 1 });
  assert.equal(row.props["data-x"], 1);
  const texts = JSON.stringify(row);
  for (const text of ["A", "Not added", "C"]) assert.ok(texts.includes(`"children":"${text}"`), text);
  const set = [];
  const ownSwitch = createOwnSwitch(() => ({ jsx }))({ checked: true, onCheckedChange: (on) => set.push(on) });
  ownSwitch.props.onClick();
  assert.deepEqual([ownSwitch.props["aria-checked"], set], [true, [false]]);
});

test("T3's section is found by its name or by the rows its route draws", () => {
  const named = `${chunk()}export { Page as component };`;
  const found = (source) => {
    const notes = [];
    const { bindings, page } = planSettings(source, { notes });
    return [bindings.Section, page, notes.filter((line) => line.includes("settings section")).join()];
  };
  assert.deepEqual(found(named), ["R", "L", ""]);
  for (const [from, to, missing] of [
    ["`beta`", "`early`", 'its name "beta"'],
    ["Page as component", "Page as view", "the settings rows its route draws"],
  ])
    assert.deepEqual(found(named.replace(from, to)), [
      "R",
      "L",
      `clues: T3's settings section on the Labs page found by 1 of 2 clues; missing: ${missing}`,
    ]);
});

test("refused when T3's settings section can't be found, or found twice", () => {
  assert.throws(
    () => planSettings(chunk({ page: "return (0, K.jsx)(`div`, { id: `x`, title: `y`, children: null });" })),
    /locate: T3's settings section on the Labs page found 0x/,
  );
  // No element holds the section: ours goes right after it, without a page of its own.
  const loose = "return [(0, K.jsxs)(R, { id: `beta`, title: `Beta`, children: [] })];";
  const plan = planSettings(chunk({ page: loose }));
  assert.equal(plan.bindings.PageWrapper, null);
  assert.ok(placed(chunk({ page: loose })).includes(`,(0,K.jsx)(${CLIENT}.Section,{})]})];`));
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

test("a feature T3 Code does by itself says so, without a switch, and its saved setting stays", async () => {
  const built = ALL.filter((id) => id !== "pinned-drag");
  const { plan, code } = await buildSettingsPatch(chunk(), { built, notNeeded: ["pinned-drag"] });
  withStorage((storage) => {
    createFeatureFlags().setEnabled("pinned-drag", false);
    const rows = () => overviewRows(evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)));
    const rowOf = (id) => rows().find((row) => row.props["data-t3code-extras-switch"] === id);
    assert.equal(switchOf(rowOf("pinned-drag")), null);
    assert.match(rowOf("pinned-drag").props.status, /^T3 Code does this by itself now/);
    switchOf(rowOf("quick-actions")).props.onCheckedChange(false);
    assert.deepEqual(JSON.parse(storage.get("t3code-extras:features:v1")), {
      "pinned-drag": false,
      "quick-actions": false,
    });
  });
  // Part of it not needed and part of it gone is still a feature that is missing.
  const { plan: half, code: partly } = await buildSettingsPatch(chunk(), { built: [], notNeeded: ["update-notice"] });
  withStorage(() => {
    const rows = overviewRows(evaluatePrelude(partly, CLIENT, pageStubs(half.bindings)));
    const row = rows.find((r) => r.props["data-t3code-extras-switch"] === "update-notice");
    assert.match(row.props.status, /Not added to this T3 Code version/);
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
  const sources = [
    "usage",
    "usage-projects",
    "quick-actions",
    "update-notice",
    "review-reminders",
    "new-branch",
    "pinned-drag",
  ].map((dir) => fs.readFileSync(new URL(`../../src/features/${dir}/client.js`, import.meta.url), "utf8"));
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
const pick = (control, value) => control.props.onChange(String(value));

test("the restart row: disabled without the update service, in a browser, and shows a failed save", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ["usage", "quick-actions", "update-notice"] });
  const without = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
  assert.equal(modeOf(without.RestartRow()).disabled, true);
  assert.match(without.RestartRow().props.status, /Not added to this T3 Code version/);

  const { code: full } = await buildSettingsPatch(chunk(), { built: ALL });
  // T3's own handler answers an unknown path with its index page: no service there.
  const page = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  await withFetch(page, async () => {
    const client = evaluatePrelude(full, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    assert.equal(modeOf(client.RestartRow()).disabled, true);
    assert.match(client.RestartRow().props.status, /Only in the T3 Code desktop app/);
  });

  const service = fakeSettingsService({ restartMode: "auto" });
  await withFetch(service.fetch, async () => {
    const client = evaluatePrelude(full, CLIENT, pageStubs(plan.bindings)).internals;
    await client.loadTool();
    assert.equal(modeOf(client.RestartRow()).value, "auto", "reads the saved setting");
    assert.equal(client.RestartRow().props.status, null);
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await withFetch(offline, () => client.saveRestart({ restartMode: "never" }));
    const row = client.RestartRow();
    assert.equal(modeOf(row).value, "auto", "back to what is saved");
    assert.match(row.props.status.props.children, /Could not save: fetch failed/);
    assert.equal(row.props.status.props.className, "text-xs text-destructive", "T3's own error line");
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
      assert.equal(modeOf(client.RestartRow()).value, mode);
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
      controls().restartIdleMinutes.props.options.map((o) => o.value),
      ["3", "5", "10", "30"],
    );
    assert.equal(controls().restartIdleMinutes.props.value, "3", "today's 3 minutes by default");
    assert.equal(controls().restartGiveUpHours.props.value, "1", "today's hour by default");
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

test("working hours editor: a searchable time zone, a switch and time pickers per day, errors, reset", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage((storage) => {
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const { HoursEditor, effectiveHours, editHours, getDraft } = client.internals;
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
    const saved = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
    const render = (vscodeFound = false) => all(HoursEditor({ base, vscodeFound }));
    const time = (editor, key) => editor.find((e) => e.props["data-t3code-extras-hours-time"] === key);
    const action = (editor, key) => editor.find((e) => e.props["data-t3code-extras-hours-action"] === key);
    const daySwitch = (editor, name) => editor.find((e) => e.props["aria-label"] === `${name}: a working day`);

    let editor = render();
    assert.equal(editor.filter((e) => e.type === "select" || e.type === "input").length, 0, "no native fields");
    assert.equal(editor.filter((e) => e.props["data-t3code-extras-hours-day"]).length, 7, "Mon–Sun");
    assert.equal(daySwitch(editor, "Monday").props.checked, true);
    assert.equal(daySwitch(editor, "Saturday").props.checked, false, "a day off is switched off");
    assert.equal(time(editor, "monday:0:start").props.value, "09:00");
    assert.equal(time(editor, "monday:0:end").props.value, "17:00");
    assert.equal(time(editor, "saturday:0:start"), undefined, "no times on a day off");
    assert.equal(action(editor, "reset").props.children, "Reset to default");
    assert.equal(action(editor, "reset").props.disabled, true, "nothing to reset");
    assert.equal(action(editor, "copy-monday").props.disabled, true, "Tue–Fri are already like Monday");

    // The time zone: the searchable picker, this Mac's zone pinned first, offsets, spaces for "_".
    const zone = editor.find((e) => e.props["data-t3code-extras-hours-time-zone"] !== undefined);
    assert.equal(zone.props.value, base.timeZone);
    const here = zone.props.options[0];
    assert.equal(here.value, base.timeZone);
    assert.equal(here.label, `${base.timeZone} (this Mac)`);
    const { filterOptions, itemsOf } = createPicker();
    const found = itemsOf(filterOptions(zone.props.options, "new york")).map((item) => item.value);
    assert.ok(found.includes("America/New_York"), "found with a space for the underscore");
    const tokyo = itemsOf(zone.props.options).find((item) => item.value === "Asia/Tokyo");
    assert.equal(tokyo.hint, "UTC+9");
    assert.equal(tokyo.groupOf.group, "Asia", "under its region");
    assert.ok(itemsOf(filterOptions(zone.props.options, "utc+9")).some((item) => item.value === "Asia/Tokyo"));
    zone.props.onChange("Asia/Tokyo");
    assert.equal(saved().timeZone, "Asia/Tokyo");

    // Times: 15-minute steps, the end with the range's length; an end before the start is an error.
    const end = time(render(), "monday:0:end");
    assert.equal(end.props.options.length, 96, "00:15 … 24:00");
    assert.equal(end.props.options.find((o) => o.value === "17:30").hint, "8h 30m");
    daySwitch(render(), "Saturday").props.onCheckedChange(true);
    assert.equal(saved().workingHours.saturday, "09:00-17:00", "switched on: a working day");
    time(render(), "saturday:0:end").props.onChange("13:00");
    assert.equal(saved().workingHours.saturday, "09:00-13:00");
    time(render(), "saturday:0:start").props.onChange("14:00");
    editor = render(true);
    const alerts = editor.filter((e) => e.props.role === "alert");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].props.children, "End must be after start (14:00)");
    assert.equal(alerts[0].props.className, "text-xs text-destructive", "T3's own error line, no box");
    const saturday = editor.find((e) => e.props["data-t3code-extras-hours-day"] === "saturday");
    assert.ok(all(saturday).includes(alerts[0]), "under the day's own times");
    assert.ok(
      editor.some((e) => e.props["data-t3code-extras-hours-pending"] !== undefined),
      "not saved: said",
    );
    assert.equal(time(editor, "saturday:0:end").props.invalid, true, "the end shows it");
    assert.equal(saved().workingHours.saturday, "09:00-13:00", "not saved while invalid");
    assert.equal(action(editor, "reset").props.children, "Reset to Worky's settings");
    time(editor, "saturday:0:start").props.onChange("10:00");
    assert.deepEqual(getDraft().errors, {});
    daySwitch(render(), "Saturday").props.onCheckedChange(false);
    assert.equal(saved().workingHours.saturday, "", "off: empty, as in Worky");
    daySwitch(render(), "Saturday").props.onCheckedChange(true);
    assert.equal(saved().workingHours.saturday, "10:00-13:00", "on again: the hours it had");

    // More hours in a day, and removing them; Worky's text with two ranges.
    action(
      render()
        .filter((e) => e.props["data-t3code-extras-hours-day"] === "monday")
        .flatMap((e) => all(e)),
      "add",
    ).props.onClick();
    assert.equal(saved().workingHours.monday, "09:00-17:00, 18:00-19:00");
    editor = render();
    assert.ok(time(editor, "monday:1:start"));
    action(editor, "copy-monday").props.onClick();
    assert.equal(saved().workingHours.friday, "09:00-17:00, 18:00-19:00", "Monday copied to Tue–Fri");
    assert.equal(saved().workingHours.saturday, "10:00-13:00", "not to the weekend");
    action(
      render()
        .filter((e) => e.props["data-t3code-extras-hours-day"] === "monday")
        .flatMap((e) => all(e)),
      "remove:1",
    ).props.onClick();
    assert.equal(saved().workingHours.monday, "09:00-17:00");

    for (const day of ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]) editHours(base, day, "");
    assert.match(getDraft().errors.all, /Every day is a day off/);
    editHours(base, "sunday", "08:00-24:00");
    assert.deepEqual(getDraft().errors, {});
  });
});

// Every element of a rendered tree (the page stubs render to plain { type, props } objects).
function elementsOf(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => elementsOf(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    elementsOf(node.props.children, out);
  }
  return out;
}

test("working hours editor: reset forgets the hours of a day switched off", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage((storage) => {
    const { effectiveHours, switchDay, editHours, resetHours } = evaluatePrelude(
      code,
      CLIENT,
      pageStubs(plan.bindings),
    ).internals;
    const base = effectiveHours({ hours: null }, { hours: { found: false } });
    const saved = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
    switchDay(base, "saturday", true);
    editHours(base, "saturday", "10:00-13:00");
    switchDay(base, "saturday", false);
    resetHours();
    switchDay(base, "saturday", true);
    assert.equal(saved().workingHours.saturday, "09:00-17:00", "the default, not the old hours");
  });
});

test("working hours editor: an invalid saved time zone stays in the list, marked, with its error", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage(() => {
    const { HoursEditor, effectiveHours } = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
    const base = effectiveHours(
      {
        hours: {
          timeZone: "Mars/Olympus",
          workingHours: {
            monday: "09:00-17:00",
            tuesday: "09:00-17:00",
            wednesday: "",
            thursday: "",
            friday: "",
            saturday: "",
            sunday: "",
          },
        },
      },
      { hours: { found: false } },
    );
    const editor = elementsOf(HoursEditor({ base, vscodeFound: false }));
    const zone = editor.find((e) => e.props["data-t3code-extras-hours-time-zone"] !== undefined);
    assert.equal(zone.props.value, "Mars/Olympus");
    assert.equal(zone.props.invalid, true);
    assert.deepEqual(
      { value: zone.props.options[0].value, invalid: zone.props.options[0].invalid },
      { value: "Mars/Olympus", invalid: true },
      "the trigger matches what is saved",
    );
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    assert.equal(zone.props.options[1].value, here, "this Mac's zone next, to pick instead");
    const alert = editor.find((e) => e.props.role === "alert");
    assert.match(alert.props.children, /"Mars\/Olympus" isn't a time zone/);
    assert.equal(
      editor.some((e) => e.props["data-t3code-extras-hours-pending"] !== undefined),
      false,
      "nothing typed, so nothing waits to be saved",
    );
  });
});

test("working hours editor: unreadable stored text is shown as it is, under its day", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage(() => {
    const { HoursEditor, effectiveHours } = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
    const base = effectiveHours(
      {},
      {
        hours: {
          found: true,
          timeZone: "Europe/Amsterdam",
          workingHours: { monday: "1300-1700", tuesday: "09:00-17:00" },
        },
      },
    );
    const editor = elementsOf(HoursEditor({ base, vscodeFound: true }));
    const monday = editor.find((e) => e.props["data-t3code-extras-hours-day"] === "monday");
    const alert = elementsOf(monday).find((e) => e.props.role === "alert");
    assert.equal(alert.props.children, `Saved as "1300-1700", which can't be read. Pick the hours to replace it`);
    const tuesday = editor.find((e) => e.props["data-t3code-extras-hours-day"] === "tuesday");
    assert.equal(elementsOf(tuesday).filter((e) => e.props.role === "alert").length, 0);
  });
});

test("working hours editor: + starts after the latest range, minutes over 59 are invalid", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage((storage) => {
    const { HoursEditor, effectiveHours, editHours, addRange, getDraft, rangesOf, timeOptions } = evaluatePrelude(
      code,
      CLIENT,
      pageStubs(plan.bindings),
    ).internals;
    const base = effectiveHours({ hours: null }, { hours: { found: false } });
    const saved = () => JSON.parse(storage.get("t3code-extras:reviews:settings:v1")).hours;
    editHours(base, "monday", "13:00-17:00, 09:00-12:00");
    addRange(base, "monday");
    assert.equal(saved().workingHours.monday, "13:00-17:00, 09:00-12:00, 18:00-19:00", "after 17:00, not 12:00");
    assert.deepEqual(getDraft().errors, {});

    assert.deepEqual(rangesOf("09:75-17:00"), [{ start: "09:75", end: "17:00" }], "not turned into 10:15");
    editHours(base, "tuesday", "09:75-17:00");
    assert.equal(getDraft().errors.tuesday, "09:75 isn't a time");
    assert.equal(saved().workingHours.tuesday, "09:00-17:00", "not saved");
    const start = elementsOf(HoursEditor({ base, vscodeFound: false })).find(
      (e) => e.props["data-t3code-extras-hours-time"] === "tuesday:0:start",
    );
    assert.equal(start.props.invalid, true);
    const end = elementsOf(HoursEditor({ base, vscodeFound: false })).find(
      (e) => e.props["data-t3code-extras-hours-time"] === "tuesday:0:end",
    );
    assert.equal(end.props.invalid, false, "only the impossible time is marked");
    assert.deepEqual(
      { value: start.props.options[0].value, invalid: start.props.options[0].invalid },
      { value: "09:75", invalid: true },
    );
    assert.equal(timeOptions("start", "09:00", "09:00")[0].value, "00:00", "a valid time adds nothing");
  });
});

test("working hours choices: a saved time between the steps is kept, offsets read like UTC+5:30", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const { timeOptions, utcOffset, rangesOf } = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
  const starts = timeOptions("start", "08:50", "08:50").map((o) => o.value);
  assert.equal(starts[0], "00:00");
  assert.equal(starts.at(-1), "23:45");
  assert.deepEqual(starts.slice(35, 37), ["08:45", "08:50"], "in its place");
  assert.equal(utcOffset("Asia/Kolkata"), "UTC+5:30");
  assert.equal(utcOffset("UTC"), "UTC");
  assert.deepEqual(rangesOf("9:00-12:00, 13:00-17:00"), [
    { start: "09:00", end: "12:00" },
    { start: "13:00", end: "17:00" },
  ]);
});

test("the install switch: off by default, saved by the main process, and says what Restart T3 Code does then", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const service = fakeSettingsService({ restartMode: "never" });
  const asked = [];
  const fetch = (url, options) => {
    if (url.endsWith("/settings")) return service.fetch(url, options);
    asked.push(url);
    return Promise.resolve(new Response("{}", { headers: { "content-type": "application/json" } }));
  };
  await withStorageAsync((storage) =>
    withFetch(fetch, async () => {
      const load = () => evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
      const client = load();
      const control = () => client.AutoInstallRow().props.control.props;
      assert.equal(control().disabled, true, "until the main process answered");
      await client.loadTool();
      assert.deepEqual([control().checked, control().disabled], [false, false]);
      assert.equal(client.AutoInstallRow().props.status, null);
      for (const [mode, text] of [
        ["never", /on Never, you restart it/],
        ["ask", /on Ask first, a dialog then asks/],
        ["auto", /on Automatically, T3 Code then restarts by itself once idle/],
      ]) {
        await client.saveRestart({ restartMode: mode });
        assert.match(client.AutoInstallRow().props.description, text);
      }
      await client.saveAutoInstall(true);
      assert.equal(service.saved.autoInstall, true);
      assert.equal(control().checked, true);
      assert.equal(asked.filter((url) => url.endsWith("/status")).length, 1, "an update that waits is installed now");
      await client.saveAutoInstall(false);
      assert.equal(asked.length, 1, "switching off asks for nothing");
      // Without the update notice nothing is checked, so nothing can be installed.
      storage.set("t3code-extras:features:v1", JSON.stringify({ "update-notice": false }));
      const off = load();
      await off.loadTool();
      assert.equal(off.AutoInstallRow().props.control.props.disabled, true);
      assert.match(off.AutoInstallRow().props.status, /Update notice is off/);
    }),
  );
});

test("the install switch says what was installed, why it wasn't, and when it is tried again", async () => {
  const { plan, code } = await buildSettingsPatch(chunk(), { built: ALL });
  const { autoInstallText } = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)).internals;
  const now = new Date(2026, 11, 18, 15, 30).getTime();
  const text = (state) => autoInstallText({ on: true, ...state }, now)?.text ?? null;
  assert.equal(text({}), null);
  assert.equal(text({ installing: "9.1.0" }), "Installing v9.1.0…");
  assert.match(
    text({ installed: { version: "9.1.0", at: now, loaded: false } }),
    /^v9\.1\.0 was installed automatically \(.*30.*\) and loads when T3 Code restarts\.$/,
  );
  assert.match(text({ installed: { version: "9.1.0", at: now, loaded: true } }), /automatically \(.*\)\.$/);
  const failed = { version: "9.1.0", state: "failed", reason: "no network.", retryAt: now + 60_000 };
  assert.match(
    text({ attempt: failed }),
    /^Could not install v9\.1\.0: no network\. Next try at .*31.*\. You can also/,
  );
  assert.match(text({ attempt: { ...failed, state: "blocked" } }), /was not installed automatically: no network\. To/);
  assert.match(text({ paused: "reverted", installing: null }), /^Paused: the extras were reverted/);
  assert.match(text({ paused: "no-background-job" }), /^Paused: the background job isn't installed/);
});

test("the Quick actions tab lists the projects an action is hidden in, each with a button to show it there", async () => {
  const { code, plan } = await buildSettingsPatch(chunk(), { built: ALL });
  withStorage((storage) => {
    const KEY = "t3code-extras:quick-actions:v1";
    const except = ["web", "docs", "mobile"].map((name) => ({
      key: `repo:github.com/acme/${name}`,
      name: `acme/${name}`,
    }));
    const action = (id, more) => ({ id, label: id, prompt: `prompt of ${id}`, ...more });
    storage.set(KEY, JSON.stringify({ actions: [action("all"), action("three", { except }), action("last")] }));
    const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    const page = () => pageOn(client, "quick-actions")[1];
    const buttons = () =>
      page().rows.map((row) => elements(row.props.children).filter((e) => e.type === "button" && e.props.title));
    const names = () => buttons().map((list) => list.map((b) => b.props["aria-label"]));
    assert.deepEqual(names(), [[], except.map((p) => `Show "three" in ${p.name} again`), []]);
    assert.match(page().section.props.description, /except in the projects an action is hidden in/);
    const chips = { querySelectorAll: () => [], closest: () => null };
    const show = (i) => buttons()[1][i].props.onClick({ currentTarget: { closest: () => chips } });
    show(1);
    assert.deepEqual(names()[1], ['Show "three" in acme/web again', 'Show "three" in acme/mobile again']);
    show(0);
    show(0);
    assert.deepEqual(JSON.parse(storage.get(KEY)).actions, [action("all"), action("three"), action("last")]);
    assert.equal(page().section.props.description, "Shown in every thread.");
  });
});
