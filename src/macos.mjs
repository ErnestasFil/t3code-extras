// Everything macOS specific: finding T3 Code app bundles, Electron's asar integrity check, running
// processes and notifications. Windows and Linux are not supported yet.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "./fs.mjs";
import os from "node:os";
import path from "node:path";
import { PROGRAMS, isSandboxed, reportBlocked } from "./sandbox.mjs";

// T3CODE_EXTRAS_APP_DIRS (colon separated) replaces these, so tests never touch real apps.
export const appSearchDirs = () =>
  process.env.T3CODE_EXTRAS_APP_DIRS?.split(":") ?? ["/Applications", path.join(os.homedir(), "Applications")];

function plistValue(plistPath, key) {
  if (!fs.existsSync(plistPath)) return null;
  const result = run("plutil", ["-extract", key, "raw", plistPath], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

// Starts one of macOS's programs by its full path; one that the job's sandbox refuses is named in the log.
export function run(name, args, options) {
  const result = spawnSync(PROGRAMS[name], args, options);
  if (result.error) reportBlocked(`starting ${PROGRAMS[name]}`, result.error);
  return result;
}

// An app bundle path -> details, or null when it is not a T3 Code app.
export function describeApp(givenPath) {
  // One app, one path: folders ignore case and may be symlinks, and the app's state (lock, backups)
  // is keyed by its path, so every spelling must lead to the same one.
  let appPath;
  try {
    appPath = fs.realpathSync.native(givenPath);
  } catch {
    return null; // missing, a dangling link, or not readable
  }
  const infoPlist = path.join(appPath, "Contents/Info.plist");
  const asar = path.join(appPath, "Contents/Resources/app.asar");
  if (!fs.existsSync(asar) || !fs.existsSync(infoPlist)) return null;
  const bundleId = plistValue(infoPlist, "CFBundleIdentifier");
  if (!bundleId?.startsWith("com.t3tools.")) return null;
  const executable = plistValue(infoPlist, "CFBundleExecutable");
  return {
    path: appPath,
    name: path.basename(appPath, ".app"),
    asar,
    infoPlist,
    executable: executable ? path.join(appPath, "Contents/MacOS", executable) : null,
    electronFramework: path.join(appPath, "Contents/Frameworks/Electron Framework.framework/Electron Framework"),
  };
}

// Installed T3 Code Nightly apps. The patches are written against Nightly builds; other channels
// (stable, Alpha) can be patched explicitly with --app, features that don't fit are skipped.
export function findApps() {
  const apps = [];
  for (const dir of appSearchDirs()) {
    if (!fs.existsSync(dir)) continue;
    const names = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith("T3 Code") && n.includes("Nightly") && n.endsWith(".app"));
    for (const name of names.sort()) {
      const app = describeApp(path.join(dir, name));
      if (app) apps.push(app);
    }
  }
  return apps;
}

// ---- Electron asar integrity
// With the EnableEmbeddedAsarIntegrityValidation fuse on, Electron refuses to start when the SHA-256
// of the archive header differs from ElectronAsarIntegrity in Info.plist, so that value is updated
// together with the archive. Fuses are stored as one byte each after a fixed sentinel in the
// Electron Framework binary: "1" enabled, "0" disabled, "r" removed.
const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
const ASAR_INTEGRITY_FUSE_INDEX = 4;
const INTEGRITY_HASH_KEY = "ElectronAsarIntegrity.Resources/app\\.asar.hash";

export function asarIntegrityFuse(app) {
  if (!fs.existsSync(app.electronFramework)) return "unknown";
  const binary = fs.readFileSync(app.electronFramework);
  const at = binary.indexOf(FUSE_SENTINEL);
  if (at < 0 || binary.indexOf(FUSE_SENTINEL, at + 1) >= 0) return "unknown";
  const fuseCount = binary[at + FUSE_SENTINEL.length + 1];
  if (fuseCount <= ASAR_INTEGRITY_FUSE_INDEX) return "off";
  const value = String.fromCharCode(binary[at + FUSE_SENTINEL.length + 2 + ASAR_INTEGRITY_FUSE_INDEX]);
  if (value === "1") return "on";
  return value === "0" || value === "r" ? "off" : "unknown";
}

export const readIntegrityHash = (plistPath) => plistValue(plistPath, INTEGRITY_HASH_KEY);

// A verified copy of Info.plist with a new header hash, next to the original (same folder, so it
// can replace it with one rename). The caller swaps it in or deletes it.
export function stageIntegrityHash(plistPath, hash) {
  const staged = path.join(path.dirname(plistPath), `.Info.plist.t3code-extras-${process.pid}.tmp`);
  fs.copyFileSync(plistPath, staged);
  try {
    execFileSync(PROGRAMS.plutil, ["-replace", INTEGRITY_HASH_KEY, "-string", hash, staged]);
    if (readIntegrityHash(staged) !== hash) throw new Error("Info.plist hash update did not verify");
    return staged;
  } catch (error) {
    fs.rmSync(staged, { force: true });
    throw error;
  }
}

// ---- processes
// Every process: [{ pid, ppid, startedAt, command }]. `ps` instead of `pgrep`: pgrep skips its own
// ancestors, and this tool often runs inside T3 Code.
export function processTable() {
  const result = run("ps", ["-axo", "pid=,ppid=,pgid=,tpgid=,lstart=,command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  return result.status === 0 ? parseProcessTable(result.stdout) : [];
}

// `ps -axo pid=,ppid=,pgid=,tpgid=,lstart=,command=` output
// -> [{ pid, ppid, pgid, tpgid, startedAt, command }]. tpgid is the foreground process group of the
// process's terminal (0 without one): it tells a shell running a command from one at its prompt.
export const parseProcessTable = (psOutput) =>
  psOutput
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      tpgid: Number(m[4]),
      startedAt: Date.parse(m[5]),
      command: m[6],
    }));

// T3 Code processes, without this tool itself: it may run on T3 Code's own Electron binary.
export const runningProcesses = (app, table = processTable()) => appProcesses(table, app, process.pid);

// The processes of `app` in a process table, except `selfPid` and anything running this tool.
export function appProcesses(table, app, selfPid) {
  const prefix = `${app.path}/Contents/`;
  return table.filter((p) => p.command.startsWith(prefix) && p.pid !== selfPid && !p.command.includes("t3code-extras"));
}

// Can this process create files inside the app bundle? macOS "App Management" privacy settings
// can block it for processes that are not allowed to modify other apps.
export function bundleWriteError(app) {
  const probe = path.join(path.dirname(app.asar), `.t3code-extras-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, "");
    return null;
  } catch (error) {
    return error.code ?? error.message;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

export function notify(title, text) {
  if (process.env.T3CODE_EXTRAS_NO_NOTIFY) return;
  const quote = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const script = `display notification ${quote(text)} with title ${quote(title)}`;
  const result = run("osascript", ["-e", script], { encoding: "utf8" });
  if (isSandboxed() && result.status) console.error(`the notification could not be shown: ${result.stderr.trim()}`);
}

// `display dialog`'s answer ("button returned:Later, gave up:false") -> the button, or null when
// it gave up (no answer in time) or anything else came back.
export function parseDialogAnswer(output) {
  const text = String(output ?? "");
  if (/gave up:true/.test(text)) return null;
  return text.match(/button returned:([^,\n]*)/)?.[1]?.trim() || null;
}

// The AppleScript of a dialog with `buttons`; `safe` is the default button (what Return picks), so a
// Return typed into another app as the dialog comes up can never pick a risky button.
export function dialogScript(title, text, buttons, { safe, timeoutSeconds }) {
  const quote = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  if (!buttons.includes(safe)) throw new Error("the default button must be one of the buttons");
  return [
    "activate",
    `display dialog ${quote(text)} with title ${quote(title)} buttons {${buttons.map(quote).join(", ")}} default button ${quote(safe)} giving up after ${Math.round(timeoutSeconds)}`,
  ];
}

// Shows that dialog; returns the button clicked, or null when nobody answered within
// `timeoutSeconds` (or it could not be shown). Blocks until then.
export function askDialog(title, text, buttons, { safe, timeoutSeconds = 300 } = {}) {
  if (process.env.T3CODE_EXTRAS_NO_NOTIFY) return null;
  const script = dialogScript(title, text, buttons, { safe, timeoutSeconds });
  const result = run(
    "osascript",
    script.flatMap((line) => ["-e", line]),
    {
      encoding: "utf8",
      timeout: (timeoutSeconds + 30) * 1000,
    },
  );
  if (isSandboxed() && result.status) console.error(`the question could not be shown: ${result.stderr.trim()}`);
  return result.status === 0 ? parseDialogAnswer(result.stdout) : null;
}
