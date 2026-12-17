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
  });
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
