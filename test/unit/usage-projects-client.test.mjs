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
  const { React, jsx, draw, textOf } = drawing();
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
  const read = (own, marked) => {
    const get = Object.assign((atom) => (atom.marked ? marked : own), { refreshSelf: () => refreshed++ });
    const server = {
      usageSummary: (request) => {
        const isMarked = request.input.modelFilter?.exclude?.some((s) => s.model.startsWith(MARKER)) ?? false;
        if (isMarked) asked.push(request);
        return { marked: isMarked };
      },
    };
    return client.readSummary(get, server, { environmentId: "one", input });
  };
  const text = (component, data) => textOf(draw(jsx(component, data), (type) => Object.values(T3).includes(type)));
  return { client, flags, read, asked, text, refreshed: () => refreshed };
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
