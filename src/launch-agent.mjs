// A per-user launch agent re-applies the patches after T3 Code updates itself. An update replaces
// app.asar, which drops the patches; launchd starts `t3code-extras apply --auto` when the archive
// changes (WatchPaths), at login (RunAtLoad), and every two minutes as a safety net, because
// WatchPaths can miss a bundle that is swapped while the Mac is asleep or before login.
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

// `runtime` is the program that runs the tool: node, or T3 Code's own Electron binary with
// ELECTRON_RUN_AS_NODE=1 (so no separate Node.js install is needed).
export function plistXml({ runtime, runAsNode, script, watchPaths, logFile }) {
  const environment = runAsNode
    ? `\n  <key>EnvironmentVariables</key>\n  <dict><key>ELECTRON_RUN_AS_NODE</key>${string("1")}</dict>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${string(runtime)}
    ${string(script)}
    ${string("apply")}
    ${string("--auto")}
  </array>${environment}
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

export function install({ script, apps }) {
  const file = plistPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    plistXml({
      runtime: process.execPath,
      runAsNode: process.env.ELECTRON_RUN_AS_NODE === "1",
      script,
      watchPaths: apps.flatMap((app) => [app.asar, app.infoPlist]),
      logFile: path.join(homeDir(), "apply.log"),
    }),
  );
  execFileSync("plutil", ["-lint", "-s", file]);
  stop(); // a loaded job keeps its old settings until it is reloaded
  execFileSync(launchctl(), ["bootstrap", domain(), file]);
  return file;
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
