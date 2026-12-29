// The usage feature against the real T3 Code Nightly Usage chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { usageFeature, buildUsagePatch, importReader } from "../../src/features/usage/index.mjs";
import { planUsagePatch } from "../../src/features/usage/locate.mjs";
import { realDataBuilder } from "../../src/features/usage/selftest.mjs";
import { aggregatorOf } from "../../src/features/usage/aggregator.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const ALL_PARTS = {
  core: true,
  meta: true,
  rows: true,
  chart: true,
  tab: true,
  models: true,
  tooltip: true,
  range: true,
};
const source = archive ? archive.readText(usageFeature.findTarget(archive)) : "";
// Since 0.1.14 the merge function is read from a chunk the Usage chunk imports.
const readImport = archive ? importReader(archive) : () => null;

test("every part is located and the self-test passes, without notes", skipWithoutApp, () => {
  const notes = [];
  const { plan } = usageFeature.build(source, { archive, notes });
  assert.deepEqual(notes, []);
  assert.deepEqual(plan.parts, ALL_PARTS, JSON.stringify(plan.skipped));
  assert.deepEqual(plan.warnings, []);
});

// Checked on its own: the real-data test below is skipped without a usage cache, which would hide a
// build where the aggregator can no longer be copied.
test("T3 Code's usage aggregator is copied from its server bundle", skipWithoutApp, () => {
  const { code, problem } = aggregatorOf(archive);
  assert.ok(code, problem);
  assert.match(
    code,
    /\bclass\b[\s\S]*return \{UsageAggregator,parseRateTable,createOverrideRateTable,resolveModelAliases\};$/,
  );
});

// Needs T3 Code's usage cache (~/.t3/userdata) for real numbers to compare with its own aggregator.
const hasUsageData =
  archive &&
  realDataBuilder({
    aggregatorCode: aggregatorOf(archive).code,
    contractVersion: planUsagePatch(source, { readImport }).contractVersion,
  }) !== null;
test(
  "on this machine's real usage data, accounts and joined ranges match T3 Code's own numbers",
  hasUsageData
    ? skipWithoutApp
    : { skip: "no usage cache on this machine, or T3 Code's usage aggregator not found in this build" },
  () => {
    const { realData, rangesWithData, report } = usageFeature.build(source, { archive });
    assert.equal(realData, true, report.join("\n"));
    assert.ok(rangesWithData > 0, "at least one compared custom range had usage in it");
  },
);

test("a future build with every identifier renamed is still patched completely", skipWithoutApp, () => {
  const renamed = renameAll(source);
  assert.notEqual(renamed, source);
  const { plan } = buildUsagePatch(renamed, { readImport });
  assert.deepEqual(plan.parts, ALL_PARTS, JSON.stringify(plan.skipped));
  // A merge function in this chunk keeps its (renamed) name; a copied one always gets the wrapper's.
  const original = planUsagePatch(source, { readImport }).mergeName;
  if (original !== "__t3xImportedMerge") assert.notEqual(plan.mergeName, original);
});

test("a changed Breakdown section skips only the parts that need it", skipWithoutApp, () => {
  const changed = source.replace("{value:`time`,", "{value:`timeX`,");
  assert.notEqual(changed, source);
  const { plan } = buildUsagePatch(changed, { readImport });
  assert.equal(plan.parts.tab, false);
  assert.ok(plan.parts.core && plan.parts.chart && plan.parts.rows && plan.parts.range);
});

test("a changed period state skips only the time ranges", skipWithoutApp, () => {
  const changed = source.replace(/\{days:([\w$]+),window:([\w$]+)\}=([\w$]+),/, "$1=$3.days,$2=$3.window,");
  assert.notEqual(changed, source);
  const { plan, code } = buildUsagePatch(changed, { readImport });
  assert.equal(plan.parts.range, false);
  assert.match(plan.skipped.range, /page window state/);
  assert.ok(plan.parts.core && plan.parts.tooltip && plan.parts.tab);
  assert.ok(!code.includes(".useUsageWindow(") && !code.includes(".isPeriod("), "no range hook is written");
});

test("without the merge function the patch refuses", skipWithoutApp, () => {
  const older = (code) => code?.replaceAll("serverBehind", "serverOlder") ?? null;
  assert.throws(
    () => planUsagePatch(older(source), { readImport: (specifier) => older(readImport(specifier)) }),
    /merge function/,
  );
});

test("the tooltip swatch goes right before the provider icon, once", skipWithoutApp, () => {
  const { code } = buildUsagePatch(source, { readImport });
  const at = code.indexOf(".TooltipSwatch,{seriesKey:");
  assert.ok(at > 0 && code.indexOf(".TooltipSwatch,", at + 1) === -1);
  assert.match(
    code.slice(at, at + 200),
    /^\.TooltipSwatch,\{seriesKey:[\w$]+\}\),(\(0,[\w$]+\.jsx\)|[\w$]+\.jsx)\([\w$]+,\{driverKind:/,
  );
});

test("a block-local variable named like the provider table is left alone", skipWithoutApp, () => {
  const table = planUsagePatch(source, { readImport }).bindings.providerTable;
  const local = `{const ${table}={codex:{label:"LOCAL"}};globalThis.__probe=${table}["codex"].label;}`;
  const lastImport = source.lastIndexOf("import{") >= 0 ? source.indexOf(";", source.lastIndexOf('from"./')) + 1 : 0;
  const changed = source.slice(0, lastImport) + local + source.slice(lastImport);
  const { code } = buildUsagePatch(changed, { readImport });
  assert.ok(code.includes(local), "the local lookup is not rewritten");
});

test(
  "the window state moved out of the page component's top level skips the time ranges (it would be a misplaced hook)",
  skipWithoutApp,
  () => {
    const moved = source.replace(
      /\{days:([\w$]+),window:([\w$]+)\}=([\w$]+),/,
      "unusedState=(()=>{let{days:$1,window:$2}=$3;return 0})(),",
    );
    assert.notEqual(moved, source);
    const { plan, code } = buildUsagePatch(moved, { readImport });
    assert.equal(plan.parts.range, false);
    assert.match(plan.skipped.range, /not at the top of the page component/);
    assert.ok(!code.includes(".useUsageWindow("));
  },
);

test("an early return before the window state skips the time ranges", skipWithoutApp, () => {
  const plan = planUsagePatch(source, { readImport });
  assert.ok(plan.parts.range);
  const early = source.replace(/(let [\w$]+=[\w$]+,\{days:)/, "if(globalThis.__never)return null;$1");
  assert.notEqual(early, source);
  const { plan: changed } = buildUsagePatch(early, { readImport });
  assert.equal(changed.parts.range, false);
});
