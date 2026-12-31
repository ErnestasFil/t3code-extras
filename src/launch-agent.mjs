// A per-user launch agent re-applies the patches after T3 Code updates itself. An update replaces
// app.asar, which drops the patches. launchd starts `t3code-extras apply --auto`:
//   - when the app or the settings change (WatchPaths; also when the whole bundle is replaced by a rename),
//   - at login (RunAtLoad),
//   - once an hour, because WatchPaths can miss a bundle that is swapped while the Mac is asleep or before login.
//     StartCalendarInterval, not StartInterval: a time that passed while the Mac slept is made up for on wake.
//   - while a run left something for later, such as a restart that has to wait: every two minutes (PathState on the
//     file in look-again.mjs; the shell in sandbox.mjs spaces the runs).
// launchd forgets a change that comes while the job runs, so a run checks that itself at its end (see apply in cli.mjs).
// A start always comes at least ThrottleInterval after the last one, also for WatchPaths: so it stays short.
//
// It runs in a sandbox (see sandbox.mjs), unless that doesn't work on this Mac.
//
// It runs at normal priority (ProcessType Standard, no LowPriorityIO). As a Background job macOS
// keeps it on the efficiency cores with throttled disk access, and the re-apply after an update took
// minutes instead of seconds: long enough for the user to reopen T3 Code before the patch landed,
// and get the unpatched app. A run with nothing to do stays cheap at any priority: it compares
// the bundle with the last apply, or with the last failed one, and exits without reading the
// archive (see apply in patcher.mjs). A failure is tried again only after an update.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "./fs.mjs";
import os from "node:os";
import path from "node:path";
import { homeDir } from "./state.mjs";
import { sandboxProblem } from "./sandbox-check.mjs";
import { isWaiting, lookAgainFile, setLookAgain } from "./look-again.mjs";
import {
  SANDBOX_ENV,
  SANDBOX_EXEC,
  forgetFailures,
  launchCommand,
  markerFile,
  readFailure,
  sandboxProfile,
} from "./sandbox.mjs";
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
export function plistXml({ command, environment = {}, watchPaths, againFile, logFile, label = LABEL, throttle = 30 }) {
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
  <key>StartCalendarInterval</key>
  <dict><key>Minute</key><integer>17</integer></dict>
  <key>KeepAlive</key>
  <dict><key>PathState</key><dict><key>${escapeXml(againFile)}</key><true/></dict></dict>
  <key>ThrottleInterval</key><integer>${throttle}</integer>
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
  const home = homeDir();
  // The settings too: "Restart T3 Code" can be switched on while a restart is due.
  const watchPaths = [...apps.flatMap((app) => [app.asar, app.infoPlist]), path.join(home, "config.json")];
  fs.writeFileSync(
    file,
    plistXml({
      // The app itself for the shell: when it is moved into place, only its own change time is new.
      command: launchCommand({
        spec: unsandboxed ? null : spec,
        home,
        watched: [...apps.map((app) => app.path), ...watchPaths],
        command,
      }),
      environment: unsandboxed ? { ...environment, [SANDBOX_ENV]: `off: ${unsandboxed}` } : environment,
      watchPaths,
      againFile: lookAgainFile(home),
      logFile: path.join(home, "apply.log"),
    }),
  );
  execFileSync("/usr/bin/plutil", ["-lint", "-s", file]);
  stop(); // a loaded job keeps its old settings until it is reloaded
  forgetFailures(home);
  setLookAgain(home, null);
  execFileSync(launchctl(), ["bootstrap", domain(), file]);
  return { file, unsandboxed };
}

// The job's file, or null when it can't be read.
function readJob() {
  try {
    return JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath()], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return null;
  }
}

// For `status`: when the job starts.
export function scheduleStatus() {
  const job = readJob();
  if (!job) return "unknown (its file can't be read: run install)";
  if (job.StartInterval) return "every two minutes (set up by an older version: run install)";
  return `when T3 Code or a setting changes, at login and once an hour${
    isWaiting(homeDir()) ? "; now every two minutes, because something waits (see apply.log)" : ""
  }`;
}

// For `status`: "sandboxed", or "not sandboxed (why)".
export function sandboxStatus() {
  const job = readJob();
  if (!job) return "not sandboxed (its file can't be read: run install)";
  if (!job.ProgramArguments?.includes(SANDBOX_EXEC)) {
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
  setLookAgain(homeDir(), null);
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
