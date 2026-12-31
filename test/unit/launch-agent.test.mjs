import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli.mjs";
import { LABEL, install, isLoaded, plistXml, sandboxStatus } from "../../src/launch-agent.mjs";
import { SANDBOX_ENV, markerFile } from "../../src/sandbox.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { createFakeApp, tempDir } from "../helpers/fake-app.mjs";

const plistFile = () => path.join(process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR, `${LABEL}.plist`);
const readPlist = (file = plistFile()) =>
  JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
const cli = fileURLToPath(new URL("../../bin/t3code-extras.mjs", import.meta.url));
const root = path.resolve(path.dirname(cli), "..");
const tool = ["bin", "src", "node_modules", "package.json"].map((name) => path.join(root, name));
const canSandbox =
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

test("the launch agent runs apply --auto on archive changes, at login and every 2 minutes", () => {
  const file = path.join(tempDir(), `${LABEL}.plist`);
  const xml = plistXml({
    command: ["/bin/x", "a \"b\" <c> & 'd'\nnext line", "apply", "--auto"],
    environment: { ELECTRON_RUN_AS_NODE: "1" },
    watchPaths: ["/a & b/app.asar"],
    logFile: "/tmp/apply.log",
  });
  fs.writeFileSync(file, xml);
  execFileSync("plutil", ["-lint", "-s", file]);
  const plist = readPlist(file);
  assert.deepEqual(plist.ProgramArguments, ["/bin/x", "a \"b\" <c> & 'd'\nnext line", "apply", "--auto"]);
  assert.deepEqual(plist.WatchPaths, ["/a & b/app.asar"]);
  assert.equal(plist.EnvironmentVariables.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(plist.RunAtLoad, true);
  assert.equal(plist.StartInterval, 120);
  // Background would confine a re-apply to the efficiency cores and throttled disk access (minutes).
  assert.equal(plist.ProcessType, "Standard");
  assert.equal(plist.LowPriorityIO, undefined);
});

test("isLoaded tells loaded, not loaded and unknown apart", () => {
  isolate();
  assert.equal(isLoaded(), false);
  fs.writeFileSync(process.env.FAKE_LAUNCHCTL_STATE, "");
  assert.equal(isLoaded(), true);
  process.env.FAKE_LAUNCHCTL_MODE = "broken";
  assert.throws(() => isLoaded(), /cannot ask launchd/);
});

// What versions before the sandbox wrote: the program itself.
const olderPlist = () =>
  plistXml({ command: [process.execPath, cli, "apply", "--auto"], watchPaths: [], logFile: "/dev/null" });

test("install puts the job in its sandbox, also over the job of an older version", { skip: !canSandbox }, async () => {
  isolate();
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS);
  fs.writeFileSync(plistFile(), olderPlist());
  assert.equal(sandboxStatus(), "not sandboxed (set up by an older version: run install)");
  fs.writeFileSync(markerFile(process.env.T3CODE_EXTRAS_HOME), "failed\n"); // from an earlier failed start
  const { unsandboxed } = await install({ script: cli, tool, apps: [app], appDirs: [path.dirname(app.path)] });
  assert.equal(unsandboxed, null);
  const { ProgramArguments: command } = readPlist();
  assert.deepEqual([command[0], command[5]], ["/bin/sh", "/usr/bin/sandbox-exec"]);
  assert.deepEqual(command.slice(-5), ["--", process.execPath, cli, "apply", "--auto"]);
  assert.equal(sandboxStatus(), "sandboxed");
  assert.ok(isLoaded());
  assert.ok(!fs.existsSync(markerFile(process.env.T3CODE_EXTRAS_HOME)), "it is tried again");

  // A start that failed since (see startedByLaunchd).
  fs.writeFileSync(markerFile(process.env.T3CODE_EXTRAS_HOME), "failed\n");
  fs.writeFileSync(
    path.join(process.env.T3CODE_EXTRAS_HOME, "sandbox-failed.json"),
    JSON.stringify({ failures: 1, at: "2026-12-31T10:00:00.000Z" }),
  );
  assert.match(sandboxStatus(), /^not sandboxed \(it could not start in its sandbox on 2026-12-31; run install/);
});

test("where the sandbox can't work, install goes on without it and says so everywhere", async (t) => {
  isolate();
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS);
  // A tool that can't be started in its sandbox: it isn't among the files the profile lets it read.
  const { unsandboxed } = await install({ script: cli, tool: ["/nowhere"], apps: [app], appDirs: [] });
  assert.ok(unsandboxed);
  const plist = readPlist();
  assert.deepEqual(plist.ProgramArguments, [process.execPath, cli, "apply", "--auto"]);
  assert.equal(plist.EnvironmentVariables[SANDBOX_ENV], `off: ${unsandboxed}`);
  assert.ok(isLoaded());
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(line));
  await main(["status"]);
  assert.ok(lines.includes(`  auto-apply   on, not sandboxed (${unsandboxed})`), lines.join("\n"));
});
