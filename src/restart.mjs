// Restarts T3 Code by itself once the extras were applied, when "Restart T3 Code automatically" is
// on in Settings > Labs (config.json `autoRestart`, off by default). The launch agent calls
// `afterApply` after every `apply --auto`, and runs every two minutes, so a restart that has to wait
// is simply looked at again on the next run; nothing stays running in between.
//
// When T3 Code needs a restart: one of its processes started before app.asar last changed, so it
// still runs the old code. That covers a re-apply after a T3 Code update and an install from the
// update notice alike. Only after a successful apply (status applied or current), never while
// auto-apply is paused (after `revert`), and never while the archive is written: apply has returned.
//
// When it restarts: only once T3 Code's own records say no agent run is live (see threadActivity).
// If that can't be read, it counts as busy: a restart is never guessed. After an hour of waiting it
// gives up and asks the user to restart instead.
//
// How: SIGTERM to T3 Code's main process, which T3 handles like Quit (it shuts its server and
// windows down cleanly), then `open` on the same app bundle once every process is gone. Nothing is
// ever killed: a T3 Code that doesn't quit in time is left alone and the user is told.
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "./fs.mjs";
import * as macos from "./macos.mjs";
import { appStore, homeDir } from "./state.mjs";
import { createToolConfig } from "./tool-config.js";

// Agent runs in these states are live (T3 Code's server uses the same list to find unfinished runs).
export const LIVE_RUN_STATUSES = ["queued", "preparing", "starting", "running", "waiting"];
export const WAIT_FOR_IDLE_MS = 60 * 60 * 1000;
const QUIT_TIMEOUT_MS = 60 * 1000;
const POLL_MS = 500;

export const readToolConfig = () => createToolConfig(fs, path.join(homeDir(), "config.json")).read();

// T3 Code's server keeps its state, agent runs included, in this SQLite database (T3CODE_HOME, or ~/.t3).
export const t3StateDatabase = (env = process.env) =>
  path.join(env.T3CODE_HOME || path.join(os.homedir(), ".t3"), "userdata", "statev2.sqlite");

// "idle", "busy" or "unknown": are any agent runs live? Read only; "unknown" when the database, its
// runs table or Node's SQLite module is missing, or the database is busy right now.
export async function threadActivity(dbPath, { loadSqlite = () => import("node:sqlite") } = {}) {
  let db = null;
  try {
    if (!fs.existsSync(dbPath)) return "unknown";
    const { DatabaseSync } = await loadSqlite();
    db = new DatabaseSync(dbPath, { readOnly: true });
    const columns = db
      .prepare("SELECT name FROM pragma_table_info('orchestration_v2_projection_runs')")
      .all()
      .map((row) => row.name);
    if (!columns.includes("status")) return "unknown";
    const marks = LIVE_RUN_STATUSES.map(() => "?").join(",");
    const { live } = db
      .prepare(`SELECT count(*) AS live FROM orchestration_v2_projection_runs WHERE status IN (${marks})`)
      .get(...LIVE_RUN_STATUSES);
    return live > 0 ? "busy" : "idle";
  } catch {
    return "unknown";
  } finally {
    db?.close();
  }
}

// ps reports start times to the second; a process counts as older only when it surely is.
export const runsOldCode = (processes, archiveChangedAt) =>
  processes.some((p) => p.startedAt + 1000 <= archiveChangedAt);

// What to do for one app after `apply --auto`:
//   { action: "none" | "wait" | "restart" | "give-up", pendingSince }
// `activity()` (-> "idle" | "busy" | "unknown") is only asked when a restart is due.
export async function restartDecision({
  enabled,
  applyStatus,
  paused,
  processes,
  archiveChangedAt,
  pendingSince = null,
  gaveUpFor = null,
  now,
  activity,
}) {
  const none = { action: "none", pendingSince: null };
  if (!enabled || paused || (applyStatus !== "applied" && applyStatus !== "current")) return none;
  if (!runsOldCode(processes, archiveChangedAt)) return none;
  if (gaveUpFor === archiveChangedAt) return none; // the user was already asked for this archive
  const since = pendingSince ?? now;
  if ((await activity()) === "idle") return { action: "restart", pendingSince: since };
  if (now - since >= WAIT_FOR_IDLE_MS) return { action: "give-up", pendingSince: null };
  return { action: "wait", pendingSince: since };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Quits T3 Code cleanly and opens it again. Returns null, or why it didn't restart.
export async function restartApp(
  app,
  {
    processes = () => macos.runningProcesses(app),
    terminate = (pid) => process.kill(pid, "SIGTERM"),
    open = (appPath) => spawnSync("/usr/bin/open", [appPath], { stdio: "ignore" }).status === 0,
    wait = sleep,
    timeoutMs = QUIT_TIMEOUT_MS,
  } = {},
) {
  // The main process is the app's own executable; its helpers live in Contents/Frameworks.
  const main = processes().filter((p) => p.command?.startsWith(`${app.path}/Contents/MacOS/`));
  if (main.length === 0) return "T3 Code's main process was not found";
  for (const p of main) {
    try {
      terminate(p.pid);
    } catch {
      // already gone
    }
  }
  for (let waited = 0; processes().length > 0; waited += POLL_MS) {
    if (waited >= timeoutMs) return "T3 Code did not quit in time";
    await wait(POLL_MS);
  }
  return open(app.path) ? null : "T3 Code quit but could not be opened again";
}

// Called by `apply --auto` for each app with apply's result. `deps` replace the real world in tests.
export async function afterApply(app, result, deps = {}) {
  const {
    config = readToolConfig(),
    store = appStore(app.path),
    processes = () => macos.runningProcesses(app),
    archiveChangedAt = () => fs.statSync(app.asar).mtimeMs,
    activity = () => threadActivity(t3StateDatabase()),
    restart = () => restartApp(app),
    notify = (text) => macos.notify("T3 Code Extras", text),
    log = () => {},
    now = Date.now(),
  } = deps;
  const state = store.load();
  const changedAt = config.autoRestart ? archiveChangedAt() : null;
  const decision = await restartDecision({
    enabled: config.autoRestart,
    applyStatus: result.status,
    paused: state.disabled === true,
    processes: config.autoRestart ? processes() : [],
    archiveChangedAt: changedAt,
    pendingSince: state.restartPendingSince ?? null,
    gaveUpFor: state.restartGaveUpFor ?? null,
    now,
    activity,
  });
  if ((state.restartPendingSince ?? null) !== decision.pendingSince)
    store.save({ restartPendingSince: decision.pendingSince });
  if (decision.action === "wait") log(`${app.name}: waiting for running threads to finish before restarting it`);
  if (decision.action === "give-up") {
    store.save({ restartGaveUpFor: changedAt });
    log(`${app.name}: threads kept running for an hour; not restarted`);
    notify(`${app.name}: threads kept running, so it was not restarted. Restart T3 Code to load the extras.`);
  }
  if (decision.action === "restart") {
    store.save({ restartPendingSince: null });
    log(`${app.name}: no thread is running; restarting it to load the extras`);
    const problem = await restart();
    if (problem) {
      store.save({ restartGaveUpFor: changedAt });
      log(`${app.name}: not restarted: ${problem}`);
      notify(`${app.name}: ${problem}. Restart T3 Code to load the extras.`);
    } else notify(`${app.name} was restarted to load T3 Code Extras.`);
  }
  return decision.action;
}
