// Where the update notice goes, on small stand-ins for T3 Code's sidebar chunk and desktop main
// process (the real files are covered by test/app/update-notice.test.mjs when the app is installed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits } from "../../src/ast.mjs";
import { buildUpdateNoticePatch, buildUpdateServicePatch } from "../../src/features/update-notice/index.mjs";
import { CLIENT, SERVICE, planUpdateNotice, planUpdateService } from "../../src/features/update-notice/locate.mjs";

const slot = (name, part) =>
  `function ${name}(e) { return (0, $.jsx)("div", { "data-slot": "alert-dialog-${part}", ...e }); }`;

// `widget` is the body of the sidebar's update widget; `ye` holds T3's own update item.
const chunk = (widget) => `
import { j as $, R as Z } from "./react.js";
import { B as Btn, T as Tip, G as Trig, P as TipPop } from "./ui.js";
function Root(e) { return (0, $.jsx)("div", e); }
${slot("Popup", "popup")}
${slot("Header", "header")}
${slot("Footer", "footer")}
${slot("Title", "title")}
${slot("Desc", "description")}
${slot("Close", "close")}
function Item(e) { return (0, $.jsx)("li", e); }
function Icon(e) { return (0, $.jsx)("svg", {}); }
function Confirm(e) {
  const c = Z.useRef(null);
  let o;
  o = (0, $.jsx)(Popup, { children: (0, $.jsx)(Close, { ref: c, render: (0, $.jsx)(Btn, { variant: "outline" }), children: "Cancel" }) });
  return (0, $.jsx)(Root, { open: e.open, onOpenChange: e.onOpenChange, children: o });
}
function Widget() {
  const [a, b] = Z.useState(false);
  Z.useEffect(() => {}, []);
  ${widget}
}
`;

const updateItem = `(0, $.jsx)(Item, { "data-sidebar-update": "", children: (0, $.jsxs)(Tip, { children: [
  (0, $.jsx)(Trig, { render: (0, $.jsx)("button", { children: (0, $.jsx)(Icon, { status: "available", downloadPercent: null, isCheckAnimating: false }) }) }),
  a ? null : (0, $.jsx)(TipPop, { side: "top", children: "Update available" }) ] }) })`;

const memoized = chunk(`
  let ye = null;
  if (a) ye = ${updateItem};
  return (0, $.jsxs)($.Fragment, { children: [null, ye, (0, $.jsx)(Confirm, { open: a, onOpenChange: b })] });
`);

test("the indicator follows T3's own update item, with T3's icon, item, tooltip, dialog and button", () => {
  const plan = planUpdateNotice(memoized);
  assert.deepEqual(plan.bindings, {
    jsx: "$",
    React: "Z",
    Item: "Item",
    Icon: "Icon",
    Tooltip: { Root: "Tip", Trigger: "Trig", Popup: "TipPop" },
    Button: "Btn",
    Dialog: {
      Popup: "Popup",
      Header: "Header",
      Footer: "Footer",
      Title: "Title",
      Description: "Desc",
      Close: "Close",
      Root: "Root",
    },
    toasts: null,
  });
  assert.match(plan.t3UpdateOff, /installs an update/, "this chunk has no T3 update to ask about");
  assert.ok(
    applyEdits(memoized, plan.edits).includes(`[null, ye,(0,$.jsx)(${CLIENT}.Indicator,{}), (0, $.jsx)(Confirm`),
  );
});

test("an update item written straight into the fragment is found too", () => {
  const plan = planUpdateNotice(
    chunk(
      `return (0, $.jsxs)($.Fragment, { children: [a ? ${updateItem} : null, (0, $.jsx)(Confirm, { open: a })] });`,
    ),
  );
  assert.equal(plan.bindings.Item, "Item");
});

test("without a tooltip to reuse, the indicator is still placed (with the browser's tooltip)", () => {
  const source = memoized.replace(
    `a ? null : (0, $.jsx)(TipPop, { side: "top", children: "Update available" })`,
    "null",
  );
  assert.equal(planUpdateNotice(source).bindings.Tooltip, null);
});

test("without T3's update item, icon or alert dialog the feature is refused", () => {
  assert.throws(
    () => planUpdateNotice(memoized.replace('"data-sidebar-update"', '"data-x"')),
    /update widget found 0x/,
  );
  assert.throws(() => planUpdateNotice(memoized.replace("isCheckAnimating", "x")), /update icon/);
  assert.throws(
    () => planUpdateNotice(memoized.replace('"alert-dialog-footer"', '"x"')),
    /alert-dialog-footer found 0x/,
  );
  assert.throws(() => planUpdateNotice(memoized.replace("render: (0, $.jsx)(Btn", "x: (0, $.jsx)(Btn")), /button/);
});

test("the patched chunk passes its self-test", async () => {
  const { report } = await buildUpdateNoticePatch(memoized);
  assert.ok(report.includes("indicator and dialog: ok"), report.join("\n"));
});

// ---- before a T3 Code update
// T3's way to an install in miniature: `confirmUpdate` asks, `install` runs the bridge, the button's click
// calls the first, the "update everything" dialog the second.
const withUpdate = ({ widget = "", functions = (x) => x } = {}) => {
  const body = `
  const state = window.updateState, plan = { icon: "x" };
  let own = (0, $.jsx)(Icon, { status: "available", downloadPercent: null, isCheckAnimating: false });
  let shown = own;
  const click = () => { if (state.downloadedVersion) return confirmUpdate(window.desktopBridge, state); };
  const button = (0, $.jsx)("button", { type: "button", "aria-label": "Update", onClick: click, children: shown });
  const everything = { installLocal: () => install(window.desktopBridge, state.downloadedVersion) };
  const ye = (0, $.jsx)(Item, { "data-sidebar-update": "", children: (0, $.jsxs)(Tip, { children: [
    (0, $.jsx)(Trig, { render: button }), a ? null : (0, $.jsx)(TipPop, { side: "top", children: plan.icon }) ] }) });
  const notes = (0, $.jsx)(Pop, { tooltipStyle: true, children: (0, $.jsx)(Notes, { shell: true, state }) });
  ${widget}
  return (0, $.jsxs)($.Fragment, { children: [notes, ye, (0, $.jsx)(Confirm, { open: a, onOpenChange: b })] });`;
  return (
    chunk(body) +
    functions(`
function Pop(e) { return (0, $.jsx)("div", e); }
function Notes(e) { return null; }
const manager = make();
export async function install(bridge, version, extra) {
  try { return await bridge.installUpdate(version), true; }
  catch (e) { return manager.add({ type: "error", title: "Could not install update" }), false; }
}
async function confirmUpdate(bridge, state) {
  const version = state.downloadedVersion;
  try { if (await window.ask("Install update?")) await install(bridge, version); }
  catch (e) { manager.add({ type: "error", title: "Could not confirm update" }); }
}
export function dismiss(id) { manager.close(id); }`)
  );
};

test("T3's install, its question, the button, its tooltip and release notes are wrapped", async () => {
  const notes = [];
  const source = withUpdate();
  const { code, plan, report, warnings } = await buildUpdateNoticePatch(source, { notes });
  assert.equal(plan.t3UpdateOff, null);
  assert.deepEqual([notes, warnings], [[], []]);
  assert.deepEqual(
    { ...plan.t3Update, edits: 0 },
    { edits: 0, install: "install", confirm: "confirmUpdate", toasts: "manager" },
  );
  assert.ok(report.includes("before a T3 Code update: ok"), report.join("\n"));
  for (const part of [
    `install(bridge, version, extra) {return ${CLIENT}.installing(version,async()=>{`,
    `confirmUpdate(bridge, state) {return ${CLIENT}.confirming(state,async()=>{`,
    `"aria-describedby":"t3x-un-t3-fit",type: "button"`,
    `children: ${CLIENT}.mark(shown)`,
    `children: ${CLIENT}.tip(plan.icon)`,
    `children: ${CLIENT}.notes((0, $.jsx)(Notes`,
  ])
    assert.ok(code.includes(part), part);
});

test("the wrapped functions of T3 do what they did, and nothing when the answer is no", async () => {
  const source = withUpdate();
  const patched = applyEdits(source, planUpdateNotice(source).edits);
  const functions = patched.slice(
    patched.indexOf("export async function install"),
    patched.indexOf("export function dis"),
  );
  const run = async (client) => {
    const did = [];
    const window = { ask: async () => did.push("T3 asks") };
    const bridge = { installUpdate: async (version) => did.push(version) };
    const make = new Function(
      ...[CLIENT, "window", "manager"],
      `${functions.replace("export ", "")}; return { install, confirmUpdate };`,
    );
    const t3 = make(client, window, { add: () => {} });
    await t3.confirmUpdate(bridge, { downloadedVersion: "7140" });
    return [...did, await t3.install(bridge, "7140")];
  };
  const go = { installing: (_v, body) => body(), confirming: (_s, body) => body() };
  const no = { installing: async (_v, _body, refused) => refused, confirming: async () => undefined };
  assert.deepEqual(await run(go), ["T3 asks", "7140", true]);
  assert.deepEqual(await run(no), [false]);
});

test("one clue less, and T3's install, question and button are still found", () => {
  for (const [from, to] of [
    ["bridge.installUpdate(version)", "bridge.other(version)"],
    ["Could not install update", "Oh no"],
    ["installLocal:", "other:"],
    ["Could not confirm update", "Oh no"],
    ["onClick: click", "onClick: window.click"],
  ]) {
    const notes = [];
    const plan = planUpdateNotice(withUpdate().replace(from, to), { notes });
    assert.equal(plan.t3UpdateOff, null, from);
    assert.deepEqual([plan.t3Update.install, plan.t3Update.confirm], ["install", "confirmUpdate"], from);
    assert.ok(notes.length > 0, `${from}: said in the report`);
  }
});

test("without T3's own question, toasts or release notes the rest stays, with a note", () => {
  const off = (change, note) => {
    const notes = [];
    const plan = planUpdateNotice(change(withUpdate()), { notes });
    assert.equal(plan.t3UpdateOff, null);
    assert.ok(
      notes.some((n) => note.test(n)),
      notes.join("\n"),
    );
    return plan;
  };
  const question = off(
    (s) =>
      s.replaceAll("async function confirmUpdate(bridge, state)", "async function confirmUpdate(bridge, { state })"),
    /comes after T3's/,
  );
  assert.equal(question.t3Update.confirm, null);
  assert.equal(off((s) => s.replaceAll("manager.close", "manager.x"), /toasts not found/).bindings.toasts, null);
  off((s) => s.replace("tooltipStyle: true, ", "").replace("shell: true", "x: 1"), /release notes/);
});

test("T3's button or install not found: only this part is off, and the report says so", async () => {
  for (const change of [
    (s) =>
      s
        .replace("bridge.installUpdate(", "bridge.x(")
        .replace("Could not install update", "x")
        .replace("installLocal:", "x:"),
    (s) => s.replace("async function install(bridge, version, extra)", "async function install(bridge, { version })"),
    (s) => s.replace("children: shown", "...shown"),
    (s) => s.replace(`type: "button"`, `"aria-describedby": "x"`),
  ]) {
    const source = change(withUpdate());
    assert.notEqual(source, withUpdate());
    const { code, plan, report, warnings } = await buildUpdateNoticePatch(source, { notes: [] });
    assert.ok(plan.t3UpdateOff);
    assert.match(warnings.join(), /T3 Code update is off/);
    assert.ok(report.includes("indicator and dialog: ok"), "the notice works as before");
    assert.ok(!report.includes("before a T3 Code update: ok"));
    assert.doesNotMatch(code, new RegExp(`${CLIENT}\\.(installing|confirming|mark|tip|notes)\\(`));
  }
});

// ---- the main process
const main = (handler = "async (request) => serve(request)") => `"use strict";
const electron = require("electron");
function register(input) {
  electron.protocol.registerSchemesAsPrivileged([{ scheme: input.scheme }]);
  electron.protocol.handle(input.scheme, ${handler});
}
`;

test("the app protocol's handler is wrapped, and the service created after the directives", () => {
  const source = main();
  const plan = planUpdateService(source);
  const patched = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: "/*here*/" }]);
  assert.ok(patched.startsWith(`"use strict";/*here*/`));
  assert.ok(
    patched.includes(
      `electron.protocol.handle(input.scheme, ${SERVICE}.protocolHandler(async (request) => serve(request)));`,
    ),
  );
});

// Check for Updates…: T3's native "Restart to install?".
const menu = `
async function fromMenu(updates) {
  const next = await updates.check();
  if (next.failed) { await electron.dialog.showMessageBox({ buttons: ["OK"], title: "Update failed", detail: "x" }); return; }
  const version = next.downloadedVersion;
  const { response } = await electron.dialog.showMessageBox({ buttons: ["Restart", "Later"], title: "Update ready", detail: "Restart now?" });
  if (response === 0) await updates.installPrepared(version);
}`;

test("the text of T3's menu question gets our line; without it only that is off", async () => {
  const found = await buildUpdateServicePatch(main() + menu, { version: "1.2.3", notes: [] });
  assert.deepEqual(found.warnings, []);
  assert.ok(found.code.includes(`detail: ${SERVICE}.installDetail("Restart now?",version)`));
  assert.ok(found.report.includes("the T3 Code build offered: ok"), found.report.join("\n"));
  const without = await buildUpdateServicePatch(main(), { version: "1.2.3", notes: [] });
  assert.match(without.warnings.join(), /Check for Updates… menu is off/);
  assert.ok(without.report.includes("the T3 Code build offered: ok"));
});

test("no handler, or several: refused", () => {
  assert.throws(
    () => planUpdateService(main().replace("electron.protocol.handle", "electron.protocol.other")),
    /found 0x/,
  );
  assert.throws(() => planUpdateService(main("handlerFromElsewhere")), /not a function/);
  assert.throws(
    () =>
      planUpdateService(
        main().replace("register(input) {", 'register(input) {\n  electron.protocol.handle("other", () => null);'),
      ),
    /found 2x/,
  );
  assert.throws(
    () =>
      planUpdateService(
        main().replace("register(input) {", "register(input) {\n  electron.protocol.handle(input.other, serve);"),
      ),
    /found 2x/,
    "a second call with a handler passed by name counts too",
  );
});

test("the patched main process passes its self-test", async () => {
  const { code, report } = await buildUpdateServicePatch(main(), { version: "1.2.3" });
  assert.ok(report.includes("update check: ok"), report.join("\n"));
  assert.ok(code.includes(`"version":"1.2.3"`));
});

test("a bare protocol.handle (destructured from electron) counts too: one of each form is refused", () => {
  const both = main().replace(
    "register(input) {",
    'register(input) {\n  const { protocol } = electron;\n  protocol.handle("other", async () => null);',
  );
  assert.throws(() => planUpdateService(both), /found 2x/);
  const bareOnly = main().replace("electron.protocol.handle(", "protocol.handle(");
  assert.equal(planUpdateService(bareOnly).edits.length, 2, "a single bare call is wrapped");
});
