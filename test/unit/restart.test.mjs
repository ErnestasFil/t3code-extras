// Restarting T3 Code by itself after the extras were applied (src/restart.mjs) and its setting
// (src/tool-config.js). Processes, signals, `open` and notifications are fakes: nothing real is quit.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  LIVE_RUN_STATUSES,
  USER_IDLE_MS,
  WAIT_FOR_IDLE_MS,
  afterApply,
  busyReason,
  busyTerminals,
  mainProcess,
  parseFrontPid,
  parseHidIdleMs,
  NOT_REOPENED,
  OPEN_ATTEMPTS,
  RECENT_START_MS,
  RETRY_PAUSE_MS,
  STAYS_UP_MS,
  STAYS_UP_WITHOUT_SERVER_MS,
  launchEnv,
  openApp,
  restartApp,
  restartDecision,
  restartOptions,
  threadActivity,
  windowReason,
  ASK_AGAIN_MS,
  ASK_BUTTONS,
  ASK_ORDER,
} from "../../src/restart.mjs";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";

const rulesDefaultHours = createReviewRules().DEFAULT_HOURS;
import { nextLook } from "../../src/look-again.mjs";
import { appStore } from "../../src/state.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { createToolConfig } from "../../src/tool-config.js";
import { tempDir } from "../helpers/fake-app.mjs";

let dir;
beforeEach(() => {
  isolate();
  dir = tempDir();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// ---- the setting
const DEFAULT_CONFIG = {
  autoInstall: false,
  autoRestart: false,
  restartMode: "never",
  restartIdleMinutes: 3,
  restartWindow: "any",
  restartWindowFrom: "18:00",
  restartWindowTo: "08:00",
  restartWorkingHours: null,
  restartGiveUpHours: 1,
};

test("the setting is off by default; a damaged or edited file never turns it on", () => {
  const file = path.join(dir, "config.json");
  const config = createToolConfig(fs, file);
  assert.deepEqual(config.read(), DEFAULT_CONFIG, "no file");
  for (const content of [
    "not json",
    "[true]",
    "null",
    '{"autoRestart":"yes"}',
    '{"autoRestart":1}',
    '{"restartMode":"always"}',
    '{"restartMode":1}',
  ]) {
    fs.writeFileSync(file, content);
    assert.deepEqual(config.read(), DEFAULT_CONFIG, content);
  }
  fs.writeFileSync(file, '{"__proto__":{"autoRestart":true,"restartMode":"auto"}}');
  assert.deepEqual(config.read(), DEFAULT_CONFIG, "not through the prototype");
  fs.writeFileSync(file, '{"restartIdleMinutes":7,"restartWindowFrom":"25:00","restartGiveUpHours":"1"}');
  assert.deepEqual(config.read(), DEFAULT_CONFIG, "only the offered choices");
});

test("an existing switch keeps its behaviour: on is Automatically with today's timing, off is Never", () => {
  const file = path.join(dir, "config.json");
  const config = createToolConfig(fs, file);
  fs.writeFileSync(file, '{"autoRestart":true,"unknown":1}');
  assert.deepEqual(config.read(), { ...DEFAULT_CONFIG, autoRestart: true, restartMode: "auto" });
  fs.writeFileSync(file, '{"autoRestart":false}');
  assert.deepEqual(config.read(), DEFAULT_CONFIG);
  // A mode, once chosen, wins; the switch follows it for older versions.
  fs.writeFileSync(file, '{"autoRestart":true,"restartMode":"ask"}');
  assert.deepEqual(config.read(), { ...DEFAULT_CONFIG, restartMode: "ask" });
  // An older extras settings page sends only the switch.
  assert.equal(config.write({ autoRestart: true }).restartMode, "auto");
  assert.equal(config.write({ autoRestart: false }).restartMode, "never");
});

test("writing keeps the other settings, refuses unknown keys and invalid values, and leaves no temp file", () => {
  const file = path.join(dir, "sub", "config.json");
  const config = createToolConfig(fs, file);
  const auto = { ...DEFAULT_CONFIG, autoRestart: true, restartMode: "auto" };
  assert.deepEqual(config.write({ restartMode: "auto" }), auto);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), auto);
  const hours = { timeZone: "Europe/Vilnius", workingHours: { ...rulesDefaultHours } };
  assert.deepEqual(config.write({ restartWindow: "custom", restartWindowFrom: "22:30", restartGiveUpHours: 24 }), {
    ...auto,
    restartWindow: "custom",
    restartWindowFrom: "22:30",
    restartGiveUpHours: 24,
  });
  assert.deepEqual(config.write({ restartWorkingHours: hours }).restartWorkingHours, hours);
  assert.equal(config.write({ restartWorkingHours: null }).restartWorkingHours, null);
  for (const bad of [
    { autoRestart: "true" },
    { restartMode: "sometimes" },
    { restartIdleMinutes: 4 },
    { restartWindowTo: "8:00" },
    { restartGiveUpHours: 2 },
    { restartWorkingHours: { timeZone: "UTC" } },
    { somethingElse: true },
  ])
    assert.throws(() => config.write(bad), /invalid setting/, JSON.stringify(bad));
  assert.throws(() => config.write(null), /must be an object/);
  assert.throws(() => config.write(JSON.parse('{"__proto__":true}')), /invalid setting: __proto__/);
  assert.throws(() => config.write({ toString: true }), /invalid setting: toString/);
  assert.equal(config.read().restartMode, "auto", "unchanged after a refused write");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["config.json"]);
});

test("writing keeps keys a newer version wrote, without reading them", () => {
  const file = path.join(dir, "newer", "config.json");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{"restartMode":"ask","restartSomethingNew":{"a":1},"__proto__":{"x":1}}');
  const config = createToolConfig(fs, file);
  assert.equal(Object.hasOwn(config.read(), "restartSomethingNew"), false, "not read");
  const written = config.write({ restartIdleMinutes: 10 });
  assert.equal(Object.hasOwn(written, "restartSomethingNew"), false);
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(onDisk.restartSomethingNew, { a: 1 }, "kept in the file");
  assert.equal(onDisk.restartMode, "ask");
  assert.equal(onDisk.restartIdleMinutes, 10);
  assert.equal(Object.hasOwn(onDisk, "__proto__"), false);
});

test("restart options from a config, also an older one with only the switch", () => {
  assert.equal(restartOptions({ autoRestart: true }).mode, "auto");
  assert.equal(restartOptions({}).mode, "never");
  assert.deepEqual(restartOptions({ autoRestart: true }), {
    mode: "auto",
    idleMs: USER_IDLE_MS,
    giveUpMs: WAIT_FOR_IDLE_MS,
    window: "any",
    from: "18:00",
    to: "08:00",
    workingHours: null,
  });
  const o = restartOptions({ restartMode: "auto", restartIdleMinutes: 10, restartGiveUpHours: 4 });
  assert.equal(o.idleMs, 10 * 60_000);
  assert.equal(o.giveUpMs, 4 * 3_600_000);
});

test("the time window: any time, a custom range (also across midnight), outside working hours", () => {
  const at = (h, m = 0) => ({ localMinutes: () => h * 60 + m });
  const custom = (from, to) => ({ window: "custom", from, to });
  assert.equal(windowReason({ window: "any" }, 0), null);
  assert.equal(windowReason(custom("18:00", "08:00"), 0, at(23)), null);
  assert.equal(windowReason(custom("18:00", "08:00"), 0, at(7, 59)), null);
  assert.equal(windowReason(custom("18:00", "08:00"), 0, at(8)), "it waits for 18:00–08:00");
  assert.equal(windowReason(custom("12:00", "13:00"), 0, at(12, 30)), null);
  assert.match(windowReason(custom("12:00", "13:00"), 0, at(13)), /12:00–13:00/);
  assert.equal(windowReason(custom("09:00", "09:00"), 0, at(3)), null, "the same time: always");
  const hours = {
    timeZone: "UTC",
    workingHours: { ...rulesDefaultHours },
  };
  const outside = { window: "outside-working-hours", workingHours: hours };
  const wednesday = (h) => Date.UTC(2026, 11, 16, h);
  assert.match(windowReason(outside, wednesday(10)), /working hours/);
  assert.equal(windowReason(outside, wednesday(18)), null);
  assert.equal(windowReason(outside, Date.UTC(2026, 11, 19, 10)), null, "a Saturday");
});

// ---- is anything running?
function stateDatabase(statuses, { table = true } = {}) {
  const file = path.join(dir, "statev2.sqlite");
  const db = new DatabaseSync(file);
  if (table) {
    db.exec("CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, status TEXT NOT NULL)");
    statuses.forEach((status, i) =>
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?)").run(`r${i}`, status),
    );
  }
  db.close();
  return file;
}

test("T3 Code is busy while any agent run is live, idle when every run has ended", async () => {
  assert.equal(await threadActivity(stateDatabase(["completed", "failed", "cancelled", "interrupted"])), "idle");
  for (const live of LIVE_RUN_STATUSES) {
    fs.rmSync(path.join(dir, "statev2.sqlite"));
    assert.equal(await threadActivity(stateDatabase(["completed", live])), "busy", live);
  }
});

test("unknown when the database, its runs table or SQLite is missing", async () => {
  assert.equal(await threadActivity(path.join(dir, "missing.sqlite")), "unknown");
  assert.equal(await threadActivity(stateDatabase([], { table: false })), "unknown");
  const noSqlite = () => Promise.reject(new Error("no node:sqlite"));
  assert.equal(await threadActivity(stateDatabase([]), { loadSqlite: noSqlite }), "unknown");
});

test("reading the database changes nothing in it", async () => {
  const file = stateDatabase(["running"]);
  const before = fs.readFileSync(file);
  await threadActivity(file);
  assert.ok(fs.readFileSync(file).equals(before));
});

// ---- the processes
const EXE = "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)";
const app = {
  path: "/Applications/T3 Code (Nightly).app",
  name: "T3 Code (Nightly)",
  asar: "/x/app.asar",
  executable: EXE,
};
const NOW = Date.parse("2026-12-17T12:00:00Z");
const CHANGED = NOW - 60_000; // the archive was written a minute ago
const OLD = CHANGED - 3600_000;
const MAIN = { pid: 10, ppid: 1, startedAt: OLD, command: EXE };
// T3's backend server: the same binary, a child of the main process.
const SERVER = {
  pid: 11,
  ppid: 10,
  startedAt: OLD,
  command: `${EXE} --require ${app.path}/Contents/Resources/app.asar/apps/desktop/dist-electron/compileCache.cjs ${app.path}/Contents/Resources/app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3`,
};
const HELPER = {
  pid: 12,
  ppid: 10,
  startedAt: OLD,
  command: `${app.path}/Contents/Frameworks/T3 Code (Nightly) Helper.app/Contents/MacOS/T3 Code (Nightly) Helper`,
};
// A script using T3's binary as Node, started by something else.
const SCRIPT = { pid: 13, ppid: 400, startedAt: OLD, command: `${EXE} /tmp/script.mjs` };
const TABLE = [MAIN, SERVER, HELPER, SCRIPT];

test("T3 Code's main process is its executable started by launchd, not its server or a script on its binary", () => {
  assert.equal(mainProcess(app, TABLE), MAIN);
  assert.equal(mainProcess(app, [SERVER, HELPER, SCRIPT]), null);
  assert.equal(mainProcess({ ...app, executable: null }, TABLE), null);
});

test("a terminal counts as busy only while its shell runs a command", () => {
  // A shell at its prompt owns its terminal's foreground group; a command it runs takes it.
  const shell = (pid, command = "/bin/zsh -l", tpgid = pid) => ({
    pid,
    ppid: SERVER.pid,
    pgid: pid,
    tpgid,
    startedAt: OLD,
    command,
  });
  const agent = { pid: 30, ppid: SERVER.pid, startedAt: OLD, command: "/usr/local/bin/claude --output-format json" };
  const idleShell = shell(20);
  const loginShell = shell(21, "-zsh");
  // A prompt theme's helper runs in the background for the shell's whole life.
  const daemon = { pid: 22, ppid: 20, pgid: 22, tpgid: 20, startedAt: OLD, command: "gitstatusd" };
  assert.equal(busyTerminals([...TABLE, idleShell, loginShell, agent, daemon], MAIN), 0, "shells at their prompt");
  const building = shell(21, "-zsh", 40);
  const build = { pid: 40, ppid: 21, pgid: 40, tpgid: 40, startedAt: OLD, command: "npm run build" };
  assert.equal(busyTerminals([...TABLE, idleShell, building, build], MAIN), 1);
  // An agent CLI's own children are not terminals (its runs are in the database).
  const tool = { pid: 41, ppid: 30, startedAt: OLD, command: "/bin/sh -c ls" };
  assert.equal(busyTerminals([...TABLE, agent, tool], MAIN), 0);
  assert.equal(busyTerminals([MAIN], MAIN), 0, "no server");
});

test("the app in front is read from lsappinfo, quoted or not", () => {
  const real = "[ NULL ]  [ NULL ]  \n    bundleID=[ NULL ] \n    pid = 770 !cgsConnection !signalled type=[ NULL ]\n";
  assert.equal(parseFrontPid(real), 770);
  assert.equal(parseFrontPid('"pid"=770'), 770);
  assert.equal(parseFrontPid("nothing"), null);
  assert.equal(parseFrontPid(undefined), null);
});

test("the user's idle time is read from ioreg", () => {
  assert.equal(parseHidIdleMs('    | |   "HIDIdleTime" = 181234567890\n'), 181234);
  assert.equal(parseHidIdleMs("nothing"), null);
});

test("busy while the user is at T3 Code, a terminal runs a command or threads run (or can't be read)", async () => {
  const at = (overrides) =>
    busyReason(MAIN, TABLE, { threads: async () => "idle", idleMs: () => 0, front: () => 999, ...overrides });
  assert.equal(await at({}), null, "working in another app");
  assert.equal(await at({ front: () => MAIN.pid }), "you are using T3 Code");
  assert.equal(await at({ front: () => null }), "you are using T3 Code", "unknown counts as present");
  assert.equal(await at({ front: () => MAIN.pid, idleMs: () => USER_IDLE_MS }), null, "away for 3 minutes");
  assert.equal(await at({ front: () => MAIN.pid, idleMs: () => null }), "you are using T3 Code");
  assert.equal(await at({ front: () => MAIN.pid, idleMs: () => USER_IDLE_MS }), null);
  const awayFor = (ms, overrides) =>
    busyReason(
      MAIN,
      TABLE,
      { threads: async () => "idle", idleMs: () => ms, front: () => MAIN.pid, ...overrides },
      {
        awayMs: 10 * 60_000,
      },
    );
  assert.equal(await awayFor(5 * 60_000), "you are using T3 Code", "the idle time chosen");
  assert.equal(await awayFor(10 * 60_000), null);
  const asking = (ms) =>
    busyReason(MAIN, TABLE, { threads: async () => "idle", idleMs: () => ms, front: () => MAIN.pid }, { ask: true });
  assert.equal(await asking(0), null, "asking: the user at T3 Code is fine");
  assert.equal(await asking(USER_IDLE_MS), "you are away", "asking: only while the user is there");
  assert.equal(await at({ threads: async () => "busy" }), "threads are running");
  assert.equal(await at({ threads: async () => "unknown" }), "it can't tell whether threads are running");
  const shell = { pid: 20, ppid: SERVER.pid, pgid: 20, tpgid: 21, startedAt: OLD, command: "/bin/bash" };
  const command = { pid: 21, ppid: 20, pgid: 21, tpgid: 21, startedAt: OLD, command: "sleep 100" };
  assert.match(
    await busyReason(MAIN, [...TABLE, shell, command], {
      threads: async () => "idle",
      idleMs: () => 0,
      front: () => 1,
    }),
    /terminals/,
  );
});

// ---- the decision
const decide = (overrides = {}) =>
  restartDecision({
    mode: "auto",
    applyStatus: "applied",
    paused: false,
    main: MAIN,
    archiveChangedAt: CHANGED,
    now: NOW,
    busy: async () => null,
    ...overrides,
  });

test("restarts when on, applied, running the old code and idle", async () => {
  assert.deepEqual(await decide(), {
    action: "restart",
    pendingSince: NOW,
    windowSince: NOW,
    triedMs: 0,
    reason: null,
  });
  assert.equal((await decide({ applyStatus: "current" })).action, "restart", "applied on an earlier run");
});

test("no restart when off, when the apply failed or was refused, or while auto-apply is paused", async () => {
  let asked = 0;
  const busy = async () => (asked++, null);
  assert.equal((await decide({ mode: "never", busy })).action, "none");
  assert.equal((await decide({ mode: undefined, busy })).action, "none");
  for (const applyStatus of ["failed", "disabled", "skipped", undefined])
    assert.equal((await decide({ applyStatus, busy })).action, "none", String(applyStatus));
  assert.equal((await decide({ paused: true, busy })).action, "none");
  assert.equal(asked, 0, "nothing is even checked");
});

test("no restart when T3 Code isn't running or already runs the new code", async () => {
  assert.equal((await decide({ main: null })).action, "none");
  assert.equal((await decide({ main: { ...MAIN, startedAt: CHANGED + 5000 } })).action, "none");
  // ps has whole seconds: a process started in the same second as the write is not "older".
  assert.equal((await decide({ main: { ...MAIN, startedAt: CHANGED - 500 } })).action, "none");
});

test("a T3 Code that started only minutes ago is not restarted yet (its updater just opened it)", async () => {
  let asked = 0;
  const busy = async () => (asked++, null);
  const fresh = { ...MAIN, startedAt: CHANGED - 30_000 }; // opened half a minute before the extras were written
  const waiting = await decide({ main: fresh, busy });
  assert.equal(waiting.action, "wait");
  assert.equal(waiting.reason, "it waits until T3 Code has run for 10 minutes");
  assert.equal(waiting.pendingSince, NOW, "shown as pending in Settings");
  assert.equal(asked, 0, "nothing else is checked");
  assert.equal((await decide({ mode: "ask", main: fresh, busy })).action, "wait", "not asked either");
  const later = fresh.startedAt + RECENT_START_MS;
  assert.equal(
    (await decide({ main: fresh, now: later, pendingSince: NOW })).action,
    "restart",
    "then the usual rules",
  );
  assert.equal((await decide({ main: fresh, now: later - 1000, pendingSince: NOW })).action, "wait");
});

test("busy: waits, then gives up after an hour; never asks twice for the same archive", async () => {
  const busy = async () => "threads are running";
  assert.deepEqual(await decide({ busy }), {
    action: "wait",
    pendingSince: NOW,
    windowSince: NOW,
    triedMs: 0,
    reason: "threads are running",
  });
  const later = { pendingSince: NOW, windowSince: NOW };
  assert.equal((await decide({ busy, now: NOW + WAIT_FOR_IDLE_MS - 1, ...later })).action, "wait");
  assert.deepEqual(await decide({ busy, now: NOW + WAIT_FOR_IDLE_MS, ...later }), {
    action: "give-up",
    pendingSince: null,
    windowSince: null,
    triedMs: 0,
    reason: "threads are running",
  });
  assert.equal(
    (await decide({ busy, now: NOW + WAIT_FOR_IDLE_MS, giveUpMs: 4 * WAIT_FOR_IDLE_MS, ...later })).action,
    "wait",
    "keeps trying as long as chosen",
  );
  assert.equal((await decide({ gaveUpFor: CHANGED })).action, "none");
  assert.equal((await decide({ gaveUpFor: CHANGED - 1 })).action, "restart", "a newer archive is a new case");
  assert.equal((await decide({ now: NOW + 10 * 60_000, pendingSince: NOW })).action, "restart", "idle later");
});

test("outside its time window it waits and never checks; the time of an opening is kept", async () => {
  let asked = 0;
  const busy = async () => (asked++, "threads are running");
  const outside = () => "it waits for 18:00–08:00";
  // The window closed: the 20 minutes of this opening are added to the 10 tried before.
  assert.deepEqual(
    await decide({
      busy,
      outside,
      pendingSince: NOW - 5 * WAIT_FOR_IDLE_MS,
      windowSince: NOW - 20 * 60_000,
      triedMs: 10 * 60_000,
    }),
    {
      action: "wait",
      pendingSince: NOW - 5 * WAIT_FOR_IDLE_MS,
      windowSince: null,
      triedMs: 30 * 60_000,
      reason: "it waits for 18:00–08:00",
    },
  );
  assert.equal(asked, 0);
  // Open again: it goes on from the time tried before, however long it has been pending.
  const inside = await decide({ busy, pendingSince: NOW - 5 * WAIT_FOR_IDLE_MS, triedMs: 30 * 60_000 });
  assert.deepEqual([inside.action, inside.windowSince, inside.triedMs], ["wait", NOW, 30 * 60_000]);
  const done = await decide({ busy, windowSince: NOW - 30 * 60_000, triedMs: 30 * 60_000 });
  assert.equal(done.action, "give-up", "an hour in the window altogether");
});

test("a time window with 'Keep trying for a day' gives up after a day of window time, every run counted", async () => {
  // 18:00–08:00 on the local clock, busy the whole time, a run every two minutes for a week.
  const options = { window: "custom", from: "18:00", to: "08:00" };
  const start = Date.UTC(2026, 11, 14, 9, 0); // a Monday morning, outside the window
  const localMinutes = (t) => Math.floor((t % 86_400_000) / 60_000); // UTC as the local clock
  let state = { pendingSince: null, windowSince: null, triedMs: 0 };
  let gaveUpAt = null;
  for (let t = start; t < start + 7 * 86_400_000; t += 2 * 60_000) {
    const d = await decide({
      ...state,
      now: t,
      giveUpMs: 24 * 3_600_000,
      outside: () => windowReason(options, t, { localMinutes }),
      busy: async () => "you are using T3 Code",
    });
    if (d.action === "give-up") {
      gaveUpAt = t;
      break;
    }
    state = { pendingSince: d.pendingSince, windowSince: d.windowSince, triedMs: d.triedMs };
  }
  assert.ok(gaveUpAt, "it gives up within the week");
  // 14 hours a night: the first night (Mon 18:00–Tue 08:00), then 10 more hours on Tuesday night.
  assert.equal(new Date(gaveUpAt).toISOString(), "2026-12-16T04:00:00.000Z");
});

test("ask first: asks once idle of threads and commands, waits after Later, never gives up", async () => {
  assert.deepEqual(await decide({ mode: "ask" }), {
    action: "ask",
    pendingSince: NOW,
    windowSince: null,
    triedMs: 0,
    reason: null,
  });
  assert.equal((await decide({ mode: "ask", busy: async () => "threads are running" })).action, "wait");
  assert.equal(
    (await decide({ mode: "ask", busy: async () => "x", pendingSince: NOW - 100 * WAIT_FOR_IDLE_MS })).action,
    "wait",
  );
  const later = await decide({ mode: "ask", askAgainAt: NOW + 1 });
  assert.deepEqual([later.action, later.reason], ["wait", "you chose Later"]);
  assert.equal((await decide({ mode: "ask", askAgainAt: NOW })).action, "ask");
  assert.equal(
    (await decide({ mode: "ask", outside: () => "closed" })).action,
    "ask",
    "the window is for Automatically",
  );
  assert.equal((await decide({ mode: "ask", gaveUpFor: CHANGED })).action, "none", "Don't ask again");
});

// ---- the restart
const NEW_MAIN = { ...MAIN, pid: 20, startedAt: NOW };
// The new T3 Code's backend server: T3 has really started once it is there.
const NEW_SERVER = { ...SERVER, pid: 21, ppid: 20, startedAt: NOW };

// A fake clock runs through `wait`. Each `open` call (1-based) brings up what `launches` says:
//   "starts"     a main process that stays and starts its server (the default from `startsOn` on)
//   "no-server"  a main process that stays without a server (local environment off)
//   "quits"      a main process that exits after `quitsAfterMs` (as after the T3 Code update)
//   "nothing"    nothing at all
// `startsOn`: shorthand: the first `open` that starts T3 Code; 0 = none ever does.
// `registeredFor`: how many checks LaunchServices still lists the old instance after it exited.
// `staleMain`: the old main process still shows in the table after it exited (a slow `ps`).
// `userOpens`: the user opens T3 Code themselves as soon as the old one has quit.
function fakeRestart({
  quits = true,
  opens = true,
  startsOn = 1,
  launches = null,
  quitsAfterMs = 100,
  serverAfterMs = 500,
  registeredFor = 0,
  leftovers = [],
  staleMain = false,
  userOpens = false,
} = {}) {
  const alive = new Set([MAIN.pid]);
  const calls = [];
  let clock = 0;
  let opened = 0;
  let registeredChecks = 0;
  let userAt = null;
  // The processes each `open` brought up: { kind, pid, at }.
  const started = [];
  const kindOf = (n) => launches?.[n - 1] ?? (startsOn && n >= startsOn ? "starts" : "nothing");
  const running = () => {
    const out = [];
    for (const { kind, pid, at } of started) {
      if (kind === "nothing") continue;
      if (kind === "quits" && clock - at >= quitsAfterMs) continue;
      const main = { ...NEW_MAIN, pid };
      out.push(main);
      if (kind === "starts" && clock - at >= serverAfterMs) out.push({ ...NEW_SERVER, pid: pid + 1, ppid: pid });
    }
    return out;
  };
  return {
    calls,
    now: () => clock,
    deps: {
      alive: (pid) => alive.has(pid),
      registered: (pid) => {
        calls.push(["registered?", pid]);
        return ++registeredChecks <= registeredFor;
      },
      processes: () => leftovers,
      // The old main stays in the table until it has quit, as ps would show it.
      table: () => {
        if (userOpens && !alive.has(MAIN.pid) && userAt === null) userAt = clock;
        const theirs =
          userAt !== null && clock - userAt >= serverAfterMs
            ? [NEW_MAIN, NEW_SERVER]
            : userAt !== null
              ? [NEW_MAIN]
              : [];
        return [...(alive.has(MAIN.pid) || staleMain ? [MAIN] : []), ...theirs, ...running()];
      },
      terminate: (pid) => {
        calls.push(["SIGTERM", pid]);
        if (quits) alive.delete(pid);
      },
      open: (appPath) => {
        calls.push(["open", appPath]);
        opened++;
        // A second `open` while T3 Code runs only brings it to the front.
        if (opens && !userOpens && !running().length) {
          const pid = 20 + 10 * (opened - 1);
          started.push({ kind: kindOf(opened), pid, at: clock });
        }
        return opens;
      },
      log: (line) => calls.push(["log", line]),
      wait: async (ms) => {
        clock += ms;
      },
      timeoutMs: 2000,
    },
  };
}

test("a restart sends SIGTERM to the main process only (never a kill), waits for it, then opens the same app", async () => {
  const fake = fakeRestart();
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), { problem: null, leftovers: [], pid: 20, attempts: 1 });
  assert.deepEqual(fake.calls, [
    ["SIGTERM", 10],
    ["registered?", 10],
    ["log", "opening it again (attempt 1 of 3)"],
    ["open", app.path],
  ]);
});

test("the app is opened only once LaunchServices has let the old instance go", async () => {
  const fake = fakeRestart({ registeredFor: 3 });
  assert.equal((await restartApp(app, MAIN, fake.deps)).problem, null);
  const steps = fake.calls.map(([what]) => what);
  assert.deepEqual(steps.slice(0, 6), ["SIGTERM", "registered?", "registered?", "registered?", "registered?", "log"]);
  assert.equal(steps.at(-1), "open");

  const stuck = fakeRestart({ registeredFor: Infinity });
  assert.equal((await restartApp(app, MAIN, stuck.deps)).problem, null, "still opened when it never lets go");
});

test("`open` saying it worked is not enough: without a new main process it is tried again", async () => {
  const fake = fakeRestart({ startsOn: 2 });
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), { problem: null, leftovers: [], pid: 30, attempts: 2 });
  assert.equal(fake.calls.filter(([what]) => what === "open").length, 2);
  assert.ok(fake.calls.some(([, line]) => line === "`open` succeeded but T3 Code did not start"));
});

test("the old main process still listed after it quit is not taken for a restarted T3 Code", async () => {
  const fake = fakeRestart({ staleMain: true, startsOn: 0 });
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), {
    problem: NOT_REOPENED,
    leftovers: [],
    pid: null,
    attempts: 3,
  });
});

test("when the user opens T3 Code during the wait, it is not opened again", async () => {
  const fake = fakeRestart({ userOpens: true, startsOn: 0 });
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), { problem: null, leftovers: [], pid: 20, attempts: 1 });
  // The one `open` (without -n) only brings the user's T3 Code to the front.
  assert.equal(fake.calls.filter(([what]) => what === "open").length, 1);
});

test("when T3 Code never comes back it gives up after three tries and says so", async () => {
  for (const options of [{ startsOn: 0 }, { opens: false, startsOn: 0 }]) {
    const fake = fakeRestart(options);
    const result = await restartApp(app, MAIN, fake.deps);
    assert.deepEqual(result, { problem: NOT_REOPENED, leftovers: [], pid: null, attempts: 3 });
    assert.equal(fake.calls.filter(([what]) => what === "open").length, 3, "never more than three");
  }
  const failedOpen = fakeRestart({ opens: false, startsOn: 0 });
  await restartApp(app, MAIN, failedOpen.deps);
  assert.ok(failedOpen.calls.some(([, line]) => line === "`open` failed"));
});

test("once the main process is gone, the app is always opened again, even with helpers winding down", async () => {
  const fake = fakeRestart({ leftovers: [SERVER] });
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), {
    problem: null,
    leftovers: [SERVER],
    pid: 20,
    attempts: 1,
  });
  assert.equal(fake.calls.filter(([what]) => what === "open").length, 1);
});

test("a T3 Code that doesn't quit in time is left alone and not opened again", async () => {
  const fake = fakeRestart({ quits: false });
  assert.match((await restartApp(app, MAIN, fake.deps)).problem, /did not quit in time/);
  assert.deepEqual(fake.calls, [["SIGTERM", 10]], "one polite request, nothing more");
});

test("a T3 Code that quits again right after it was opened is not taken for restarted: it is opened again", async () => {
  const fake = fakeRestart({ launches: ["quits", "starts"] });
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), { problem: null, leftovers: [], pid: 30, attempts: 2 });
  const lines = fake.calls.filter(([what]) => what === "log").map(([, line]) => line);
  assert.deepEqual(lines, [
    "opening it again (attempt 1 of 3)",
    "T3 Code started (pid 20) but quit again at once",
    "opening it again (attempt 2 of 3)",
  ]);
  assert.ok(
    fake.calls.some(([what, pid]) => what === "registered?" && pid === 20),
    "LaunchServices lets it go first",
  );
});

test("restarted only once the new main process stayed up and started T3's server", async () => {
  // The server comes up late: it is still only one `open`, and done once both are true.
  const slow = fakeRestart({ serverAfterMs: 12_000 });
  const before = slow.now();
  assert.equal((await restartApp(app, MAIN, slow.deps)).pid, 20);
  assert.ok(slow.now() - before >= 12_000, "waited for the server");
  const quick = fakeRestart();
  await restartApp(app, MAIN, quick.deps);
  assert.ok(quick.now() >= STAYS_UP_MS, "a new process must stay up a while, however fast its server starts");
  // T3 Code with its local environment switched off has no server: staying up long enough counts.
  const noServer = fakeRestart({ launches: ["no-server"] });
  assert.deepEqual(await restartApp(app, MAIN, noServer.deps), { problem: null, leftovers: [], pid: 20, attempts: 1 });
  assert.ok(noServer.now() >= STAYS_UP_WITHOUT_SERVER_MS);
});

test("each new try waits a moment; a T3 Code that keeps quitting is reported, never as restarted", async () => {
  const fake = fakeRestart({ launches: ["quits", "quits", "quits"] });
  const opensAt = [];
  const open = fake.deps.open;
  fake.deps.open = (appPath) => (opensAt.push(fake.now()), open(appPath));
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), {
    problem: NOT_REOPENED,
    leftovers: [],
    pid: null,
    attempts: OPEN_ATTEMPTS,
  });
  assert.equal(opensAt.length, OPEN_ATTEMPTS);
  for (let i = 1; i < opensAt.length; i++) assert.ok(opensAt[i] - opensAt[i - 1] >= RETRY_PAUSE_MS);
});

// The incident this guards against, on fake processes. A T3 Code update: T3 quits and its updater
// opens the new version (00:11:58); the extras are re-applied (00:12:30) while the user hasn't
// touched it yet. The old code quit it at once, opened it again, took the new process (which exited
// 0.1 s later) for a restarted T3 Code and said "was restarted", while T3 was gone.
test("regression: after a T3 Code update, the relaunched T3 isn't quit at once, and a reopen that dies is retried", async () => {
  const at = (clock) => Date.parse(`2026-12-19T${clock}Z`);
  const relaunched = { ...MAIN, startedAt: at("00:11:58") };
  const changedAt = at("00:12:30");
  const store = appStore(path.join(dir, "updated.app"));
  const fake = fakeRestart({ launches: ["quits", "starts"] });
  const events = [];
  const runAt = (clock) =>
    afterApply(
      app,
      { status: "applied" },
      {
        config: { restartMode: "auto" },
        store,
        table: () => [relaunched, { ...SERVER, startedAt: relaunched.startedAt }],
        archiveChangedAt: () => changedAt,
        busy: async () => null, // idle: no threads, no commands, another app in front
        outside: () => null,
        restart: (main) => restartApp(app, main, { ...fake.deps, log: (line) => events.push(`log: ${line}`) }),
        notify: (text) => events.push(`notify: ${text}`),
        log: (line) => events.push(`log: ${line}`),
        now: () => at(clock),
      },
    );
  assert.equal(await runAt("00:12:30"), "wait");
  assert.deepEqual(events, [
    "log: T3 Code (Nightly): not restarted yet: it waits until T3 Code has run for 10 minutes",
  ]);
  assert.equal(fake.calls.length, 0, "T3 Code was left alone");
  assert.equal(await runAt("00:20:00"), "wait", "still within its first 10 minutes");
  events.length = 0;
  assert.equal(await runAt("00:22:00"), "restart");
  assert.deepEqual(events, [
    "log: T3 Code (Nightly): idle; restarting it to load the extras",
    "log: opening it again (attempt 1 of 3)",
    "log: T3 Code started (pid 20) but quit again at once",
    "log: opening it again (attempt 2 of 3)",
    "log: T3 Code (Nightly): restarted (new pid 30)",
    "notify: T3 Code (Nightly) was restarted to load T3 Code Extras.",
  ]);
});

test("regression: if every reopen dies, the user is told to open T3 Code, not that it was restarted", async () => {
  const fake = fakeRestart({ launches: ["quits", "quits", "quits"] });
  const events = [];
  await afterApply(
    app,
    { status: "applied" },
    {
      config: { restartMode: "auto" },
      store: appStore(path.join(dir, "gone-again.app")),
      table: () => TABLE,
      archiveChangedAt: () => CHANGED,
      busy: async () => null,
      outside: () => null,
      restart: (main) => restartApp(app, main, fake.deps),
      notify: (text) => events.push(`notify: ${text}`),
      log: (line) => events.push(`log: ${line}`),
      now: () => NOW,
    },
  );
  assert.deepEqual(events.slice(-2), [
    "log: T3 Code (Nightly): not restarted: T3 Code quit but could not be opened again",
    "notify: T3 Code (Nightly) quit but could not be opened again. Open it yourself.",
  ]);
  assert.ok(!events.some((line) => line.includes("was restarted")));
});

test("the agent running this tool on T3's own binary (also under launchd) is never taken for T3 Code", () => {
  const agent = {
    pid: 30,
    ppid: 1,
    startedAt: NOW,
    command: `${EXE} /Users/me/.t3code-extras/t3code-extras.mjs apply --auto`,
  };
  assert.equal(mainProcess(app, [agent]), null);
  assert.equal(mainProcess(app, [agent, NEW_MAIN]), NEW_MAIN);
});

// ---- after apply --auto
function run(
  result,
  {
    config = { autoRestart: true },
    busy = null,
    problem = null,
    store,
    table = TABLE,
    answer = null,
    outside = null,
  } = {},
) {
  const events = [];
  const appStoreFor = store ?? appStore(path.join(dir, "T3 Code (Nightly).app"));
  return afterApply(app, result, {
    config,
    store: appStoreFor,
    table: () => table,
    archiveChangedAt: () => CHANGED,
    busy: async (main, processes, rules) => (
      events.push(`busy? ${main.pid} ${processes.length}${rules?.ask ? " ask" : ""}`),
      busy
    ),
    outside: () => outside,
    ask: (text) => (events.push(`ask: ${text}`), answer),
    restart: async (main) => (events.push(`restart ${main.pid}`), { problem, leftovers: [], pid: problem ? null : 20 }),
    notify: (text) => events.push(`notify: ${text}`),
    log: (line) => events.push(`log: ${line}`),
    now: () => NOW,
  }).then((action) => ({ action, events, state: appStoreFor.load() }));
}

test("after apply: restarts the main process and says so; nothing when off or when the apply failed", async () => {
  const done = await run({ status: "applied" });
  assert.equal(done.action, "restart");
  assert.deepEqual(done.events, [
    "busy? 10 4",
    "log: T3 Code (Nightly): idle; restarting it to load the extras",
    "restart 10",
    "log: T3 Code (Nightly): restarted (new pid 20)",
    "notify: T3 Code (Nightly) was restarted to load T3 Code Extras.",
  ]);
  assert.equal(done.state.restartPendingSince, null);

  for (const [result, options] of [
    [{ status: "applied" }, { config: { autoRestart: false } }],
    [{ status: "failed" }, {}],
    [{ status: "disabled" }, {}],
  ]) {
    const skipped = await run(result, options);
    assert.equal(skipped.action, "none");
    assert.deepEqual(skipped.events, []);
  }
  assert.equal((await run({ status: "applied" }, { table: [SERVER, HELPER, SCRIPT] })).action, "none", "no main");
});

test("after apply: paused auto-apply is read inside the lock", async () => {
  const store = appStore(path.join(dir, "paused.app"));
  store.save({ disabled: true });
  assert.equal((await run({ status: "current" }, { store })).action, "none");
});

test("after apply: a restart that waits is looked at again; however it ends, the frequent runs stop", async () => {
  const look = async (options, result = { status: "current" }) => {
    const store = appStore(fs.mkdtempSync(path.join(dir, "look-")));
    store.save({ restartPendingSince: NOW - 1000, restartWindowSince: NOW - 1000, ...options.state });
    const { action } = await run(result, { ...options, store });
    return nextLook({ status: result.status, restart: action });
  };
  const ask = { config: { restartMode: "ask" } };
  for (const [name, options] of Object.entries({
    busy: { busy: "threads are running" },
    "outside its window": { outside: "it waits for 18:00–08:00" },
    "asked: Later": { ...ask, answer: ASK_BUTTONS.later },
    "before the hour is over": { ...ask, state: { restartAskAgainAt: NOW + 1000 } },
  }))
    assert.equal(await look(options), "later", name);
  for (const [name, options, result] of [
    ["restarted", {}],
    ["did not come back", { problem: NOT_REOPENED }],
    ["gave up", { busy: "threads are running", state: { restartWindowSince: NOW - WAIT_FOR_IDLE_MS } }],
    ["asked: Restart now", { ...ask, answer: ASK_BUTTONS.now }],
    ["asked: Don't ask again", { ...ask, answer: ASK_BUTTONS.never }],
    ["set to Never", { config: { restartMode: "never" }, busy: "threads are running" }],
    ["T3 Code was quit", { table: [], busy: "threads are running" }],
    ["reverted", { busy: "threads are running", state: { disabled: true } }, { status: "disabled" }],
  ])
    assert.equal(await look(options, result), null, name);
});

test("after apply: a T3 Code that quit but did not come back is logged, and the user is asked to open it", async () => {
  const gone = await run({ status: "applied" }, { problem: NOT_REOPENED, store: appStore(path.join(dir, "gone.app")) });
  assert.deepEqual(gone.events.slice(-2), [
    "log: T3 Code (Nightly): not restarted: T3 Code quit but could not be opened again",
    "notify: T3 Code (Nightly) quit but could not be opened again. Open it yourself.",
  ]);
});

test("after apply: while another run holds the app's lock, nothing happens and it waits", async () => {
  const store = appStore(path.join(dir, "locked.app"));
  let inner = null;
  await store.withLock(async () => {
    inner = await run({ status: "applied" }, { store });
  });
  assert.equal(inner.action, "wait");
  assert.deepEqual(
    inner.events,
    ["log: T3 Code (Nightly): not restarted yet: another run is working on it"],
    "not even checked",
  );
});

test("after apply: busy waits across runs, then asks the user once", async () => {
  const store = appStore(path.join(dir, "busy.app"));
  const first = await run({ status: "applied" }, { busy: "threads are running", store });
  assert.equal(first.action, "wait");
  assert.equal(first.state.restartPendingSince, NOW, "remembered for the next run");
  assert.ok(!first.events.some((e) => e.startsWith("notify")));

  assert.equal(first.state.restartWaiting, "threads are running", "shown in Settings");
  store.save({ restartPendingSince: NOW - WAIT_FOR_IDLE_MS, restartWindowSince: NOW - WAIT_FOR_IDLE_MS / 2 });
  store.save({ restartTriedMs: WAIT_FOR_IDLE_MS / 2 }); // half an hour in an earlier opening of the window
  const last = await run({ status: "current" }, { busy: "you are using T3 Code", store });
  assert.equal(last.action, "give-up");
  assert.match(
    last.events.at(-1),
    /not restarted: gave up after trying for an hour \(you are using T3 Code\)\. Restart T3 Code/,
  );
  assert.equal((await run({ status: "current" }, { busy: "x", store })).action, "none", "asked once");
});

test("after apply: a restart that fails is reported and not tried again for that archive", async () => {
  const store = appStore(path.join(dir, "fails.app"));
  const failed = await run({ status: "applied" }, { problem: "T3 Code did not quit in time", store });
  assert.match(failed.events.at(-1), /did not quit in time\. Restart T3 Code/);
  assert.equal((await run({ status: "current" }, { store })).action, "none");
});

test("after apply: Ask first asks outside the lock, checks again, then restarts on Restart now", async () => {
  const store = appStore(path.join(dir, "ask.app"));
  const done = await run({ status: "applied" }, { config: { restartMode: "ask" }, answer: ASK_BUTTONS.now, store });
  assert.equal(done.action, "restart");
  assert.deepEqual(
    done.events.map((e) => e.replace(/^ask: .*/, "ask")),
    [
      "busy? 10 4 ask",
      "log: T3 Code (Nightly): asking whether to restart it",
      "ask",
      "busy? 10 4 ask",
      "log: T3 Code (Nightly): you chose Restart now; restarting it to load the extras",
      "restart 10",
      "log: T3 Code (Nightly): restarted (new pid 20)",
      "notify: T3 Code (Nightly) was restarted to load T3 Code Extras.",
    ],
  );
  assert.equal(done.state.restartPendingSince, null);
});

test("after apply: Ask first: Later asks again in an hour, Don't ask again stops for this update", async () => {
  const store = appStore(path.join(dir, "later.app"));
  const config = { restartMode: "ask" };
  const later = await run({ status: "applied" }, { config, answer: ASK_BUTTONS.later, store });
  assert.equal(later.action, "later");
  assert.equal(later.state.restartAskAgainAt, NOW + ASK_AGAIN_MS);
  assert.ok(!later.events.some((e) => e.startsWith("restart") || e.startsWith("notify")));
  const waiting = await run({ status: "current" }, { config, answer: ASK_BUTTONS.now, store });
  assert.equal(waiting.action, "wait", "not asked again before the hour is over");
  assert.ok(!waiting.events.some((e) => e.startsWith("ask")));

  const none = await run({ status: "applied" }, { config, answer: null, store: appStore(path.join(dir, "gone.app")) });
  assert.equal(none.action, "later", "no answer counts as Later");

  const stop = appStore(path.join(dir, "stop.app"));
  assert.equal(
    (await run({ status: "applied" }, { config, answer: ASK_BUTTONS.never, store: stop })).action,
    "declined",
  );
  assert.equal(stop.load().restartGaveUpFor, CHANGED);
  assert.equal((await run({ status: "current" }, { config, answer: ASK_BUTTONS.now, store: stop })).action, "none");
});

test("after apply: Ask first never asks while threads run, and not at all with Never", async () => {
  const busy = await run({ status: "applied" }, { config: { restartMode: "ask" }, busy: "threads are running" });
  assert.equal(busy.action, "wait");
  assert.ok(!busy.events.some((e) => e.startsWith("ask")));
  const never = await run({ status: "applied" }, { config: { restartMode: "never" }, answer: ASK_BUTTONS.now });
  assert.deepEqual([never.action, never.events], ["none", []]);
});

test("after apply: outside the time window it waits and says why", async () => {
  const store = appStore(path.join(dir, "window.app"));
  const done = await run({ status: "applied" }, { outside: "it waits for 18:00–08:00", store });
  assert.equal(done.action, "wait");
  assert.deepEqual(done.events, ["log: T3 Code (Nightly): not restarted yet: it waits for 18:00–08:00"]);
  assert.equal(done.state.restartWaiting, "it waits for 18:00–08:00");
  assert.equal(done.state.restartWindowSince, null);
});

test("after apply: Ask first's dialog has Later as its default button, so a stray Return never restarts", async () => {
  const shown = [];
  const action = await afterApply(
    app,
    { status: "applied" },
    {
      config: { restartMode: "ask" },
      store: appStore(path.join(dir, "return.app")),
      table: () => TABLE,
      archiveChangedAt: () => CHANGED,
      busy: async () => null,
      // The real dialog is never shown here: what it would be asked to show is recorded.
      dialog: (title, text, buttons, options) => (shown.push({ buttons, options }), options.safe),
      restart: async () => assert.fail("must not restart"),
      notify: () => {},
      now: () => NOW,
    },
  );
  assert.equal(action, "later", "Return picks Later");
  assert.deepEqual(shown[0].buttons, ASK_ORDER);
  assert.equal(shown[0].options.safe, ASK_BUTTONS.later);
  assert.ok(shown[0].buttons.includes(ASK_BUTTONS.now) && shown[0].options.safe !== ASK_BUTTONS.now);
});

test("after apply: a Restart now that finds T3 Code busy counts as Later, not as Don't ask again", async () => {
  const store = appStore(path.join(dir, "late.app"));
  let checks = 0;
  const events = [];
  const action = await afterApply(
    app,
    { status: "applied" },
    {
      config: { restartMode: "ask" },
      store,
      table: () => TABLE,
      archiveChangedAt: () => CHANGED,
      // Idle when asked; a thread started while the dialog was open.
      busy: async () => (checks++ === 0 ? null : "threads are running"),
      ask: () => ASK_BUTTONS.now,
      restart: async () => assert.fail("must not restart"),
      notify: (text) => events.push(text),
      now: () => NOW,
    },
  );
  assert.equal(action, "later");
  assert.equal(store.load().restartGaveUpFor, undefined, "asked again for this update");
  assert.equal(store.load().restartAskAgainAt, NOW + ASK_AGAIN_MS);
  assert.match(events.at(-1), /threads are running\. You'll be asked again in an hour/);
});

test("after apply: an answer is kept even while another run holds the app's lock", async () => {
  for (const lockedFor of [3, 100]) {
    const real = appStore(path.join(dir, `held-${lockedFor}.app`));
    let afterDialog = false;
    let refused = 0;
    // The first lock is the decision; after the dialog another run holds the lock `lockedFor` times.
    const store = {
      ...real,
      withLock: async (fn) => {
        if (afterDialog && refused < lockedFor) {
          refused++;
          throw Object.assign(new Error("locked"), { code: "LOCKED" });
        }
        return real.withLock(fn);
      },
    };
    const action = await afterApply(
      app,
      { status: "applied" },
      {
        config: { restartMode: "ask" },
        store,
        table: () => TABLE,
        archiveChangedAt: () => CHANGED,
        busy: async () => null,
        ask: () => ((afterDialog = true), ASK_BUTTONS.later),
        notify: () => {},
        now: () => NOW,
        wait: async () => {},
      },
    );
    assert.equal(action, "later");
    assert.equal(real.load().restartAskAgainAt, NOW + ASK_AGAIN_MS, `kept (lock held ${lockedFor} times)`);
  }
});

// The launch agent runs with T3's Electron binary and ELECTRON_RUN_AS_NODE=1, and `open` hands its
// environment on to the app: a T3 Code opened with it starts as plain Node.js and exits at once.
test("an app is opened without the Electron and Node.js variables that change how it starts", () => {
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/someone",
    ELECTRON_RUN_AS_NODE: "1",
    ELECTRON_NO_ATTACH_CONSOLE: "1",
    NODE_OPTIONS: "--inspect",
    T3CODE_EXTRAS_HOME: "/tmp/extras",
  };
  assert.deepEqual(launchEnv(env), {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/someone",
    T3CODE_EXTRAS_HOME: "/tmp/extras",
  });
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1", "the caller's environment is left as it was");
  assert.deepEqual(launchEnv({}), {});
});

test("`open` gets the cleaned environment, from process.env by default", () => {
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0 };
  };
  assert.equal(openApp(app.path, { spawn, env: { ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" } }), true);
  assert.deepEqual(calls[0], {
    file: "/usr/bin/open",
    args: [app.path],
    options: { stdio: "ignore", env: { PATH: "/bin" } },
  });

  const before = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = "1";
  try {
    openApp(app.path, { spawn });
  } finally {
    if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = before;
  }
  assert.equal("ELECTRON_RUN_AS_NODE" in calls[1].options.env, false);
  assert.equal(calls[1].options.env.PATH, process.env.PATH);
  assert.equal(openApp(app.path, { spawn: () => ({ status: 1 }) }), false);
});

test("a restart opens T3 Code again without ELECTRON_RUN_AS_NODE", async () => {
  const fake = fakeRestart();
  const envs = [];
  const fakeOpen = fake.deps.open;
  const spawn = (file, [appPath], options) => {
    envs.push(options.env);
    return { status: fakeOpen(appPath) ? 0 : 1 };
  };
  const open = (appPath) =>
    openApp(appPath, { spawn, env: { ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "-r x", PATH: "/bin" } });
  assert.equal((await restartApp(app, MAIN, { ...fake.deps, open })).problem, null);
  assert.deepEqual(envs, [{ PATH: "/bin" }]);
});
