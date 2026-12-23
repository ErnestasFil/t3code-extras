// The "T3 watch" workflow (.github/workflows/t3-watch.yml): a chain of small runs. Each looks for a new T3
// Code build (scripts/t3-nightly.mjs find), then waits without a runner and starts the next one. GitHub's
// `schedule` alone is not enough: it may start a run only every few hours. The commands:
//
//   start    starts the T3 nightly workflow, unless a run of it isn't finished yet
//   next     starts the next run of the chain, if the pause really happened
//   revive   (schedule) starts the chain again when it stopped
//   stopped  tells the maintainer that the chain stopped
//   prune    deletes the watch's own old successful runs
//
// No dependencies: runs without `npm ci`.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { clean, github, output, ownRepository, summary, tellStopped } from "./t3-nightly.mjs";

const WATCH = "t3-watch.yml";
const NIGHTLY = "t3-nightly.yml";
export const LOOK_JOB = "Look for a new T3 nightly";
const PAUSE = "t3-watch-pause";

const MINUTE = 60 * 1000;
// Half of the environment's 30 minutes: a missing timer is noticed, clocks that differ a little don't matter.
export const MIN_PAUSE_MS = 15 * MINUTE;
export const KEEP_RUNS_MS = 24 * 60 * MINUTE;
// Each run deletes this many at most; it adds one.
export const MAX_PRUNED = 10;

// ---- decisions
// Why the next run must not start, or null. `jobs` are this run's, as GitHub lists them. The time counts from
// the end of the look and not from the start of the run, which may have waited for the run before it.
export function pauseProblem(jobs, now = Date.now()) {
  const ended = Date.parse(jobs.find((j) => j.name === LOOK_JOB)?.completed_at);
  if (Number.isNaN(ended)) return "GitHub doesn't say when the look ended, so the pause can't be checked";
  const waited = now - ended;
  if (waited >= MIN_PAUSE_MS) return null;
  return `only ${Math.max(0, Math.round(waited / 1000))} s passed since the look: the environment ${PAUSE} has no wait timer of 30 minutes, or someone skipped it`;
}

// Queued, waiting or running; the caller's own run doesn't count.
export const unfinished = (runs, ownId) => runs.filter((r) => r.status !== "completed" && String(r.id) !== ownId);

// A chain run is one that was started by hand or by the chain; the schedule's runs only revive it.
export const isChainAlive = (runs, ownId) =>
  unfinished(runs, ownId).some((r) => r.event === "workflow_dispatch" && r.head_branch === "main");

export function prunable(runs, now = Date.now()) {
  return runs
    .filter((r) => r.path?.split("@")[0] === `.github/workflows/${WATCH}`)
    .filter((r) => r.status === "completed" && r.conclusion === "success")
    .filter((r) => now - Date.parse(r.updated_at) > KEEP_RUNS_MS)
    .slice(0, MAX_PRUNED);
}

// ---- GitHub
const actions = (route) => `repos/${ownRepository()}/actions/${route}`;
const runsOf = async (workflow, query = "per_page=50") =>
  (await github(actions(`workflows/${workflow}/runs?${query}`))).workflow_runs;
const stateOf = async (workflow) => (await github(actions(`workflows/${workflow}`))).state;
const dispatch = (workflow, inputs = {}) =>
  github(actions(`workflows/${workflow}/dispatches`), { method: "POST", body: { ref: "main", inputs } });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A chain shouldn't end because GitHub was down for a moment. An attempt that did start a run and still failed
// is harmless: only one run of the chain can wait at a time.
export async function retry(action, delays = [10_000, 30_000, MINUTE, 2 * MINUTE]) {
  for (const delay of delays) {
    try {
      return await action();
    } catch (error) {
      console.log(`${error.message}; trying again in ${delay / 1000} s`);
      await sleep(delay);
    }
  }
  return action();
}

// ---- commands
async function start() {
  const running = unfinished(await runsOf(NIGHTLY));
  if (running.length > 0) {
    summary("A T3 nightly run isn't finished yet; the next look decides again.");
  } else {
    if ((await stateOf(NIGHTLY)) !== "active") throw new Error("the T3 nightly workflow is switched off");
    await dispatch(NIGHTLY, { "only-if-new": "true" });
    summary("Started the T3 nightly workflow.");
  }
  output({ started: true });
}

async function next() {
  const { jobs } = await retry(() => github(actions(`runs/${process.env.GITHUB_RUN_ID}/jobs?per_page=100`)));
  const problem = pauseProblem(jobs);
  if (problem) throw new Error(problem);
  const state = await retry(() => stateOf(WATCH));
  if (state === "disabled_inactivity")
    throw new Error("GitHub switched the T3 watch workflow off after 60 days without activity in the repository");
  if (state !== "active") {
    summary("The T3 watch workflow is switched off: the chain ends here.");
    return;
  }
  await retry(() => dispatch(WATCH));
  summary("Started the next run.");
}

async function revive() {
  if (isChainAlive(await runsOf(WATCH), process.env.GITHUB_RUN_ID)) {
    summary("The watch is running; nothing to do.");
    return;
  }
  await dispatch(WATCH);
  summary("The watch had stopped; started it again.");
}

async function stopped() {
  const { TROUBLE, RUN_URL } = process.env;
  await tellStopped(TROUBLE || "the job that starts it failed before it could say why", RUN_URL);
}

async function prune() {
  const before = new Date(Date.now() - KEEP_RUNS_MS).toISOString();
  const query = `status=success&per_page=50&created=${encodeURIComponent(`<${before}`)}`;
  const old = prunable(await runsOf(WATCH, query));
  for (const run of old) await github(actions(`runs/${run.id}`), { method: "DELETE" });
  console.log(`Deleted ${old.length} old runs.`);
}

const COMMANDS = { start, next, revive, stopped, prune };

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  try {
    if (!Object.hasOwn(COMMANDS, command)) throw new Error(`unknown command; use ${Object.keys(COMMANDS).join(", ")}`);
    await COMMANDS[command]();
  } catch (error) {
    console.error(error);
    output({ trouble: clean(error.message) });
    process.exitCode = 1;
  }
}
