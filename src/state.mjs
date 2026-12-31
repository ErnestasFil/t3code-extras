// Where t3code-extras keeps its own files (never inside the app bundle):
//   ~/.t3code-extras/                    (T3CODE_EXTRAS_HOME overrides it, used by tests)
//     t3code-extras.mjs                  the installed tool, run by the launch agent
//     apply.log                          launch agent output
//     apps/look-again                    there while something waits (see look-again.mjs)
//     apps/<app-id>/state.json           what was applied to that app, last error, ...
//     apps/<app-id>/backups/             original app.asar (and Info.plist) per app version
import crypto from "node:crypto";
import fs from "./fs.mjs";
import os from "node:os";
import path from "node:path";

export const homeDir = () => process.env.T3CODE_EXTRAS_HOME ?? path.join(os.homedir(), ".t3code-extras");

// Several T3 Code apps share one bundle id, so apps are told apart by their path.
export function appId(appPath) {
  const slug = path
    .basename(appPath, ".app")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  const hash = crypto.createHash("sha256").update(path.resolve(appPath)).digest("hex").slice(0, 8);
  return `${slug}-${hash}`;
}

export function appStore(appPath) {
  const dir = path.join(homeDir(), "apps", appId(appPath));
  const stateFile = path.join(dir, "state.json");
  const backupDir = path.join(dir, "backups");

  const load = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      return {};
    }
  };
  const save = (changes) => writeJsonAtomic(stateFile, { ...load(), ...changes, updatedAt: new Date().toISOString() });

  const backup = (version) => {
    const archive = path.join(backupDir, `${version}-app.asar`);
    const infoPlist = path.join(backupDir, `${version}-Info.plist`);
    return { archive, checksum: `${archive}.sha256`, infoPlist, infoPlistChecksum: `${infoPlist}.sha256` };
  };

  // Keeps the backup of `currentVersion` and the newest other one (to revert right after an update).
  // Also removes backups set aside as damaged or replaced, and copies left by an interrupted run.
  const pruneBackups = (currentVersion) => {
    if (!fs.existsSync(backupDir)) return [];
    for (const file of fs.readdirSync(backupDir).filter((f) => /\.(replaced-\d+|tmp-\d+)$/.test(f))) {
      const owner = Number(file.match(/\.tmp-(\d+)$/)?.[1]);
      if (owner !== process.pid) fs.rmSync(path.join(backupDir, file), { force: true });
    }
    const versions = fs
      .readdirSync(backupDir)
      .filter((f) => f.endsWith("-app.asar"))
      .map((f) => ({ version: f.slice(0, -"-app.asar".length), mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .map((b) => b.version);
    const keep = new Set([currentVersion, versions.find((v) => v !== currentVersion)]);
    const removed = versions.filter((v) => !keep.has(v));
    for (const version of removed) for (const file of Object.values(backup(version))) fs.rmSync(file, { force: true });
    return removed;
  };

  // One run per app at a time: the launch agent and a manual run can overlap. The lock is a folder
  // (mkdir is atomic) holding its owner's pid and a token. It is taken over only when its owner
  // process is gone, never because it is old: a run can legitimately last across laptop sleep.
  // Taking over is itself serialized by a second, short-lived lock folder, so two runs finding the
  // same dead owner can't both get in.
  const withLock = async (fn) => {
    const lock = path.join(dir, ".lock");
    const reclaim = path.join(dir, ".lock-reclaim");
    const ownerFile = path.join(lock, "owner.json");
    const me = { pid: process.pid, token: crypto.randomUUID() };
    const readOwner = () => {
      try {
        return JSON.parse(fs.readFileSync(ownerFile, "utf8"));
      } catch {
        return null;
      }
    };
    const take = () => {
      fs.mkdirSync(lock);
      fs.writeFileSync(ownerFile, JSON.stringify(me));
    };
    const busy = () => Object.assign(new Error(`another run is in progress (${lock})`), { code: "LOCKED" });
    const abandoned = () => {
      const owner = readOwner();
      // No owner file yet: another run created the folder a moment ago and is about to write it.
      if (!owner) return Date.now() - fs.statSync(lock).mtimeMs >= 10_000;
      return !isRunning(owner.pid);
    };
    fs.mkdirSync(dir, { recursive: true });
    try {
      take();
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!abandoned()) throw busy();
      // Taking over takes milliseconds; a reclaim folder older than a minute is left from a crash.
      if (fs.existsSync(reclaim) && Date.now() - fs.statSync(reclaim).mtimeMs > 60_000)
        fs.rmSync(reclaim, { recursive: true, force: true });
      try {
        fs.mkdirSync(reclaim);
      } catch {
        throw busy(); // another run is taking over right now
      }
      try {
        if (!abandoned()) throw busy(); // checked again: it may have been taken over meanwhile
        fs.rmSync(lock, { recursive: true, force: true });
        take();
      } finally {
        fs.rmSync(reclaim, { recursive: true, force: true });
      }
    }
    try {
      return await fn();
    } finally {
      if (readOwner()?.token === me.token) fs.rmSync(lock, { recursive: true, force: true });
    }
  };

  return { dir, backupDir, load, save, backup, pruneBackups, withLock };
}

// Signal 0 checks whether a process exists without affecting it (EPERM: exists, not ours).
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Every app this tool has state for (also apps patched with --app outside the usual folders):
// [{ dir, appPath }]. appPath is null when the state file can't be read; such a folder may still
// hold backups, so callers must not delete it blindly.
export function knownApps() {
  const appsDir = path.join(homeDir(), "apps");
  if (!fs.existsSync(appsDir)) return [];
  const folders = fs.readdirSync(appsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  return folders.map(({ name }) => {
    const dir = path.join(appsDir, name);
    try {
      const appPath = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).app;
      return { dir, appPath: typeof appPath === "string" ? appPath : null };
    } catch {
      return { dir, appPath: null };
    }
  });
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (data) => hash.update(data))
      .on("end", () => resolve(hash.digest("hex")));
  });
}
