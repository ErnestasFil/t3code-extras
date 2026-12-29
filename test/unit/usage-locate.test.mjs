// Finding the Usage page's patch sites in the shape of T3 Code 0.1.14+, on a small stand-in chunk:
// the merge and refresh functions are imported from a shared chunk, the settings hook is bundled
// away, UI text is translated and the compiled component keeps values in memoized locals. (The
// real chunk is covered by test/app/usage.test.mjs when the app is installed.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits, parseModule } from "../../src/ast.mjs";
import { planUsagePatch } from "../../src/features/usage/locate.mjs";
import { loadMerge } from "../../src/features/usage/selftest.mjs";

// The shared chunk with the merge function. It uses a helper of its own chunk (copied along) and
// `extra`, to break it on purpose: `brokenMerge` reads an import, which a copy can't have.
const shared = ({ brokenMerge = false } = {}) => `
import { x as outside } from "./other.js";
function total(outside) { return outside.length; } // a parameter named like an import is fine
var list = outside(); // not needed by merge: its local "list" is another variable
function merge(environments, version) {
  const contractMismatches = [];
  const list = [];
  if (version !== 6) return { serverBehind: "serverBehind", contractMismatches, list };
  return { providers: [], environments: total(environments)${brokenMerge ? " + outside" : ""} };
}
async function refresh({ registry, server, environmentIds, input }) { await server.usageSummary(input); }
export { merge as m, refresh as r };
`;

const page = `
import { j as $, R as Z } from "./react-a1.js";
import { m as mergeSummaries, r as refreshUsage } from "./shared-b2.js";
import { u as useStore, t as useTranslate } from "./main-c3.js";
import { P as PERIODS } from "./periods-d4.js";
import { T as PROVIDERS, L as PROVIDER_LIST } from "./usageProviders-e5.js";
function selectTimestampFormat(e) { return e.timestampFormat; }
function formatCost(e, locale) { return "$" + e; }
function formatTokens(e, locale) { return e + " tok"; }
function formatPercent(e, digits, locale) { return e * 100 + "%"; }
function formatCount(e, locale) { return String(e); }
function isPeriod(e) { return PERIODS.some((t) => t.days === e); }
function ProviderRows(e) {
  let { merged: n, metric: u } = e, _ = useTranslate();
  return n.providers.map((t) => {
    let i = t.sessions, a = formatCount(i), o = _({ $_tree: [["count", "plural", { one: [["formatted"], " session"], other: [["formatted"], " sessions"] }]] }, { count: i, formatted: a });
    return (0, $.jsxs)("div", { children: [o, u === "cost"
      ? _({ $_tree: [["share"], " of cost · ", ["tokens"], " tokens"] }, { share: formatPercent(t.costShare, void 0, "en"), tokens: formatTokens(t.totalTokens, "en") })
      : _({ $_tree: [["share"], " of tokens · ", ["cost"]] }, { share: formatPercent(t.tokenShare, void 0, "en"), cost: formatCost(t.costUsd, "en") })] }, t.provider);
  });
}
function Breakdown(e) {
  let t = Z.useMemo(() => [], []), { merged: n, metric: u, onSelectModel: g } = e, _ = useTranslate(), [b, S] = Z.useState("model"), Be, We;
  t[1] === _ ? (Be = t[2]) : ((Be = { value: "model", label: _({ $_tree: "Model" }) }), (t[2] = Be));
  t[3] === _ ? (We = t[4]) : ((We = { value: "time", label: _({ $_tree: "Day" }) }), (t[4] = We));
  let options = [Be, We], change = (e) => { let t = e[0]; (t === "model" || t === "time") && S(t); };
  return [options, change, b === "model" ? (0, $.jsx)("table", { children: n.models.map((m) => m.model) }) : null];
}
function readWindow(get, server, environmentId, input) { return get(server.usageSummary({ environmentId, input })); }
function UsagePage() {
  let [p, setP] = Z.useState({ days: 7 }), a = useStore(selectTimestampFormat), o = useTranslate();
  let { days: N, window: F } = p;
  let merged = mergeSummaries([], 6), refresh = (e) => refreshUsage({ registry: null, server: null, environmentIds: [], input: e });
  let choose = (n) => { isPeriod(n) && (save({ windowDays: n }), setP({ days: n, window: windowOf(n) })); };
  let period = (0, $.jsx)("div", { "aria-label": o({ $_tree: "Usage period" }), variant: "segmented", onValueChange: (e) => e, children: PERIODS.map((e) => (0, $.jsx)("i", { value: String(e.days), children: e.label })) });
  let Kt = o({ $_tree: "Usage" });
  return (0, $.jsxs)("main", { label: Kt, children: [period, (0, $.jsx)(Breakdown, { merged, metric: "cost", onSelectModel: refresh })] });
}
export { UsagePage as component };
`;

// The same page as T3's bundler writes it since build 6952: what is used once is written where it is used, a
// component is a function in a variable, and JSX is called without a wrapper.
const change = (source, from, to) => {
  const changed = source.replaceAll(from, to);
  assert.notEqual(changed, source, String(from));
  return changed;
};
const CHECK = "function isPeriod(e) { return PERIODS.some((t) => t.days === e); }";
const inlined = [
  [CHECK + "\n", ""],
  ["isPeriod(n) &&", "(function (e) { return PERIODS.some((t) => t.days === e); })(n) &&"],
  ["function UsagePage() {", "var UsagePage = function () {"],
  ["(0, $.jsx)", "$.jsx"],
  ["(0, $.jsxs)", "$.jsxs"],
].reduce((source, [from, to]) => change(source, from, to), page);
const shapes = { "named functions": page, "functions written in place": inlined };

const chunks = { "./shared-b2.js": shared() };
const readImport = (specifier) => chunks[specifier] ?? null;

test("the merge function is copied from the shared chunk and the page's call goes to the wrapper", () => {
  const plan = planUsagePatch(page, { readImport });
  assert.equal(plan.parts.core, true);
  assert.equal(plan.mergeName, "__t3xImportedMerge");
  assert.equal(plan.contractVersion, 6, "the version the page passes");
  const patched = applyEdits(page, plan.edits);
  assert.ok(patched.includes("merged = __t3xImportedMerge([], 6)"));
  // The copy runs on its own (with the helper it needs) and gets the client's wrapper around it.
  const calls = [];
  const client = { mergeWithAccounts: (original, args) => (calls.push(args), original(...args)) };
  const { merge, originalMerge } = loadMerge(patched, plan, client);
  assert.deepEqual(originalMerge([1, 2], 6), { providers: [], environments: 2 });
  assert.deepEqual(merge([1], 6), { providers: [], environments: 1 });
  assert.deepEqual(calls, [[[1], 6]]);
});

test("a merge function that needs its chunk's imports is not copied", () => {
  const broken = { "./shared-b2.js": shared({ brokenMerge: true }) };
  assert.throws(() => planUsagePatch(page, { readImport: (s) => broken[s] ?? null }), /can't be copied/);
  assert.throws(() => planUsagePatch(page), /expected 1 usage merge function, found 0 imported/);
});

test("the settings hook is found by the settings it is called with", () => {
  assert.equal(planUsagePatch(page, { readImport }).bindings.useSettings, "useStore");
});

test("formatters are found in translated messages, also through a local", () => {
  assert.deepEqual(planUsagePatch(page, { readImport }).bindings.format, {
    cost: "formatCost",
    tokens: "formatTokens",
    percent: "formatPercent",
    count: "formatCount",
  });
});

test("the Account option goes into the memoized Breakdown options", () => {
  const plan = planUsagePatch(page, { readImport });
  assert.equal(plan.parts.tab, true, JSON.stringify(plan.skipped));
  const patched = applyEdits(page, plan.edits);
  assert.ok(patched.includes("options = [Be, ...__t3xUsage.accountTabOptions(),We]"));
  assert.ok(patched.includes('(t === "model" || t === "time"||t===`account`)'));
});

test("time ranges: the imported refresh is wrapped and the translated page root gets the picker", () => {
  const plan = planUsagePatch(page, { readImport });
  assert.equal(plan.parts.range, true, JSON.stringify(plan.skipped));
  assert.deepEqual(
    plan.warnings.filter((w) => w.startsWith("range")),
    [],
  );
  const patched = applyEdits(page, plan.edits);
  assert.ok(patched.includes("__t3xUsage.refresh(refreshUsage,{ registry: null"), "refresh call wrapped");
  assert.ok(patched.includes("(0,$.jsx)(__t3xUsage.RangePicker,{})] })"), "picker at the end of the page root");
  assert.ok(patched.includes("onValueChange: __t3xUsage.onPeriodChange((e) => e)"), "translated period control");
});

const rangeOf = (source) => {
  const notes = [];
  const plan = planUsagePatch(source, { readImport, notes });
  return { plan, notes, code: applyEdits(source, plan.edits) };
};

test("time ranges: every hook is in its place in both shapes, without notes", () => {
  for (const [shape, source] of Object.entries(shapes)) {
    const { plan, notes, code } = rangeOf(source);
    assert.equal(plan.parts.range, true, `${shape}: ${JSON.stringify(plan.skipped)}`);
    assert.deepEqual(notes, [], shape);
    assert.ok(code.includes("let { days: N, window: F } = __t3xUsage.useUsageWindow(p);"), shape);
    assert.match(code, /=> \{ __t3xUsage\.isPeriod\(\((isPeriod|function \(e\) \{.*\})\),n\) && \(save/, shape);
    assert.ok(code.includes("children: __t3xUsage.periods(PERIODS).map("), shape);
    parseModule(code);
  }
  const check = "PERIODS.some((t) => t.days === n) &&";
  const { plan, code } = rangeOf(change(page, "isPeriod(n) &&", check));
  assert.equal(plan.parts.range, true, JSON.stringify(plan.skipped));
  assert.ok(code.includes("__t3xUsage.isPeriod((n)=>PERIODS.some((t) => t.days === n),n) && (save"));
});

test("time ranges: the page is found however its component is written", () => {
  for (const [from, to] of [
    ["function UsagePage() {", "var UsagePage = () => {"],
    ["export { UsagePage as component }", "var Route = UsagePage; export { Route as component }"],
    [
      "export { UsagePage as component }",
      "function Route() { return $.jsx(UsagePage, {}); } export { Route as component }",
    ],
  ]) {
    const { plan } = rangeOf(change(page, from, to));
    assert.equal(plan.parts.range, true, `${to}: ${JSON.stringify(plan.skipped)}`);
  }
  const wrapped = change(change(inlined, "= function () {", "= Z.memo(function () {"), "\nexport {", ");\nexport {");
  assert.equal(rangeOf(wrapped).plan.parts.range, true);
});

test("time ranges: any clue can go, the places stay", () => {
  for (const [shape, source] of Object.entries(shapes)) {
    const all = rangeOf(source).plan.edits.length;
    for (const [clue, from, to] of [
      ["its label", '$_tree: "Usage" }', '$_tree: "Spending" }'],
      ["the route's component", "as component", "as page"],
      ["the choice it is asked for", "setP({ days: n, window: windowOf(n) })", "setP(windowOf(n))"],
      ["how it checks", "=> t.days === e", "=> t.days <= e"],
      ["what is drawn of it", "children: e.label", "children: e.name"],
      ["what keeps the chosen range", "let [p, setP] = Z.useState(", "let [p, setP] = keep("],
    ]) {
      const { plan, notes } = rangeOf(change(source, from, to));
      assert.equal(plan.parts.range, true, `${shape}, ${clue}: ${JSON.stringify(plan.skipped)}`);
      assert.equal(plan.edits.length, all, clue);
      assert.ok(
        notes.some((note) => note.includes(clue)),
        `${clue}: ${notes.join()}`,
      );
    }
  }
});

test("time ranges: no hook where React allows none, and none when a place is gone or not certain", () => {
  const state = "let { days: N, window: F } = p;";
  for (const [shape, source] of Object.entries(shapes))
    for (const [what, from, to, reason] of [
      ["in a function in the page", state, `let x = (() => { ${state} return N; })();`, /not at the top of the page/],
      ["in a block", state, `if (a) { ${state} }`, /not at the top of the page/],
      ["after a return", state, `if (a) return null; ${state}`, /not at the top of the page/],
      [
        "in another component",
        /let \{ days: N, window: F \} = p;|export \{/g,
        (found) =>
          found === state ? "" : `function Other() { let [p] = Z.useState(1); ${state} return N; }\n${found}`,
        /component of the Usage page found 2x/,
      ],
      ["gone", state, "let N = p.days, F = p.window;", /page window state found 0x/],
      ["twice", state, `${state} let { days: N2, window: F2 } = p;`, /page window state found 2x/],
      [
        "another period check",
        "let choose =",
        "let other = (n) => { isKnown(n) && setP({ days: n, window: 1 }); }; let choose =",
        null,
      ],
      [
        "no period check",
        /=> t\.days === e|isPeriod\(n\) &&|\(function \(e\) \{[^}]*\}\)\(n\) &&/g,
        (found) => (found.startsWith("=>") ? "=> t" : "ready &&"),
        /the period check/,
      ],
    ]) {
      const { plan, code } = rangeOf(change(source, from, to));
      assert.equal(plan.parts.range, reason === null, `${shape}, ${what}: ${JSON.stringify(plan.skipped)}`);
      if (reason === null) continue;
      assert.match(plan.skipped.range, reason, `${shape}, ${what}`);
      assert.doesNotMatch(code, /useUsageWindow|\.isPeriod\(|\.periods\(/, `${shape}, ${what}`);
    }
});
