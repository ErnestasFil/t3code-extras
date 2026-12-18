// Restarts T3 Code by itself once the extras were applied, when "Restart T3 Code automatically" is
// on in Settings > T3 Code Extras (config.json `autoRestart`, off by default). The launch agent calls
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
// gone, and LaunchServices has let it go too, the same app bundle is opened again, until a new main
// process shows up (a few tries; then the user is told to open it). Nothing is ever killed: a T3 Code
// that doesn't quit in time is left alone and the user is told. Every outcome is logged.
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
// After T3 quits: how long LaunchServices may take to forget it, how long a new main process may
// take to show up after `open`, and how often `open` is tried.
const UNREGISTER_TIMEOUT_MS = 10 * 1000;
const START_TIMEOUT_MS = 25 * 1000;
const RETRY_PAUSE_MS = 2 * 1000;
const OPEN_ATTEMPTS = 3;
export const NOT_REOPENED = "T3 Code quit but could not be opened again";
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

// Is this pid still registered as a running app with LaunchServices? `lsappinfo find pid=N` prints
// its ASN while it is, and nothing once LaunchServices has let it go. Unknown counts as gone: this
// only decides how long to wait before opening, never whether to.
export function isRegistered(pid) {
  const result = spawnSync("/usr/bin/lsappinfo", ["find", `pid=${pid}`], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() !== "";
}

// `open` without `-n`: one T3 Code only. true when `open` says it worked (which alone proves little,
// see restartApp).
const openApp = (appPath) => spawnSync("/usr/bin/open", [appPath], { stdio: "ignore" }).status === 0;

// Waits until `done()` is truthy or `timeoutMs` has passed; returns done()'s last value.
async function waitUntil(done, timeoutMs, wait) {
  for (let waited = 0; ; waited += POLL_MS) {
    const value = done();
    if (value || waited >= timeoutMs) return value;
    await wait(POLL_MS);
  }
}

// Quits T3 Code's main process cleanly and, once it is gone, opens the app again.
// Worst case about 2.5 minutes (quit 60 s + LaunchServices 10 s + 3 × 25 s, plus the checks
// themselves). launchd never starts the agent twice at once, so the next run just starts later.
// Returns { problem: null or why it didn't restart, leftovers: app processes still there after it
// quit, pid: the new main process's pid (null without one), attempts: how often `open` ran }.
export async function restartApp(
  app,
  main,
  {
    alive = isAlive,
    registered = isRegistered,
    processes = () => macos.runningProcesses(app),
    table = () => macos.processTable(),
    terminate = (pid) => process.kill(pid, "SIGTERM"),
    open = openApp,
    log = () => {},
    wait = sleep,
    timeoutMs = QUIT_TIMEOUT_MS,
  } = {},
) {
  try {
    terminate(main.pid);
  } catch {
    // already gone
  }
  if (!(await waitUntil(() => !alive(main.pid), timeoutMs, wait)))
    return { problem: "T3 Code did not quit in time", leftovers: [], pid: null, attempts: 0 };
  // T3 has quit: from here on it is always opened again, even if a helper is still winding down.
  const leftovers = processes();
  // LaunchServices can still list the old instance for a moment after its process exited. `open`
  // then "activates" that dying instance, exits 0, and nothing launches. So wait until it is
  // forgotten (bounded: if it never is, opening is still tried).
  await waitUntil(() => !registered(main.pid), UNREGISTER_TIMEOUT_MS, wait);
  // `open` succeeding is not proof: a new main process showing up is. Retried a few times.
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
    log(`opening it again (attempt ${attempt} of ${OPEN_ATTEMPTS})`);
    const opened = open(app.path);
    const started = () => {
      const next = mainProcess(app, table());
      return next && next.pid !== main.pid ? next : null;
    };
    // A failed `open` gets a short pause before the next try instead of the full wait.
    const next = await waitUntil(started, opened ? START_TIMEOUT_MS : RETRY_PAUSE_MS, wait);
    if (next) return { problem: null, leftovers, pid: next.pid, attempts: attempt };
    log(opened ? "`open` succeeded but T3 Code did not start" : "`open` failed");
  }
  return { problem: NOT_REOPENED, leftovers, pid: null, attempts: OPEN_ATTEMPTS };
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
    restart = (main) => restartApp(app, main, { log: (line) => log(`${app.name}: ${line}`) }),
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
        const { problem, leftovers, pid } = await restart(main);
        if (leftovers.length)
          log(`${app.name}: still winding down after quitting: pids ${leftovers.map((p) => p.pid)}`);
        // Every outcome is logged, success too: apply.log alone must tell what happened.
        if (problem) {
          store.save({ restartGaveUpFor: changedAt });
          log(`${app.name}: not restarted: ${problem}`);
          // T3 is closed now and the user has to open it; otherwise it still runs the old code.
          notify(
            problem === NOT_REOPENED
              ? `${app.name} quit but could not be opened again. Open it yourself.`
              : `${app.name}: ${problem}. Restart T3 Code to load the extras.`,
          );
        } else {
          log(`${app.name}: restarted (new pid ${pid})`);
          notify(`${app.name} was restarted to load T3 Code Extras.`);
        }
      }
      return decision.action;
    });
  } catch (error) {
    if (error.code !== "LOCKED") throw error;
    log(`${app.name}: not restarted yet: another run is working on it`);
    return "wait";
  }
}
