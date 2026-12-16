// Finding the Usage page's patch sites in the shape of T3 Code 0.1.14+, on a small stand-in chunk:
// the merge and refresh functions are imported from a shared chunk, the settings hook is bundled
// away, UI text is translated and the compiled component keeps values in memoized locals. (The
// real chunk is covered by test/app/usage.test.mjs when the app is installed.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits } from "../../src/ast.mjs";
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
  let p = Z.useState({ days: 7 })[0], a = useStore(selectTimestampFormat), o = useTranslate();
  let { days: N, window: F } = p;
  let merged = mergeSummaries([], 6), refresh = (e) => refreshUsage({ registry: null, server: null, environmentIds: [], input: e });
  let period = (0, $.jsx)("div", { "aria-label": o({ $_tree: "Usage period" }), variant: "segmented", onValueChange: (e) => e, children: PERIODS.map((e) => e.label) });
  let Kt = o({ $_tree: "Usage" });
  return (0, $.jsxs)("main", { label: Kt, children: [period, (0, $.jsx)(Breakdown, { merged, metric: "cost", onSelectModel: refresh })] });
}
`;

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
