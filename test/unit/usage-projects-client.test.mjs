// Usage by project on the page (client.js): asking for the split after T3's own answer, what the page says
// without one, and the colours. The numbers and the drawn page with data are in the self-test and in
// test/app/usage-projects.test.mjs.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createUsageProjectsClient } from "../../src/features/usage-projects/client.js";
import { createKinds } from "../../src/features/usage-projects/kinds.js";
import { createUsageSplit } from "../../src/features/usage-projects/split.js";
import { MARKER, VERSION } from "../../src/features/usage-projects/locate-service.mjs";
import { drawing, madeUpAnswer } from "../../src/features/usage-projects/selftest.mjs";
import { createTestClient, syntheticSummary } from "../../src/features/usage/selftest.mjs";

const input = { sinceDay: "2026-01-01", untilDay: "2026-01-03", timeZone: "UTC", resolution: "day" };
const success = (value, waiting = false) => ({ _tag: "Success", waiting, value });
const summary = syntheticSummary({ contractVersion: 6 });

let stored;
beforeEach(() => {
  stored = new Map();
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
});
afterEach(() => delete globalThis.localStorage);

function setup({ on = true } = {}) {
  const { React, jsx, draw, all, textOf } = drawing();
  let enabled = on;
  const flags = { isEnabled: () => enabled, subscribe: () => () => {}, turn: (value) => (enabled = value) };
  const usage = createTestClient();
  const T3 = { Body: () => null, Chart: () => null, Segmented: () => null, SegmentedItem: () => null };
  const page = { jsx, jsxs: jsx, React, usage, ...T3 };
  const split = createUsageSplit({ marker: MARKER, version: VERSION });
  const client = createUsageProjectsClient(() => page, flags, split, createKinds(), {});
  const asked = [];
  let refreshed = 0;
  // `own`: T3's answer; `marked`: the one with the split
  const read = (own, marked, window = input) => {
    const get = Object.assign((atom) => (atom.marked ? marked : own), { refreshSelf: () => refreshed++ });
    const server = {
      usageSummary: (request) => {
        const isMarked = request.input.modelFilter?.exclude?.some((s) => s.model.startsWith(MARKER)) ?? false;
        if (isMarked) asked.push(request);
        return { marked: isMarked };
      },
    };
    return client.readSummary(get, server, { environmentId: "one", input: window });
  };
  const text = (component, data) => textOf(draw(jsx(component, data), (type) => Object.values(T3).includes(type)));
  // The counts as they are inside T3's page, which gets `props`.
  const drawCounts = (props) => {
    const drawn = draw(jsx(client.Body, props), (type) => Object.values(T3).includes(type), client.Counts);
    const values = all(drawn).filter(({ type }) => type === "dd");
    return {
      text: textOf(drawn).replace(/\s+/g, " ").trim(),
      dimmed: values.map((value) => value.props.className.includes("t3x-up-kept")),
    };
  };
  return { client, usage, page, flags, read, asked, text, drawCounts, refreshed: () => refreshed };
}
const warnings = (run) => {
  const { warn } = console;
  const lines = [];
  console.warn = (...args) => lines.push(args.join(" "));
  try {
    return [run(), lines];
  } finally {
    console.warn = warn;
  }
};

test("the split is asked for after T3's own answer, never in place of it", () => {
  const { read, asked } = setup();
  const pending = { _tag: "Initial", waiting: true };
  assert.equal(read(pending, null), pending);
  assert.equal(read(success(summary, true), null).value.t3xSplit.status, "loading");
  assert.equal(asked.length, 0, "not while T3 still counts");
  const loading = read(success(summary), pending);
  assert.equal(loading.value.t3xSplit.status, "loading");
  assert.equal(loading.value.buckets, summary.buckets, "T3's numbers are there already");
  const ready = read(success(summary), success(madeUpAnswer(summary)));
  assert.equal(ready.value.t3xSplit.status, "ready");
  assert.equal(asked[0].environmentId, "one");
});

test("the switch off: T3's own answer, nothing asked", () => {
  const { read, asked, flags } = setup({ on: false });
  const own = success(summary);
  assert.equal(read(own, null), own);
  assert.equal(asked.length, 0);
  flags.turn(true);
  assert.ok(read(own, success(madeUpAnswer(summary))).value.t3xSplit);
});

test("a machine without this feature is asked once, and again after Try again", () => {
  const { read, asked, refreshed } = setup();
  const own = success(summary);
  const { t3xSplit } = read(own, own).value;
  assert.equal(t3xSplit.status, "unsupported");
  const before = asked.length;
  assert.equal(read(own, own).value.t3xSplit.status, "unsupported");
  assert.equal(asked.length, before);
  t3xSplit.retry();
  assert.equal(refreshed(), 1);
  assert.equal(read(own, success(madeUpAnswer(summary))).value.t3xSplit.status, "ready");
  const tag = (request) => request.input.modelFilter.exclude.at(-1).model;
  assert.notEqual(tag(asked.at(-1)), tag(asked[0]), "a new question, not the kept answer");
});

test("a failed request or a split that failed on the server is failed", () => {
  const { read } = setup();
  assert.equal(read(success(summary), { _tag: "Failure" }).value.t3xSplit.status, "failed");
  const broken = {
    ...summary,
    sources: [{ fingerprint: { hostId: MARKER }, message: JSON.stringify({ v: VERSION, error: "no such table" }) }],
  };
  const [result, lines] = warnings(() => read(success(summary), success(broken)));
  assert.equal(result.value.t3xSplit.status, "failed");
  assert.match(lines[0], /no such table/);
});

test("a project keeps its colour whatever its rank; two lines never share one", () => {
  const { client } = setup();
  const { lineColors } = client.internals;
  const first = lineColors(["a", "b", "c"]);
  const later = lineColors(["c", "new", "a"]);
  assert.equal(later.get("a"), first.get("a"));
  assert.equal(later.get("c"), first.get("c"));
  assert.ok(![...first.values()].includes(later.get("new")), "not the colour of one that isn't shown now");
  for (const more of [["d", "e", "f", "g", "h"], ["i", "j", "a", "b", "k"], ["k", "j", "i", "c", "new"]]) {
    const colors = lineColors(more);
    assert.equal(new Set(colors.values()).size, more.length, more.join());
  } // prettier-ignore
  assert.equal(setup().client.internals.lineColors(["b"]).get("b"), first.get("b"), "also after a restart");
});

test("the choice between accounts and projects is kept; the chosen project isn't", () => {
  const { client } = setup();
  assert.equal(client.internals.getView().by, "account", "T3's own chart first");
  client.internals.setView({ by: "project" });
  client.internals.openProject({ key: "one:p1", title: "Acme Shop", label: null });
  const view = setup().client.internals.getView();
  assert.deepEqual([view.by, view.project], ["project", null]);
});

// ---------------------------------------------------------------- changing the range
const other = { ...input, sinceDay: "2025-12-01" };
const pending = { _tag: "Initial", waiting: true };
const statusOf = (result) => result.value.t3xSplit.status;

test("a range seen before keeps its split, also while T3 counts it again", () => {
  const { read } = setup();
  const answer = success(madeUpAnswer(summary));
  const { split } = read(success(summary), answer).value.t3xSplit;
  assert.equal(statusOf(read(success(summary), answer, other)), "ready");
  const again = read(success(summary, true), null).value.t3xSplit;
  assert.deepEqual([again.status, again.split === split], ["ready", true]);
  // New numbers whose split isn't there yet.
  assert.equal(statusOf(read(success(syntheticSummary({ contractVersion: 6, hostId: "b" })), pending)), "ready");
  assert.equal(statusOf(read(success(summary, true), null, { ...input, sinceDay: "2025-11-01" })), "loading");
});

test("only the last ranges are kept", () => {
  const { client, read } = setup();
  const { known, MAX_KNOWN } = client.internals;
  const day = (n) => ({ ...input, sinceDay: new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10) });
  for (let n = 0; n < MAX_KNOWN; n++) read(success(summary), success(madeUpAnswer(summary)), day(n));
  read(success(summary, true), null, day(0)); // looked at again: not the oldest any more
  read(success(summary), success(madeUpAnswer(summary)), day(MAX_KNOWN));
  assert.equal(known.size, MAX_KNOWN);
  assert.equal(statusOf(read(success(summary, true), null, day(0))), "ready");
  assert.equal(statusOf(read(success(summary, true), null, day(1))), "loading");
});

test("a machine known to have no split is asked again quietly", () => {
  const { client, read } = setup();
  const own = success(summary);
  read(own, own);
  client.internals.without.set("one", Date.now() - 1); // ten minutes later
  assert.equal(statusOf(read(own, pending)), "unsupported", "not loading");
  assert.equal(statusOf(read(own, success(madeUpAnswer(summary)))), "ready");
  assert.equal(client.internals.without.size, 0);
  // Its first answer for another range isn't complete yet.
  client.internals.without.set("one", Date.now() + 1000);
  assert.equal(read(success(summary, true), null, other).value.t3xSplit.partial, true);
  assert.equal(read(success(summary), null, other).value.t3xSplit.partial, false);
  assert.equal(read(success(summary, true), null, other).value.t3xSplit.partial, false, "complete before");
});

test("the counts: a row that has its place before its numbers, and nothing when there are none", () => {
  const { client, read, drawCounts, usage } = setup();
  // T3's merge counts every bucket here.
  usage.shared.countedBuckets = (all) => ({ counted: new Set(all.flatMap((e) => e.summary.buckets)) });
  const own = success(summary);
  const tokens = ({ totals: t }) =>
    t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens;
  const merged = {
    costUsd: summary.buckets.reduce((sum, b) => sum + b.costUsd, 0),
    totalTokens: summary.buckets.reduce((sum, b) => sum + tokens(b), 0),
  };
  const draw = (marked, more = {}) =>
    drawCounts({
      merged,
      shownWindow: { resolution: "day" },
      days: ["2026-01-01", "2026-01-02"],
      hours: ["2026-01-01T00:00:00.000Z"],
      metric: "cost",
      showingKept: false,
      selectedEnvironments: [{ environmentId: "one", label: "one", summary: read(own, marked).value }],
      hiddenProviders: new Set(),
      ...more,
    });
  const waiting = { _tag: "Initial", waiting: true };
  assert.deepEqual(draw(waiting), {
    text: "Threads – Pull requests – Per thread – Per day –",
    dimmed: [true, true, true, true],
  });
  assert.equal(draw(waiting, { shownWindow: { resolution: "hour" } }).text.endsWith("Per hour –"), true);
  assert.equal(draw(waiting, { merged: { costUsd: 0, totalTokens: 0 } }).text, "", "no usage");

  const answer = success(madeUpAnswer(summary));
  const ready = draw(answer);
  assert.match(ready.text, /^Threads \d+ Pull requests \d+ Per thread \S*\d\S* Per day \S*\d\S*$/);
  assert.deepEqual(ready.dimmed, [false, false, false, false]);
  // The last range's numbers, as `useSettled` keeps them on the page.
  const environments = [{ environmentId: "one", label: "one", summary: read(own, answer).value }];
  const window = {};
  client.useSettled({ selectedEnvironments: environments, shown: { window, merged, environments } }, [window]);
  assert.deepEqual(draw(answer, { showingKept: true }), { text: ready.text, dimmed: [true, true, true, true] });
  assert.equal(draw(own, { merged: { ...merged } }).text, "", "no split");
});

// T3's page component around `useSettled`: hooks that keep their state from one draw to the next.
function pageWith({ client, page }) {
  const slots = [];
  let at = 0;
  const effects = [];
  Object.assign(page.React, {
    useRef: (first) => (slots[at++] ??= { current: first }),
    useState: (first) => {
      const slot = (slots[at++] ??= { value: first });
      return [slot.value, (value) => (slot.value = value)];
    },
    useEffect: (run, deps) => {
      const slot = (slots[at++] ??= {});
      if (slot.deps?.every((dep, i) => dep === deps[i])) return;
      slot.deps = deps;
      effects.push(() => {
        slot.end?.();
        slot.end = run();
      });
    },
  });
  const machine = (status, more = {}) => ({
    isConnected: true,
    isPending: status === null,
    summary: status === null ? null : { buckets: [], t3xSplit: { status, ...more } },
  });
  // As T3's hook: `shown` is the chosen range's as soon as one machine has answered, else what it kept.
  const draw = (window, statuses, { kept = null, selection = null, hidden = new Set() } = {}) => {
    const environments = statuses.map((s) => (typeof s === "object" && s !== null ? s : machine(s)));
    const own = { window, merged: {}, environments };
    const shown = environments.some((e) => e.summary) ? own : kept;
    at = 0;
    const result = client.useSettled({ merged: own.merged, environments, selectedEnvironments: environments, shown }, [
      window,
      selection,
      hidden,
    ]);
    for (const effect of effects.splice(0)) effect();
    return result.shown;
  };
  return { draw, machine };
}
const day30 = { sinceDay: "2026-01-01" };
const day90 = { sinceDay: "2025-11-01" };

test("another range: the last numbers stay until all of the new ones are there, then change once", () => {
  const { draw, machine } = pageWith(setup());
  const before = draw(day30, ["ready", "ready"]);
  assert.equal(before.window, day30);
  for (const statuses of [
    [null, null],
    ["loading", null],
    ["ready", null],
    ["ready", "loading"],
    ["ready", machine("unsupported", { partial: true })],
  ])
    assert.equal(draw(day90, statuses, { kept: before }), before, JSON.stringify(statuses));
  assert.equal(draw(day90, ["ready", "ready"]).window, day90);
  assert.equal(draw(day30, ["ready", "unsupported"]).window, day30, "known: at once");
  assert.equal(draw(day90, ["ready", "failed"]).window, day90);
});

test("quick changes: only the last range is shown", () => {
  const { draw } = pageWith(setup());
  const before = draw(day30, ["ready"]);
  const day7 = { sinceDay: "2026-01-20" };
  assert.equal(draw(day7, ["loading"]), before);
  assert.equal(draw(day90, [null], { kept: { window: day7, merged: {}, environments: [] } }), before);
  assert.equal(draw(day90, ["ready"]).window, day90);
});

test("a page just opened shows T3's numbers as they come", () => {
  const { draw } = pageWith(setup());
  assert.equal(draw(day30, [null]), null);
  const first = draw(day30, ["loading"]);
  assert.equal(first.window, day30);
  assert.notEqual(draw(day30, ["loading"]), first, "T3 counts on");
  const ready = draw(day30, ["ready"]);
  assert.equal(draw(day30, ["loading"]), ready, "tried again: the numbers stay");
});

test("other machines or providers: the last numbers are not kept", () => {
  const { draw } = pageWith(setup());
  draw(day30, ["ready"]);
  assert.equal(draw(day90, ["loading"], { selection: new Set(["one"]) }).window, day90);
  const settled = draw(day30, ["ready"], { hidden: new Set(["codex"]) });
  assert.equal(draw(day90, ["loading"], { hidden: new Set(["codex"]) }), settled, "the same ones, another set");
});

test("a machine that isn't connected is not waited for, a slow one not for ever", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const made = setup();
  const { WAIT_MS, NEXT_WAIT_MS } = made.client.internals;
  const { draw } = pageWith(made);
  const gone = { isConnected: false, isPending: true, summary: null };
  const before = draw(day30, ["ready", gone]);
  assert.equal(before.window, day30);
  assert.equal(draw(day90, ["loading"]), before);
  t.mock.timers.tick(WAIT_MS - 1);
  assert.equal(draw(day90, ["loading"]), before);
  t.mock.timers.tick(1);
  const late = draw(day90, ["loading"]);
  assert.equal(late.window, day90);
  // The next range waits less, and one that is there in time ends that.
  assert.equal(draw(day30, ["loading"]), late);
  t.mock.timers.tick(NEXT_WAIT_MS);
  assert.equal(draw(day30, ["loading"]).window, day30);
  const ready = draw(day90, ["ready"]);
  draw(day30, ["loading"]);
  t.mock.timers.tick(NEXT_WAIT_MS);
  assert.equal(draw(day30, ["loading"]), ready);
});

test("All time: not before the oldest day is known", () => {
  const made = setup();
  const { draw, machine } = pageWith(made);
  const { ALL_TIME } = made.usage.shared;
  const all = (sinceDay) => ({ sinceDay, sinceTime: ALL_TIME });
  const answered = machine("unsupported");
  answered.summary.buckets = [{ day: "2025-06-01" }];
  const before = draw(day30, ["ready"]);
  assert.equal(draw(all("2026-01-01"), [answered]), before);
  const known = all("2025-06-01");
  assert.equal(draw(known, [answered]).window, known);
});

test("the switch off: what T3 shows", () => {
  const made = setup();
  made.usage.shared.useFlag = () => made.flags.isEnabled();
  const { draw } = pageWith(made);
  draw(day30, ["ready"]);
  made.flags.turn(false);
  assert.equal(draw(day90, ["loading"]).window, day90);
});
