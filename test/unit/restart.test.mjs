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
  restartApp,
  restartDecision,
  threadActivity,
} from "../../src/restart.mjs";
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
test("the setting is off by default; a damaged or edited file never turns it on", () => {
  const file = path.join(dir, "config.json");
  const config = createToolConfig(fs, file);
  assert.deepEqual(config.read(), { autoRestart: false }, "no file");
  for (const content of ["not json", "[true]", "null", '{"autoRestart":"yes"}', '{"autoRestart":1}']) {
    fs.writeFileSync(file, content);
    assert.deepEqual(config.read(), { autoRestart: false }, content);
  }
  fs.writeFileSync(file, '{"__proto__":{"autoRestart":true}}');
  assert.deepEqual(config.read(), { autoRestart: false }, "not through the prototype");
  fs.writeFileSync(file, '{"autoRestart":true,"unknown":1}');
  assert.deepEqual(config.read(), { autoRestart: true }, "unknown keys are dropped");
});

test("writing keeps the other settings, refuses unknown keys and wrong types, and leaves no temp file", () => {
  const file = path.join(dir, "sub", "config.json");
  const config = createToolConfig(fs, file);
  assert.deepEqual(config.write({ autoRestart: true }), { autoRestart: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { autoRestart: true });
  assert.throws(() => config.write({ autoRestart: "true" }), /invalid setting/);
  assert.throws(() => config.write({ somethingElse: true }), /invalid setting/);
  assert.throws(() => config.write(null), /must be an object/);
  assert.throws(() => config.write(JSON.parse('{"__proto__":true}')), /invalid setting: __proto__/);
  assert.throws(() => config.write({ toString: true }), /invalid setting: toString/);
  assert.equal(config.read().autoRestart, true, "unchanged after a refused write");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["config.json"]);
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
    enabled: true,
    applyStatus: "applied",
    paused: false,
    main: MAIN,
    archiveChangedAt: CHANGED,
    now: NOW,
    busy: async () => null,
    ...overrides,
  });

test("restarts when on, applied, running the old code and idle", async () => {
  assert.deepEqual(await decide(), { action: "restart", pendingSince: NOW, reason: null });
  assert.equal((await decide({ applyStatus: "current" })).action, "restart", "applied on an earlier run");
});

test("no restart when off, when the apply failed or was refused, or while auto-apply is paused", async () => {
  let asked = 0;
  const busy = async () => (asked++, null);
  assert.equal((await decide({ enabled: false, busy })).action, "none");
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

test("busy: waits, then gives up after an hour; never asks twice for the same archive", async () => {
  const busy = async () => "threads are running";
  assert.deepEqual(await decide({ busy }), { action: "wait", pendingSince: NOW, reason: "threads are running" });
  assert.equal((await decide({ busy, now: NOW + WAIT_FOR_IDLE_MS - 1, pendingSince: NOW })).action, "wait");
  assert.deepEqual(await decide({ busy, now: NOW + WAIT_FOR_IDLE_MS, pendingSince: NOW }), {
    action: "give-up",
    pendingSince: null,
    reason: "threads are running",
  });
  assert.equal((await decide({ gaveUpFor: CHANGED })).action, "none");
  assert.equal((await decide({ gaveUpFor: CHANGED - 1 })).action, "restart", "a newer archive is a new case");
  assert.equal((await decide({ now: NOW + 10 * 60_000, pendingSince: NOW })).action, "restart", "idle later");
});

// ---- the restart
const NEW_MAIN = { ...MAIN, pid: 20, startedAt: NOW };

// `startsOn`: which `open` call (1-based) makes a new main process show up; 0 = none ever does.
// `registeredFor`: how many checks LaunchServices still lists the old instance after it exited.
// `staleMain`: the old main process still shows in the table after it exited (a slow `ps`).
// `userOpens`: the user opens T3 Code themselves as soon as the old one has quit.
function fakeRestart({
  quits = true,
  opens = true,
  startsOn = 1,
  registeredFor = 0,
  leftovers = [],
  staleMain = false,
  userOpens = false,
} = {}) {
  const alive = new Set([MAIN.pid]);
  const calls = [];
  let opened = 0;
  let registeredChecks = 0;
  return {
    calls,
    deps: {
      alive: (pid) => alive.has(pid),
      registered: (pid) => {
        calls.push(["registered?", pid]);
        return ++registeredChecks <= registeredFor;
      },
      processes: () => leftovers,
      // The old main stays in the table until it has quit, as ps would show it.
      table: () => [
        ...(alive.has(MAIN.pid) || staleMain ? [MAIN] : []),
        ...((startsOn && opened >= startsOn) || (userOpens && !alive.has(MAIN.pid)) ? [NEW_MAIN] : []),
      ],
      terminate: (pid) => {
        calls.push(["SIGTERM", pid]);
        if (quits) alive.delete(pid);
      },
      open: (appPath) => {
        calls.push(["open", appPath]);
        opened++;
        return opens;
      },
      log: (line) => calls.push(["log", line]),
      wait: async () => {},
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
  assert.deepEqual(await restartApp(app, MAIN, fake.deps), { problem: null, leftovers: [], pid: 20, attempts: 2 });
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
function run(result, { config = { autoRestart: true }, busy = null, problem = null, store, table = TABLE } = {}) {
  const events = [];
  const appStoreFor = store ?? appStore(path.join(dir, "T3 Code (Nightly).app"));
  return afterApply(app, result, {
    config,
    store: appStoreFor,
    table: () => table,
    archiveChangedAt: () => CHANGED,
    busy: async (main, processes) => (events.push(`busy? ${main.pid} ${processes.length}`), busy),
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

  store.save({ restartPendingSince: NOW - WAIT_FOR_IDLE_MS });
  const last = await run({ status: "current" }, { busy: "you are using T3 Code", store });
  assert.equal(last.action, "give-up");
  assert.match(last.events.at(-1), /not restarted: you are using T3 Code\. Restart T3 Code/);
  assert.equal((await run({ status: "current" }, { busy: "x", store })).action, "none", "asked once");
});

test("after apply: a restart that fails is reported and not tried again for that archive", async () => {
  const store = appStore(path.join(dir, "fails.app"));
  const failed = await run({ status: "applied" }, { problem: "T3 Code did not quit in time", store });
  assert.match(failed.events.at(-1), /did not quit in time\. Restart T3 Code/);
  assert.equal((await run({ status: "current" }, { store })).action, "none");
});
