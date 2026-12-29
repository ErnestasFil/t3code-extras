import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { appliedNotice, main, parseArgs } from "../../src/cli.mjs";
import * as launchAgent from "../../src/launch-agent.mjs";
import { apply, inspect } from "../../src/patcher.mjs";
import { appStore } from "../../src/state.mjs";
import { createFakeApp, fakeFeature, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";

beforeEach(isolate);

// Captures console output of one CLI run.
async function run(...argv) {
  const lines = [];
  const { log, error } = console;
  console.log = console.error = (line) => lines.push(String(line));
  try {
    return { code: await main(argv), output: lines.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}

async function patchedApp(dir = tempDir()) {
  const app = createFakeApp(dir, { files: { "assets/x.js": "x" } });
  const original = fs.readFileSync(app.asar);
  await apply(app, [fakeFeature("x", "x")], { log: () => {} });
  assert.ok(inspect(app.asar).patched);
  return { app, original };
}

test("arguments: help wins, one command, --app needs a value and fits the command", () => {
  assert.equal(parseArgs(["--help", "install"]).command, "help");
  assert.equal(parseArgs([]).command, "status");
  assert.equal(
    parseArgs(["apply", "--app", "/Applications/T3 Code 'x' \"y\".app"]).app,
    "/Applications/T3 Code 'x' \"y\".app",
  );
  assert.throws(() => parseArgs(["apply", "--app"]), /needs the path/);
  assert.throws(() => parseArgs(["apply", "--app", "--auto"]), /needs the path/);
  assert.throws(() => parseArgs(["apply", "revert"]), /one command/);
  assert.throws(() => parseArgs(["install", "--app", "/x.app"]), /does not take --app/);
  assert.throws(() => parseArgs(["status", "--auto"]), /only for apply/);
  assert.throws(() => parseArgs(["--force"]), /unknown option/);
});

test("bad arguments and unknown commands exit with 2 before touching anything", async () => {
  for (const argv of [["apply", "--app"], ["constructor"], ["toString"]]) {
    const { code, output } = await run(...argv);
    assert.equal(code, 2, argv.join(" "));
    assert.match(output, /Usage:/);
  }
  assert.deepEqual(fs.readdirSync(process.env.T3CODE_EXTRAS_HOME), []);
});

test("apply --app with a path that is not a T3 Code app fails", async () => {
  const { code, output } = await run("apply", "--app", path.join(tempDir(), "Nope.app"));
  assert.equal(code, 1);
  assert.match(output, /not a T3 Code app/);
});

test("uninstall stops the launch agent, restores apps patched with --app, then removes its files", async () => {
  const { app, original } = await patchedApp();
  fs.writeFileSync(process.env.FAKE_LAUNCHCTL_STATE, "");
  assert.equal(launchAgent.isLoaded(), true);
  const { code, output } = await run("uninstall");
  assert.equal(code, 0, output);
  assert.equal(launchAgent.isLoaded(), false);
  assert.ok(fs.readFileSync(app.asar).equals(original), "restored");
  assert.equal(fs.existsSync(process.env.T3CODE_EXTRAS_HOME), false, "files removed");
});

test("uninstall keeps the backups of an app it cannot find, and state it cannot read", async () => {
  const { app } = await patchedApp();
  const backupDir = appStore(app.path).backupDir;
  fs.renameSync(app.path, `${app.path}.moved`);
  const unreadable = await patchedApp();
  fs.writeFileSync(path.join(appStore(unreadable.app.path).dir, "state.json"), "{broken");

  const { code, output } = await run("uninstall");
  assert.equal(code, 1);
  assert.match(output, /not found; its backups stay/);
  assert.match(output, /state can't be read; left in place/);
  assert.ok(
    fs.readdirSync(backupDir).some((f) => f.endsWith("-app.asar")),
    "backup kept",
  );
  assert.ok(fs.existsSync(appStore(unreadable.app.path).backupDir), "unreadable app's backups kept");
});

test("uninstall restores nothing when the launch agent can't be stopped or can't be asked", async () => {
  for (const mode of ["stuck", "broken"]) {
    isolate();
    const { app } = await patchedApp();
    fs.writeFileSync(process.env.FAKE_LAUNCHCTL_STATE, "");
    process.env.FAKE_LAUNCHCTL_MODE = mode;
    const { code, output } = await run("uninstall");
    assert.equal(code, 1, mode);
    assert.match(output, mode === "stuck" ? /could not stop the launch agent/ : /cannot ask launchd/);
    assert.ok(inspect(app.asar).patched, `${mode}: still patched (the agent could patch it again)`);
    assert.ok(fs.existsSync(appStore(app.path).backupDir), `${mode}: backups kept`);
  }
});

test("status reports every app, also after one that fails", async () => {
  const dir = process.env.T3CODE_EXTRAS_APP_DIRS;
  // "T3 Code (Nightly) 1.app" sorts before "T3 Code (Nightly).app", so the broken app comes first.
  const broken = createFakeApp(tempDir(), { files: { "assets/x.js": "x" } });
  fs.writeFileSync(broken.asar, "not an archive");
  fs.renameSync(broken.path, path.join(dir, "T3 Code (Nightly) 1.app"));
  createFakeApp(dir, { files: { "assets/x.js": "x" } });
  const { code, output } = await run("status");
  assert.equal(code, 1);
  const brokenLine = output.indexOf("T3 Code (Nightly) 1:");
  const healthyLine = output.indexOf("T3 Code (Nightly) 1.0.0");
  assert.ok(brokenLine >= 0 && healthyLine > brokenLine, output);
});

test("a feature that works only in part: apply logs it, status keeps saying it while it is applied", async () => {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  const partly = {
    ...fakeFeature("x", "x"),
    build: (source) => ({ code: `${source}/* patched */`, warnings: ["the checkout was not found"] }),
  };
  const lines = [];
  const result = await apply(app, [partly], { log: (line) => lines.push(line) });
  assert.ok(lines.includes("  x: WARNING: the checkout was not found"), lines.join("\n"));
  assert.match((await run("status")).output, /WARNING +x: the checkout was not found/);
  const closed = { ...result, running: false, updated: true };
  assert.match(appliedNotice(closed, "none"), /Some features work only in part/);
  await run("revert");
  assert.doesNotMatch((await run("status")).output, /WARNING/);
});

test("a skipped feature: apply and status name it and say why, until the extras are reverted", async () => {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  const gone = {
    ...fakeFeature("y", "y"),
    build: () => {
      throw new Error("locate: the page found 0x");
    },
  };
  await apply(app, [fakeFeature("x", "x"), gone], { log: () => {} });
  const { output } = await run("status");
  assert.match(output, /patch +applied in part/);
  assert.match(output, /skipped +y: .+/);
  await run("revert");
  assert.doesNotMatch((await run("status")).output, /skipped/);
});

test("a feature T3 Code does by itself: a line of its own in status, and nothing about it in the notice", async () => {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x", "assets/y.js": "y" } });
  const theirs = { ...fakeFeature("y", "y"), build: () => ({ notNeeded: "T3 Code does it itself" }) };
  const result = await apply(app, [fakeFeature("x", "x"), theirs], { log: () => {} });
  const { output } = await run("status");
  assert.match(output, /patch +applied$/m);
  assert.match(output, /^ +not needed +y \(T3 Code does it itself\)$/m);
  assert.doesNotMatch(output, /skipped|in part/);
  const closed = { ...result, running: false };
  assert.equal(appliedNotice(closed, "none"), null, "nothing to tell");
  assert.equal(appliedNotice({ ...closed, updated: true }, "none"), "Re-applied to T3 Code 1.0.0.");
  // State written by 0.7.12 has no such list.
  appStore(app.path).save({ notNeeded: undefined });
  assert.equal((await run("status")).code, 0);
  await run("revert");
  assert.doesNotMatch((await run("status")).output, /not needed/);
});

test("install loads the launch agent, watching the Nightly apps", async () => {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  const { output } = await run("install");
  assert.match(output, /Automatic re-apply after T3 Code updates is on/);
  assert.equal(launchAgent.isLoaded(), true);
  const plist = fs.readFileSync(
    path.join(process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR, `${launchAgent.LABEL}.plist`),
    "utf8",
  );
  assert.ok(plist.includes(app.asar) && plist.includes("<string>--auto</string>"));
});

test("a T3 Code still running when the patch lands is told to restart, also without an update", () => {
  const applied = { running: true, updated: false, skipped: [], version: "1.0.0" };
  // E.g. T3 was reopened right after updating itself, while the patch was still being written.
  assert.equal(appliedNotice(applied, "none"), "T3 Code Extras is ready: restart T3 Code to load it.");
  assert.match(
    appliedNotice(applied, "wait"),
    /^T3 Code Extras is ready: restart T3 Code to load it\. It restarts by itself/,
  );
  // A restart or a give-up has notified already.
  assert.equal(appliedNotice(applied, "restart"), null);
  assert.equal(appliedNotice(applied, "give-up"), null);
  // Ask first: waiting says a question comes; an answered dialog needs no notification.
  assert.match(appliedNotice(applied, "wait", "ask"), /You'll be asked to restart it/);
  assert.equal(appliedNotice(applied, "later", "ask"), null);
  assert.equal(appliedNotice(applied, "declined", "ask"), null);
});

test("with T3 Code closed, only an update or a skipped feature is notified, without asking for a restart", () => {
  const closed = { running: false, updated: false, skipped: [], version: "1.0.0" };
  assert.equal(appliedNotice(closed, "none"), null);
  assert.equal(appliedNotice({ ...closed, updated: true }, "none"), "Re-applied to T3 Code 1.0.0.");
  assert.match(appliedNotice({ ...closed, skipped: [{}] }, "none"), /skipped/);
  assert.doesNotMatch(appliedNotice({ ...closed, updated: true }, "none"), /restart/i);
});
