// Self-tests of the patched files. `apply` writes nothing unless they pass. All data is made up.
//
// selfTestService runs the emitted hooks with T3's own counter, copied out of the patched server
// (../usage/aggregator.mjs): a marked request must split every bucket into parts that add up to it, and
// T3's own result must stay exactly what it is without us.
//
// selfTestClient runs the client as emitted on the page's own merge function: the numbers of all projects,
// of what matches no thread and of a machine that can't answer must add up to T3's total, and the page
// (all projects, one project, loading, failed) must draw.
import assert from "node:assert/strict";
import { declarationClosure, isIdentifier, parseModule, topLevelDeclarations, walk } from "../../ast.mjs";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT as USAGE } from "../usage/locate.mjs";
import { createTestClient, loadDeclarations, syntheticSummary } from "../usage/selftest.mjs";
import { CLIENT } from "./locate.mjs";
import { MARKER, VERSION } from "./locate-service.mjs";

// T3's counter and its sums per file, runnable on their own.
const NAMES = ["UsageAggregator", "preAggregateFileRecords"];
export function counterOf(source) {
  const ast = parseModule(source);
  const declarations = topLevelDeclarations(ast, source);
  const missing = NAMES.filter((name) => !declarations.has(name));
  if (missing.length) throw new Error(`selftest: ${missing.join(", ")} not found`);
  const imports = new Set(
    ast.body.flatMap((node) => (node.type === "ImportDeclaration" ? node.specifiers.map((s) => s.local.name) : [])),
  );
  const closure = declarationClosure(ast, declarations, NAMES, imports);
  // The one thing it takes from another file: the empty token totals.
  const totals = "{uncachedInputTokens:0,cachedInputTokens:0,cacheCreationTokens:0,outputTokens:0,reasoningTokens:0}";
  const code = [
    ...[...closure.imports].map((name) => `const ${name}=${totals};`),
    ...closure.names.map((name) => declarations.get(name).code),
  ].join("\n");
  return new Function(`"use strict";\n${code}\nreturn {${NAMES.join(",")}};`)();
}

const rate = {
  inputCostPerToken: 5e-6,
  outputCostPerToken: 25e-6,
  cacheCreationCostPerToken: 6e-6,
  cacheCreation1hCostPerToken: 1e-5,
  cacheReadCostPerToken: 5e-7,
  contextTiers: [],
};
const record = (sessionId, day, tokens, { dedupeKey = null, model = "model-a" } = {}) => ({
  provider: "claude",
  timestampMs: Date.parse(`${day}T12:00:00Z`),
  model,
  sessionId,
  totals: {
    uncachedInputTokens: tokens,
    cachedInputTokens: tokens * 3,
    cacheCreationTokens: 7,
    outputTokens: tokens / 10,
    reasoningTokens: 0,
  },
  reportedCostUsd: null,
  speed: "standard",
  dedupeKey,
});

export async function selfTestService(code, name) {
  const { UsageAggregator, preAggregateFileRecords } = counterOf(code);
  const shares = evaluatePrelude(code, name, new Map());
  const options = {
    timeZone: "UTC",
    sinceDay: "2026-01-01",
    untilDay: "2026-01-31",
    resolution: "day",
    rates: new Map([["model-a", rate]]),
    priceOverrides: new Map(),
    modelAliases: new Map(),
  };
  const marked = { ...options, modelFilter: { exclude: [{ model: `${MARKER}:1` }] } };
  const own = [record("one", "2026-01-02", 1000), record("two", "2026-01-02", 500), record("one", "2026-01-03", 300)];
  const shared = record("one", "2026-01-02", 800, { dedupeKey: "request-1" });
  const count = (settings, make, sum) => {
    const counter = make(settings);
    const file = sum(own, settings);
    for (const bucket of file.buckets) counter.addPreAggregated(bucket, "/made-up/one");
    counter.add(shared, "/made-up/one", "one");
    counter.add({ ...shared, sessionId: "copy" }, "/made-up/one", "copy"); // the same request in a fork
    counter.add(record("three", "2026-01-02", 100), "/made-up/two", "three");
    return counter.finish();
  };
  const plain = count(
    options,
    (settings) => new UsageAggregator(settings),
    (records, settings) => preAggregateFileRecords(records, settings),
  );
  const ours = (settings) =>
    count(
      settings,
      (o) => shares.aggregator(UsageAggregator, o),
      (records, o) => shares.preAggregate(preAggregateFileRecords, [records, o]),
    );
  assert.deepEqual(ours(options), plain, "selftest: an unmarked request changed");
  const result = ours(marked);
  assert.deepEqual(result, plain, "selftest: a marked request counts something else");

  // The database can't be read here, so the split is made with a made-up answer.
  const split = shares.internals.splitFor(result.buckets);
  for (const [index, bucket] of result.buckets.entries()) {
    const parts = split.filter(([at]) => at === index);
    const cost = parts.reduce((sum, [, , value]) => sum + value, 0);
    assert.ok(Math.abs(cost - bucket.costUsd) < 1e-9, "selftest: the parts of a bucket don't add up");
  }
  assert.deepEqual([...new Set(split.map(([, session]) => session))].sort(), ["one", "three", "two"]);
  const request = shares.request({ modelFilter: marked.modelFilter, provisional: true, ifRevision: "x" });
  assert.deepEqual(request, { marked: true, input: { modelFilter: marked.modelFilter } });
  return [`self-test: the split of ${result.buckets.length} buckets adds up with T3's own counter`];
}

// ---------------------------------------------------------------- the page
// A stand-in for T3's server part: every bucket goes to the threads in turn, a part of it to none.
export function madeUpAnswer(summary) {
  const projects = [
    ["project-1", "Acme Shop", false],
    ["project-2", "Bookings", false],
    ["project-3", "Old Blog", true],
  ];
  const url = (n) => `https://github.com/acme/shop/pull/${n}`;
  const threads = [
    ["thread-1", "Plan the summer sale", 0, { starts: 3 }],
    ["thread-2", "Add discount codes", 0, { agent: true, parent: 0, built: true, prs: [url(1)] }],
    ["thread-3", "Look at #1", 0, { review: true }],
    ["thread-4", "Calendar on small screens", 1, { prs: [url(2)], deleted: true }],
    ["thread-5", "Something else", 2, {}],
  ];
  const tokens = ({ totals: t }) =>
    t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens;
  const rows = summary.buckets.flatMap((bucket, at) => [
    [at, at % threads.length, bucket.costUsd * 0.75, Math.floor(tokens(bucket) / 2)],
    [at, -1, bucket.costUsd * 0.25, Math.ceil(tokens(bucket) / 2)],
  ]);
  const sources = summary.sources.map((s) => [s.fingerprint.provider, s.fingerprint.resolvedHomePath]);
  const sessions = summary.sources.map((s, at) => [at % threads.length, at, s.distinctSessions]);
  const message = JSON.stringify({ v: VERSION, projects, threads, rows, sources, sessions });
  return { ...summary, sources: [...summary.sources, { fingerprint: { hostId: MARKER }, message }] };
}

// Just enough React to draw our components once: state and effects as they are after the first render.
export function drawing() {
  const contexts = new Map();
  const React = {
    useMemo: (compute) => compute(),
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (current) => ({ current }),
    useEffect: () => {},
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    createContext: (value) => {
      const context = {};
      context.Provider = { context };
      contexts.set(context, value);
      return context;
    },
    useContext: (context) => contexts.get(context),
    Component: class {
      constructor(props) {
        this.props = props;
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  // Everything `element` draws: plain elements, text, and T3's components as they are (`leaf`).
  // `inside`: one of our components, drawn in place of T3's: what is around it is as on the page.
  function draw(element, leaf = () => false, inside = null) {
    if (element === null || element === undefined || typeof element === "boolean") return [];
    if (Array.isArray(element)) return element.flatMap((item) => draw(item, leaf, inside));
    if (typeof element !== "object") return [String(element)];
    const { type, props } = element;
    if (type?.context) {
      const before = contexts.get(type.context);
      contexts.set(type.context, props.value);
      const drawn = draw(props.children, leaf, inside);
      contexts.set(type.context, before);
      return drawn;
    }
    if (typeof type === "function" && !leaf(type)) {
      const made = type.getDerivedStateFromError ? new type(props).render() : type(props);
      return draw(made, leaf, inside);
    }
    if (typeof type === "function" && inside) return draw(jsx(inside, {}), leaf);
    return [{ type, props, children: draw(props.children, leaf, inside) }];
  }
  const all = (drawn) => drawn.flatMap((item) => (typeof item === "string" ? [] : [item, ...all(item.children)]));
  const textOf = (drawn) =>
    drawn
      .map((item) => (typeof item === "string" ? item : item.type === "style" ? "" : textOf(item.children)))
      .join(" ");
  return { React, jsx, draw, all, textOf };
}

// The page's merge function, as the feature "usage" kept it, and the version the page gives it.
function mergeOf(code) {
  const { __t3xOriginalMerge: merge } = loadDeclarations(code, ["__t3xOriginalMerge"], { [USAGE]: {} });
  const versions = new Set();
  walk.full(parseModule(code), (node) => {
    const [, version] = node.arguments ?? [];
    if (node.type === "CallExpression" && isIdentifier(node.callee) && node.arguments.length === 2)
      if (typeof version.value === "number" && wrapsMerge(code, node.callee.name)) versions.add(version.value);
  });
  return { merge, version: [...versions][0] ?? null };
}
const wrapsMerge = (code, name) => code.includes(`function ${name}(...args){return ${USAGE}.mergeWithAccounts(`);

export function selfTestClient(code, plan) {
  const { merge, version } = mergeOf(code);
  assert.ok(typeof merge === "function", "selftest: the page's merge function not found");
  const { React, jsx, draw, all, textOf } = drawing();
  const usage = createTestClient();
  const T3 = { Body: () => null, Chart: () => null, Segmented: () => null, SegmentedItem: () => null };
  const { bindings } = plan;
  const stubs = new Map([
    [bindings.jsx.split(".")[0], { jsx, jsxs: jsx }],
    [bindings.React, React],
    [USAGE, usage],
    ...Object.entries(T3).map(([name, component]) => [bindings[name], component]),
  ]);
  const client = evaluatePrelude(code, CLIENT, stubs);
  const isT3 = (type) => Object.values(T3).includes(type);

  const success = (value) => ({ _tag: "Success", waiting: false, value });
  const asked = [];
  // `answers`: what T3 answers a marked request with.
  const read = (environmentId, summary, answers) => {
    const get = (atom) => (atom.marked ? answers(summary) : success(summary));
    const server = {
      usageSummary: ({ input }) => {
        const marked = input.modelFilter?.exclude?.some((s) => s.model.startsWith(MARKER)) ?? false;
        if (marked) asked.push(input);
        return { marked };
      },
    };
    const input = { sinceDay: summary.sinceDay, untilDay: summary.untilDay, timeZone: "UTC", resolution: "day" };
    const result = client.readSummary(get, server, { environmentId, input });
    return { environmentId, label: environmentId, summary: result.value };
  };
  const summaryOf = (hostId, hourly = false) => syntheticSummary({ contractVersion: version, hostId, hourly });
  const pageOf = (environments, metric, hourly = false) => ({
    merged: usage.mergeWithAccounts(merge, [environments, version]),
    shownWindow: { resolution: hourly ? "hour" : "day", timeZone: "UTC" },
    days: ["2026-01-01", "2026-01-02", "2026-01-03"],
    hours: ["2026-01-01T00:00:00.000Z"],
    hour12: false,
    showingKept: false,
    metric,
    selectedEnvironments: environments,
    hiddenProviders: new Set(),
  });
  const draws = (props) => draw(jsx(client.Body, props), isT3);
  const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

  const ready = (summary) => success(madeUpAnswer(summary));
  let checked = 0;
  for (const hourly of [false, true])
    for (const second of [null, ready, (summary) => success(summary)]) {
      client.internals.without.clear();
      const environments = [read("one", summaryOf("host-a", hourly), ready)];
      if (second) environments.push(read("two", summaryOf("host-b", hourly), second));
      for (const metric of ["cost", "tokens"]) {
        const props = pageOf(environments, metric, hourly);
        const analysis = client.internals.analyse(props);
        const field = metric === "cost" ? "costUsd" : "totalTokens";
        const parts = [...analysis.projects, analysis.unmatched, ...analysis.unsplit].filter(Boolean);
        const total = parts.reduce((sum, part) => sum + part[field], 0);
        assert.ok(near(total, props.merged[field]), "selftest: the projects don't add up to T3's total");
        assert.equal(analysis.unsplit.length, second && second !== ready ? 1 : 0);

        client.internals.openProject(analysis.projects.find((p) => p.title === "Acme Shop"));
        const drawn = draws(props);
        const text = textOf(drawn);
        for (const expected of ["Acme Shop", "Kind of work", "Planning", "Reviews", "Building", "Discount", "Models"])
          assert.ok(new RegExp(expected, "i").test(text), `selftest: one project's view lacks ${expected}`);
        const chart = all(drawn).find((item) => item.type === T3.Chart);
        const lines = (hourly ? chart.props.hourly : chart.props.daily).flatMap((e) => [...e.byProvider.values()]);
        const shown = lines.reduce((sum, value) => sum + value[field], 0);
        const own = analysis.projects.find((p) => p.title === "Acme Shop")[field];
        assert.ok(near(shown, own), "selftest: the chart of one project doesn't add up");
        for (const key of chart.props.providers)
          assert.ok(usage.seriesMeta(key)?.color, "selftest: a line has no colour");
        client.internals.openAll();
        // The counts are drawn inside T3's page, which is a stand-in here: in our context, with its numbers.
        const counts = textOf(draw(jsx(client.Body, props), isT3, client.Counts)).replace(/\s+/g, " ");
        const labels = ["Threads", "Pull requests", "Per thread", hourly ? "Per hour" : "Per day"];
        assert.match(counts, new RegExp(labels.join(" \\S+ ")), "selftest: the counts are not drawn");
        assert.ok(
          all(draws(props)).some((item) => item.type === T3.Body),
          "selftest: T3's page is not drawn",
        );
        checked++;
      }
    }
  // What T3 says is on the page goes through when nothing is loading.
  const environments = [read("one", summaryOf("host-a"), ready)];
  const range = {};
  const shown = { window: range, merged: {}, environments };
  const page = { merged: shown.merged, environments, selectedEnvironments: environments, shown };
  assert.equal(client.useSettled(page, [range, null, new Set()]), page, "selftest: complete numbers are kept back");
  // Not asked while T3 counts, and nothing at all while the switch is off.
  const before = asked.length;
  client.internals.flags.setEnabled("usage-projects", false);
  assert.equal(read("one", summaryOf("host-a"), ready).summary.t3xSplit, undefined);
  client.internals.flags.setEnabled("usage-projects", true);
  assert.equal(asked.length, before, "selftest: the split is asked for with the switch off");
  assert.ok(asked.every((input) => JSON.stringify(input).includes('"resolution":"hour"')));
  const inserted = checkInsertedProps(code, CLIENT);
  return [
    `self-test: all parts add up to T3's total (${checked} cases)`,
    `self-test: ${inserted} inserted components checked`,
    ...plan.warnings.map((warning) => `warning: ${warning}`),
  ];
}
