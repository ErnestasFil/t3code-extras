import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SYNTHETIC_INSTANCES,
  TEST_PROVIDER_TABLE,
  checkChart,
  checkMerged,
  checkRangePlumbing,
  checkRangeTiling,
  checkRender,
  createTestClient,
  syntheticSummary,
  testFlags,
} from "../../src/features/usage/selftest.mjs";
import { fakeUsageMerge } from "../helpers/usage-merge.mjs";

const environment = (summary, environmentId = "local") => ({ environmentId, label: environmentId, summary });

// The client wired the way the patched page wires it: the page's merge wrapped by mergeWithAccounts.
function setup(options) {
  const client = createTestClient({ settings: { providerInstances: SYNTHETIC_INSTANCES }, ...options });
  const merge = (...args) => client.mergeWithAccounts(fakeUsageMerge, args);
  return { client, merge, originalMerge: fakeUsageMerge };
}

const withoutAccounts = (merged) => ({
  ...merged,
  providers: merged.providers.map(({ accounts, ...p }) => p),
  daily: merged.daily.map(({ byAccount, ...d }) => d),
  hourly: merged.hourly.map(({ byAccount, ...h }) => h),
});

test("accounts add up to providers, models, days and hours; the page's own numbers stay the same", () => {
  const loaded = setup();
  for (const hourly of [false, true]) {
    const a = syntheticSummary({ contractVersion: 6, hourly });
    const b = syntheticSummary({ contractVersion: 6, hourly, hostId: "host-b", home: "/home/me" });
    for (const environments of [[environment(a)], [environment(a), environment(b, "remote")]]) {
      const merged = checkMerged(
        loaded,
        environments,
        6,
        SYNTHETIC_INSTANCES,
        `hourly=${hourly} x${environments.length}`,
      );
      assert.ok(merged.providers.every((p) => p.accounts.length >= 2));
      checkChart(loaded.client, merged, SYNTHETIC_INSTANCES, TEST_PROVIDER_TABLE, "chart");
      checkRender(loaded.client, merged, "render");
    }
  }
});

// T3 Code 0.1.11+ counts each physical source once, picking its owner by object identity (see
// fakeUsageMerge). Per-account inputs must keep the same source objects and group folders that are
// one physical source, or the accounts stop adding up to the provider rows.
test("a source shared by two environments, and one mounted under two folders, still add up", () => {
  const loaded = setup();
  for (const hourly of [false, true]) {
    const shared = syntheticSummary({ contractVersion: 6, hourly });
    checkMerged(loaded, [environment(shared), environment(shared, "copy")], 6, SYNTHETIC_INSTANCES, "shared object");

    const own = syntheticSummary({ contractVersion: 6, hourly, physical: true });
    const mounted = syntheticSummary({
      contractVersion: 6,
      hourly,
      physical: true,
      hostId: "host-c",
      home: "/Volumes/me",
    });
    // In either order the account is named after the folder in a home folder, so it still maps to
    // the instance with a "~/..." home path in Settings.
    for (const environments of [
      [environment(own), environment(mounted, "mounted")],
      [environment(mounted, "mounted"), environment(own)],
    ]) {
      const merged = checkMerged(loaded, environments, 6, SYNTHETIC_INSTANCES, "mounted");
      const codex = merged.providers.find((p) => p.provider === "codex").accounts;
      assert.ok(
        codex.every((a) => !a.sourcePath.startsWith("/Volumes/")),
        "one account per physical source, named after the folder in a home folder",
      );
      const rows = loaded.client.internals.accountsByInstance("codex", codex, SYNTHETIC_INSTANCES);
      assert.ok(rows.find((r) => r.label === "Codex Work")?.costUsd > 0, "Codex Work keeps its usage");
    }
  }
});

test("usage without a known folder is shown as Unattributed, not under the default account", () => {
  const { client, merge } = setup();
  const merged = merge([environment(syntheticSummary({ contractVersion: 6 }))], 6);
  const claude = merged.providers.find((p) => p.provider === "claude");
  const rows = client.internals.accountsByInstance("claude", claude.accounts, SYNTHETIC_INSTANCES);
  const unattributed = rows.find((r) => r.key === client.internals.UNATTRIBUTED);
  assert.ok(unattributed && Math.abs(unattributed.costUsd - 0.5) < 1e-9, "its own row with the $0.50");
  assert.equal(unattributed.label, "Unattributed Claude Code");
  const chart = client.internals.chartProps(
    { providers: ["codex", "claude"], daily: merged.daily, hourly: [] },
    SYNTHETIC_INSTANCES,
  );
  assert.ok(chart.providers.includes("claude\u0001unattributed"), "and its own chart line");
  assert.equal(client.seriesMeta("claude\u0001unattributed").label, "Unattributed Claude Code");
});

test("folders map to provider instances by home path (~, trailing slash, folder boundary, default)", () => {
  const { client } = setup();
  const { accountsByInstance, expandHome } = client.internals;
  const instances = {
    codex: { driver: "codex", config: {} },
    codex_work: { driver: "codex", displayName: "Work", config: { homePath: "~/.codex_work/" } },
  };
  const owner = (folder) =>
    accountsByInstance(
      "codex",
      [
        {
          provider: "codex",
          sourcePath: folder,
          costUsd: 1,
          totalTokens: 1,
          records: 1,
          sessions: 1,
          costShare: 1,
          tokenShare: 1,
          models: [],
        },
      ],
      instances,
    ).find((a) => a.records === 1)?.key;
  assert.equal(owner("/Users/me/.codex/sessions"), "codex");
  assert.equal(owner("/Users/me/.codex_work/sessions"), "codex_work");
  assert.equal(owner("/Users/me/.codex_workshop/sessions"), "codex", "a folder boundary, not a prefix");
  assert.equal(owner("/somewhere/else"), "codex", "an unconfigured folder is the default account");
  assert.equal(owner(""), "unattributed", "no folder at all is unattributed");
  assert.equal(expandHome("~/.x//", "/home/me/.x/y"), "/home/me/.x");
  assert.equal(expandHome("~/.x", "/opt/odd/path"), null);
});

test("labels and colors: display name and accent color first, fallbacks unique per provider", () => {
  const { client } = setup();
  const { instances } = client.internals.instancesOf("claude", {
    claudeAgent: { driver: "claudeAgent" },
    a: { driver: "claudeAgent" },
    b: { driver: "claudeAgent", displayName: "B team", accentColor: "#123456" },
  });
  assert.equal(new Set(instances.map((i) => i.color.toLowerCase())).size, instances.length);
  assert.equal(instances.find((i) => i.id === "b").color, "#123456");
  assert.equal(instances.find((i) => i.id === "b").label, "B team");
  assert.equal(instances.find((i) => i.id === "claudeAgent").color, TEST_PROVIDER_TABLE.claude.color);
  assert.equal(instances.find((i) => i.id === "a").label, "Claude Code (a)");
});

test("chart line names and colors follow changes in Settings", () => {
  const { client, merge } = setup();
  const merged = merge([environment(syntheticSummary({ contractVersion: 6 }))], 6);
  const input = { providers: ["codex", "claude"], daily: merged.daily, hourly: [] };
  client.internals.chartProps(input, SYNTHETIC_INSTANCES);
  assert.equal(client.seriesMeta("claude\u0001claude_work").label, "Claude Work");
  const renamed = {
    ...SYNTHETIC_INSTANCES,
    claude_work: { ...SYNTHETIC_INSTANCES.claude_work, displayName: "Team", accentColor: "#00ff00" },
  };
  client.internals.chartProps(input, renamed);
  assert.deepEqual(
    [client.seriesMeta("claude\u0001claude_work").label, client.seriesMeta("claude\u0001claude_work").color],
    ["Team", "#00ff00"],
  );
});

test("providers and drivers T3 Code adds later work without code changes", () => {
  const { client } = setup();
  const instances = {
    newdrv: { driver: "newdrv", config: {} },
    newdrv_work: { driver: "newdrv", displayName: "New Work", config: { homePath: "~/.newdrv_work" } },
  };
  const account = (folder, costUsd) => ({
    provider: "newdrv",
    sourcePath: folder,
    costUsd,
    totalTokens: 10,
    records: 1,
    sessions: 1,
    costShare: 0.5,
    tokenShare: 0.5,
    models: [],
  });
  const rows = client.internals.accountsByInstance(
    "newdrv",
    [account("/Users/x/.newdrv/logs", 1), account("/Users/x/.newdrv_work/logs", 2)],
    instances,
  );
  assert.deepEqual(
    rows.map((r) => [r.key, r.label]),
    [
      ["newdrv_work", "New Work"],
      ["newdrv", "Newdrv"],
    ],
  );
  assert.notEqual(rows[0].color, rows[1].color);
  assert.equal(client.seriesMeta("brand-new").label, "Brand-new");
});

test("custom ranges are split into server requests that tile the range exactly, in any time zone", () => {
  checkRangeTiling(setup().client, "tiling");
});

test("period selector, picker, refresh and state", () => {
  checkRangePlumbing(setup().client, "plumbing");
});

test("joined summaries: buckets concatenated (hourStart kept), worst status kept, sessions counted once", () => {
  const { joinSummaries } = setup().client.internals;
  const fingerprint = { hostId: "h", provider: "codex", resolvedHomePath: "/a", volumeId: "v" };
  const part = (hourStart, status, sessions, readAt) => ({
    readAt,
    sinceDay: "x",
    untilDay: "y",
    buckets: [{ day: "2026-01-01", hourStart, costUsd: 1 }],
    sources: [{ fingerprint, status, distinctSessions: sessions }],
    scanDurationMs: 5,
  });
  const parts = [part("h1", "ok", 2, "2026-01-02"), part("h2", "partial", 3, "2026-01-01")];
  const window = { sinceDay: "2026-01-01", untilDay: "2026-01-03" };
  const joined = joinSummaries(parts, window, { sources: [{ fingerprint, distinctSessions: 4 }] });
  assert.deepEqual(joined.buckets, [
    { day: "2026-01-01", hourStart: "h1", costUsd: 1 },
    { day: "2026-01-01", hourStart: "h2", costUsd: 1 },
  ]);
  assert.equal(joined.sources[0].distinctSessions, 4, "sessions from the request over all days, not 2 + 3");
  assert.equal(joined.sources[0].status, "partial");
  assert.equal(joined.readAt, "2026-01-01");
  assert.equal(joined.scanDurationMs, 10);
  assert.deepEqual([joined.sinceDay, joined.untilDay], ["2026-01-01", "2026-01-03"]);
});

test("a custom range whose refresh fails part-way never shows just that part's numbers", () => {
  const { client } = setup();
  const { rangeWindow, midnight, setRangeState } = client.internals;
  setRangeState({ range: null });
  const from = midnight("2026-01-01", "UTC") + 9 * 36e5;
  const window = rangeWindow({ kind: "custom", from, to: from + 50 * 36e5 }, null, from + 60 * 36e5, "UTC");
  const resultClass = {};
  const success = (value) => Object.assign(Object.create(resultClass), { _tag: "Success", value, waiting: false });
  const some = (value) => ({ _tag: "Some", value });
  const summary = (cost) => ({
    readAt: "x",
    buckets: [{ day: "2026-01-01", costUsd: cost }],
    sources: [],
    scanDurationMs: 0,
  });
  const server = { usageSummary: (request) => request };
  const request = { environmentId: "local", input: window };

  const joined = client.readSummary(() => success(summary(10)), server, request);
  assert.equal(joined._tag, "Success");
  // Next read: one part fails, carrying its own previous success (only $10).
  const failing = (atom) =>
    atom.input.resolution === "hour"
      ? Object.assign(Object.create(resultClass), {
          _tag: "Failure",
          waiting: false,
          previousSuccess: some(success(summary(10))),
        })
      : success(summary(10));
  const failed = client.readSummary(failing, server, request);
  assert.equal(failed._tag, "Failure");
  assert.equal(failed.previousSuccess.value, joined, "the previous complete result is shown, not one part");

  // Another window that shares the failing part, never loaded completely, others still loading.
  const longer = rangeWindow({ kind: "custom", from, to: from + 98 * 36e5 }, null, from + 120 * 36e5, "UTC");
  const stillLoading = (atom) =>
    atom.input.resolution === "hour" && atom.input.sinceTime === new Date(from).toISOString()
      ? Object.assign(Object.create(resultClass), {
          _tag: "Failure",
          waiting: false,
          previousSuccess: some(success(summary(10))),
        })
      : Object.assign(Object.create(resultClass), { _tag: "Initial", waiting: true });
  const nothingYet = client.readSummary(stillLoading, server, { environmentId: "local", input: longer });
  assert.equal(nothingYet.previousSuccess._tag, "None", "no previous numbers rather than one part's");
});

test("the page's refresh button can't leave a broken preset behind", () => {
  const { client } = setup();
  const { setRangeState } = client.internals;
  const preset = {
    days: 7,
    window: { sinceDay: "2026-01-01", untilDay: "2026-01-07", timeZone: "UTC", resolution: "day" },
  };
  setRangeState({ range: null });
  assert.equal(client.useUsageWindow(preset), preset);
  setRangeState({ range: { kind: "all" } });
  // With All time active, the page's refresh stores a window built from our negative code.
  const broken = {
    days: -3,
    window: { sinceDay: "2026-01-10", untilDay: "2026-01-07", timeZone: "UTC", resolution: "day" },
  };
  setRangeState({ range: null });
  assert.equal(client.useUsageWindow(broken), preset, "the last real preset comes back");
});

test("switched off in Settings: the page shows exactly its own numbers and none of ours", () => {
  const flags = testFlags({ "usage-accounts": false, "usage-ranges": false });
  const { client, merge } = setup({ flags });
  const input = [environment(syntheticSummary({ contractVersion: 6 }))];
  assert.deepEqual(withoutAccounts(merge(input, 6)), fakeUsageMerge(input, 6));
  assert.equal(client.seriesMeta("unknown-provider"), undefined, "provider table lookups are untouched");
  assert.equal(client.ProviderAccountRows({ provider: "codex" }), null);
  assert.deepEqual(client.accountTabOptions(), []);
  const presets = [{ days: 7 }];
  assert.equal(client.periods(presets), presets);
  assert.equal(
    client.isPeriod(() => true, -3),
    true,
    "our period codes are not handled",
  );
  const pageState = { days: 7, window: {} };
  client.internals.setRangeState({ range: { kind: "all" } });
  assert.equal(client.useUsageWindow(pageState), pageState, "a saved range is ignored");
  const requests = [];
  const server = { usageSummary: (r) => (requests.push(r), r) };
  client.readSummary((atom) => atom, server, { environmentId: "e", input: { resolution: "day", sinceTime: "x" } });
  assert.equal(requests.length, 1, "no joined requests");
});

test("switching a feature on shows it without reloading", () => {
  const flags = testFlags({ "usage-accounts": false });
  const { client, merge } = setup({ flags });
  const merged = merge([environment(syntheticSummary({ contractVersion: 6 }))], 6);
  assert.equal(client.ProviderAccountRows({ provider: "codex", merged, metric: "cost" }), null);
  flags.setEnabled("usage-accounts", true);
  assert.ok(
    client.ProviderAccountRows({ provider: "codex", merged, metric: "cost" }),
    "rows appear: the data was already there",
  );
});

test("a component that throws renders its fallback instead of breaking the page", () => {
  const { client } = setup();
  const Throwing = () => {
    throw new Error("broken");
  };
  const element = client.internals.safely(Throwing, { a: 1 }, () => "fallback");
  const Boundary = element.type;
  const boundary = new Boundary(element.props);
  assert.equal(boundary.render().type, Throwing, "renders the component while it works");
  Object.assign(boundary.state, Boundary.getDerivedStateFromError(new Error("broken")));
  assert.equal(boundary.render(), "fallback");

  const OriginalChart = () => null;
  const props = { providers: [] };
  const chart = client.chart(OriginalChart, props);
  const fallback = chart.props.fallback();
  assert.ok(
    fallback.type === OriginalChart && fallback.props === props,
    "the chart falls back to the original with its props",
  );
});

test("the Account tab keeps the row for a difference no account explains", () => {
  const { client } = setup();
  const gap = {
    provider: "codex",
    sourcePath: "",
    costUsd: 2,
    totalTokens: 0,
    records: 0,
    sessions: 0,
    costShare: 0,
    tokenShare: 0,
    models: [],
  };
  const merged = { providers: [{ provider: "codex", accounts: [gap] }] };
  const table = client.internals.AccountTable({ merged, metric: "cost", onSelectModel: () => {} });
  const rows = table.props.children[1].props.children;
  assert.ok(
    Array.isArray(rows) && rows.some((r) => String(r.key).includes("unattributed")),
    "the unattributed $2 row is listed",
  );
});

test("in the range picker, Enter applies, except on a button", () => {
  const { client } = setup();
  const { setRangeState, getRangeState, RangePicker } = client.internals;
  setRangeState({ range: null, pickerOpen: true });
  const panel = RangePicker().props.children;
  panel.props.onKeyDown({ key: "Enter", target: { tagName: "BUTTON" } });
  assert.equal(getRangeState().range, null, "Enter on Cancel does not apply");
  panel.props.onKeyDown({ key: "Enter", target: { tagName: "INPUT" } });
  assert.equal(getRangeState().range?.kind, "custom", "Enter in a field applies");
});
