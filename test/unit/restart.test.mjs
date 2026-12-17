// Restarting T3 Code by itself after the extras were applied (src/restart.mjs) and its setting
// (src/tool-config.js). Processes, signals, `open` and notifications are fakes: nothing real is quit.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  LIVE_RUN_STATUSES,
  WAIT_FOR_IDLE_MS,
  afterApply,
  restartApp,
  restartDecision,
  threadActivity,
} from "../../src/restart.mjs";
import { createToolConfig } from "../../src/tool-config.js";
import { tempDir } from "../helpers/fake-app.mjs";

let dir;
beforeEach(() => (dir = tempDir()));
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

// ---- the decision
const NOW = Date.parse("2026-12-17T12:00:00Z");
const CHANGED = NOW - 60_000; // the archive was written a minute ago
const oldProcess = [{ pid: 1, startedAt: CHANGED - 3600_000 }];
const decide = (overrides = {}) =>
  restartDecision({
    enabled: true,
    applyStatus: "applied",
    paused: false,
    processes: oldProcess,
    archiveChangedAt: CHANGED,
    now: NOW,
    activity: async () => "idle",
    ...overrides,
  });

test("restarts when on, applied, running the old code and idle", async () => {
  assert.deepEqual(await decide(), { action: "restart", pendingSince: NOW });
  assert.equal((await decide({ applyStatus: "current" })).action, "restart", "applied on an earlier run");
});

test("no restart when off, when the apply failed or was refused, or while auto-apply is paused", async () => {
  let asked = 0;
  const activity = async () => (asked++, "idle");
  assert.equal((await decide({ enabled: false, activity })).action, "none");
  for (const applyStatus of ["failed", "disabled", "skipped", undefined])
    assert.equal((await decide({ applyStatus, activity })).action, "none", String(applyStatus));
  assert.equal((await decide({ paused: true, activity })).action, "none");
  assert.equal(asked, 0, "T3's database isn't even read");
});

test("no restart when T3 Code isn't running or already runs the new code", async () => {
  assert.equal((await decide({ processes: [] })).action, "none");
  assert.equal((await decide({ processes: [{ pid: 1, startedAt: CHANGED + 5000 }] })).action, "none");
  // ps has whole seconds: a process started in the same second as the write is not "older".
  assert.equal((await decide({ processes: [{ pid: 1, startedAt: CHANGED - 500 }] })).action, "none");
});

test("busy or unknown: waits, then gives up after an hour; never asks twice for the same archive", async () => {
  for (const state of ["busy", "unknown"]) {
    const activity = async () => state;
    assert.deepEqual(await decide({ activity }), { action: "wait", pendingSince: NOW }, state);
    const later = NOW + WAIT_FOR_IDLE_MS - 1;
    assert.equal((await decide({ activity, now: later, pendingSince: NOW })).action, "wait");
    assert.deepEqual(await decide({ activity, now: NOW + WAIT_FOR_IDLE_MS, pendingSince: NOW }), {
      action: "give-up",
      pendingSince: null,
    });
  }
  assert.equal((await decide({ gaveUpFor: CHANGED })).action, "none");
  assert.equal((await decide({ gaveUpFor: CHANGED - 1 })).action, "restart", "a newer archive is a new case");
  // Idle after waiting: restarts.
  assert.equal((await decide({ now: NOW + 10 * 60_000, pendingSince: NOW })).action, "restart");
});

// ---- the restart
const app = { path: "/Applications/T3 Code (Nightly).app", name: "T3 Code (Nightly)", asar: "/x/app.asar" };
const MAIN = { pid: 10, startedAt: 0, command: `${app.path}/Contents/MacOS/T3 Code (Nightly)` };
const HELPER = {
  pid: 11,
  startedAt: 0,
  command: `${app.path}/Contents/Frameworks/T3 Code Helper.app/Contents/MacOS/x`,
};

function fakeApp({ quits = true, opens = true } = {}) {
  let running = [MAIN, HELPER];
  const calls = [];
  return {
    calls,
    deps: {
      processes: () => running,
      terminate: (pid) => {
        calls.push(["SIGTERM", pid]);
        if (quits) running = [];
      },
      open: (appPath) => (calls.push(["open", appPath]), opens),
      wait: async () => {},
      timeoutMs: 2000,
    },
  };
}

test("a restart asks the main process to quit (SIGTERM, never a kill), waits for it, then opens the same app", async () => {
  const fake = fakeApp();
  assert.equal(await restartApp(app, fake.deps), null);
  assert.deepEqual(fake.calls, [
    ["SIGTERM", 10],
    ["open", app.path],
  ]);
});

test("a T3 Code that doesn't quit in time is left alone and not opened again", async () => {
  const fake = fakeApp({ quits: false });
  assert.match(await restartApp(app, fake.deps), /did not quit in time/);
  assert.deepEqual(fake.calls, [["SIGTERM", 10]], "one polite request, nothing more");
  assert.match(await restartApp(app, { ...fakeApp().deps, processes: () => [HELPER] }), /main process was not found/);
});

// ---- after apply --auto
function fakeStore(initial = {}) {
  let state = { ...initial };
  return { load: () => state, save: (changes) => (state = { ...state, ...changes }), get: () => state };
}

function run(
  result,
  { config = { autoRestart: true }, activity = "idle", restartProblem = null, store = fakeStore() } = {},
) {
  const events = [];
  return afterApply(app, result, {
    config,
    store,
    processes: () => oldProcess,
    archiveChangedAt: () => CHANGED,
    activity: async () => activity,
    restart: async () => (events.push("restart"), restartProblem),
    notify: (text) => events.push(`notify: ${text}`),
    now: NOW,
  }).then((action) => ({ action, events, state: store.get() }));
}

test("after apply: restarts and says so; nothing when off or when the apply failed", async () => {
  const done = await run({ status: "applied" });
  assert.equal(done.action, "restart");
  assert.deepEqual(done.events, ["restart", "notify: T3 Code (Nightly) was restarted to load T3 Code Extras."]);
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
  assert.equal((await run({ status: "applied" }, { store: fakeStore({ disabled: true }) })).action, "none");
});

test("after apply: busy waits across runs, then asks the user once", async () => {
  const store = fakeStore();
  const first = await run({ status: "applied" }, { activity: "busy", store });
  assert.equal(first.action, "wait");
  assert.equal(first.state.restartPendingSince, NOW, "remembered for the next run");
  assert.deepEqual(first.events, []);

  store.save({ restartPendingSince: NOW - WAIT_FOR_IDLE_MS });
  const last = await run({ status: "current" }, { activity: "busy", store });
  assert.equal(last.action, "give-up");
  assert.equal(last.events.length, 1);
  assert.match(last.events[0], /threads kept running.*Restart T3 Code/);
  assert.equal((await run({ status: "current" }, { activity: "busy", store })).action, "none", "asked once");
});

test("after apply: a restart that fails is reported and not tried again for that archive", async () => {
  const store = fakeStore();
  const failed = await run({ status: "applied" }, { restartProblem: "T3 Code did not quit in time", store });
  assert.match(failed.events.at(-1), /did not quit in time\. Restart T3 Code/);
  assert.equal((await run({ status: "current" }, { store })).action, "none");
});
