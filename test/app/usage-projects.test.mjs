// Usage by project against the real T3 Code Nightly: its Usage page and its server (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { usageFeature } from "../../src/features/usage/index.mjs";
import {
  buildUsageProjectsPatch,
  buildUsageServicePatch,
  usageProjectsFeature,
  usageProjectsServiceFeature,
} from "../../src/features/usage-projects/index.mjs";
import { planUsageProjects } from "../../src/features/usage-projects/locate.mjs";
import { MARKER, planUsageServer } from "../../src/features/usage-projects/locate-service.mjs";
import { counterOf } from "../../src/features/usage-projects/selftest.mjs";
import { createUsageShares } from "../../src/features/usage-projects/service.js";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const pageOf = (source) => usageFeature.build(source, { archive }).code;
const original = archive ? archive.readText(usageFeature.findTarget(archive)) : "";
const page = archive ? pageOf(original) : "";
const server = archive ? archive.readText(usageProjectsServiceFeature.findTarget(archive)) : "";

test("the page: every place is found and the self-test passes, without notes", skipWithoutApp, () => {
  const notes = [];
  const { report, warnings } = usageProjectsFeature.build(page, { built: ["usage"], notes });
  assert.deepEqual(notes, []);
  assert.deepEqual(warnings, []);
  assert.match(report.join("\n"), /add up to T3's total/);
});

test("the server: every place is found and the self-test passes, without notes", skipWithoutApp, async () => {
  const notes = [];
  const { warnings } = await buildUsageServicePatch(server, { notes });
  assert.deepEqual(notes, []);
  assert.deepEqual(warnings, []);
});

test("a future build with every identifier of the page renamed is still patched", skipWithoutApp, () => {
  const { plan } = buildUsageProjectsPatch(pageOf(renameAll(original)));
  assert.deepEqual(plan.warnings, []);
  assert.equal(plan.edits.length, planUsageProjects(page).edits.length);
});

test(
  "each clue of the chart, T3's Breakdown and the numbers on the page can go: the places stay",
  skipWithoutApp,
  () => {
    const placed = (code) => {
      const notes = [];
      const { edits } = planUsageProjects(code, { notes });
      const startOf = (name) => edits.find(({ text }) => text.includes(`.${name},`)).start;
      return { places: ["Counts", "ProjectList"].map(startOf), notes };
    };
    const all = placed(page);
    // Same length, so the places can be compared.
    const changes = {
      "the title before it": [/`(Dail|Hourl)y (cost|processed tokens)`/, "`$1i $2`"],
      "its heading": ["`Breakdown`", "`Breakdowm`"],
      "the label of its switch": ["`Usage breakdown`", "`Usage breakdowm`"],
      "its table": ["`table`", "`tablf`"],
      "the chosen range it gets": [/\{days:([\w$]+),window:/, "{dayz:$1,window:"],
    };
    for (const [clue, [from, to]] of Object.entries(changes)) {
      const changed = page.replaceAll(from instanceof RegExp ? new RegExp(from, "g") : from, to);
      assert.notEqual(changed, page, clue);
      const { places, notes } = placed(changed);
      assert.deepEqual(places, all.places, clue);
      assert.ok(
        notes.some((note) => note.includes(`missing: ${clue}`)),
        `${clue}: ${notes.join()}`,
      );
    }
    // The counts go right after the chart, in its column.
    const { edits } = planUsageProjects(page);
    const counts = edits.find(({ text }) => text.includes(".Counts,")).start;
    assert.match(page.slice(counts - 40, counts), /hour12:[\w$]+\}\)$/);
    // A name our code reads or gives to the chart.
    const other = page
      .replaceAll("loadingProviders:", "loadingProviderz:")
      .replaceAll("referenceTime:", "referenceTimf:");
    assert.deepEqual(placed(other).places, all.places);
    const [given] = page.match(/\{[^{}]*loadingProviders:[^{}]*referenceTime:[\w$]+\.untilTime[^{}]*\}/);
    for (const name of ["providers", "hourly"]) {
      const renamed = page.replace(given, given.replace(new RegExp(`\\b${name}:`), "other:"));
      assert.throws(() => planUsageProjects(renamed), new RegExp(`locate: the chart gets no ${name}`));
    }
    const without = page.replaceAll("shown:", "shewn:");
    assert.notEqual(without, page);
    assert.throws(() => planUsageProjects(without), /locate: the numbers on the page have no shown/);
  },
);

test("one renamed function of the server doesn't lose it", skipWithoutApp, () => {
  for (const name of ["UsageAggregator", "preAggregateFileRecords", "readDirectoryVolumeId"]) {
    const notes = [];
    const changed = server.replace(new RegExp(`\\b${name}\\b`, "g"), `${name}2`);
    assert.notEqual(changed, server);
    assert.ok(planUsageServer(changed, { notes }).edits.length > 0);
    assert.ok(notes.length > 0, `${name}: the change is noted`);
  }
});

test("without the usage feature, or in a changed page or server, only this feature is skipped", skipWithoutApp, () => {
  assert.throws(() => usageProjectsFeature.build(original, { built: [] }), /needs the feature usage/);
  assert.throws(() => planUsageProjects(original), /needs the feature usage/);
  // T3's page content under other names: usage per account and time ranges don't need them.
  const changed = original.replaceAll("showingKept", "stillShown");
  assert.notEqual(changed, original);
  const usage = usageFeature.build(changed, { archive });
  assert.ok(usage.plan.parts.core && usage.plan.parts.range && usage.plan.parts.rows);
  assert.throws(() => planUsageProjects(usage.code), /locate/);
  const elsewhere = server.replaceAll("priceOverrides", "prices").replaceAll("UsageAggregator", "Counter");
  assert.throws(() => planUsageServer(elsewhere), /usage counter/);
});

test("T3's own counter: a made-up month in many files and forks, split without losing a token", skipWithoutApp, () => {
  const { UsageAggregator, preAggregateFileRecords } = counterOf(server);
  let seed = 11;
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
  const rate = { inputCostPerToken: 3e-6, outputCostPerToken: 15e-6, cacheCreationCostPerToken: 4e-6 };
  const rates = new Map(
    ["model-a", "model-b"].map((m) => [
      m,
      { ...rate, cacheCreation1hCostPerToken: 6e-6, cacheReadCostPerToken: 3e-7, contextTiers: [] },
    ]),
  );
  const files = Array.from({ length: 60 }, (_, file) =>
    Array.from({ length: 40 }, () => ({
      provider: "claude",
      timestampMs: Date.UTC(2026, 0, 1 + random(28), random(24)),
      model: ["model-a", "model-b", "no-price"][random(3)],
      sessionId: `session-${file % 7 === 0 ? random(3) : file}`,
      totals: {
        uncachedInputTokens: random(9000),
        cachedInputTokens: random(90000),
        cacheCreationTokens: random(900),
        outputTokens: random(2000),
        reasoningTokens: 0,
      },
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: random(3) === 0 ? `request-${random(200)}` : null, // some are in several files
    })),
  );
  const shares = createUsageShares({ marker: MARKER, version: 1, loadModules: null });
  for (const resolution of ["day", "hour"]) {
    const options = {
      timeZone: "Europe/Vilnius",
      sinceDay: "2026-01-02",
      untilDay: "2026-01-27",
      resolution,
      ...(resolution === "hour" ? { sinceTimeMs: Date.UTC(2026, 0, 2), untilTimeMs: Date.UTC(2026, 0, 27) } : {}),
      rates,
      priceOverrides: new Map(),
      modelAliases: new Map(),
    };
    const count = (counter, sum, settings) => {
      files.forEach((records, at) => {
        const folder = `/made-up/${at % 3}`;
        const shared = records.filter((r) => r.dedupeKey !== null);
        const own = records.filter((r) => r.dedupeKey === null);
        if (resolution === "day") for (const b of sum(own, settings).buckets) counter.addPreAggregated(b, folder);
        else for (const r of own) counter.add(r, folder, r.sessionId);
        for (const r of shared) counter.add(r, folder, r.sessionId);
      });
      return counter.finish();
    };
    const plain = count(new UsageAggregator(options), preAggregateFileRecords, options);
    const marked = { ...options, modelFilter: { exclude: [{ model: `${MARKER}:1` }] } };
    const ours = count(
      shares.aggregator(UsageAggregator, marked),
      (records, settings) => shares.preAggregate(preAggregateFileRecords, [records, settings]),
      marked,
    );
    assert.ok(plain.buckets.some((b) => b.costUsd > 0));
    assert.deepEqual(ours, plain);
    const split = shares.internals.splitFor(ours.buckets);
    assert.ok(Array.isArray(split) && ours.buckets.length > 100);
    ours.buckets.forEach((bucket, at) => {
      const parts = split.filter(([index]) => index === at);
      const { totals: t } = bucket;
      const tokens = t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens;
      assert.equal(
        parts.reduce((n, p) => n + p[3], 0),
        tokens,
      );
      assert.ok(Math.abs(parts.reduce((n, p) => n + p[2], 0) - bucket.costUsd) < 1e-9);
    });
  }
});
