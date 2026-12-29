// Where "usage by project" goes, on a small made-up Usage page in the shapes T3's bundler writes. (The real page
// is covered by test/app/usage-projects.test.mjs when the app is installed.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits, parseModule } from "../../src/ast.mjs";
import { planUsageProjects } from "../../src/features/usage-projects/locate.mjs";

const page = `
import { j as $, R as Q } from "./react.js";
import { S as Seg, I as Item, P as Page, k as keep } from "./ui.js";
var __t3xUsage = {};
function Chart(e) { return $.jsx("svg", {}); }
function Body(e) {
  return $.jsxs("div", { children: [
    $.jsxs("section", { children: [$.jsx("div", {}), $.jsxs("div", { children: [
      $.jsx("h2", { children: t({ $_tree: "Daily cost" }) }),
      $.jsx(Chart, { providers: 1, daily: 1, hourly: 1, days: 1, hours: 1, metric: 1, resolution: 1 })] })] }),
    $.jsxs("section", { children: [
      $.jsx("h2", { children: t({ $_tree: "Breakdown" }) }),
      $.jsx(Seg, { variant: "segmented", "aria-label": t({ $_tree: "Usage breakdown" }), children: e.tabs.map((o) => $.jsx(Item, { value: o.value, children: o.label }, o.value)) }),
      $.jsx("table", {})] })] });
}
function read(get, server) { return __t3xUsage.readSummary(get, server, {}); }
function useShown(window, ids, hidden) { return Q.useMemo(() => window, []); }
function UsagePage() {
  let [h, g] = Q.useState({}), [ids] = Q.useState(null), hidden = 1, { days: F, window: I } = __t3xUsage.useUsageWindow(h),
    { merged, environments: z, selectedEnvironments: B, shown: V, isPartial: H, refresh: U } = useShown(I, ids, hidden);
  let again = $.jsx("button", { "aria-busy": H, onClick: U });
  return $.jsxs(Page, { label: t({ $_tree: "Usage" }), children: [
    $.jsxs("div", { className: "hidden @4xl/usage:flex", children: [$.jsx(Seg, { variant: "segmented" }), again] }),
    $.jsxs("div", { className: "@4xl/usage:hidden", children: [$.jsx("i", {}), again] }),
    $.jsx(Body, { merged, shownWindow: I, showingKept: 1, selectedEnvironments: B, hiddenProviders: hidden, metric: 1, days: 1, hours: 1, hour12: 1 })] });
}
export { UsagePage as component };
`;
const change = (source, from, to) => {
  const changed = source.replaceAll(from, to);
  assert.notEqual(changed, source, String(from));
  return changed;
};
const asVariables = [
  ["function UsagePage() {", "var UsagePage = function () {"],
  ["function Body(e) {", "var Body = (e) => {"],
].reduce((source, [from, to]) => change(source, from, to), page);
const shapes = {
  declarations: page,
  "functions in variables": asVariables,
  "JSX in a wrapper": change(change(page, "$.jsxs(", "(0, $.jsxs)("), "$.jsx(", "(0, $.jsx)("),
  "React in a wrapper": change(page, /Q\.(use\w+)\(/g, "(0, Q.$1)("),
};
const planned = (source) => {
  const notes = [];
  const plan = planUsageProjects(source, { notes });
  const code = applyEdits(source, plan.edits);
  parseModule(code);
  return { plan, notes, code };
};

test("every place is found in each shape, without notes", () => {
  for (const [shape, source] of Object.entries(shapes)) {
    const { plan, notes, code } = planned(source);
    assert.deepEqual(notes, [], shape);
    assert.equal(plan.bindings.Body, "Body", shape);
    assert.ok(code.includes("= __t3xProjects.useSettled(useShown(I, ids, hidden),[I,ids,hidden]);"), shape);
    for (const part of ["Body", "Chart", "ChartHeader", "Counts", "ProjectList"])
      assert.equal(code.split(`(__t3xProjects.${part},`).length, 2, `${shape}: ${part}`);
    assert.equal(code.split("(__t3xProjects.Menu,").length, 3, shape);
  }
});

test("the page's component is found when one clue is gone", () => {
  for (const [shape, source] of Object.entries(shapes))
    for (const [clue, from, to] of [
      ["the route's component", "as component", "as page"],
      ["what keeps the chosen range", "[h, g] = ", "[h, g] = keep(1), unused = "],
      ["its label", '$_tree: "Usage" }', '$_tree: "Spending" }'],
    ]) {
      const { notes, code } = planned(change(source, from, to));
      assert.ok(code.includes("__t3xProjects.useSettled("), `${shape}: ${clue}`);
      assert.ok(
        notes.some((note) => note.includes(clue)),
        `${shape}: ${notes.join()}`,
      );
    }
});

test("no hook outside the page's component: the feature is skipped", () => {
  for (const [shape, source] of Object.entries(shapes)) {
    const inside = change(
      source,
      "useShown(I, ids, hidden);",
      "(() => { let { merged, shown } = useShown(I, ids, hidden); return 1; })();",
    );
    assert.throws(() => planUsageProjects(inside), /^Error: locate: the numbers on the page found 0x/, shape);
    // The chosen range is kept by another component than the one that draws the page.
    const moved = change(
      change(source, "{ days: F, window: I } = __t3xUsage.useUsageWindow(h),", "I = 1,"),
      "function read(",
      "function Other() { let [h] = Q.useState(1), { days: F, window: I } = h; return 1; }\nfunction read(",
    );
    assert.throws(() => planUsageProjects(moved), /^Error: locate: the component of the Usage page found 2x/, shape);
  }
});
