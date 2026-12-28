// Usage by project, the page's numbers: the kinds of work (kinds.js) and T3's totals divided by the
// server's split (split.js). All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKinds } from "../../src/features/usage-projects/kinds.js";
import { createUsageSplit } from "../../src/features/usage-projects/split.js";

const { KINDS, kindsOf } = createKinds();
const split = createUsageSplit({ marker: "test:shares", version: 1 });

test("kinds of work: what T3 knows comes before the title", () => {
  const threads = new Map(
    Object.entries({
      opened: ["Fix the header", { review: true, built: true }],
      reminders: ["Fix the footer", {}],
      lead: ["Fix everything", { starts: 3, built: true }],
      two: ["Whatever", { starts: 2 }],
      delegated: ["Second review of the header", { agent: true, parent: "lead", built: true }],
      titled: ["Second look at the review page", {}],
      release: ["Next version", { built: true, release: true }],
      built: ["Review the plan", { built: true }],
      helper: ["Review", { helper: true, parent: "release" }],
      nested: ["x", { helper: true, parent: "helper" }],
      orphan: ["Add a page", { helper: true, parent: "gone" }],
      loop1: ["x", { helper: true, parent: "loop2" }],
      loop2: ["x", { helper: true, parent: "loop1" }],
    }).map(([id, [title, facts]]) => [id, { title, facts }]),
  );
  const kindOf = kindsOf(threads, (id) => id === "reminders");
  assert.deepEqual(Object.fromEntries([...threads.keys()].map((id) => [id, kindOf(id)])), {
    opened: "reviews",
    reminders: "reviews",
    lead: "planning",
    two: "unknown",
    delegated: "reviews",
    titled: "unknown",
    release: "releases",
    built: "building",
    helper: "releases",
    nested: "releases",
    orphan: "building",
    loop1: "unknown",
    loop2: "unknown",
  });
  assert.equal(kindOf("nobody"), "unknown");
});

test("kinds of work by title only when its start is plain", () => {
  const kindOf = (title) => kindsOf(new Map([["t", { title, facts: {} }]]))("t");
  const expected = {
    reviews: ["Review #12", "Re-review the cart", "Audit the login", "Verify the numbers", "Second opinion on it"],
    planning: ["Plan the sale", "Roadmap for spring", "Orchestrate the move", "brainstorm names"],
    releases: ["Release 2.0", "Deploy the shop"],
    building: ["feat: codes", "fix(cart)!: total", "Add codes", "Refactor the cart", "Update the docs"],
    unknown: ["", "Reviewers list", "Why is it slow?", "Planet names", "Address book", "The cart is broken", null],
  };
  assert.deepEqual(Object.keys(expected).sort(), [...KINDS].sort());
  for (const [kind, titles] of Object.entries(expected))
    for (const title of titles) assert.equal(kindOf(title), kind, String(title));
});

// ---- the request
test("the request is marked, keeps its own filter and isn't kept on the device", () => {
  const input = { sinceDay: "2026-01-01", modelFilter: { include: ["a"], exclude: [{ model: "b" }] } };
  const marked = split.mark(input, "tag");
  assert.deepEqual(marked.modelFilter, { include: ["a"], exclude: [{ model: "b" }, { model: "test:shares:tag" }] });
  assert.equal(input.modelFilter.exclude.length, 1, "the page's own request is left alone");
  assert.match(JSON.stringify(split.notKept(marked)), /"resolution":"hour"/);
});

const totals = (n) => ({ uncachedInputTokens: n, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 });
const bucket = (costUsd, tokens, more = {}) => ({
  day: "2026-01-02",
  provider: "claude",
  model: "model-a",
  sourcePath: "/one",
  costUsd,
  totals: totals(tokens),
  ...more,
});
const answer = (buckets, rows, more = {}) => ({
  buckets,
  shares: {
    v: 1,
    projects: [
      ["p1", "Acme Shop", false],
      ["p2", "Bookings", true],
    ],
    threads: [
      ["t1", "Add codes", 0, { prs: ["u1", "u2"] }],
      ["t2", "Review #1", 0, { prs: ["u1"] }],
      ["t3", "Calendar", 1, { deleted: true }],
    ],
    rows,
    sources: [
      ["claude", "/one"],
      ["codex", "/two"],
    ],
    sessions: [
      [0, 0, 2],
      [1, 1, 1],
      [2, 0, 1],
      [-1, 0, 4],
    ],
    ...more,
  },
});

test("new numbers have another signature", () => {
  const one = split.signature({ buckets: [bucket(1, 2)] });
  assert.equal(one, split.signature({ buckets: [bucket(1, 2)] }));
  for (const other of [[bucket(1.5, 2)], [bucket(1, 3)], [bucket(1, 2), bucket(0, 0)], []])
    assert.notEqual(one, split.signature({ buckets: other }));
});

test("only an answer with a split of this version is one", () => {
  const of = (v) => split.sharesOf({ sources: [{ fingerprint: { hostId: "test:shares" }, message: `{"v":${v}}` }] });
  assert.deepEqual(of(1), { v: 1 });
  assert.equal(of(2), null);
  assert.equal(split.sharesOf({ sources: [{ fingerprint: { hostId: "other" } }] }), null);
});

// ---- the numbers
const environment = (id, buckets, t3xSplit) => ({
  environmentId: id,
  label: `Machine ${id}`,
  summary: { sources: [{ fingerprint: { provider: "claude" } }], buckets, t3xSplit },
});
const sum = (list, field) => list.reduce((total, item) => total + item[field], 0);
function analyse(
  environments,
  { hidden = new Set(), counted = (e) => e.flatMap((x) => x.summary.buckets), merged } = {},
) {
  const own = environments.flatMap((e) => e.summary.buckets).filter((b) => !hidden.has(b.provider));
  return split.analyse({
    environments,
    hidden,
    merged: merged ?? {
      costUsd: sum(own, "costUsd"),
      totalTokens: own.reduce((n, b) => n + split.tokensOf(b.totals), 0),
    },
    hourly: false,
    countedBuckets: (list) => ({ counted: new Set(counted(list)) }),
    kindsOf,
    isOwnReview: () => false,
  });
}
const ready = (...answers) => ({ status: "ready", split: split.combine(answers) });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("projects, no thread and T3's total: every part adds up, a pull request counts once", () => {
  const buckets = [bucket(10, 100), bucket(4, 40, { provider: "codex", sourcePath: "/two" })];
  const rows = [
    [0, 0, 5, 50],
    [0, 2, 3, 30],
    [0, -1, 2, 20],
    [1, 1, 4, 40],
  ];
  const result = analyse([environment("a", buckets, ready(answer(buckets, rows)))]);
  const by = Object.fromEntries(result.projects.map((p) => [p.title, p]));
  assert.deepEqual(
    Object.values(by).map((p) => [p.title, p.costUsd, p.totalTokens, p.threads, p.pullRequests, p.sessions, p.deleted]),
    [
      ["Acme Shop", 9, 90, 2, 2, 3, false],
      ["Bookings", 3, 30, 1, 0, 1, true],
    ],
  );
  assert.deepEqual([result.unmatched.costUsd, result.unmatched.sessions], [2, 4]);
  assert.equal(sum([...result.projects, result.unmatched], "costUsd"), result.costUsd);
  assert.deepEqual([result.threads, result.pullRequests], [3, 2]);

  const project = split.projectOf(result, by["Acme Shop"].key);
  assert.deepEqual([...project.kinds.keys()], ["building", "reviews"]);
  near(sum(project.threads, "costUsd"), 9);
  near(sum(project.models, "totalTokens"), 90);
  const [day] = split.chartData(result.rows, false, (row) => row.project || null);
  assert.equal(day.day, "2026-01-02");
  near(sum([...day.byProvider.values()], "costUsd"), 12);
});

test("numbers newer than their split are divided as the split says, and what it doesn't know is no thread's", () => {
  const before = [bucket(10, 100)];
  const rows = [
    [0, 0, 5, 50],
    [0, 2, 5, 50],
  ];
  const now = [bucket(12, 140), bucket(3, 30, { day: "2026-01-03" })];
  const result = analyse([environment("a", now, ready(answer(before, rows)))]);
  assert.deepEqual(
    result.projects.map((p) => [p.costUsd, p.totalTokens]),
    [
      [6, 70],
      [6, 70],
    ],
  );
  assert.equal(result.unmatched.costUsd, 3);
});

test("usage without a price is divided by its tokens", () => {
  const buckets = [bucket(0, 100)];
  const result = analyse([environment("a", buckets, ready(answer(buckets, [[0, 0, 0, 25], [0, 2, 0, 75]])))]); // prettier-ignore
  assert.deepEqual(
    result.projects.map((p) => p.totalTokens),
    [25, 75],
  );
});

test("several machines: the same project on two is two, one that can't answer has its own row", () => {
  const buckets = [bucket(10, 100)];
  const more = [bucket(6, 60)];
  const own = answer(buckets, [[0, 0, 10, 100]]);
  const both = analyse([
    environment("a", buckets, ready(own)),
    environment("b", more, ready(answer(more, [[0, 0, 6, 60]]))),
  ]);
  assert.deepEqual(
    both.projects.map((p) => [p.title, p.label, p.costUsd]),
    [
      ["Acme Shop", "Machine a", 10],
      ["Acme Shop", "Machine b", 6],
    ],
  );
  const one = analyse([environment("a", buckets, ready(own)), environment("b", more, { status: "unsupported" })]);
  assert.deepEqual(
    one.unsplit.map((e) => [e.label, e.status, e.costUsd, e.totalTokens]),
    [["Machine b", "unsupported", 6, 60]],
  );
  assert.equal(one.unmatched, null, "not mixed up with usage of no thread");
  assert.equal(sum(one.projects, "costUsd") + sum(one.unsplit, "costUsd"), one.costUsd);
  const alone = analyse([environment("a", buckets, { status: "failed" })]);
  assert.equal(alone.unsplit[0].label, null, "the only machine isn't named");
});

test("a hidden provider and a folder counted on another machine are left out", () => {
  const buckets = [bucket(10, 100), bucket(4, 40, { provider: "codex", sourcePath: "/two" })];
  const own = answer(buckets, [
    [0, 0, 10, 100],
    [1, 1, 4, 40],
  ]);
  const hidden = analyse([environment("a", buckets, ready(own))], { hidden: new Set(["codex"]) });
  assert.deepEqual([hidden.projects[0].costUsd, hidden.projects[0].sessions], [10, 2]);
  const twice = analyse(
    [environment("a", buckets, ready(own)), environment("b", structuredClone(buckets), ready(own))],
    {
      counted: ([first]) => first.summary.buckets,
      merged: { costUsd: 14, totalTokens: 140 },
    },
  );
  assert.equal(sum(twice.projects, "costUsd"), 14);
});

test("T3's total that isn't the sum of its buckets: no split rather than a wrong one", () => {
  const buckets = [bucket(10, 100)];
  const environments = [environment("a", buckets, ready(answer(buckets, [[0, 0, 10, 100]])))];
  assert.equal(analyse(environments, { merged: { costUsd: 11, totalTokens: 100 } }), null);
});
