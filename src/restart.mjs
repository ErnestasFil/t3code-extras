// Restarts T3 Code by itself once the extras were applied, when "Restart T3 Code automatically" is
// on in Settings > Labs (config.json `autoRestart`, off by default). The launch agent calls
// `afterApply` after every `apply --auto`, and runs every two minutes, so a restart that has to wait
// is simply looked at again on the next run; nothing stays running in between.
//
// When T3 Code needs a restart: its main process started before app.asar last changed, so it still
// runs the old code. That covers a re-apply after a T3 Code update and an install from the update
// notice alike. Only after a successful apply (status applied or current), never while auto-apply is
// paused (after `revert`), and only while holding the app's lock, so no apply, install or revert can
// write the app while it restarts (a held lock means: try again on the next run).
//
// When it restarts: only when T3 Code is idle (see `busyReason`): no agent run is live in T3's own
// records, no command runs in one of its terminals, and the user isn't using it (away from the
// keyboard for 3 minutes, or another app in front). Anything that can't be checked counts as busy:
// a restart is never guessed. After an hour of waiting it gives up and asks the user instead.
//
// How: SIGTERM to T3 Code's main process only (the app's executable, started by launchd), which T3
// handles like Quit: it shuts its server, terminals and windows down itself. Once that process is
// gone, the same app bundle is opened again. Nothing is ever killed: a T3 Code that doesn't quit in
// time is left alone and the user is told.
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
export const USER_IDLE_MS = 3 * 60 * 1000;
const QUIT_TIMEOUT_MS = 60 * 1000;
const POLL_MS = 500;
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "pwsh"]);

export const readToolConfig = () => createToolConfig(fs, path.join(homeDir(), "config.json")).read();

// ---- is T3 Code busy?
// T3 Code's server keeps its state, agent runs included, in this SQLite database (T3CODE_HOME, or ~/.t3).
export const t3StateDatabase = (env = process.env) =>
  path.join(env.T3CODE_HOME || path.join(os.homedir(), ".t3"), "userdata", "statev2.sqlite");

// Node prints "SQLite is an experimental feature" when node:sqlite loads; the launch agent runs
// every two minutes, so that warning alone would fill its log. Only that warning is dropped.
async function quietly(load) {
  const emit = process.emitWarning;
  process.emitWarning = (warning, ...rest) =>
    /SQLite is an experimental feature/.test(String(warning?.message ?? warning))
      ? undefined
      : emit.call(process, warning, ...rest);
  try {
    return await load();
  } finally {
    process.emitWarning = emit;
  }
}

// "idle", "busy" or "unknown": are any agent runs live? Read only; "unknown" when the database, its
// runs table or Node's SQLite module is missing, or the database is busy right now.
export async function threadActivity(dbPath, { loadSqlite = () => import("node:sqlite") } = {}) {
  let db = null;
  try {
    if (!fs.existsSync(dbPath)) return "unknown";
    const { DatabaseSync } = await quietly(loadSqlite);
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

// T3 Code's main process: the app's own executable, started by launchd (parent 1). Its backend
// server and helpers run the same or similar binaries, but as its children.
export const mainProcess = (app, table) =>
  table.find((p) => app.executable && p.command === app.executable && p.ppid === 1) ?? null;

// How many of T3 Code's terminals are running a command: T3's server (a child of the main process
// running apps/server/dist/bin.mjs) starts a shell per terminal. A shell at its prompt owns its
// terminal's foreground (tpgid === its pgid); a command it runs takes the foreground. Counting
// children instead would call a prompt with a background helper (e.g. a prompt theme's git
// daemon) busy forever. Agent CLIs (claude, codex) and other helpers the server starts are not
// shells and are covered by the runs in the database.
export function busyTerminals(table, main) {
  const server = table.find((p) => p.ppid === main.pid && p.command.includes("apps/server/dist/bin.mjs"));
  if (!server) return 0;
  const isShell = (p) => SHELLS.has(path.basename(p.command.split(" ")[0]).replace(/^-/, ""));
  const shells = table.filter((p) => p.ppid === server.pid && isShell(p));
  return shells.filter((shell) => shell.tpgid > 0 && shell.tpgid !== shell.pgid).length;
}

// Milliseconds since the last keyboard or mouse input (`ioreg`, no permission needed), or null.
export function parseHidIdleMs(ioregOutput) {
  const ns = ioregOutput.match(/"HIDIdleTime"\s*=\s*(\d+)/)?.[1];
  return ns === undefined ? null : Number(BigInt(ns) / 1_000_000n);
}

export function userIdleMs() {
  const result = spawnSync("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"], {
    encoding: "utf8",
  });
  return result.status === 0 ? parseHidIdleMs(result.stdout) : null;
}

// `lsappinfo info -only pid <ASN>` output -> the pid, or null. macOS prints `pid = 770`; older
// versions quoted the key.
export const parseFrontPid = (output) => {
  const pid = String(output ?? "").match(/"?\bpid"?\s*=\s*(\d+)/)?.[1];
  return pid ? Number(pid) : null;
};

// The pid of the app in front (`lsappinfo`, no permission needed), or null.
export function frontmostPid() {
  const front = spawnSync("/usr/bin/lsappinfo", ["front"], { encoding: "utf8" });
  const asn = front.status === 0 ? front.stdout.trim() : "";
  if (!asn) return null;
  const info = spawnSync("/usr/bin/lsappinfo", ["info", "-only", "pid", asn], { encoding: "utf8" });
  return info.status === 0 ? parseFrontPid(info.stdout) : null;
}

// Why T3 Code can't be restarted now, or null when it can.
export async function busyReason(
  main,
  table,
  { threads = () => threadActivity(t3StateDatabase()), idleMs = userIdleMs, front = frontmostPid } = {},
) {
  // The user: away for a while, or working in another app. Unknown counts as present.
  const away = (idleMs() ?? 0) >= USER_IDLE_MS;
  const frontPid = front();
  if (!away && (frontPid === null || frontPid === main.pid)) return "you are using T3 Code";
  if (busyTerminals(table, main) > 0) return "a command is running in one of its terminals";
  const runs = await threads();
  if (runs === "busy") return "threads are running";
  if (runs !== "idle") return "it can't tell whether threads are running";
  return null;
}

// ---- the decision
// ps reports start times to the second; a process counts as older only when it surely is.
export const runsOldCode = (main, archiveChangedAt) => Boolean(main) && main.startedAt + 1000 <= archiveChangedAt;

// What to do for one app after `apply --auto`:
//   { action: "none" | "wait" | "restart" | "give-up", pendingSince, reason }
// `busy()` (-> a reason, or null when idle) is only asked when a restart is due.
export async function restartDecision({
  enabled,
  applyStatus,
  paused,
  main,
  archiveChangedAt,
  pendingSince = null,
  gaveUpFor = null,
  now,
  busy,
}) {
  const none = { action: "none", pendingSince: null, reason: null };
  if (!enabled || paused || (applyStatus !== "applied" && applyStatus !== "current")) return none;
  if (!runsOldCode(main, archiveChangedAt)) return none;
  if (gaveUpFor === archiveChangedAt) return none; // the user was already asked for this archive
  const since = pendingSince ?? now;
  const reason = await busy();
  if (reason === null) return { action: "restart", pendingSince: since, reason: null };
  if (now - since >= WAIT_FOR_IDLE_MS) return { action: "give-up", pendingSince: null, reason };
  return { action: "wait", pendingSince: since, reason };
}

// ---- the restart
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Quits T3 Code's main process cleanly and, once it is gone, opens the app again.
// Returns { problem: null or why it didn't restart, leftovers: app processes still there after it quit }.
export async function restartApp(
  app,
  main,
  {
    alive = isAlive,
    processes = () => macos.runningProcesses(app),
    terminate = (pid) => process.kill(pid, "SIGTERM"),
    open = (appPath) => spawnSync("/usr/bin/open", [appPath], { stdio: "ignore" }).status === 0,
    wait = sleep,
    timeoutMs = QUIT_TIMEOUT_MS,
  } = {},
) {
  try {
    terminate(main.pid);
  } catch {
    // already gone
  }
  for (let waited = 0; alive(main.pid); waited += POLL_MS) {
    if (waited >= timeoutMs) return { problem: "T3 Code did not quit in time", leftovers: [] };
    await wait(POLL_MS);
  }
  // T3 has quit: from here on it is always opened again, even if a helper is still winding down.
  const leftovers = processes();
  return { problem: open(app.path) ? null : "T3 Code quit but could not be opened again", leftovers };
}

// ---- after apply --auto
// Called for each app with apply's result; returns the action taken. `deps` replace the real world
// in tests.
export async function afterApply(app, result, deps = {}) {
  const {
    config = readToolConfig(),
    store = appStore(app.path),
    table = () => macos.processTable(),
    archiveChangedAt = () => fs.statSync(app.asar).mtimeMs,
    busy = (main, processes) => busyReason(main, processes),
    restart = (main) => restartApp(app, main),
    notify = (text) => macos.notify("T3 Code Extras", text),
    log = () => {},
    now = () => Date.now(),
  } = deps;
  if (!config.autoRestart) {
    if (store.load().restartPendingSince) store.save({ restartPendingSince: null });
    return "none";
  }
  try {
    // Under the app's lock: nothing writes the app between the decision and the reopened app.
    return await store.withLock(async () => {
      const state = store.load();
      const processes = table();
      const main = mainProcess(app, processes);
      const changedAt = archiveChangedAt();
      const decision = await restartDecision({
        enabled: true,
        applyStatus: result.status,
        paused: state.disabled === true,
        main,
        archiveChangedAt: changedAt,
        pendingSince: state.restartPendingSince ?? null,
        gaveUpFor: state.restartGaveUpFor ?? null,
        now: now(),
        busy: () => busy(main, processes),
      });
      if ((state.restartPendingSince ?? null) !== decision.pendingSince)
        store.save({ restartPendingSince: decision.pendingSince });
      if (decision.action === "wait") log(`${app.name}: not restarted yet: ${decision.reason}`);
      if (decision.action === "give-up") {
        store.save({ restartGaveUpFor: changedAt });
        log(`${app.name}: not restarted: ${decision.reason} for an hour`);
        notify(`${app.name} was not restarted: ${decision.reason}. Restart T3 Code to load the extras.`);
      }
      if (decision.action === "restart") {
        store.save({ restartPendingSince: null });
        log(`${app.name}: idle; restarting it to load the extras`);
        const { problem, leftovers } = await restart(main);
        if (leftovers.length)
          log(`${app.name}: still winding down after quitting: pids ${leftovers.map((p) => p.pid)}`);
        if (problem) {
          store.save({ restartGaveUpFor: changedAt });
          log(`${app.name}: not restarted: ${problem}`);
          notify(`${app.name}: ${problem}. Restart T3 Code to load the extras.`);
        } else notify(`${app.name} was restarted to load T3 Code Extras.`);
      }
      return decision.action;
    });
  } catch (error) {
    if (error.code !== "LOCKED") throw error;
    log(`${app.name}: not restarted yet: another run is working on it`);
    return "wait";
  }
}
