// When the background job starts: only when something happened, and again and again only while something waits.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli.mjs";
import * as launchAgent from "../../src/launch-agent.mjs";
import { isWaiting, lookAgainFile, nextLook, setLookAgain } from "../../src/look-again.mjs";
import { apply, changedSinceApply } from "../../src/patcher.mjs";
import { SANDBOX_ENV, launchCommand, markerFile } from "../../src/sandbox.mjs";
import { appStore, knownApps } from "../../src/state.mjs";
import { createFakeApp, fakeFeature, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";

const cli = fileURLToPath(new URL("../../bin/t3code-extras.mjs", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let home;
beforeEach(() => {
  isolate();
  home = process.env.T3CODE_EXTRAS_HOME;
  fs.mkdirSync(path.join(home, "apps"));
});
const waiting = () => {
  const file = lookAgainFile(home);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null;
};
// The job's command without its sandbox (sandbox.test.mjs has it with one), as `n` pauses of `pause` seconds.
const jobCommand = (command, { watched = [], n = 9, pause = 10, spec = null } = {}) =>
  launchCommand({ spec, home, watched, command }).map((arg) =>
    arg.replace("n=9;", `n=${n};`).replace("/bin/sleep 10;", `/bin/sleep ${pause};`),
  );
const start = ([program, ...args], env = {}) =>
  spawnSync(program, args, { encoding: "utf8", timeout: 60_000, env: { ...process.env, ...env } });
const settledApp = () => {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  fs.utimesSync(app.asar, 1e9, 1e9); // not changed just now, or the run waits for it to settle
  return app;
};

test("what a run leaves for later: a waiting restart and what failed on the way, nothing else", () => {
  const look = (status, restart, changed) => nextLook({ status, restart, changed });
  for (const restart of ["wait", "later"]) {
    assert.equal(look("applied", restart), "later");
    assert.equal(look("current", restart), "later");
  }
  for (const restart of ["none", "restart", "give-up", "declined"]) assert.equal(look("applied", restart), null);
  assert.equal(look("error"), "later", "another run holds the lock, or half of the app is there");
  assert.equal(look("failed"), null, "tried again after an update");
  assert.equal(look("failed-before"), null);
  // launchd forgets a change that comes while the job runs.
  assert.equal(look("applied", "none", true), "soon");
  assert.equal(look("current", "wait", true), "soon");
  assert.equal(look("failed", "none", true), "later", "not every half a minute");
  assert.equal(look("error", "none", true), "later");
  assert.equal(look("disabled", "none", true), null, "reverted: left alone");
});

test("an app replaced after the last apply is noticed, also when half of it is missing", async () => {
  const app = settledApp();
  await apply(app, [fakeFeature("x", "x")], { log: () => {} });
  assert.equal(changedSinceApply(app), false);
  fs.renameSync(app.path, `${app.path}.old`);
  assert.equal(changedSinceApply(app), true);
  createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  assert.equal(changedSinceApply(app), true);
  await apply(app, [fakeFeature("x", "gone")], { log: () => {} });
  assert.equal(changedSinceApply(app), false, "it failed on this one: only an update changes that");
});

test("a run that finds nothing to do leaves nothing, and removes what an earlier one left", () => {
  const command = jobCommand([process.execPath, cli, "apply", "--auto"], { n: 1, pause: 0.1 });
  for (const before of [null, "later", "soon"]) {
    setLookAgain(home, before);
    const result = start(command);
    assert.equal(result.stderr, "");
    assert.equal(waiting(), null, `before: ${before}`);
    assert.equal(isWaiting(home), false, "a missing file: nothing waits");
  }
});

test("while another run holds the app's lock it is looked at again, and not any more after that", async () => {
  const app = settledApp();
  await appStore(app.path).withLock(async () => {
    assert.match(start([process.execPath, cli, "apply", "--auto"]).stdout, /another run is in progress/);
    assert.equal(waiting(), "later");
    assert.ok(isWaiting(home));
  });
  start([process.execPath, cli, "apply", "--auto"]);
  assert.equal(waiting(), null);
});

test("a run that dies is tried again once, also when it dies in every way it can", () => {
  const dies = jobCommand(["/usr/bin/false"]);
  start(dies);
  assert.equal(waiting(), "started");
  assert.ok(!isWaiting(home), "not what status calls waiting");
  start(dies);
  assert.equal(waiting(), null, "the second one leaves nothing behind");
  start(dies);
  assert.equal(waiting(), "started", "the next event has its own second try");

  setLookAgain(home, "later");
  assert.equal(start(jobCommand(["/no/such/program"], { n: 1, pause: 0.1 })).status, 0, "T3 Code was deleted");
  assert.equal(waiting(), null);
});

test("a start that fails in the sandbox is followed by one without it", () => {
  const spec = { profile: "(version 1)(deny default)", params: {} };
  const command = jobCommand(["/usr/bin/env"], { spec });
  assert.notEqual(start(command).status, 0);
  assert.equal(waiting(), "started", "launchd starts it again");
  assert.match(start(command).stdout, new RegExp(`${SANDBOX_ENV}=failed`));
  assert.equal(waiting(), null);
  assert.ok(fs.existsSync(markerFile(home)));
});

test("the two minutes end early when the app or the settings are replaced", async () => {
  const dir = tempDir();
  const app = path.join(dir, "X.app");
  const settings = path.join(dir, "config.json");
  for (const name of ["X.app", "new.app"]) fs.mkdirSync(path.join(dir, name));
  fs.writeFileSync(path.join(dir, "new.json"), "{}");
  fs.utimesSync(path.join(dir, "new.app"), 1e9, 1e9); // an update keeps the times of its files
  const command = jobCommand(["/usr/bin/true"], { watched: [app, settings], n: 300, pause: 0.1 });
  for (const replace of [
    () => (fs.renameSync(app, path.join(dir, "old.app")), fs.renameSync(path.join(dir, "new.app"), app)),
    () => fs.renameSync(path.join(dir, "new.json"), settings),
  ]) {
    setLookAgain(home, "later");
    const run = spawn(command[0], command.slice(1), { stdio: "ignore" });
    const ended = new Promise((resolve) => run.once("exit", resolve));
    await sleep(700);
    assert.equal(run.exitCode, null, "still waiting");
    replace();
    assert.equal(await Promise.race([ended, sleep(10_000)]), 0);
  }
});

test("install and uninstall start afresh; the file is never taken for an app", async (t) => {
  t.mock.method(console, "log", () => {});
  const app = settledApp();
  await apply(app, [fakeFeature("x", "x")], { log: () => {} });
  setLookAgain(home, "later");
  assert.deepEqual(
    knownApps().map((known) => known.appPath),
    [app.path],
  );
  assert.equal(await main(["revert"]), 0);
  assert.equal(await main(["apply", "--auto"]), 0);
  assert.equal(waiting(), null, "after a revert nothing waits");
  setLookAgain(home, "later");
  assert.equal(await main(["uninstall"]), 0);
  assert.ok(!fs.existsSync(home));
  setLookAgain(home, "later");
  launchAgent.uninstall();
  assert.equal(waiting(), null);
});
