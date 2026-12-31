// "Install updates automatically": when the update service installs a release without a click, what
// it leaves alone, and how `install --auto` gives way. GitHub and T3 Code are fakes.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main, parseArgs, UNATTENDED_EXIT } from "../../src/cli.mjs";
import * as launchAgent from "../../src/launch-agent.mjs";
import { apply, inspect, prebuild, revert } from "../../src/patcher.mjs";
import { REPOSITORY } from "../../src/repository.mjs";
import { restartOptions } from "../../src/restart.mjs";
import { appId, appStore } from "../../src/state.mjs";
import { createToolConfig } from "../../src/tool-config.js";
import { createUpdateNoticeClient } from "../../src/features/update-notice/client.js";
import { ROUTE } from "../../src/features/update-notice/locate.mjs";
import { createUpdateService } from "../../src/features/update-notice/service.js";
import {
  apiUrl,
  appRequest,
  elements,
  fakeMainProcess,
  fakeReact,
  fakeRelease,
  jsonResponse,
  textOf,
} from "../../src/features/update-notice/selftest.mjs";
import { createFakeApp, fakeFeature, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";

const CURRENT = "1.0.0";
const HOUR = 3600_000;
const APP = "/fake/T3 Code (Nightly).app";
const realNow = Date.now;
let home;
beforeEach(() => {
  home = tempDir();
  fs.mkdirSync(path.join(home, "agents"));
  fs.writeFileSync(path.join(home, "agents/dev.t3code-extras.apply.plist"), "");
});
afterEach(() => {
  Date.now = realNow;
  fs.rmSync(home, { recursive: true, force: true });
});

const bundle = (version) => `#!/usr/bin/env node\n// T3 Code Extras ${version} (abc). x\n`;
const checksum = (content) => `${crypto.createHash("sha256").update(content).digest("hex")}  t3code-extras.mjs\n`;
function release(version, { sum } = {}) {
  const asset = (name) => fakeRelease(version).assets.find((a) => a.name === name).browser_download_url;
  return {
    [apiUrl()]: jsonResponse([fakeRelease(version)]),
    [asset("t3code-extras.mjs")]: new Response(bundle(version)),
    [asset("t3code-extras.mjs.sha256")]: new Response(sum ?? checksum(bundle(version))),
  };
}
const setting = (values) => createToolConfig(fs, path.join(home, "config.json")).write(values);
const saved = () => JSON.parse(fs.readFileSync(path.join(home, "auto-install.json"), "utf8"));
const installsOk = (file, args) => {
  fs.copyFileSync(args[0], path.join(home, "t3code-extras.mjs"));
  if (args.includes("--auto"))
    fs.writeFileSync(
      path.join(home, "auto-install.json"),
      JSON.stringify({ installed: { version: "1.1.0", at: Date.now() } }),
    );
  return {};
};
const exits = (code, stderr) => () => ({ error: Object.assign(new Error(`exit ${code}`), { code }), stderr });

function service({ routes = release("1.1.0"), run = installsOk } = {}) {
  const fake = fakeMainProcess({ home, routes, run });
  fake.host.process.execPath = `${APP}/Contents/MacOS/T3 Code (Nightly)`;
  fake.host.process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR = path.join(home, "agents");
  const instance = createUpdateService(
    fake.require,
    { repository: REPOSITORY, version: CURRENT, route: ROUTE },
    fake.host,
    createToolConfig,
  );
  const ask = async (action, method = "GET") => (await instance.handle(appRequest(action, { method }))).json();
  const post = async (body) =>
    (
      await instance.handle(
        new Request(`t3code://app${ROUTE}settings`, {
          method: "POST",
          headers: { "x-t3code-extras": "1", "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
    ).json();
  // Asks for the status, as the sidebar does, until no install runs.
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const status = await ask("status");
      if (status.status !== "installing") return status;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("still installing");
  };
  const runs = () => fake.calls.exec.map((call) => call.args.slice(1).join(" "));
  return { ...instance, fake, ask, post, settle, runs };
}

test("off by default, also with settings from an older version: a release is only offered", async () => {
  fs.writeFileSync(path.join(home, "config.json"), '{"restartMode":"auto","autoRestart":true}');
  const s = service();
  const status = await s.settle();
  assert.equal(status.status, "available");
  assert.equal(status.auto.on, false);
  assert.deepEqual(s.fake.calls.fetch, [apiUrl()], "nothing is downloaded");
  assert.deepEqual(s.runs(), []);
  assert.ok(!fs.existsSync(path.join(home, "auto-install.json")));
});

test("on: the regular check installs a newer release through the click's install, and the notice says so", async () => {
  setting({ autoInstall: true });
  const s = service();
  assert.equal((await s.ask("status")).status, "installing", "the answer doesn't wait for it");
  const status = await s.settle();
  assert.equal(status.status, "restart");
  assert.equal(status.latest, "1.1.0");
  assert.equal(status.auto.installed.version, "1.1.0");
  assert.equal(status.auto.installed.loaded, false);
  assert.deepEqual(s.runs(), ["install --auto"]);
  assert.equal(s.fake.calls.fetch.filter((url) => url === apiUrl()).length, 1, "one check, no more");
  assert.equal(s.fake.calls.fetch.length, 3, "then the release and its checksum");
  await s.settle();
  assert.equal(s.runs().length, 1, "installed once, while it waits for its restart");
  assert.deepEqual(s.fake.calls.app, [], "T3 Code is not restarted");
});

test("no restart setting makes the install restart T3 Code itself; that stays with the background job", async () => {
  for (const restartMode of ["never", "ask", "auto"]) {
    for (const file of ["t3code-extras.mjs", "update-check.json", "auto-install.json"])
      fs.rmSync(path.join(home, file), { force: true });
    const values = setting({ autoInstall: true, restartMode });
    assert.equal(restartOptions(values).mode, restartMode, "the two settings don't change each other");
    const s = service();
    assert.equal((await s.settle()).status, "restart");
    assert.deepEqual(s.fake.calls.app, [], restartMode);
  }
});

test("already installed, or something newer is: nothing is installed, never a downgrade", async () => {
  setting({ autoInstall: true });
  for (const version of ["1.1.0", "1.2.0"]) {
    fs.writeFileSync(path.join(home, "t3code-extras.mjs"), bundle(version));
    const s = service();
    await s.settle();
    assert.deepEqual(s.runs(), [], version);
  }
});

test("two windows at once, and a click meanwhile: one install", async () => {
  setting({ autoInstall: true });
  const s = service();
  await Promise.all([s.ask("status"), s.ask("status"), s.ask("install", "POST")]);
  assert.equal((await s.settle()).status, "restart");
  assert.equal(s.runs().length, 1);
});

test("a failed download, a bad checksum and a failed apply: shown, tried again after a pause, never in a loop", async () => {
  setting({ autoInstall: true });
  const offline = { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) };
  for (const [options, reason] of [
    [{ routes: offline }, /fetch failed/],
    [{ routes: release("1.1.0", { sum: checksum("something else") }) }, /checksum mismatch/],
    [{ run: exits(1, "Error: cannot write into the app (EPERM)") }, /cannot write into the app/],
  ]) {
    for (const file of ["update-check.json", "auto-install.json"]) fs.rmSync(path.join(home, file), { force: true });
    Date.now = realNow;
    const s = service(options);
    const status = await s.settle();
    assert.equal(status.status, "failed");
    assert.match(status.error, reason);
    assert.ok(Math.abs(status.auto.attempt.retryAt - realNow() - HOUR) < 60_000, "in an hour");
    const before = s.fake.calls.fetch.length;
    await s.settle();
    assert.equal(s.fake.calls.fetch.length, before, "not tried again with the next question");
    // T3 Code restarted: the failure is still known and shown.
    const next = service(options);
    assert.equal((await next.settle()).status, "failed");
    assert.equal(next.fake.calls.fetch.length, 0);
  }
  // After the pause it is tried again; the pauses grow up to a day.
  for (const hours of [6, 24, 24]) {
    const at = saved().attempt.retryAt + 1;
    Date.now = () => at;
    const s = service({ run: exits(1, "Error: no") });
    await s.settle();
    assert.equal(s.runs().length, 1);
    assert.ok(Math.abs(saved().attempt.retryAt - at - hours * HOUR) < 60_000, `${hours} hours`);
  }
});

test("Try again after a failure installs at once, without --auto, and forgets the failure", async () => {
  setting({ autoInstall: true });
  let fail = true;
  const s = service({ run: (...args) => (fail ? exits(1, "Error: no")() : installsOk(...args)) });
  assert.equal((await s.settle()).status, "failed");
  fail = false;
  for (const [url, answer] of Object.entries(release("1.1.0"))) if (url !== apiUrl()) replace(s, url, answer);
  assert.equal((await s.ask("install", "POST")).status, "restart");
  assert.deepEqual(s.runs(), ["install --auto", "install"]);
  assert.equal(saved().attempt, null);
});
// A Response body is read once; later downloads get a new one.
function replace(s, url, answer) {
  const fetch = s.fake.host.fetch;
  s.fake.host.fetch = async (asked, ...rest) => (asked === url ? answer.clone() : fetch(asked, ...rest));
}

test("a version that would lose a feature is offered with the reason, and not tried again", async () => {
  setting({ autoInstall: true });
  const s = service({ run: exits(UNATTENDED_EXIT.blocked, "version 1.1.0 can't add this: Quick actions") });
  const status = await s.settle();
  assert.equal(status.status, "available", "the normal notice");
  assert.deepEqual(status.auto.attempt, {
    version: "1.1.0",
    state: "blocked",
    reason: "version 1.1.0 can't add this: Quick actions",
    retryAt: null,
  });
  await s.settle();
  await service().settle();
  assert.equal(s.runs().length, 1);
});

test("reverted, or without the background job: nothing is installed", async () => {
  setting({ autoInstall: true });
  const state = path.join(home, "apps", appId(APP), "state.json");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, '{"disabled":true}');
  const s = service();
  assert.equal((await s.settle()).status, "available");
  assert.equal((await s.ask("settings")).autoInstallState.paused, "reverted");
  fs.writeFileSync(state, '{"disabled":false}');
  fs.rmSync(path.join(home, "agents"), { recursive: true });
  assert.equal((await s.settle()).auto.paused, "no-background-job");
  assert.deepEqual(s.runs(), []);
  assert.equal(s.fake.calls.fetch.length, 1, "nothing was downloaded either");
});

test("another run works on T3 Code, or it was reverted just now: not a failure, looked at again", async () => {
  setting({ autoInstall: true });
  for (const code of [UNATTENDED_EXIT.busy, UNATTENDED_EXIT.paused]) {
    const s = service({ run: exits(code, "another run is working on T3 Code") });
    // Asked twice at most: every question may start it again.
    await s.ask("status");
    await s.internals.startInstall({ asked: false });
    assert.equal(s.internals.snapshot().status, "available");
    assert.equal(s.internals.autoState().attempt, null);
  }
});

test("switched off or reverted while it downloads: not installed; a click then still installs", async () => {
  for (const [change, click] of [
    [() => setting({ autoInstall: false }), false],
    [() => fs.rmSync(path.join(home, "agents"), { recursive: true }), false],
    [() => setting({ autoInstall: false }), true],
  ]) {
    fs.mkdirSync(path.join(home, "agents"), { recursive: true });
    fs.writeFileSync(path.join(home, "agents/dev.t3code-extras.apply.plist"), "");
    setting({ autoInstall: true });
    const routes = release("1.1.0");
    const [, download] = Object.keys(routes);
    const answer = routes[download];
    let clicked = null;
    let s = null;
    routes[download] = () => {
      change();
      if (click) clicked = s.ask("install", "POST");
      return answer;
    };
    fs.rmSync(path.join(home, "update-check.json"), { force: true });
    s = service({ routes });
    const status = await s.settle();
    await clicked;
    assert.equal(status.status, click ? "restart" : "available");
    assert.deepEqual(s.runs(), click ? ["install"] : []);
  }
});

test("switched off while the install runs: it finishes, and nothing more is installed", async () => {
  setting({ autoInstall: true });
  const s = service({
    run: (...args) => {
      setting({ autoInstall: false });
      return installsOk(...args);
    },
  });
  const status = await s.settle();
  assert.equal(status.status, "restart", "nothing is undone");
  assert.equal(status.auto.on, false);
  assert.equal(status.auto.installed.version, "1.1.0", "still says what was installed");
});

test("switched on while an update waits: installed with the next question, also one that failed before", async () => {
  const s = service();
  assert.equal((await s.settle()).status, "available");
  fs.writeFileSync(
    path.join(home, "auto-install.json"),
    JSON.stringify({
      attempt: { version: "1.1.0", state: "failed", reason: "x", attempts: 3, retryAt: Date.now() + HOUR },
    }),
  );
  assert.equal((await s.post({ autoInstall: true })).autoInstall, true);
  assert.deepEqual(s.runs(), [], "saving alone installs nothing");
  assert.equal((await s.settle()).status, "restart");
  assert.equal(s.fake.calls.fetch.filter((url) => url === apiUrl()).length, 1, "from what the check knew");
});

test("a damaged auto-install.json, or a retry time from a wrong clock, doesn't stop it", async () => {
  setting({ autoInstall: true });
  const far = { version: "1.1.0", state: "failed", reason: "x", attempts: 1, retryAt: Date.now() + 1000 * HOUR };
  for (const content of ["not json", '{"attempt":{"version":"x"}}', JSON.stringify({ attempt: far })]) {
    fs.rmSync(path.join(home, "t3code-extras.mjs"), { force: true });
    fs.writeFileSync(path.join(home, "auto-install.json"), content);
    assert.equal((await service().settle()).status, "restart", content);
  }
});

// ---- the notice
test("the notice says what was installed by itself, why it wasn't, and when it is tried again", () => {
  const part = (name) => Object.defineProperty(() => {}, "name", { value: name });
  const jsx = (type, props, key) => ({ type, props, key });
  const page = () => ({
    React: fakeReact,
    jsx,
    jsxs: jsx,
    Button: part("Button"),
    Dialog: Object.fromEntries(
      ["Root", "Popup", "Header", "Footer", "Title", "Description", "Close"].map((n) => [n, part(n)]),
    ),
  });
  const { Dialog, texts } = createUpdateNoticeClient(
    page,
    { isEnabled: () => true },
    { repository: REPOSITORY },
  ).internals;
  const base = { current: "1.0.0", latest: "1.1.0", machine: "Mac", url: null };
  const text = (s) => textOf(Dialog({ open: true, onOpenChange: () => {}, s: { ...base, ...s } }));
  const attempt = (values) => ({ on: true, attempt: { version: "1.1.0", ...values }, installed: null });

  assert.match(
    text({ status: "restart", auto: { on: true, attempt: null, installed: { version: "1.1.0", at: 1 } } }),
    /v1\.1\.0 was installed automatically/,
  );
  assert.match(
    text({ status: "restart", auto: { on: true, attempt: null, installed: null } }),
    /v1\.1\.0 is installed/,
  );
  const blocked = { status: "available", auto: attempt({ state: "blocked", reason: "it can't add: Quick actions" }) };
  assert.match(text(blocked), /Not installed automatically: it can't add: Quick actions\./);
  const failed = {
    status: "failed",
    error: "no network.",
    auto: attempt({ state: "failed", reason: "no network.", retryAt: Date.now() + 1000 }),
  };
  assert.match(text(failed), /Could not update: no network\. Next try (tomorrow )?at \d\d:\d\d\./);
  assert.ok(
    elements(Dialog({ open: true, onOpenChange: () => {}, s: { ...base, ...failed } })).some(
      (e) => e.props.children === "Try again",
    ),
  );
  assert.equal(texts({ ...base, ...failed }).tooltip, "Could not install t3code-extras v1.1.0");
  assert.equal(texts({ ...base, status: "failed" }).tooltip, "t3code-extras v1.1.0 available", "as before when off");
});

// ---- the tool: install --auto
test("T3 Code quitting during an install doesn't end it: the background job is loaded in the end", async () => {
  isolate();
  // Two apps: the second one's files are read after the first one's lines were printed.
  const folders = [tempDir(), tempDir()];
  process.env.T3CODE_EXTRAS_APP_DIRS = folders.join(":");
  for (const folder of folders) createFakeApp(folder, { files: { "assets/x.js": "x" } });
  const cli = fileURLToPath(new URL("../../bin/t3code-extras.mjs", import.meta.url));
  const child = spawn(process.execPath, [cli, "install"], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  child.stderr.destroy();
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 1, "no feature fits the fake apps");
  assert.equal(launchAgent.isLoaded(), true);
});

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
const quiet = { log: () => {} };
async function installedApp() {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: { "assets/x.js": "x" } });
  await apply(app, [fakeFeature("x", "x")], quiet);
  await launchAgent.install({ script: "/old/t3code-extras.mjs", apps: [app], appDirs: [] });
  return { app, archive: fs.readFileSync(app.asar), agent: agentFile() };
}
const agentFile = () =>
  fs.readFileSync(path.join(process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR, `${launchAgent.LABEL}.plist`), "utf8");
const unchanged = ({ app, archive, agent }) => {
  assert.ok(fs.readFileSync(app.asar).equals(archive), "the app is as it was");
  assert.equal(agentFile(), agent, "the background job is as it was");
};

test("install --auto: a feature this version can't add blocks it; nothing changes", async () => {
  isolate();
  assert.equal(parseArgs(["install", "--auto"]).auto, true);
  const before = await installedApp(); // its feature "x" isn't one of the real ones
  // The marker carries this checkout's code, so the app would count as up to date: make it older.
  const archive = Buffer.from(before.archive);
  const at = archive.lastIndexOf("/*t3code-extras:x:") + "/*t3code-extras:x:".length;
  archive.write("000000000000", at);
  fs.writeFileSync(before.app.asar, archive);
  const { code, output } = await run("install", "--auto");
  assert.equal(code, UNATTENDED_EXIT.blocked, output);
  assert.match(output, /can't add this to your T3 Code version: x$/);
  unchanged({ ...before, archive });
  assert.equal(launchAgent.isLoaded(), true);
});

test("install --auto: leaves a reverted app alone; without the background job it does nothing", async () => {
  isolate();
  const { app } = await installedApp();
  await revert(app);
  const reverted = await run("install", "--auto");
  assert.equal(reverted.code, UNATTENDED_EXIT.paused);
  assert.equal(inspect(app.asar).patched, false);
  assert.equal(appStore(app.path).load().disabled, true, "still paused");
  launchAgent.stop();
  assert.equal((await run("install", "--auto")).code, UNATTENDED_EXIT.paused);
  assert.equal(launchAgent.isLoaded(), false);
});

test("install --auto: gives way while another run holds the app, and never replaces a newer version", async () => {
  isolate();
  const before = await installedApp();
  await appStore(before.app.path).withLock(async () => {
    assert.equal((await run("install", "--auto")).code, UNATTENDED_EXIT.busy);
    assert.equal(launchAgent.isLoaded(), true, "a restart or apply is never cut short");
  });
  const installed = path.join(process.env.T3CODE_EXTRAS_HOME, "t3code-extras.mjs");
  fs.writeFileSync(installed, bundle("999.0.0"));
  assert.equal((await run("install", "--auto")).code, 0);
  assert.equal(fs.readFileSync(installed, "utf8"), bundle("999.0.0"));
  unchanged(before);
});

test("prebuild: a feature T3 Code does by itself now is not lost, so it blocks no automatic install", async () => {
  isolate();
  const app = createFakeApp(tempDir(), { files: { "assets/x.js": "const X = 1;", "assets/y.js": "const Y = 1;" } });
  const [x, y] = [fakeFeature("x", "X"), fakeFeature("y", "Y")];
  await apply(app, [x, y], quiet);
  // The app has both, from another version of the extras.
  const archive = fs.readFileSync(app.asar);
  for (const id of ["x", "y"]) archive.write("000000000000", archive.lastIndexOf(`/*t3code-extras:${id}:`) + 18);
  fs.writeFileSync(app.asar, archive);
  assert.deepEqual(inspect(app.asar).features.sort(), ["x", "y"]);
  const theirs = { ...y, build: () => ({ notNeeded: "T3 Code does it itself" }) };
  const ready = await prebuild(app, [x, theirs]);
  assert.deepEqual(ready.lost, []);
  assert.deepEqual((await prebuild(app, [x])).lost, ["y"], "one that is gone still is");
  const result = await apply(app, [x, theirs], { ...quiet, prebuilt: ready });
  assert.deepEqual([result.status, result.notNeeded.length], ["applied", 1]);
  assert.deepEqual(inspect(app.asar).features, ["x"]);
});

test("prebuild: names lost features; apply uses its result only for the same original", async () => {
  isolate();
  const app = createFakeApp(tempDir(), { files: { "assets/x.js": "const X = 1;", "assets/y.js": "const Y = 1;" } });
  const [x, y] = [fakeFeature("x", "X"), fakeFeature("y", "Y")];
  const ready = await prebuild(app, [x, y]);
  assert.deepEqual(ready.lost, []);
  let builds = 0;
  const counted = [x, y].map((f) => ({ ...f, build: (...args) => (builds++, f.build(...args)) }));
  assert.equal((await apply(app, counted, { ...quiet, prebuilt: ready })).status, "applied");
  assert.equal(builds, 0, "not built twice");
  assert.deepEqual(inspect(app.asar).features.sort(), ["x", "y"]);
  assert.deepEqual(await prebuild(app, [x]), { lost: [] }, "already this version");
  await revert(app);
  assert.equal((await apply(app, counted, { ...quiet, respectPause: true })).status, "disabled");
  await apply(app, counted, { ...quiet, prebuilt: { ...ready, originalSha: "other" } });
  assert.equal(builds, 2, "built again for another original");
});
