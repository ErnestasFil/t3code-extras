// Usage by project, the server's part (service.js): the split of T3's count by session, and the threads
// and projects read from a small database with T3's tables. All data is made up. (T3's own counter runs in
// test/app/usage-projects.test.mjs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import fs from "../../src/fs.mjs";
import { createUsageShares } from "../../src/features/usage-projects/service.js";
import { tempDir } from "../helpers/fake-app.mjs";

const MARKER = "test:shares";
let workers = 0;
const setup = () =>
  createUsageShares({
    marker: MARKER,
    version: 1,
    loadModules: async () => {
      const { Worker } = await import("node:worker_threads");
      return {
        Worker: class extends Worker {
          constructor(...args) {
            super(...args);
            workers++;
          }
        },
      };
    },
  });
const mark = { exclude: [{ model: `${MARKER}:1` }] };

// ---- a counter that works like T3's
const keyOf = (record, source) => JSON.stringify([record.day, record.provider, record.model, source]);
class Counter {
  buckets = new Map();
  seen = new Set();
  constructor(options) {
    assert.ok(!options.modelFilter?.exclude, "T3's counter never sees the mark");
  }
  add(record, source) {
    if (record.dedupeKey && this.seen.has(record.dedupeKey)) return false;
    this.seen.add(record.dedupeKey);
    this.put(record, source);
    return true;
  }
  addPreAggregated(bucket, source) {
    this.put(bucket, source);
  }
  put({ day, provider, model, costUsd, totals }, sourcePath) {
    const key = keyOf({ day, provider, model }, sourcePath);
    const bucket = this.buckets.get(key) ?? { day, provider, model, sourcePath, costUsd: 0, totals: tokens(0) };
    bucket.costUsd += costUsd;
    bucket.totals = tokens(bucket.totals.outputTokens + totals.outputTokens);
    this.buckets.set(key, bucket);
  }
  finish() {
    return { buckets: [...this.buckets.values()] };
  }
}
const tokens = (n) => ({ uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: n });
const record = (sessionId, costUsd, more = {}) => ({
  sessionId,
  costUsd,
  day: "2026-01-02",
  provider: "claude",
  model: "model-a",
  totals: tokens(costUsd * 100),
  ...more,
});
let sums = 0;
const sumFile = (records) => {
  sums++;
  const counter = new Counter({});
  for (const r of records) counter.put(r, "");
  const { buckets } = counter.finish();
  return { buckets: buckets.map((b) => ({ ...b, sessionIds: [...new Set(records.map((r) => r.sessionId))] })) };
};
function countAll(shares, options, file) {
  const counter = shares.aggregator(Counter, options);
  counter.add(record("one", 2, { dedupeKey: "a" }), "/one", "one");
  counter.add(record("fork", 2, { dedupeKey: "a" }), "/one", "fork");
  counter.add(record("two", 1), "/one", "two");
  for (const bucket of shares.preAggregate(sumFile, [file, options, (r) => r.day]).buckets)
    counter.addPreAggregated(bucket, "/two");
  return counter.finish();
}

test("an unmarked request gets T3's own counter, and what it asks is left alone", () => {
  const shares = setup();
  const options = { timeZone: "UTC" };
  assert.ok(shares.aggregator(Counter, options) instanceof Counter);
  const input = { sinceDay: "2026-01-01", modelFilter: { exclude: [{ model: "real" }] } };
  assert.deepEqual(shares.request(input), { marked: false, input });
  assert.equal(shares.request(input).input, input);
  assert.equal(shares.internals.withoutMark(options), options);
});

test("the mark is taken out, a real filter stays", () => {
  const { internals } = setup();
  assert.deepEqual(internals.withoutMark({ a: 1, modelFilter: mark }), { a: 1 });
  const both = { exclude: [{ model: "real" }, ...mark.exclude], include: ["x"] };
  assert.deepEqual(internals.withoutMark({ modelFilter: both }), {
    modelFilter: { exclude: [{ model: "real" }], include: ["x"] },
  });
});

test("a marked request counts the same, with every bucket split by session; a copied request counts once", () => {
  const shares = setup();
  const file = [record("three", 3), record("four", 1)];
  const plain = countAll(shares, { timeZone: "UTC" }, file);
  const marked = countAll(shares, { timeZone: "UTC", modelFilter: mark }, file);
  assert.deepEqual(marked, plain);
  assert.equal(shares.internals.splitFor(plain.buckets), undefined);
  const split = shares.internals
    .splitFor(marked.buckets)
    .map(([at, session, cost, count]) => [marked.buckets[at].sourcePath, session, cost, count]);
  assert.deepEqual(split.sort(), [
    ["/one", "one", 2, 200],
    ["/one", "two", 1, 100],
    ["/two", "four", 1, 100],
    ["/two", "three", 3, 300],
  ]);
});

test("a file with one session isn't added up a second time for the split", () => {
  const shares = setup();
  const file = [record("one", 3)];
  sums = 0;
  countAll(shares, { timeZone: "UTC" }, file);
  countAll(shares, { timeZone: "UTC", modelFilter: mark }, file);
  assert.equal(sums, 1);
  countAll(shares, { timeZone: "Europe/Berlin", modelFilter: mark }, file);
  assert.equal(sums, 2, "another time zone has other days");
});

// ---- T3's database
const T = {
  threads: "orchestration_v2_projection_threads",
  provider: "orchestration_v2_projection_provider_threads",
  attempts: "orchestration_v2_projection_run_attempts",
  subagents: "orchestration_v2_projection_subagents",
};
function databaseWith({ projects = [], threads = [], sessions = [], attempts = [], subagents = [] }) {
  const file = path.join(tempDir(), "state.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, deleted_at TEXT);
    CREATE TABLE ${T.threads} (thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE ${T.provider} (provider_thread_id TEXT, thread_id TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE ${T.attempts} (thread_id TEXT, payload_json TEXT);
    CREATE TABLE ${T.subagents} (provider_thread_id TEXT, thread_id TEXT, child_thread_id TEXT);`);
  const insert = (table, rows) => {
    for (const row of rows)
      db.prepare(`INSERT INTO ${table} VALUES (${row.map(() => "?").join(",")})`).run(
        ...row.map((v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v)),
      );
  };
  insert("projection_projects", projects);
  insert(T.threads, threads);
  insert(T.provider, sessions);
  insert(T.attempts, attempts);
  insert(T.subagents, subagents);
  db.close();
  return file;
}
const native = (nativeId, head) => ({
  nativeThreadRef: { nativeId },
  ...(head ? { nativeConversationHeadRef: { nativeId: head } } : {}),
});
const pr = (n, source, more = {}) => ({ url: `https://github.com/acme/shop/pull/${n}`, source, ...more });
const DAY = "2026-01-01";
const example = () =>
  databaseWith({
    projects: [
      ["p1", "Acme Shop", null],
      ["p2", "Old Blog", DAY],
    ],
    threads: [
      ["lead", "p1", "Plan the sale", "1", null, {}],
      ["a", "p1", "Add codes", "2", null, { creationSource: "mcp", lineage: { parentThreadId: "lead" }, pullRequests: [pr(1, "created"), pr(1, "agent")] }],
      ["b", "p1", "Look at it", "3", null, { creationSource: "mcp", delegatedFrom: { threadId: "lead" }, pullRequests: [pr(1, "manual", { reviewTarget: true })] }],
      ["c", "p2", "Out it goes", "4", DAY, { pullRequests: [pr(2, "created", { snapshot: { title: "Release v2" } }), pr(3, "stack-dismissed")] }],
      ["helper", "p1", "Explore", "5", null, { lineage: { parentThreadId: "a", relationshipToParent: "subagent" } }],
      ["reviewer", "p1", "Review the codes", "5", null, { creationSource: "mcp", lineage: { parentThreadId: "a", relationshipToParent: "subagent" } }],
      ["mixed", "p1", "Codes and a release", "5", null, { pullRequests: [pr(4, "created", { snapshot: { title: "Release v3" } }), pr(5, "created", { snapshot: { title: "Fix codes" } })] }],
      ["fork", "p1", "Add codes again", "6", null, {}],
    ],
    sessions: [
      ["s-fork", "fork", "0", native("shared")],
      ["s-a", "a", "9", native("shared", "a-head")],
      ["s-c", "c", "1", native("/home/me/.pi/sessions/2026-01-01_pi-id.jsonl")],
      ["s-sub", null, "1", native("sub")],
      ["s-none", "lead", "1", {}],
    ],
    attempts: [
      ["a", { nativeThreadId: "a-first" }],
      ["fork", { nativeThreadId: "a-head" }],
    ],
    subagents: [["s-sub", "a", "helper"]],
  }); // prettier-ignore

test("sessions are matched to threads, and what T3 knows about the threads is read", () => {
  const db = new DatabaseSync(example(), { readOnly: true });
  const { sessions, threads, projects } = setup().internals.readThreads(db);
  db.close();
  assert.deepEqual(
    { ...sessions },
    {
      shared: "a", // the thread that was there first
      "/home/me/.pi/sessions/2026-01-01_pi-id.jsonl": "c",
      "pi-id": "c",
      sub: "helper",
      "a-first": "a",
      "a-head": "fork",
    },
  );
  assert.deepEqual(threads.lead, ["Plan the sale", "p1", { starts: 2 }]);
  const url = pr(1).url;
  assert.deepEqual(threads.a[2], { agent: true, parent: "lead", built: true, prs: [url] });
  assert.deepEqual(threads.b[2], { agent: true, parent: "lead", review: true });
  assert.deepEqual(threads.c[2], { deleted: true, built: true, release: true, prs: [pr(2).url] });
  assert.deepEqual(threads.helper[2], { helper: true, parent: "a" });
  assert.deepEqual(threads.reviewer[2], { agent: true, parent: "a" }); // and "a" has no `starts` for it
  assert.deepEqual(threads.mixed[2], { built: true, prs: [pr(4).url, pr(5).url] }, "not only releases");
  assert.deepEqual(projects, { p1: ["Acme Shop", false], p2: ["Old Blog", true] });
});

const attached = async (shares, file, records) => {
  const counter = shares.aggregator(Counter, { modelFilter: mark });
  for (const r of records) counter.add(r, "/one", r.sessionId);
  const result = await shares.attach({ ...counter.finish(), sources: [] }, () => file);
  return { ...result, split: JSON.parse(result.sources.at(-1).message) };
};

test("the reply: threads, projects and rows, unknown sessions as no thread, read in a worker and kept", async () => {
  const shares = setup();
  const file = example();
  workers = 0;
  const records = [record("shared", 2), record("a-first", 1), record("nowhere", 4)];
  const { buckets, split } = await attached(shares, file, records);
  assert.equal(buckets.length, 1);
  assert.deepEqual(split.projects, [["p1", "Acme Shop", false]]);
  assert.deepEqual(
    split.threads.map(([id]) => id),
    ["a", "lead"],
  );
  assert.equal(split.threads[0][3].parent, 1, "the parent by its place in the list");
  assert.deepEqual(split.rows, [
    [0, 0, 3, 300],
    [0, -1, 4, 400],
  ]);
  assert.deepEqual(split.sources, [["claude", "/one"]]);
  assert.deepEqual(split.sessions, [
    [0, 0, 2],
    [-1, 0, 1],
  ]);
  assert.equal(workers, 1);
  await attached(shares, file, records);
  await attached(shares, file, records);
  assert.ok(workers <= 2, "a session of no thread is looked for once more, then no more");
});

test("a thread newer than the kept answer is found", async () => {
  const shares = setup();
  const file = example();
  await attached(shares, file, [record("shared", 1)]);
  const db = new DatabaseSync(file);
  db.exec(`INSERT INTO ${T.provider} VALUES ('s-new', 'lead', '9', '${JSON.stringify(native("new"))}')`);
  db.close();
  const { split } = await attached(shares, file, [record("new", 1)]);
  assert.equal(split.threads[0][0], "lead");
});

test("a database that can't be read: T3's numbers stay, the reply says what went wrong", async () => {
  const shares = setup();
  const missing = path.join(tempDir(), "none.sqlite");
  const { buckets, split } = await attached(shares, missing, [record("one", 2)]);
  assert.equal(buckets[0].costUsd, 2);
  assert.equal(split.v, 1);
  assert.match(split.error, /./);
  assert.ok(!fs.existsSync(missing), "read-only: it isn't made either");
  const other = databaseWith({});
  const db = new DatabaseSync(other);
  db.exec(`DROP TABLE ${T.threads}`);
  db.close();
  assert.match((await attached(shares, other, [record("one", 2)])).split.error, /no such table/);
  assert.match(JSON.parse((await shares.attach({ buckets: [] }, () => other)).sources[0].message).error, /not split/);
});
