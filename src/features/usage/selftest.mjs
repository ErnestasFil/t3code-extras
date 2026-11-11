// Self-test of a patched Usage chunk. `apply` writes nothing unless it passes.
//
// The page's merge function (as patched: our wrapper around T3 Code's original) is pulled out of
// the patched source by parsing it, with its top-level dependencies, and run against usage
// summaries together with our client:
//   synthetic data  always: 2 providers x 2-3 accounts x models x days/hours, 1-2 environments
//   real data       on the user's machine: summaries built with T3 Code's own server aggregator
//                   from its usage scan cache (skipped when either is unavailable)
import assert from "node:assert/strict";
import fs from "../../fs.mjs";
import os from "node:os";
import path from "node:path";
import { isMember, isShadowed, jsxCall, moduleBindings, parseModule, walk } from "../../ast.mjs";
import { createUsageClient } from "./client.js";
import { CLIENT } from "./locate.mjs";

// ---------------------------------------------------------------- page stand-ins
export const TEST_PROVIDER_TABLE = {
  codex: { label: "Codex", color: "#ffffff", driverKind: "codex" },
  claude: { label: "Claude Code", color: "#d97757", driverKind: "claudeAgent" },
};

// JSX elements as plain objects, so rendered output can be inspected.
const jsx = (type, props, key) => ({ type, props, key });
const fakeReact = {
  useMemo: (compute) => compute(),
  useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};
const testFormat = {
  cost: (v) => `$${v.toFixed(2)}`,
  tokens: (v) => `${Math.round(v)}`,
  percent: (v) => `${(v * 100).toFixed(1)}%`,
  count: (v) => String(v),
};

// Feature switches backed by a plain object instead of localStorage.
export function testFlags(initial = {}) {
  const state = { ...initial };
  return {
    isEnabled: (id) => state[id] !== false,
    setEnabled: (id, on) => (state[id] = on),
    subscribe: () => () => {},
  };
}

export function createTestClient({ settings = {}, providerTable = TEST_PROVIDER_TABLE, flags = testFlags() } = {}) {
  const page = {
    jsx,
    jsxs: jsx,
    React: fakeReact,
    useSettings: (select) => select(settings),
    providerTable,
    ProviderIcon: function Icon() {},
    format: testFormat,
  };
  return createUsageClient(() => page, flags);
}

// Evaluates top-level declarations of `source` (and what they reference) in a sandbox function.
// Imports and names in `stubs` are provided from outside. Variable initializers that could call
// into the page are not evaluated (the variable is declared without a value).
export function loadDeclarations(source, roots, stubs) {
  const ast = parseModule(source);
  const declarations = new Map();
  const imports = new Set();
  for (const node of ast.body) {
    if (node.type === "ImportDeclaration") for (const s of node.specifiers) imports.add(s.local.name);
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id)
      declarations.set(node.id.name, node);
    if (node.type === "VariableDeclaration")
      for (const d of node.declarations) if (d.id.type === "Identifier") declarations.set(d.id.name, d);
  }
  const isSafeInitializer = (init) => {
    if (!init) return true;
    let safe = true;
    walk.recursive(init, null, {
      Function() {}, // function bodies run later, not at declaration
      CallExpression(n, state, visit) {
        if (n.callee.type === "Identifier" && declarations.has(n.callee.name))
          for (const a of n.arguments) visit(a, state);
        else safe = false;
      },
      NewExpression(n, state, visit) {
        if (!(n.callee.type === "Identifier" && ["Map", "Set", "WeakMap", "Array", "Object"].includes(n.callee.name)))
          safe = false;
        for (const a of n.arguments) visit(a, state);
      },
    });
    return safe;
  };
  const included = new Set();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.pop();
    if (included.has(name) || name in stubs || !declarations.has(name)) continue;
    included.add(name);
    walk.full(declarations.get(name), (n) => {
      if (n.type === "Identifier" && !included.has(n.name) && declarations.has(n.name) && !(n.name in stubs))
        queue.push(n.name);
    });
  }
  const code = [];
  for (const node of ast.body) {
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && included.has(node.id?.name))
      code.push(source.slice(node.start, node.end));
    if (node.type === "VariableDeclaration")
      for (const d of node.declarations)
        if (d.id.type === "Identifier" && included.has(d.id.name))
          code.push(isSafeInitializer(d.init) ? `var ${source.slice(d.start, d.end)};` : `var ${d.id.name};`);
  }
  const outside = [...new Set([...Object.keys(stubs), ...imports])].filter((n) => !included.has(n));
  const exported = roots.filter((n) => included.has(n));
  const sandbox = new Function(...outside, `${code.join("\n")}\nreturn {${exported.join(",")}};`);
  return sandbox(...outside.map((n) => stubs[n]));
}

// The patched merge function wired to `client`: { merge, originalMerge }.
export function loadMerge(patchedSource, plan, client) {
  const loaded = loadDeclarations(patchedSource, [plan.mergeName, "__t3xOriginalMerge"], { [CLIENT]: client });
  return { merge: loaded[plan.mergeName], originalMerge: loaded.__t3xOriginalMerge };
}

// The client exactly as the patch creates it: the `var __t3xUsage = ...` statement of the patched
// chunk, evaluated with stand-ins for the page bindings it names. `missing` lists bindings that are
// left undefined, to check what the client does before the chunk has finished loading.
export function loadPrelude(patchedSource, plan, { settings = {}, missing = [] } = {}) {
  const ast = parseModule(patchedSource);
  const declaration = ast.body.find((n) => n.type === "VariableDeclaration" && n.declarations[0].id.name === CLIENT);
  if (!declaration) throw new Error("self-test: the client prelude is missing");
  const b = plan.bindings;
  const stubs = new Map([
    [b.jsx, { jsx, jsxs: jsx }],
    [b.jsxs, { jsx, jsxs: jsx }],
    [b.React, fakeReact],
    [b.useSettings, (select) => select(settings)],
    [b.providerTable, TEST_PROVIDER_TABLE],
    [b.ProviderIcon, function Icon() {}],
    ...Object.entries(b.format).map(([kind, name]) => [name, testFormat[kind]]),
  ]);
  stubs.delete(null);
  for (const name of missing) stubs.set(name, undefined);
  const init = patchedSource.slice(declaration.declarations[0].init.start, declaration.declarations[0].init.end);
  return new Function(...stubs.keys(), `return ${init};`)(...stubs.values());
}

// Every component the patch inserts gets its props from variables that exist where it is inserted
// (a variable from another scope would throw while the page renders, outside any error boundary).
export function checkInsertedProps(patchedSource) {
  const ast = parseModule(patchedSource);
  const moduleNames = moduleBindings(ast);
  let checked = 0;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const [type, props] = node.arguments ?? [];
    if (!jsxCall(node) || !isMember(type, type?.property?.name) || type.object.name !== CLIENT) return;
    for (const property of props?.properties ?? []) {
      if (property.value.type !== "Identifier") continue;
      const name = property.value.name;
      assert.ok(
        isShadowed(name, ancestors) || moduleNames.has(name),
        `self-test: ${type.property.name} uses ${name}, which does not exist there`,
      );
    }
    checked++;
  });
  return checked;
}

// ---------------------------------------------------------------- inputs
const SPEEDS = ["standard", "fast", "ultrafast"];
const dayString = (ms, timeZone) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(ms),
  );

// Synthetic summaries: deterministic and independent of T3 Code's server.
export function syntheticSummary({
  contractVersion,
  hostId = "host-a",
  home = "/Users/me",
  hourly = false,
  readAt = "2026-01-02T00:00:00.000Z",
}) {
  const accounts = [
    ["codex", `${home}/.codex/sessions`, ["gpt-a", "gpt-b"]],
    ["codex", `${home}/.codex_work/sessions`, ["gpt-a"]],
    ["claude", `${home}/.claude/projects`, ["opus", "sonnet"]],
    ["claude", `${home}/.claude_work/projects`, ["opus"]],
    ["claude", `${home}/.claude_old/projects`, ["haiku"]],
  ];
  const buckets = [];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [provider, folder, models] of accounts)
    for (const model of models)
      for (let day = 1; day <= 3; day++)
        for (let hour = 0; hour < (hourly ? 3 : 1); hour++) {
          const totals = {
            uncachedInputTokens: Math.round(random() * 1e4),
            cachedInputTokens: Math.round(random() * 1e5),
            cacheCreationTokens: Math.round(random() * 1e3),
            outputTokens: Math.round(random() * 1e4),
            reasoningTokens: 0,
          };
          const costUsd = Math.round(random() * 1e4) / 100;
          buckets.push({
            day: `2026-01-0${day}`,
            ...(hourly ? { hourStart: `2026-01-0${day}T0${hour}:00:00.000Z` } : {}),
            provider,
            model,
            sourcePath: folder,
            totals,
            costUsd,
            records: 1 + Math.round(random() * 9),
            unpricedRecords: 0,
            cacheSavingsUsd: 0,
            costSource: "modelPriced",
            categoryCostUsd: {
              input: costUsd / 4,
              cacheRead: costUsd / 4,
              cacheWrite: costUsd / 4,
              output: costUsd / 4,
            },
          });
        }
  // A bucket without sourcePath while claude has 3 sources can't be attributed: it must land in the
  // unattributed ("") account, and totals must still match.
  buckets.push({
    day: "2026-01-01",
    ...(hourly ? { hourStart: "2026-01-01T00:00:00.000Z" } : {}),
    provider: "claude",
    model: "opus",
    totals: {
      uncachedInputTokens: 5,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 5,
      reasoningTokens: 0,
    },
    costUsd: 0.5,
    records: 1,
    unpricedRecords: 0,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
  });
  const sources = accounts.map(([provider, folder], i) => ({
    fingerprint: { hostId, provider, resolvedHomePath: folder, volumeId: "v1" },
    status: "ok",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: 0,
    distinctSessions: 3 + i,
    message: null,
  }));
  return {
    contractVersion,
    readAt,
    timeZone: "UTC",
    sinceDay: "2026-01-01",
    untilDay: "2026-01-03",
    buckets,
    sources,
    pricing: {},
    scanDurationMs: 0,
  };
}

export const SYNTHETIC_INSTANCES = {
  codex: { driver: "codex", config: {} },
  codex_work: { driver: "codex", displayName: "Codex Work", config: { homePath: "~/.codex_work" } },
  claudeAgent: { driver: "claudeAgent", config: {} },
  claude_work: {
    driver: "claudeAgent",
    displayName: "Claude Work",
    accentColor: "#eb2525",
    config: { homePath: "/Users/me/.claude_work" },
  },
};

// Real summaries through T3 Code's own UsageAggregator (from its server bundle) and its usage scan
// cache in ~/.t3/userdata. Returns null when either can't be used.
export function realDataBuilder({ serverSource, userdata = path.join(os.homedir(), ".t3/userdata"), contractVersion }) {
  try {
    const cacheName = fs
      .readdirSync(userdata)
      .filter((f) => /^usage-scan-cache-v\d+\.json$/.test(f))
      .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
      .pop();
    if (!cacheName) return null;
    const read = (file) => JSON.parse(fs.readFileSync(path.join(userdata, file), "utf8"));
    const cache = read(cacheName);
    const rates = read("usage-model-rates.json");
    const settings = read("settings.json");
    const start = serverSource.indexOf("// src/usage/usagePricing.ts");
    const end = serverSource.indexOf("const STREAMING_THRESHOLD_BYTES", start);
    if (start < 0 || end < 0) return null;
    const EMPTY_TOTALS = {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    };
    const server = new Function(
      "EMPTY_TOTALS",
      `${serverSource.slice(start, end)}\nreturn { UsageAggregator, parseRateTable, createOverrideRateTable, resolveModelAliases };`,
    )(EMPTY_TOTALS);

    const decodeFile = (entry) => {
      const records = [];
      for (const row of [...entry.r, ...entry.t]) {
        const [
          timestampMs,
          modelIndex,
          sessionIndex,
          uncached,
          cached,
          creation,
          output,
          reasoning,
          dedupeKey,
          reportedCostUsd,
          speedIndex,
          rateModelIndex,
        ] = row;
        const model = cache.models[modelIndex];
        if (entry.p === "claude" && model === "<synthetic>") continue;
        records.push({
          provider: entry.p,
          timestampMs,
          model,
          ...(typeof rateModelIndex === "number" ? { rateModel: cache.models[rateModelIndex] } : {}),
          sessionId: (typeof sessionIndex === "number" ? cache.sessions[sessionIndex] : undefined) ?? "",
          totals: {
            uncachedInputTokens: uncached,
            cachedInputTokens: cached,
            cacheCreationTokens: creation,
            outputTokens: output,
            reasoningTokens: reasoning,
          },
          reportedCostUsd: typeof reportedCostUsd === "number" ? reportedCostUsd : null,
          speed: SPEEDS[speedIndex] ?? "standard",
          dedupeKey: typeof dedupeKey === "string" ? dedupeKey : null,
        });
      }
      return records;
    };
    const sources = Object.entries(cache.sources).map(([key, s]) => ({
      provider: key.split("\0")[0],
      dir: s.dir,
      volumeId: s.volumeId,
    }));

    // The summary the server would return for a request. Unlike the server, an hourly window may
    // be longer than 24h here (ground truth for joined custom ranges).
    const buildInput = (input, { hostId = "local-host" } = {}) => {
      const { timeZone, sinceDay, untilDay } = input;
      const hourly = input.resolution === "hour";
      const window = hourly
        ? { sinceTimeMs: Date.parse(input.sinceTime), untilTimeMs: Date.parse(input.untilTime) }
        : {};
      const aggregator = new server.UsageAggregator({
        timeZone,
        sinceDay,
        untilDay,
        resolution: hourly ? "hour" : "day",
        ...window,
        rates: server.parseRateTable(rates.document),
        priceOverrides: server.createOverrideRateTable(settings.usagePriceOverrides ?? {}),
        modelAliases: server.resolveModelAliases(settings.usageModelAliases ?? {}),
      });
      const windowStartMs = (window.sinceTimeMs ?? Date.parse(`${sinceDay}T00:00:00Z`)) - 1296e5;
      const filesBySource = sources.map((src) =>
        Object.entries(cache.files)
          .filter(([file, e]) => e.p === src.provider && file.startsWith(`${src.dir}/`) && e.m >= windowStartMs)
          .map(([file, e]) => ({ path: file, records: decodeFile(e) })),
      );
      // Same cross-file session handling as the server (Claude copies records into resumed transcripts).
      const firstFile = new Map();
      const shared = new Set();
      filesBySource.flat().forEach((file, index) => {
        for (const r of file.records) {
          if (r.provider !== "claude" || !r.sessionId) continue;
          const first = firstFile.get(r.sessionId);
          if (first === undefined) firstFile.set(r.sessionId, index);
          else if (first !== index) shared.add(r.sessionId);
        }
      });
      const summarySources = sources.map((src, i) => {
        const sessionIds = new Set();
        let scannedFiles = 0;
        for (const file of filesBySource[i]) {
          if (file.records.length === 0) continue;
          scannedFiles++;
          const occurrences = new Map();
          for (const record of file.records) {
            let r = record;
            if (record.provider === "claude" && shared.has(record.sessionId)) {
              const key = JSON.stringify([
                record.provider,
                record.sessionId,
                record.timestampMs,
                record.model,
                record.totals,
              ]);
              const n = (occurrences.get(key) ?? 0) + 1;
              occurrences.set(key, n);
              r = { ...record, dedupeKey: `${key}:${n}` };
            }
            if (aggregator.add(r, src.dir) && record.sessionId) sessionIds.add(record.sessionId);
          }
        }
        return {
          fingerprint: { hostId, provider: src.provider, resolvedHomePath: src.dir, volumeId: src.volumeId },
          status: "ok",
          scannedFiles,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: sessionIds.size,
          message: null,
        };
      });
      return {
        contractVersion,
        readAt: new Date().toISOString(),
        timeZone,
        sinceDay,
        untilDay,
        buckets: aggregator.finish().buckets,
        sources: summarySources,
        pricing: {},
        scanDurationMs: 0,
      };
    };
    const build = ({ days = 7, hourly = false } = {}) => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const now = Date.now();
      const untilDay = dayString(now, timeZone);
      const [y, m, d] = untilDay.split("-").map(Number);
      const sinceDay = hourly
        ? dayString(now - 864e5, timeZone)
        : new Date(Date.UTC(y, m - 1, d - (days - 1))).toISOString().slice(0, 10);
      const untilTimeMs = Math.floor(now / 6e4) * 6e4;
      return buildInput(
        hourly
          ? {
              sinceDay,
              untilDay,
              timeZone,
              resolution: "hour",
              sinceTime: new Date(untilTimeMs - 864e5).toISOString(),
              untilTime: new Date(untilTimeMs).toISOString(),
            }
          : { sinceDay, untilDay, timeZone, resolution: "day" },
      );
    };
    build({ days: 1 }); // fail early if the aggregator API changed
    return { build, buildInput, settings };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- checks
const close = (a, b, what) =>
  assert.ok(Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b)), `${what}: ${a} != ${b}`);
const withoutAccounts = (merged) => ({
  ...merged,
  providers: merged.providers.map(({ accounts, ...p }) => p),
  daily: merged.daily.map(({ byAccount, ...d }) => d),
  hourly: merged.hourly.map(({ byAccount, ...h }) => h),
});

// Accounts add up to providers, models and every day/hour; the page's own fields are unchanged.
export function checkMerged({ client, merge, originalMerge }, environments, contractVersion, instances, label) {
  const merged = merge(environments, contractVersion);
  assert.deepEqual(
    withoutAccounts(merged),
    originalMerge(environments, contractVersion),
    `${label}: the page's own numbers are unchanged`,
  );
  const { accountsByInstance } = client.internals;
  for (const p of merged.providers) {
    const accounts = p.accounts ?? [];
    for (const field of ["costUsd", "totalTokens", "records", "sessions", "costShare", "tokenShare"])
      close(
        accounts.reduce((sum, a) => sum + a[field], 0),
        p[field],
        `${label} ${p.provider} accounts ${field}`,
      );
    const rows = accountsByInstance(p.provider, accounts, instances);
    for (const field of ["costUsd", "totalTokens", "records", "sessions"])
      close(
        rows.reduce((sum, a) => sum + a[field], 0),
        p[field],
        `${label} ${p.provider} instances ${field}`,
      );
    for (const a of accounts)
      for (const field of ["costUsd", "totalTokens"])
        close(
          a.models.reduce((sum, m) => sum + m[field], 0),
          a[field],
          `${label} ${a.sourcePath} models ${field}`,
        );
  }
  const costByModel = new Map();
  for (const p of merged.providers)
    for (const a of p.accounts ?? [])
      for (const m of a.models)
        costByModel.set(`${p.provider} ${m.model}`, (costByModel.get(`${p.provider} ${m.model}`) ?? 0) + m.costUsd);
  for (const m of merged.models)
    close(costByModel.get(`${m.provider} ${m.model}`) ?? 0, m.costUsd, `${label} model ${m.model}`);
  for (const entry of [...merged.daily, ...merged.hourly]) {
    const sums = new Map();
    for (const [key, v] of entry.byAccount) {
      const provider = key.split("\0")[0];
      const sum = sums.get(provider) ?? { costUsd: 0, totalTokens: 0 };
      sums.set(provider, { costUsd: sum.costUsd + v.costUsd, totalTokens: sum.totalTokens + v.totalTokens });
    }
    for (const [provider, v] of entry.byProvider) {
      close(sums.get(provider)?.costUsd ?? 0, v.costUsd, `${label} ${entry.hourStart ?? entry.day} ${provider} cost`);
      close(
        sums.get(provider)?.totalTokens ?? 0,
        v.totalTokens,
        `${label} ${entry.hourStart ?? entry.day} ${provider} tokens`,
      );
    }
  }
  return merged;
}

// The split chart shows the same totals per day/hour, and every series has a band and a color.
export function checkChart(client, merged, instances, providerTable, label) {
  const providers = merged.providers.map((p) => p.provider);
  const list = Object.keys(providerTable);
  for (const resolution of ["day", "hour"]) {
    const out = client.internals.chartProps(
      { providers, daily: merged.daily, hourly: merged.hourly, resolution },
      instances,
    );
    const bands = client.seriesKeys(list);
    for (const key of out.providers) assert.ok(bands.includes(key), `${label}: band for series ${key}`);
    assert.equal(new Set(bands).size, bands.length, `${label}: bands are unique`);
    const source = resolution === "hour" ? merged.hourly : merged.daily;
    (resolution === "hour" ? out.hourly : out.daily).forEach((entry, i) => {
      for (const metric of ["costUsd", "totalTokens"]) {
        const shown = bands.reduce((sum, key) => sum + (entry.byProvider.get(key)?.[metric] ?? 0), 0);
        const expected = providers.reduce((sum, p) => sum + (source[i].byProvider.get(p)?.[metric] ?? 0), 0);
        close(shown, expected, `${label} chart ${resolution} ${entry.hourStart ?? entry.day} ${metric}`);
      }
    });
    for (const key of out.providers) {
      const meta = client.seriesMeta(key);
      assert.ok(meta.label && meta.color && meta.driverKind, `${label}: meta for ${key}`);
    }
  }
}

// Every component renders without throwing, and the tooltip swatch uses the series color.
export function checkRender(client, merged, label) {
  const { ProviderAccountRows, AccountTable, ModelAccounts, TooltipSwatch, accountSeries } = client.internals;
  const chartInput = { providers: merged.providers.map((p) => p.provider), daily: merged.daily, hourly: merged.hourly };
  for (const metric of ["cost", "tokens"]) {
    for (const p of merged.providers) ProviderAccountRows({ provider: p.provider, merged, metric });
    const table = AccountTable({ merged, metric, onSelectModel: () => {} });
    assert.equal(table.type, "table", `${label}: account table`);
    const rows = table.props.children[1].props.children;
    if (merged.records > 0)
      assert.ok(
        Array.isArray(rows) && rows.some((r) => String(r.key).startsWith("account:")),
        `${label}: account rows`,
      );
    for (const m of merged.models) {
      const split = ModelAccounts({ modelRow: m, merged, metric });
      if (split !== null)
        assert.ok(split.type === "div" && split.props.children.length >= 1, `${label}: accounts of ${m.model}`);
    }
    assert.ok(
      client.chart(function OriginalChart() {}, chartInput),
      `${label}: chart wrapper`,
    );
    for (const key of [...chartInput.providers, ...accountSeries.keys()])
      assert.equal(
        TooltipSwatch({ seriesKey: key })?.props.style.backgroundColor,
        client.seriesMeta(key).color,
        `${label}: tooltip swatch color for ${JSON.stringify(key)}`,
      );
  }
}

// ---- time ranges
// Parts of a joined window must tile [from, to) exactly: hourly parts up to 24h, daily parts on
// local midnights, no gaps or overlaps; in several time zones and across DST changes.
export function checkRangeTiling(client, label) {
  const { midnight, rangeWindow, isJoinedWindow, requestsFor, addDays } = client.internals;
  const zones = [
    ...new Set([
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      "UTC",
      "Europe/Vilnius",
      "America/New_York",
      "Asia/Kolkata",
      "Australia/Lord_Howe",
    ]),
  ];
  for (const timeZone of zones) {
    const mid = (day) => midnight(day, timeZone);
    const cases = [
      [mid("2026-11-08") + 9 * 36e5, mid("2026-11-09") + 14 * 36e5], // 29 hours
      [mid("2026-10-24") + 21 * 36e5, mid("2026-10-26") + 5 * 36e5], // EU DST end
      [mid("2026-10-31") + 23 * 36e5, mid("2026-11-02") + 1 * 36e5], // US DST end
      [mid("2026-03-28") + 3 * 36e5, mid("2026-04-02")], // ends on a midnight
      [mid("2026-09-01"), mid("2026-11-09") + 7 * 36e5], // starts on a midnight, long
      [mid("2026-11-01") + 1 * 36e5, mid("2026-11-02") + 2 * 36e5], // 25 hours
    ];
    for (const [from, to] of cases) {
      const window = rangeWindow({ kind: "custom", from, to }, null, to, timeZone);
      if (to - from <= 864e5) {
        assert.equal(window.resolution, "hour", `${label}: a short custom range is hourly`);
        continue;
      }
      assert.ok(isJoinedWindow(window), `${label}: a long custom range is joined`);
      let at = from;
      for (const part of requestsFor({ ...window, modelFilter: { exclude: ["x"] } })) {
        assert.deepEqual(part.modelFilter, { exclude: ["x"] }, `${label}: model filter kept`);
        if (part.resolution === "hour") {
          const [a, b] = [Date.parse(part.sinceTime), Date.parse(part.untilTime)];
          assert.ok(
            a === at && b > a && b - a <= 864e5,
            `${label} ${timeZone}: hourly part ${part.sinceTime}..${part.untilTime}`,
          );
          at = b;
        } else {
          assert.equal(mid(part.sinceDay), at, `${label} ${timeZone}: a daily part starts at local midnight`);
          at = mid(addDays(part.untilDay, 1));
        }
      }
      assert.equal(at, to, `${label} ${timeZone}: parts end at the range end`);
    }
  }
}

// Joined custom ranges and All time against the server aggregator, on real data.
export function checkRangeData({ client, merge }, contractVersion, real, label) {
  const { rangeWindow, isJoinedWindow, midnight, addDays, dayOf } = client.internals;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const resultClass = { marker: "result" };
  const result = (value, extra = {}) =>
    Object.assign(Object.create(resultClass), { _tag: "Success", value, waiting: false, ...extra });
  const requested = [];
  const server = { usageSummary: (request) => (requested.push(request), { request }) };
  const get = (atom) => result(real.buildInput(atom.request.input));
  const mergeOne = (summary) => merge([{ environmentId: "local", label: "This Mac", summary }], contractVersion);
  const today = dayOf(Date.now(), timeZone);
  const mid = (day) => midnight(day, timeZone);
  const ranges = [
    [mid(addDays(today, -3)) + 9 * 36e5, mid(addDays(today, -1)) + 14 * 36e5],
    [mid(addDays(today, -2)) + 9 * 36e5, mid(addDays(today, -1)) + 14 * 36e5],
    [mid(addDays(today, -9)), mid(addDays(today, -6)) + 5 * 36e5],
  ];
  let withData = 0;
  for (const [from, to] of ranges) {
    const window = rangeWindow({ kind: "custom", from, to }, null, Date.now(), timeZone);
    requested.length = 0;
    const joinedResult = client.readSummary(get, server, { environmentId: "local", input: window });
    assert.equal(
      Object.getPrototypeOf(joinedResult),
      resultClass,
      `${label}: the joined result keeps the result class`,
    );
    assert.ok(
      requested.length >= 2 && requested.every((r) => !isJoinedWindow(r.input)),
      `${label}: only plain requests reach the server`,
    );
    const joined = mergeOne(joinedResult.value);
    const truth = mergeOne(
      real.buildInput({
        sinceDay: window.sinceDay,
        untilDay: window.untilDay,
        timeZone,
        resolution: "hour",
        sinceTime: window.sinceTime,
        untilTime: window.untilTime,
      }),
    );
    for (const field of ["costUsd", "totalTokens", "records", "cachedInputTokens", "outputTokens"])
      close(joined[field], truth[field], `${label} custom ${window.sinceTime}..${window.untilTime} ${field}`);
    for (const p of truth.providers)
      close(
        joined.providers.find((q) => q.provider === p.provider)?.costUsd ?? 0,
        p.costUsd,
        `${label} custom ${p.provider} cost`,
      );
    close(
      joined.daily.reduce((sum, d) => sum + d.costUsd, 0),
      truth.costUsd,
      `${label} custom daily sum`,
    );
    assert.ok(
      joined.daily.every((d) => d.day >= window.sinceDay && d.day <= window.untilDay),
      `${label}: days inside the window`,
    );
    if (truth.records > 0) withData++;
  }
  // A plain window passes through untouched (the same request object).
  const plain = { environmentId: "local", input: { sinceDay: today, untilDay: today, timeZone, resolution: "day" } };
  requested.length = 0;
  client.readSummary(get, server, plain);
  assert.ok(requested.length === 1 && requested[0] === plain, `${label}: preset windows untouched`);
  // A failed part fails the whole read (no partial totals).
  const failing = (atom) =>
    atom.request.input.resolution === "hour"
      ? Object.assign(Object.create(resultClass), { _tag: "Failure", waiting: false })
      : get(atom);
  const window0 = rangeWindow({ kind: "custom", from: ranges[0][0], to: ranges[0][1] }, null, Date.now(), timeZone);
  assert.equal(
    client.readSummary(failing, server, { environmentId: "local", input: window0 })._tag,
    "Failure",
    `${label}: a failure passes through`,
  );
  // All time: one request from 2000-01-01 with everything in the data.
  const allTime = rangeWindow({ kind: "all" }, null, Date.now(), timeZone);
  requested.length = 0;
  const allResult = client.readSummary(get, server, { environmentId: "local", input: allTime });
  assert.ok(
    requested.length === 1 &&
      requested[0].input.sinceDay === client.internals.ALL_TIME_SINCE &&
      requested[0].input.sinceTime === undefined,
    `${label}: all-time request`,
  );
  const everything = mergeOne(
    real.buildInput({ sinceDay: "1970-01-01", untilDay: today, timeZone, resolution: "day" }),
  );
  close(mergeOne(allResult.value).costUsd, everything.costUsd, `${label}: all time = all data`);
  const oldestDay = allResult.value.buckets.reduce((min, b) => (min === null || b.day < min ? b.day : min), null);
  return { withData, oldestDay, allTimeCost: everything.costUsd };
}

// Selector, state and refresh plumbing.
export function checkRangePlumbing(client, label) {
  const {
    getRangeState,
    setRangeState,
    rangeWindow,
    allRequestsFor,
    startOfHour,
    checkPickerValues,
    RangePicker,
    ALL_TIME,
  } = client.internals;
  const presets = [{ days: 1 }, { days: 7 }, { days: 30 }, { days: 90 }];
  const originalIsPeriod = (days) => presets.some((p) => p.days === days);
  setRangeState({ range: null, pickerOpen: false });
  const pageState = {
    days: 7,
    window: { sinceDay: "2026-11-03", untilDay: "2026-11-09", timeZone: "UTC", resolution: "day" },
  };
  assert.equal(client.useUsageWindow(pageState), pageState, `${label}: no range -> page state untouched`);
  let list = client.periods(presets);
  assert.equal(list.length, 6, `${label}: two extra periods`);
  assert.equal(client.periods(presets), list, `${label}: the period list is cached`);
  const [allTimeEntry, customEntry] = list.slice(4);
  assert.ok(allTimeEntry.label === "All time" && customEntry.label.startsWith("Custom"), `${label}: labels`);
  assert.equal(client.isPeriod(originalIsPeriod, customEntry.days), false, `${label}: Custom opens the picker`);
  assert.ok(getRangeState().pickerOpen && getRangeState().range === null, `${label}: picker open, range unchanged`);
  assert.equal(client.isPeriod(originalIsPeriod, allTimeEntry.days), false, `${label}: All time`);
  let state = client.useUsageWindow(pageState);
  assert.ok(state.window.sinceTime === ALL_TIME && state.days < 0, `${label}: all-time window active`);
  list = client.periods(presets);
  assert.ok(
    list.find((p) => p.days === state.days)?.label.startsWith("All time"),
    `${label}: the selected entry matches the page value`,
  );
  const refreshed = [];
  const originalRefresh = (options) => (refreshed.push(options.input), Promise.resolve());
  client.refresh(originalRefresh, { input: pageState.window, environmentIds: [] });
  assert.ok(
    refreshed.length === 1 && refreshed[0].sinceDay === "2000-01-01",
    `${label}: refresh uses the active range`,
  );
  const to = startOfHour(Date.now());
  const from = to - 40 * 36e5;
  setRangeState({ range: { kind: "custom", from, to }, pickerOpen: false });
  state = client.useUsageWindow(pageState);
  refreshed.length = 0;
  client.refresh(originalRefresh, { input: pageState.window });
  assert.deepEqual(refreshed, allRequestsFor(state.window), `${label}: refresh fetches every part`);
  assert.ok(
    client
      .periods(presets)
      .find((p) => p.days === state.days)
      ?.label.includes("→"),
    `${label}: the Custom label shows the range`,
  );
  assert.equal(RangePicker(), null, `${label}: picker closed`);
  setRangeState({ pickerOpen: true });
  assert.equal(RangePicker()?.props?.role, "dialog", `${label}: picker renders`);
  assert.ok(
    checkPickerValues({ fromDate: "2026-11-08", fromHour: 9, toDate: "2026-11-08", toHour: 8 }).error,
    `${label}: end before start rejected`,
  );
  const picked = checkPickerValues(
    { fromDate: "2026-11-08", fromHour: 9, toDate: "2026-11-09", toHour: 14 },
    Date.parse("2026-11-10T00:00:00Z"),
  );
  assert.ok(picked.to - picked.from === 29 * 36e5 && !picked.hourly, `${label}: a 29h range from the picker`);
  assert.equal(client.isPeriod(originalIsPeriod, 30), true, `${label}: a preset is accepted`);
  assert.equal(getRangeState().range, null, `${label}: a preset clears the range`);
  let reopened = false;
  setRangeState({ range: { kind: "custom", from, to }, pickerOpen: false });
  client.onPeriodChange(() => (reopened = "original"))([]);
  assert.ok(
    getRangeState().pickerOpen && reopened === false,
    `${label}: clicking the selected Custom reopens the picker`,
  );
  setRangeState({ range: null, pickerOpen: false });
  refreshed.length = 0;
  client.refresh(originalRefresh, { input: pageState.window });
  assert.ok(refreshed.length === 1 && refreshed[0] === pageState.window, `${label}: no range -> refresh untouched`);
  assert.ok(
    rangeWindow({ kind: "all" }, "2026-01-05", Date.parse("2026-11-10T12:00:00Z"), "UTC").sinceDay === "2026-01-05",
    `${label}: All time starts at the oldest day`,
  );
}

// Runs every check; throws on the first failure. Returns { report, realData }.
export function selfTest(patchedSource, plan, { serverSource = null } = {}) {
  const real = serverSource ? realDataBuilder({ serverSource, contractVersion: plan.contractVersion }) : null;
  const contractVersion = plan.contractVersion ?? 6;
  const report = [];
  let rangesWithData = 0;
  const environment = (summary, environmentId = "local", label = "This Mac") => ({ environmentId, label, summary });

  // The emitted code itself: the prelude works, also before the chunk has finished loading, and
  // every inserted component gets props that exist where it is inserted.
  {
    const early = loadPrelude(patchedSource, plan, { missing: [plan.bindings.jsx, plan.bindings.React] });
    assert.equal(early.seriesMeta("codex")?.label, "Codex", "a table lookup works before React is loaded");
    report.push(`emitted code: prelude ok, ${checkInsertedProps(patchedSource)} inserted components wired correctly`);
  }

  // Synthetic data with known instances.
  {
    const client = loadPrelude(patchedSource, plan, { settings: { providerInstances: SYNTHETIC_INSTANCES } });
    const loaded = { client, ...loadMerge(patchedSource, plan, client) };
    for (const hourly of [false, true]) {
      const a = syntheticSummary({ contractVersion, hourly });
      const b = syntheticSummary({
        contractVersion,
        hourly,
        hostId: "host-b",
        home: "/home/me",
        readAt: "2026-01-02T00:00:01.000Z",
      });
      const cases = [
        [environment(a)],
        [environment(a), environment(b, "remote", "Remote")],
        [environment(a), environment(a, "copy", "Copy")],
      ];
      for (const environments of cases) {
        const label = `synthetic${hourly ? " hourly" : ""} x${environments.length}`;
        const merged = checkMerged(loaded, environments, contractVersion, SYNTHETIC_INSTANCES, label);
        assert.ok(
          merged.records > 0 && merged.providers.every((p) => p.accounts.length >= 2),
          "synthetic: accounts present",
        );
        checkChart(client, merged, SYNTHETIC_INSTANCES, TEST_PROVIDER_TABLE, "synthetic");
        checkRender(client, merged, "synthetic");
      }
    }
    const one = loaded.merge([environment(syntheticSummary({ contractVersion }))], contractVersion);
    const claudeAccounts = one.providers.find((p) => p.provider === "claude").accounts;
    const claude = client.internals.accountsByInstance("claude", claudeAccounts, SYNTHETIC_INSTANCES);
    assert.deepEqual(
      claude.map((a) => a.label).sort(),
      ["Claude Code", "Claude Work", "Unattributed Claude Code"],
      "synthetic: accounts by home path",
    );
    assert.equal(claude.find((a) => a.label === "Claude Work").color, "#eb2525", "synthetic: accent color");
    assert.ok(Array.isArray(loaded.merge([], contractVersion).providers), "empty input");
    report.push("synthetic data: ok");
    if (plan.parts.range) {
      checkRangeTiling(client, "range");
      checkRangePlumbing(client, "range");
      report.push("time ranges: ok");
    }
  }

  // Switched off: the page's own numbers, and nothing of ours on screen.
  {
    const client = createTestClient({ flags: testFlags({ "usage-accounts": false, "usage-ranges": false }) });
    const { merge, originalMerge } = loadMerge(patchedSource, plan, client);
    const input = [environment(syntheticSummary({ contractVersion }))];
    assert.deepEqual(
      withoutAccounts(merge(input, contractVersion)),
      originalMerge(input, contractVersion),
      "switched off: page numbers unchanged",
    );
    assert.equal(client.ProviderAccountRows({ provider: "codex" }), null, "switched off: no rows");
    assert.deepEqual(client.accountTabOptions(), [], "switched off: no Account tab");
    report.push("switched off: ok");
  }

  if (real) {
    const instances = real.settings.providerInstances ?? {};
    const client = loadPrelude(patchedSource, plan, { settings: real.settings });
    const loaded = { client, ...loadMerge(patchedSource, plan, client) };
    for (const options of [{ days: 7 }, { hourly: true }, { days: 30 }]) {
      const label = `real ${options.hourly ? "24h" : `${options.days}d`}`;
      const merged = checkMerged(loaded, [environment(real.build(options))], contractVersion, instances, label);
      checkChart(client, merged, instances, TEST_PROVIDER_TABLE, "real");
      checkRender(client, merged, "real");
    }
    report.push("real data 7d/24h/30d: ok");
    if (plan.parts.range) {
      const result = checkRangeData(loaded, contractVersion, real, "real");
      rangesWithData = result.withData;
      report.push(
        `time ranges on real data: ${result.withData} custom ranges joined exactly, all time since ${result.oldestDay ?? "-"}: ok`,
      );
    }
  } else report.push("real data: not available (no T3 Code usage cache on this machine)");
  return { report, realData: real !== null, rangesWithData };
}
