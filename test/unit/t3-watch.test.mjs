import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  KEEP_RUNS_MS,
  LOOK_JOB,
  MAX_PRUNED,
  MIN_PAUSE_MS,
  isChainAlive,
  pauseProblem,
  prunable,
  retry,
  unfinished,
} from "../../scripts/t3-watch.mjs";
import { runWithFakeGitHub } from "../helpers/fake-github.mjs";

const NOW = Date.parse("2030-01-02T12:00:00Z");
const lookedAgo = (ms, now = NOW) => [
  { name: "Another job", completed_at: new Date(now - 60 * 60_000).toISOString() },
  { name: LOOK_JOB, completed_at: new Date(now - ms).toISOString() },
];
const run = (id, status, extra) => ({ id, status, event: "workflow_dispatch", head_branch: "main", ...extra });

test("the next run starts only when the pause happened", () => {
  assert.equal(pauseProblem(lookedAgo(30 * 60_000), NOW), null);
  assert.equal(pauseProblem(lookedAgo(MIN_PAUSE_MS), NOW), null);
  assert.match(pauseProblem(lookedAgo(7_000), NOW), /only 7 s passed.*no wait timer/);
  assert.match(pauseProblem(lookedAgo(-3_000), NOW), /only 0 s/);
  for (const jobs of [[], [{ name: LOOK_JOB, completed_at: null }], lookedAgo(0).slice(0, 1)])
    assert.match(pauseProblem(jobs, NOW), /can't be checked/);
});

test("the workflow has the job, the pause and the concurrency that the script relies on", () => {
  const yml = fs.readFileSync(new URL("../../.github/workflows/t3-watch.yml", import.meta.url), "utf8");
  assert.ok(yml.includes(`name: ${LOOK_JOB}\n`));
  assert.match(yml, /environment:\n\s+name: t3-watch-pause\n\s+deployment: false\n/);
  assert.match(yml, /cancel-in-progress: false\n\njobs:/, "one waiting run, not a queue");
});

test("a run that waits, is queued or runs counts as unfinished; the caller's own doesn't", () => {
  const runs = ["completed", "waiting", "queued", "pending", "in_progress"].map((s, i) => run(i, s));
  assert.deepEqual(
    unfinished(runs, "4").map((r) => r.id),
    [1, 2, 3],
  );
  assert.equal(isChainAlive([run(1, "waiting")], "9"), true);
  assert.equal(isChainAlive([run(1, "completed"), run(9, "in_progress", { event: "schedule" })], "9"), false);
  assert.equal(isChainAlive([run(1, "in_progress", { event: "schedule" })], "9"), false);
  assert.equal(isChainAlive([run(1, "queued", { head_branch: "other" })], "9"), false);
});

test("only the watch's own successful runs older than a day are deleted, a few at a time", () => {
  const old = {
    path: ".github/workflows/t3-watch.yml",
    conclusion: "success",
    updated_at: new Date(NOW - KEEP_RUNS_MS - 1).toISOString(),
  };
  const kept = [
    run(1, "completed", { ...old, conclusion: "failure" }),
    run(2, "completed", { ...old, updated_at: new Date(NOW - KEEP_RUNS_MS + 1).toISOString() }),
    run(3, "completed", { ...old, path: ".github/workflows/t3-nightly.yml" }),
    run(4, "in_progress", { ...old, conclusion: null }),
  ];
  assert.deepEqual(prunable(kept, NOW), []);
  assert.deepEqual(prunable([...kept, run(5, "completed", old)], NOW)[0].id, 5);
  assert.equal(prunable(Array(50).fill(run(6, "completed", old)), NOW).length, MAX_PRUNED);
});

test("a call is tried again, and the last error is passed on", async () => {
  let calls = 0;
  const failing = (times) => async () => {
    if (++calls <= times) throw new Error("HTTP 502");
    return "ok";
  };
  assert.equal(await retry(failing(2), [0, 0]), "ok");
  calls = 0;
  await assert.rejects(retry(failing(3), [0, 0]), /502/);
  assert.equal(calls, 3);
});

// ---- the commands, against a fake GitHub
const watch = (command, routes) =>
  runWithFakeGitHub("t3-watch.mjs", [command], { env: { GITHUB_RUN_ID: "9", RUN_URL: "https://x.test/9" }, routes });
const started = ({ calls }) =>
  calls.filter((c) => c.url.endsWith("/dispatches")).map((c) => [c.url.split("/").at(-2), c.body]);
const watchState = (state) => ({ "GET /workflows/t3-watch.yml": { state } });
const jobs = (ms) => ({ "GET /runs/9/jobs": { jobs: lookedAgo(ms, Date.now()) } });

test("next: starts one run after the pause, and none without it", () => {
  const good = watch("next", { ...jobs(30 * 60_000), ...watchState("active"), "POST /dispatches": 204 });
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(started(good), [["t3-watch.yml", { ref: "main", inputs: {} }]]);
  const fast = watch("next", { ...jobs(5_000), ...watchState("active") });
  assert.equal(fast.status, 1);
  assert.deepEqual(started(fast), []);
  assert.match(fast.outputs.trouble, /no wait timer/);
});

test("next: a workflow switched off by hand ends the chain quietly, one GitHub switched off doesn't", () => {
  const byHand = watch("next", { ...jobs(30 * 60_000), ...watchState("disabled_manually") });
  assert.equal(byHand.status, 0);
  assert.deepEqual(started(byHand), []);
  const byGitHub = watch("next", { ...jobs(30 * 60_000), ...watchState("disabled_inactivity") });
  assert.equal(byGitHub.status, 1);
  assert.match(byGitHub.outputs.trouble, /60 days/);
});

test("start: not while a check is waiting or running, and only for what is new", () => {
  const active = { "GET /workflows/t3-nightly.yml/runs": { workflow_runs: [run(1, "completed")] } };
  const state = { "GET /workflows/t3-nightly.yml": { state: "active" } };
  const free = watch("start", { ...active, ...state });
  assert.deepEqual(started(free), [["t3-nightly.yml", { ref: "main", inputs: { "only-if-new": "true" } }]]);
  assert.equal(free.outputs.started, "true");
  for (const status of ["in_progress", "pending", "queued"]) {
    const busy = watch("start", { "GET /workflows/t3-nightly.yml/runs": { workflow_runs: [run(1, status)] } });
    assert.deepEqual(started(busy), []);
    assert.equal(busy.outputs.started, "true");
  }
  const off = watch("start", { ...active, "GET /workflows/t3-nightly.yml": { state: "disabled_manually" } });
  assert.equal(off.status, 1);
  assert.match(off.outputs.trouble, /switched off/);
});

test("revive: starts the chain only when it isn't running", () => {
  const runs = (...list) => ({ "GET /workflows/t3-watch.yml/runs": { workflow_runs: list } });
  const own = run(9, "in_progress", { event: "schedule" });
  assert.deepEqual(started(watch("revive", runs(own, run(1, "waiting")))), []);
  assert.equal(started(watch("revive", runs(own, run(1, "completed")))).length, 1);
});

test("stopped: one issue while one is open", () => {
  const opened = (issues) => watch("stopped", { "GET /issues?": issues }).calls.filter((c) => c.method === "POST");
  const [first] = opened([]);
  assert.deepEqual(first.body.assignees, ["owner"]);
  const known = { number: 1, user: { login: "github-actions[bot]" }, body: first.body.body };
  assert.equal(opened([{ ...known, state: "open" }]).length, 0);
  assert.equal(opened([{ ...known, state: "closed" }]).length, 1);
});
