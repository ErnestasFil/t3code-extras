// Copying T3 Code's usage aggregator out of its server bundle, on small stand-in bundles in the two
// shapes seen so far. (The real bundle is covered by test/app/usage.test.mjs when the app is installed.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregatorOf, copyAggregator } from "../../src/features/usage/aggregator.mjs";

// The aggregator's API as the self-test uses it, reduced to what these tests need.
const server = ({ totals = "EMPTY_TOTALS", head = "" } = {}) => `
${head}
function roundUsd(e) { return Math.round(e * 1e6) / 1e6; }
function makeDayFormatter(e) { return (ms) => new Date(ms).toISOString().slice(0, 10); }
function parseRateTable(e) { return new Map(Object.entries(e ?? {})); }
function createOverrideRateTable(e) { return new Map(Object.entries(e)); }
function resolveModelAliases(e) { const n = new Map(); for (const t in e) n.set(t, e[t]); return n; }
var UsageAggregator = class {
  #e = new Map();
  constructor(e) { this.day = makeDayFormatter(e.timeZone); }
  add(e) {
    let t = this.day(e.timestampMs), n = this.#e.get(t) ?? { day: t, totals: { ...${totals} }, costUsd: 0 };
    n.totals.outputTokens += e.totals.outputTokens; n.costUsd = roundUsd(n.costUsd + 0.1);
    this.#e.set(t, n);
    return !0;
  }
  finish() { return { buckets: [...this.#e.values()] }; }
};
`;

// Older builds: esbuild, region comments, the zero totals declared in the same file.
const esbuildServer = `
// src/contracts/usage.ts
var EMPTY_TOTALS = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 };
// src/usage/usagePricing.ts
${server()}
var STREAMING_THRESHOLD_BYTES = 1048576;
export { UsageAggregator };
`;

// Newer builds (0.1.17-nightly 6360 already): rolldown, no comments, merged declarations, the zero totals imported from a shared
// chunk under a minified name, and minified locals reusing import names.
const rolldownServer = server({
  totals: "Hr",
  head: `import{a as e,r as t}from"./rolldown-runtime.mjs";import{it as Hr,x as Effect}from"./runtimeLayer.mjs";
var dK=36e5,lK=Effect.make(),oK=/* @__PURE__ */ new Set([\`openai\`]);`,
});
const runtimeLayer = `
import { y } from "./other.mjs";
const UD = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 },
  make = () => y();
export { UD as it, make as x };
`;
const modules = { "./runtimeLayer.mjs": runtimeLayer };
const readModule = (specifier) => modules[specifier] ?? null;
// Uses a function from the shared chunk, which can't be taken out of it.
const usesEffect = rolldownServer.replace("roundUsd(n.costUsd + 0.1)", "roundUsd(n.costUsd + Effect())");

// Runs a copy (our own stand-in code here, never T3's) through the API the self-test uses.
function aggregate(code) {
  const { UsageAggregator, parseRateTable, createOverrideRateTable, resolveModelAliases } = new Function(code)();
  assert.equal(parseRateTable({ a: 1 }).get("a"), 1);
  assert.equal(createOverrideRateTable({}).size, 0);
  assert.equal(resolveModelAliases({ x: "y" }).get("x"), "y");
  const aggregator = new UsageAggregator({ timeZone: "UTC" });
  aggregator.add({ timestampMs: 0, totals: { outputTokens: 5 } });
  return aggregator.finish().buckets;
}

test("the esbuild bundle (region comments, constants in the same file) is copied", () => {
  const code = copyAggregator(esbuildServer, readModule);
  assert.deepEqual(aggregate(code), [
    {
      day: "1970-01-01",
      totals: {
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 5,
        reasoningTokens: 0,
      },
      costUsd: 0.1,
    },
  ]);
  assert.doesNotMatch(code, /STREAMING_THRESHOLD_BYTES/, "only what the aggregator uses");
});

test("the rolldown bundle (no comments, an imported constant) is copied", () => {
  const code = copyAggregator(rolldownServer, readModule);
  assert.equal(aggregate(code)[0].totals.outputTokens, 5);
  assert.match(code, /^const Hr=\{ uncachedInputTokens: 0, /m, "the constant is taken from the chunk exporting it");
  // `e` and `t` are imports too, but every use in the aggregator is a local of the same name.
  assert.doesNotMatch(code, /Effect|lK|oK|dK/, "declarations merged with unused ones are left out");
});

test("an import that isn't plain data is refused (its chunk's code would have to run)", () => {
  assert.throws(
    () => copyAggregator(usesEffect, readModule),
    /Effect \(imported from \.\/runtimeLayer\.mjs\) is not plain data/,
  );
  assert.throws(
    () => copyAggregator(rolldownServer, () => null),
    /Hr \(imported from \.\/runtimeLayer\.mjs\) could not be read/,
  );
});

test("a top-level value that isn't a plain definition is refused (copying it would run T3's code)", () => {
  const callsAtLoad = rolldownServer.replace(
    "this.day = makeDayFormatter(e.timeZone);",
    "this.day = makeDayFormatter(lK);",
  );
  assert.throws(() => copyAggregator(callsAtLoad, readModule), /lK is not a plain definition/);
});

test("a class that would run code when it is defined is refused", () => {
  const classes = [
    ["a static block", "var UsageAggregator = class {\n  static { globalThis.ran = 1; }"],
    ["a static field value", "var UsageAggregator = class {\n  static cache = makeDayFormatter();"],
    ["a computed method name", "var UsageAggregator = class {\n  [makeDayFormatter()]() {}"],
    ["extends", "var UsageAggregator = class extends Object {"],
  ];
  for (const [what, head] of classes) {
    const changed = rolldownServer.replace("var UsageAggregator = class {", head);
    assert.notEqual(changed, rolldownServer, what);
    assert.throws(() => copyAggregator(changed, readModule), /UsageAggregator is not a plain definition/, what);
  }
  // The same as a class declaration, which isn't a variable with an initializer.
  const declared = rolldownServer.replace(
    "var UsageAggregator = class {",
    "class UsageAggregator {\n  static { globalThis.ran = 1; }",
  );
  assert.throws(() => copyAggregator(declared, readModule), /UsageAggregator is not a plain definition/);
  // Instance fields and plain static values only run or exist without calling anything.
  const fine = rolldownServer.replace(
    "var UsageAggregator = class {",
    "var UsageAggregator = class {\n  static limit = 5;",
  );
  assert.equal(aggregate(copyAggregator(fine, readModule))[0].totals.outputTokens, 5);
  assert.equal(globalThis.ran, undefined, "nothing ran");
});

test("an imported constant must be data all the way down, and may be exported either way", () => {
  const withFunction = {
    "./runtimeLayer.mjs": runtimeLayer.replace("reasoningTokens: 0 }", "reasoningTokens: 0, f: () => 1 }"),
  };
  assert.throws(() => copyAggregator(rolldownServer, (sp) => withFunction[sp] ?? null), /Hr .* is not plain data/);
  const exportedConst = {
    "./runtimeLayer.mjs": `export const it = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 };`,
  };
  const code = copyAggregator(rolldownServer, (sp) => exportedConst[sp] ?? null);
  assert.equal(aggregate(code)[0].totals.outputTokens, 5);
});

test("a bundle that defines its own Map is refused (its `new Map()` would run that code)", () => {
  const ownMap = rolldownServer.replace(
    "var UsageAggregator",
    "function Map() { globalThis.ran = 1; }\nvar UsageAggregator",
  );
  assert.throws(() => copyAggregator(ownMap, readModule), /Map is redefined by the bundle/);
});

test("a missing part of the API is reported by name", () => {
  const renamed = esbuildServer.replaceAll("resolveModelAliases", "resolveAliases");
  assert.throws(() => copyAggregator(renamed, readModule), /^Error: resolveModelAliases not found$/);
});

test("from an archive: the server module that defines the aggregator, or why it couldn't be copied", () => {
  const archiveWith = (files) => ({
    list: () => Object.keys(files),
    readText: (relPath) => {
      const name = relPath.split("/").pop();
      if (!(name in files)) throw new Error("not found");
      return files[name];
    },
  });
  const files = { client: "", "001_Migration.mjs": "export {}", "runtimeLayer.mjs": runtimeLayer };
  const found = aggregatorOf(archiveWith({ ...files, "server-a1.mjs": rolldownServer }));
  assert.equal(found.problem, null);
  assert.equal(aggregate(found.code)[0].totals.outputTokens, 5);

  const broken = aggregatorOf(archiveWith({ ...files, "server-a1.mjs": usesEffect }));
  assert.equal(broken.code, null);
  assert.match(broken.problem, /^server-a1\.mjs: /);
  assert.deepEqual(aggregatorOf(archiveWith(files)), {
    code: null,
    problem: "no server module defines UsageAggregator",
  });
});

test("a function that T3's bundler wrote where it is used is copied too, unless it needs what is around it", () => {
  const declared = "function createOverrideRateTable(e) { return new Map(Object.entries(e)); }";
  const inPlace = (body, more = "") =>
    rolldownServer.replace(
      declared,
      `var read = (s, r) => { let own = 1; return (function createOverrideRateTable(e) { ${body} })(s.prices); };${more}`,
    );
  const fine = inPlace("let own = Object.entries(e); return new Map(own);");
  assert.notEqual(fine, rolldownServer);
  aggregate(copyAggregator(fine, readModule));
  for (const source of [
    inPlace("return own ? new Map() : r;"),
    inPlace("return new Map();", "var again = (function createOverrideRateTable(e) { return e; })(1);"),
  ])
    assert.throws(() => copyAggregator(source, readModule), /createOverrideRateTable not found/);
});
