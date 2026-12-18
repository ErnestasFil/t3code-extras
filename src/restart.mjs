// Restarts T3 Code once the extras were applied, as chosen under "Restart T3 Code" in Settings > T3 Code
// Extras > Updates (config.json `restartMode`, see src/tool-config.js; "never" by default):
//   auto   by itself, once idle, optionally only within a time window, giving up after a while
//   ask    a macOS dialog asks first: Restart now / Later (asked again in an hour) / Don't ask again
//   never  nothing here; the user is told a restart is needed (src/cli.mjs)
// The launch agent calls `afterApply` after every `apply --auto`, and runs every two minutes, so a
// restart that has to wait is simply looked at again on the next run; nothing stays running in
// between. (The page in T3 Code can't ask: after a T3 Code update, the running T3 Code is the new,
// not yet patched one.)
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
// a restart is never guessed. "Away" is the idle time chosen (3 minutes by default). Outside its time
// window (if one is chosen) it doesn't even look; after the time chosen (an hour by default) of
// waiting inside the window it gives up and tells the user instead. "Ask" asks only while no thread
// or terminal command runs and the user is at the Mac, and checks again after "Restart now".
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
import { createReviewRules } from "./features/review-reminders/rules.js";

// Agent runs in these states are live (T3 Code's server uses the same list to find unfinished runs).
export const LIVE_RUN_STATUSES = ["queued", "preparing", "starting", "running", "waiting"];
export const WAIT_FOR_IDLE_MS = 60 * 60 * 1000;
export const USER_IDLE_MS = 3 * 60 * 1000;
// "Ask": how long the dialog waits for an answer, and when it asks again after Later (or none).
export const ASK_TIMEOUT_S = 10 * 60;
export const ASK_AGAIN_MS = 60 * 60 * 1000;
// Saving the answer: how often the app's lock is tried, and the pause in between.
const REMEMBER_ATTEMPTS = 10;
const REMEMBER_PAUSE_MS = 1000;
export const ASK_BUTTONS = { never: "Don't ask again", later: "Later", now: "Restart now" };
// Left to right. Later is the default button (Return): restarting takes a click.
export const ASK_ORDER = [ASK_BUTTONS.never, ASK_BUTTONS.now, ASK_BUTTONS.later];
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

// The restart options from a config (a cleaned one, or an older shape with only `autoRestart`).
export function restartOptions(config = {}) {
  const mode = ["auto", "ask", "never"].includes(config.restartMode)
    ? config.restartMode
    : config.autoRestart === true
      ? "auto"
      : "never";
  return {
    mode,
    idleMs: (config.restartIdleMinutes ?? 3) * 60 * 1000,
    giveUpMs: (config.restartGiveUpHours ?? 1) * 60 * 60 * 1000,
    window: config.restartWindow ?? "any",
    from: config.restartWindowFrom ?? "18:00",
    to: config.restartWindowTo ?? "08:00",
    workingHours: config.restartWorkingHours ?? null,
  };
}

// ---- the time window
const minutesOf = (clock) => {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
};
const rules = createReviewRules();

// Why it can't restart at `now` because of the time window, or null when it may.
//   any                     always
//   outside-working-hours   Review reminders' working hours as copied by the extras settings page (or the
//                           default, Mon–Fri 09:00–17:00 on this Mac's clock)
//   custom                  from–to on this Mac's clock; may cross midnight; from === to: always
export function windowReason(
  options,
  now,
  { localMinutes = (t) => new Date(t).getHours() * 60 + new Date(t).getMinutes() } = {},
) {
  if (options.window === "outside-working-hours") {
    const s = rules.schedule(options.workingHours ?? {}, "labs");
    return rules.workingMinutes(s, now, now + 60 * 1000) > 0 ? "it waits until your working hours are over" : null;
  }
  if (options.window === "custom") {
    const from = minutesOf(options.from);
    const to = minutesOf(options.to);
    if (from === to) return null;
    const t = localMinutes(now);
    const inside = from < to ? t >= from && t < to : t >= from || t < to;
    return inside ? null : `it waits for ${options.from}–${options.to}`;
  }
  return null;
}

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

// Why T3 Code can't be restarted now, or null when it can. `awayMs`: how long without input counts
// as away. `ask`: the user is asked first, so they must be at the Mac (not away) instead.
export async function busyReason(
  main,
  table,
  { threads = () => threadActivity(t3StateDatabase()), idleMs = userIdleMs, front = frontmostPid } = {},
  { awayMs = USER_IDLE_MS, ask = false } = {},
) {
  // The user: away for a while, or working in another app. Unknown counts as present.
  const away = (idleMs() ?? 0) >= awayMs;
  if (ask) {
    if (away) return "you are away";
  } else {
    const frontPid = front();
    if (!away && (frontPid === null || frontPid === main.pid)) return "you are using T3 Code";
  }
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
//   { action: "none" | "wait" | "restart" | "give-up" | "ask", pendingSince, windowSince, triedMs, reason }
// pendingSince: since when a restart is due (shown in Settings). The give-up clock counts only time
// inside the time window: triedMs is the time tried in earlier openings of the window, windowSince
// when the current opening started (null while the window is closed). So "Keep trying for a day"
// with 18:00–08:00 gives up after about a day and a half, not never. `mode`: auto | ask | never.
// `outside()` (-> a reason, or null) and `busy()` (-> a reason, or null when idle) are only asked
// when a restart is due.
export async function restartDecision({
  mode,
  applyStatus,
  paused,
  main,
  archiveChangedAt,
  pendingSince = null,
  windowSince = null,
  triedMs = 0,
  gaveUpFor = null,
  askAgainAt = null,
  giveUpMs = WAIT_FOR_IDLE_MS,
  now,
  outside = () => null,
  busy,
}) {
  const none = { action: "none", pendingSince: null, windowSince: null, triedMs: 0, reason: null };
  if (mode !== "auto" && mode !== "ask") return none;
  if (paused || (applyStatus !== "applied" && applyStatus !== "current")) return none;
  if (!runsOldCode(main, archiveChangedAt)) return none;
  if (gaveUpFor === archiveChangedAt) return none; // the user was already told for this archive
  const since = pendingSince ?? now;
  const result = (action, reason, opened = null, tried = triedMs) => ({
    action,
    pendingSince: since,
    windowSince: opened,
    triedMs: tried,
    reason,
  });
  if (mode === "ask") {
    if (askAgainAt !== null && askAgainAt > now) return result("wait", "you chose Later");
    const reason = await busy();
    return reason === null ? result("ask", null) : result("wait", reason);
  }
  const closed = outside();
  // The window just closed: the time of this opening is kept for the next one.
  if (closed !== null)
    return result("wait", closed, null, triedMs + (windowSince === null ? 0 : Math.max(0, now - windowSince)));
  const opened = windowSince ?? now;
  const reason = await busy();
  if (reason === null) return result("restart", null, opened);
  if (triedMs + (now - opened) >= giveUpMs)
    return { action: "give-up", pendingSince: null, windowSince: null, triedMs: 0, reason };
  return result("wait", reason, opened);
}

// "an hour", "4 hours", "a day": for the give-up messages.
export const hoursText = (ms) => {
  const hours = Math.round(ms / 3_600_000);
  return hours === 1 ? "an hour" : hours === 24 ? "a day" : `${hours} hours`;
};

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
    busy = (main, processes, rules) => busyReason(main, processes, undefined, rules),
    outside = (options, at) => windowReason(options, at),
    dialog = macos.askDialog,
    ask = (text) =>
      dialog("T3 Code Extras", text, ASK_ORDER, { safe: ASK_BUTTONS.later, timeoutSeconds: ASK_TIMEOUT_S }),
    restart = (main) => restartApp(app, main, { log: (line) => log(`${app.name}: ${line}`) }),
    notify = (text) => macos.notify("T3 Code Extras", text),
    log = () => {},
    now = () => Date.now(),
    wait = sleep,
  } = deps;
  const options = restartOptions(config);
  const CLEARED = {
    restartTriedMs: 0,
    restartPendingSince: null,
    restartWindowSince: null,
    restartWaiting: null,
    restartAskAgainAt: null,
  };
  if (options.mode === "never") {
    const state = store.load();
    if (state.restartPendingSince || state.restartWaiting) store.save(CLEARED);
    return "none";
  }
  const rules = { awayMs: options.idleMs, ask: options.mode === "ask" };

  // Quits and reopens T3 Code (under the lock); logs and notifies every outcome.
  async function restartNow(main, changedAt, why) {
    store.save(CLEARED);
    log(`${app.name}: ${why}; restarting it to load the extras`);
    const { problem, leftovers, pid } = await restart(main);
    if (leftovers.length) log(`${app.name}: still winding down after quitting: pids ${leftovers.map((p) => p.pid)}`);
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

  let asking = null;
  try {
    // Under the app's lock: nothing writes the app between the decision and the reopened app.
    const action = await store.withLock(async () => {
      const state = store.load();
      const processes = table();
      const main = mainProcess(app, processes);
      const changedAt = archiveChangedAt();
      const at = now();
      const decision = await restartDecision({
        mode: options.mode,
        applyStatus: result.status,
        paused: state.disabled === true,
        main,
        archiveChangedAt: changedAt,
        pendingSince: state.restartPendingSince ?? null,
        windowSince: state.restartWindowSince ?? null,
        triedMs: Number.isFinite(state.restartTriedMs) ? state.restartTriedMs : 0,
        gaveUpFor: state.restartGaveUpFor ?? null,
        askAgainAt: state.restartAskAgainAt ?? null,
        giveUpMs: options.giveUpMs,
        now: at,
        outside: () => outside(options, at),
        busy: () => busy(main, processes, rules),
      });
      const next = {
        restartPendingSince: decision.pendingSince,
        restartWindowSince: decision.windowSince,
        restartTriedMs: decision.triedMs,
        restartWaiting: decision.action === "wait" ? decision.reason : null,
        // T3 Code restarted (or the setting changed): a Later no longer applies.
        ...(decision.action === "none" ? { restartAskAgainAt: null } : {}),
      };
      if (Object.entries(next).some(([key, value]) => (state[key] ?? null) !== value)) store.save(next);
      if (decision.action === "wait") log(`${app.name}: not restarted yet: ${decision.reason}`);
      if (decision.action === "give-up") {
        store.save({ restartGaveUpFor: changedAt });
        const waited = hoursText(options.giveUpMs);
        log(`${app.name}: not restarted: gave up after trying for ${waited}: ${decision.reason}`);
        notify(
          `${app.name} was not restarted: gave up after trying for ${waited} (${decision.reason}). Restart T3 Code to load the extras.`,
        );
      }
      if (decision.action === "restart") await restartNow(main, changedAt, "idle");
      if (decision.action === "ask") asking = { pid: main.pid, changedAt };
      return decision.action;
    });
    if (action !== "ask") return action;
  } catch (error) {
    if (error.code !== "LOCKED") throw error;
    log(`${app.name}: not restarted yet: another run is working on it`);
    return "wait";
  }

  // "Ask": the dialog waits for the user outside the lock (an install or revert may run meanwhile),
  // so everything is checked again after "Restart now".
  log(`${app.name}: asking whether to restart it`);
  const answer = ask(
    `${app.name} needs a restart to load T3 Code Extras. Restarting quits and reopens it; no thread or terminal command is running right now.`,
  );
  // The answer must not be lost: the lock is tried a few times (another run holds it for seconds to
  // minutes), and then the answer is saved anyway (the state file is written atomically).
  async function remember(changes) {
    for (let attempt = 0; attempt < REMEMBER_ATTEMPTS; attempt++) {
      try {
        return await store.withLock(async () => store.save(changes));
      } catch (error) {
        if (error.code !== "LOCKED") throw error;
        await wait(REMEMBER_PAUSE_MS);
      }
    }
    store.save(changes);
  }
  if (answer === ASK_BUTTONS.never) {
    log(`${app.name}: not restarted: you chose not to be asked again for this update`);
    await remember({ ...CLEARED, restartGaveUpFor: asking.changedAt });
    return "declined";
  }
  if (answer !== ASK_BUTTONS.now) {
    log(
      `${app.name}: not restarted: ${answer === ASK_BUTTONS.later ? "you chose Later" : "no answer"}; asking again in an hour`,
    );
    await remember({ restartAskAgainAt: now() + ASK_AGAIN_MS, restartWaiting: "you chose Later" });
    return "later";
  }
  try {
    return await store.withLock(async () => {
      const processes = table();
      const main = mainProcess(app, processes);
      const state = store.load();
      if (!main || main.pid !== asking.pid || archiveChangedAt() !== asking.changedAt || state.disabled === true) {
        log(`${app.name}: not restarted: it changed while you were asked`);
        return "none";
      }
      const reason = await busy(main, processes, { ...rules, ask: true, awayMs: Infinity });
      if (reason !== null) {
        // Something started while the dialog was open: like Later, asked again in an hour.
        store.save({ restartAskAgainAt: now() + ASK_AGAIN_MS, restartWaiting: "you chose Later" });
        log(`${app.name}: not restarted: ${reason}; asking again in an hour`);
        notify(`${app.name} was not restarted: ${reason}. You'll be asked again in an hour.`);
        return "later";
      }
      await restartNow(main, asking.changedAt, "you chose Restart now");
      return "restart";
    });
  } catch (error) {
    if (error.code !== "LOCKED") throw error;
    log(`${app.name}: not restarted: another run is working on it; asking again in an hour`);
    await remember({ restartAskAgainAt: now() + ASK_AGAIN_MS });
    return "later";
  }
}
