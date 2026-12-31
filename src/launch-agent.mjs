// A per-user launch agent re-applies the patches after T3 Code updates itself. An update replaces
// app.asar, which drops the patches; launchd starts `t3code-extras apply --auto` when the archive
// changes (WatchPaths), at login (RunAtLoad), and every two minutes as a safety net, because
// WatchPaths can miss a bundle that is swapped while the Mac is asleep or before login.
//
// It runs in a sandbox (see sandbox.mjs), unless that doesn't work on this Mac.
//
// It runs at normal priority (ProcessType Standard, no LowPriorityIO). As a Background job macOS
// keeps it on the efficiency cores with throttled disk access, and the re-apply after an update took
// minutes instead of seconds: long enough for the user to reopen T3 Code before the patch landed,
// and get the unpatched app. The regular two-minute check stays cheap at any priority: it compares
// the bundle with the last apply, or with the last failed one, and exits without reading the
// archive (see apply in patcher.mjs). A failure is tried again only after an update.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "./fs.mjs";
import os from "node:os";
import path from "node:path";
import { homeDir } from "./state.mjs";
import { sandboxProblem } from "./sandbox-check.mjs";
import { SANDBOX_ENV, forgetFailures, launchCommand, markerFile, readFailure, sandboxProfile } from "./sandbox.mjs";
import { t3StateDatabase } from "./restart.mjs";

export const LABEL = "dev.t3code-extras.apply";
// Tests point these at a temp folder and a fake launchctl, so they never touch the real agent.
const agentsDir = () => process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR ?? path.join(os.homedir(), "Library/LaunchAgents");
const launchctl = () => process.env.T3CODE_EXTRAS_LAUNCHCTL ?? "launchctl";
const plistPath = () => path.join(agentsDir(), `${LABEL}.plist`);
const domain = () => `gui/${process.getuid()}`;
// `launchctl print` exits with this code when the job is not loaded.
const NOT_LOADED = 113;

const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const string = (s) => `<string>${escapeXml(s)}</string>`;

// `command` is what launchd starts: the program that runs the tool (node, or T3 Code's own Electron binary with
// ELECTRON_RUN_AS_NODE=1, so no separate Node.js install is needed) in its sandbox (see sandbox.mjs).
export function plistXml({ command, environment = {}, watchPaths, logFile, label = LABEL }) {
  const variables = Object.entries(environment).map(([name, value]) => `<key>${escapeXml(name)}</key>${string(value)}`);
  const env = variables.length
    ? `\n  <key>EnvironmentVariables</key>\n  <dict>\n    ${variables.join("\n    ")}\n  </dict>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>
    ${command.map(string).join("\n    ")}
  </array>${env}
  <key>WatchPaths</key>
  <array>
    ${watchPaths.map(string).join("\n    ")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>120</integer>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key>${string("Standard")}
  <key>StandardOutPath</key>${string(logFile)}
  <key>StandardErrorPath</key>${string(logFile)}
</dict>
</plist>
`;
}

// true / false, or throws when launchd can't be asked: "unknown" must never count as "not loaded",
// or uninstall could restore apps while the job keeps patching them.
export function isLoaded() {
  const result = spawnSync(launchctl(), ["print", `${domain()}/${LABEL}`], { stdio: "ignore" });
  if (result.status === 0) return true;
  if (result.status === NOT_LOADED) return false;
  throw new Error(`cannot ask launchd about ${LABEL} (${result.error?.message ?? `exit ${result.status}`})`);
}

// The job for `script`: { spec, command, environment }. `tool`: the files the tool consists of.
export function describeJob({ script, tool = [script], apps, appDirs, runtime = process.execPath }) {
  const home = homeDir();
  // The home and the app folders are only set in tests; T3 Code's own variables are left to launchd.
  const environment = Object.fromEntries(
    ["ELECTRON_RUN_AS_NODE", "T3CODE_EXTRAS_HOME", "T3CODE_EXTRAS_APP_DIRS", "T3CODE_EXTRAS_NO_NOTIFY"]
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name]]),
  );
  const spec = sandboxProfile({
    runtime,
    tool,
    home,
    appDirs,
    apps: apps.map((app) => app.path),
    // With T3CODE_HOME set for all apps, install (run by T3 Code) sees it too.
    databases: [t3StateDatabase({}), t3StateDatabase()],
    marker: markerFile(home),
  });
  return { spec, command: [runtime, script, "apply", "--auto"], environment };
}

// Writes the job's file and loads it. The sandbox is tried first; where it can't work the job runs without
// it, as it did before there was one: extras that vanish with the next T3 Code update help nobody. Returns
// { file, unsandboxed: null, or why }.
export async function install({ script, tool, apps, appDirs }) {
  const file = plistPath();
  fs.mkdirSync(path.join(homeDir(), "apps"), { recursive: true });
  const { spec, command, environment } = describeJob({ script, tool, apps, appDirs });
  const unsandboxed = await sandboxProblem({ spec, command: [...command.slice(0, 2), "check-sandbox"], environment });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    plistXml({
      command: unsandboxed ? command : launchCommand(spec, markerFile(homeDir()), command),
      environment: unsandboxed ? { ...environment, [SANDBOX_ENV]: `off: ${unsandboxed}` } : environment,
      watchPaths: apps.flatMap((app) => [app.asar, app.infoPlist]),
      logFile: path.join(homeDir(), "apply.log"),
    }),
  );
  execFileSync("/usr/bin/plutil", ["-lint", "-s", file]);
  stop(); // a loaded job keeps its old settings until it is reloaded
  forgetFailures(homeDir());
  execFileSync(launchctl(), ["bootstrap", domain(), file]);
  return { file, unsandboxed };
}

// For `status`: "sandboxed", or "not sandboxed (why)".
export function sandboxStatus() {
  let job;
  try {
    job = JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath()], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return "not sandboxed (its file can't be read: run install)";
  }
  if (job.ProgramArguments?.[0] !== "/bin/sh") {
    const why = job.EnvironmentVariables?.[SANDBOX_ENV]?.replace(/^off: /, "");
    return `not sandboxed (${why ?? "set up by an older version: run install"})`;
  }
  const failure = readFailure(homeDir());
  // An empty marker without a note: the job is starting right now, or its last start failed a moment ago.
  if (!failure?.at) return "sandboxed";
  return `not sandboxed (it could not start in its sandbox on ${failure.at.slice(0, 10)}; run install to try again)`;
}

export function uninstall() {
  stop();
  fs.rmSync(plistPath(), { force: true });
}

// Loads the job again from its file, after `stop`.
export function start() {
  if (fs.existsSync(plistPath()) && !isLoaded()) execFileSync(launchctl(), ["bootstrap", domain(), plistPath()]);
}

// Unloads the job and waits until launchd reports it gone; throws if it stays loaded, so callers
// never restore apps while the job could patch them again. Its file stays, so the job is back at the next
// login even if whoever stopped it never gets to start it again.
export function stop() {
  if (!isLoaded()) return;
  const result = spawnSync(launchctl(), ["bootout", `${domain()}/${LABEL}`], { encoding: "utf8" });
  for (let waited = 0; isLoaded() && waited < 5000; waited += 250)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  if (isLoaded())
    throw new Error(`could not stop the launch agent ${LABEL}: ${result.stderr.trim() || `exit ${result.status}`}`);
}
