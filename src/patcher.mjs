// Applies and reverts the patches on one T3 Code app.
//
// Safety rules:
//   - The original app.asar and Info.plist of every app version are backed up with their SHA-256
//     before the first change. Rebuilds always start from that backup, never from a patched archive,
//     and a backup is checked byte for byte every time it is used.
//   - Every feature locates its patch site in the original code and is self-tested before anything
//     is written. Features patching the same file are applied one after another, in order. A feature
//     that can't be located (T3 Code changed) is skipped; the others still apply. One that T3 Code
//     does by itself now is not needed: nothing is patched for it, and that is no problem.
//   - The archive and Info.plist (its integrity hash) change together: both new files are prepared
//     and verified next to the originals, then swapped in with renames. If anything fails, the
//     previous files are put back, so the app is never left with an archive and a hash that don't
//     match (Electron would refuse to start). If putting them back fails too, the previous files are
//     kept and the next run repairs the app.
//   - Nothing is written when the app changed since the run started (e.g. an update landing).
//
// A feature is { id, title, findTarget(archive, notes) -> relPath, build(source, context) -> { code, report } }
// (context: { archive, relPath, notes, built: ids of the features built before it, ... }; what a lookup adds
// to `notes` ends up in the report; see src/features/). Instead of `code`, build may return
// { notNeeded: "why, in a few words" }: this T3 Code build does by itself what the feature adds. Only on certain
// evidence; when unclear it throws. A patched file ends with a marker naming its features and the code hash.
import fs from "./fs.mjs";
import path from "node:path";
import { headerHash, openArchive, readHeader, verifyArchive, writeArchive } from "./archive.mjs";
import { build } from "./build-info.mjs";
import * as macos from "./macos.mjs";
import { mainProcess, runsOldCode } from "./restart.mjs";
import { isSandboxed, plainMessage } from "./sandbox.mjs";
import { appStore, sha256File } from "./state.mjs";

export const markerFor = (featureIds, codeHash = build.codeHash) =>
  `/*t3code-extras:${featureIds.join("+")}:${codeHash}*/`;
const MARKER_PATTERN = /\/\*t3code-extras:([\w+-]+):([0-9a-f]+)\*\/\s*$/;
// How much of each file's end is scanned for a marker; longer markers are refused when writing.
const MARKER_SCAN_BYTES = 4096;
const MAX_MARKER_LENGTH = 1024;
const SCRIPT_FILE = /\.(m?js|cjs)$/;

export function appVersion(archive) {
  return String(JSON.parse(archive.readText("package.json")).version);
}

// Which files of the archive carry a t3code-extras marker, found by scanning the end of every
// script. This does not depend on today's feature definitions, so patches made by older versions
// of the tool (or by features that no longer exist) are found too.
export function inspect(archivePath) {
  const archive = openArchive(archivePath);
  const patchedFiles = {};
  for (const relPath of archive.files().filter((p) => SCRIPT_FILE.test(p))) {
    const match = MARKER_PATTERN.exec(archive.readTailText(relPath, MARKER_SCAN_BYTES));
    if (match) patchedFiles[relPath] = { features: match[1].split("+"), codeHash: match[2] };
  }
  const markers = Object.values(patchedFiles);
  return {
    version: appVersion(archive),
    patched: markers.length > 0,
    current: markers.length > 0 && markers.every((m) => m.codeHash === build.codeHash),
    features: [...new Set(markers.flatMap((m) => m.features))],
    patchedFiles,
  };
}

// Locates, builds and self-tests every feature on `archivePath` (an unpatched archive).
// Returns { built, skipped, notNeeded, files }: per-feature results and the patched files to write. A
// feature that works only in part on this build says so in its `warnings` (plan, apply.log and status).
export async function buildFeatures(archivePath, features, context = {}) {
  const archive = openArchive(archivePath);
  const outputs = new Map(); // relPath -> { code, features }
  const built = [];
  const skipped = [];
  const notNeeded = [];
  for (const feature of features) {
    try {
      // Lines about places found with clues missing (see `agree` in features/lookups.mjs).
      const notes = [];
      const relPath = feature.findTarget(archive, notes);
      const previous = outputs.get(relPath);
      const source = previous?.code ?? archive.readText(relPath);
      if (!previous && MARKER_PATTERN.test(source)) throw new Error(`${relPath} is already patched`);
      const featureIds = [...(previous?.features ?? []), feature.id];
      if (markerFor(featureIds).length > MAX_MARKER_LENGTH) throw new Error(`too many features patch ${relPath}`);
      // `built`, `notNeeded`: the features so far, for a feature that depends on them (settings).
      const result = await feature.build(source, {
        ...context,
        archive,
        relPath,
        notes,
        built: built.map((b) => b.feature.id),
        notNeeded: notNeeded.map((n) => n.feature.id),
      });
      if (result.notNeeded) {
        notNeeded.push({ feature, reason: result.notNeeded });
        continue;
      }
      outputs.set(relPath, { code: result.code, features: featureIds });
      built.push({ feature, relPath, report: [...(result.report ?? []), ...notes], warnings: result.warnings ?? [] });
    } catch (error) {
      skipped.push({ feature, reason: error.message.split("\n")[0] });
    }
  }
  const files = [...outputs].map(([relPath, output]) => ({
    relPath,
    features: output.features,
    code: `${output.code}\n${markerFor(output.features)}\n`,
  }));
  return { built, skipped, notNeeded, files };
}

// Writes a patched copy of `sourcePath` to `destPath` and verifies it. Returns its header hash.
export function writePatchedArchive(sourcePath, destPath, files) {
  const replacements = new Map(files.map((f) => [f.relPath, Buffer.from(f.code, "utf8")]));
  const originalHeader = readHeader(sourcePath).header;
  writeArchive(sourcePath, destPath, replacements);
  verifyArchive(destPath, replacements, originalHeader, sourcePath);
  return headerHash(destPath);
}

// ---- the app bundle: integrity, change detection, swapping files in
const tempPath = (file, label) => path.join(path.dirname(file), `.${path.basename(file)}.t3code-extras-${label}`);
const rollbackPaths = (app) => ({
  asar: tempPath(app.asar, "previous"),
  infoPlist: tempPath(app.infoPlist, "previous"),
});

// Identity of the archive and Info.plist: a replaced or rewritten file has another inode, size or mtime.
function bundleFacts(app) {
  const facts = (file) => {
    const { ino, size, mtimeMs } = fs.statSync(file);
    return { ino, size, mtimeMs };
  };
  return { asar: facts(app.asar), infoPlist: facts(app.infoPlist) };
}

const sameFile = (a, b) => a?.ino === b?.ino && a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;
const sameBundle = (a, b) => sameFile(a?.asar, b?.asar) && sameFile(a?.infoPlist, b?.infoPlist);

const changedError = () =>
  new Error("the app changed while working on it (an update?); nothing was written, try again");

function assertUnchanged(app, before) {
  if (!sameBundle(bundleFacts(app), before)) throw changedError();
}

// null when Electron will accept the archive, otherwise what is wrong.
export function integrityProblem(app) {
  const fuse = macos.asarIntegrityFuse(app);
  const plistHash = macos.readIntegrityHash(app.infoPlist);
  if (fuse === "off") return null;
  if (fuse === "unknown") return plistHash === null ? null : "cannot read Electron's asar integrity setting";
  if (plistHash === null) return "the asar integrity check is on but Info.plist has no hash";
  return plistHash === headerHash(app.asar) ? null : "Info.plist's hash does not match app.asar";
}

// Is the app another one than the last apply left or gave up on?
export function changedSinceApply(app) {
  const { bundle, failedFor } = appStore(app.path).load();
  try {
    const now = bundleFacts(app);
    return !sameBundle(bundle, now) && !sameBundle(failedFor?.bundle, now);
  } catch {
    return true; // half of it is there: it is being replaced
  }
}

// Swaps staged files in: { asar?, infoPlist? } (paths next to the originals). The previous files are
// kept as a hard link / copy until both renames succeeded and put back if one fails. If putting them
// back fails too, they stay for repairInterruptedSwap and the error says so.
function swapIn(app, staged, before) {
  const rollback = rollbackPaths(app);
  assertUnchanged(app, before);
  for (const file of Object.values(rollback)) fs.rmSync(file, { force: true });
  if (staged.asar) {
    fs.linkSync(app.asar, rollback.asar);
    // The link must be the very file that was checked, not an update swapped in since.
    if (fs.statSync(rollback.asar).ino !== before.asar.ino) {
      fs.rmSync(rollback.asar, { force: true });
      throw changedError();
    }
  }
  if (staged.infoPlist) fs.copyFileSync(app.infoPlist, rollback.infoPlist);
  let keepRollback = false;
  try {
    if (staged.asar) {
      fs.chmodSync(staged.asar, fs.statSync(app.asar).mode & 0o777);
      fs.renameSync(staged.asar, app.asar);
    }
    if (staged.infoPlist) fs.renameSync(staged.infoPlist, app.infoPlist);
  } catch (error) {
    try {
      if (staged.asar && fs.existsSync(rollback.asar)) fs.renameSync(rollback.asar, app.asar);
      if (staged.infoPlist && fs.existsSync(rollback.infoPlist)) fs.renameSync(rollback.infoPlist, app.infoPlist);
    } catch (restoreError) {
      keepRollback = true;
      throw new Error(
        `${error.message}; putting the previous files back failed too (${restoreError.message}); the next run repairs the app`,
      );
    }
    throw error;
  } finally {
    if (!keepRollback) for (const file of Object.values(rollback)) fs.rmSync(file, { force: true });
  }
}

// Prepares the new files with `stage(staged)` (it fills { asar?, infoPlist? }), swaps them in, and
// removes whatever was staged if anything fails on the way.
async function installStaged(app, before, stage) {
  const staged = {};
  try {
    await stage(staged);
    swapIn(app, staged, before);
  } finally {
    for (const file of Object.values(staged)) fs.rmSync(file, { force: true });
  }
}

// A swap cut short by a crash, power loss or a failed rollback leaves the previous files behind.
// If the archive and its hash no longer match, they go back: the previous archive when it matches
// the current Info.plist, the previous Info.plist when it matches the current archive.
function repairInterruptedSwap(app, log) {
  const rollback = rollbackPaths(app);
  const leftovers = Object.values(rollback).some((file) => fs.existsSync(file));
  if (!leftovers) return;
  if (integrityProblem(app)) {
    const plistHash = macos.readIntegrityHash(app.infoPlist);
    if (fs.existsSync(rollback.asar) && plistHash !== null && headerHash(rollback.asar) === plistHash) {
      fs.renameSync(rollback.asar, app.asar);
      log(`Repaired an interrupted change of ${app.name}: the previous archive is back`);
    } else if (
      fs.existsSync(rollback.infoPlist) &&
      macos.readIntegrityHash(rollback.infoPlist) === headerHash(app.asar)
    ) {
      fs.renameSync(rollback.infoPlist, app.infoPlist);
      log(`Repaired an interrupted change of ${app.name}: the previous Info.plist is back`);
    }
  }
  if (!integrityProblem(app)) for (const file of Object.values(rollback)) fs.rmSync(file, { force: true });
}

// ---- backups
const firstWord = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split(/\s+/)[0] : null);
const writeChecksum = (file, sha) => fs.writeFileSync(`${file}.sha256`, `${sha}  ${path.basename(file)}\n`);

// Returns a problem description, or null when the backup is a complete, unpatched original of
// `version`. Info.plist, when backed up, must match its checksum (and the archive, when the app
// uses the asar integrity check).
async function backupProblem(backup, version, needsInfoPlist) {
  const expected = firstWord(backup.checksum);
  if (!fs.existsSync(backup.archive) || !expected) return `no backup of version ${version}`;
  if ((await sha256File(backup.archive)) !== expected) return "the backup is damaged (checksum mismatch)";
  const check = inspect(backup.archive);
  if (check.patched) return "the backup is patched";
  if (check.version !== version) return `the backup is version ${check.version}`;
  const hasInfoPlist = fs.existsSync(backup.infoPlist);
  if (needsInfoPlist && !hasInfoPlist) return "the backup has no Info.plist";
  if (hasInfoPlist && (await sha256File(backup.infoPlist)) !== firstWord(backup.infoPlistChecksum))
    return "the backed-up Info.plist is damaged (checksum mismatch)";
  if (needsInfoPlist && macos.readIntegrityHash(backup.infoPlist) !== headerHash(backup.archive))
    return "the backed-up Info.plist does not belong to the backed-up archive";
  return null;
}

// Backs up the unpatched app. The archive backup is reused only when its bytes match; Info.plist is
// copied every time (the app is unpatched now, so its Info.plist is the original). The archive's
// checksum file is written last: a backup counts as complete only once it exists.
async function writeBackup(store, backup, app, originalSha, log) {
  fs.mkdirSync(store.backupDir, { recursive: true });
  fs.copyFileSync(app.infoPlist, backup.infoPlist);
  writeChecksum(backup.infoPlist, await sha256File(backup.infoPlist));
  const reusable =
    fs.existsSync(backup.archive) &&
    firstWord(backup.checksum) === originalSha &&
    (await sha256File(backup.archive)) === originalSha;
  if (reusable) return;
  if (fs.existsSync(backup.archive)) {
    // Damaged, or the same version number with different bytes (a re-released build). The app is
    // unpatched right now, so the new backup comes from the real original.
    fs.rmSync(backup.archive, { force: true });
    log(`The old backup ${path.basename(backup.archive)} did not match and was replaced`);
  }
  fs.rmSync(backup.checksum, { force: true });
  const tmp = `${backup.archive}.tmp-${process.pid}`;
  fs.copyFileSync(app.asar, tmp);
  if ((await sha256File(tmp)) !== originalSha) {
    fs.rmSync(tmp, { force: true });
    throw new Error("the backup copy does not match the original");
  }
  fs.renameSync(tmp, backup.archive);
  writeChecksum(backup.archive, originalSha);
  log(`Backup of the original saved to ${backup.archive}`);
}

// ---- apply
// What an install nobody asked for looks at first, without changing anything or taking the lock: this
// version's features built for the app as it is now, and `lost`, the ids of the features it has that
// this version can't add to this T3 Code build (one T3 Code does by itself now is not lost). `apply` takes the
// result as `prebuilt`: building takes the longest by far, so it isn't done twice.
export async function prebuild(app, features, { log = () => {} } = {}) {
  const current = inspect(app.asar);
  if (current.current) return { lost: [] };
  const writeError = macos.bundleWriteError(app);
  if (writeError)
    throw new Error(
      `cannot write into the app (${writeError}). Allow T3 Code in System Settings > Privacy & Security > App Management`,
    );
  const backup = appStore(app.path).backup(current.version);
  const source = current.patched ? backup.archive : app.asar;
  if (!fs.existsSync(source)) throw new Error(`no backup of version ${current.version}`);
  const originalSha = current.patched ? firstWord(backup.checksum) : await sha256File(source);
  const result = await buildFeatures(source, features, { log });
  const there = new Set([...result.built, ...result.notNeeded].map((f) => f.feature.id));
  return { ...result, originalSha, lost: current.features.filter((id) => !there.has(id)) };
}

// settle: options for waitUntilSettled (tests use short times). respectPause: leave an app alone that
// was reverted (as `auto` does). prebuilt: from `prebuild`, used when it was built from the same original.
export async function apply(
  app,
  features,
  { auto = false, respectPause = auto, prebuilt = null, log = console.log, settle } = {},
) {
  const store = appStore(app.path);
  return store.withLock(async () => {
    if (!fs.existsSync(app.asar)) throw new Error(`archive not found: ${app.asar}`);
    if (auto) await waitUntilSettled(app.asar, settle);
    repairInterruptedSwap(app, log); // also while paused: a half-done revert must not stay broken
    const state = store.load();
    if (respectPause && state.disabled) return { status: "disabled" };
    if (state.app !== app.path) store.save({ app: app.path }); // lets uninstall find apps patched with --app

    const before = bundleFacts(app);
    // Fast path for the launch agent: nothing changed since the last apply.
    const unchanged = sameBundle(state.bundle, before);
    if (auto && unchanged && state.codeHash === build.codeHash && state.patched) return { status: "current" };
    // The same failure again (same bundle, same code): not rebuilt or notified on every run.
    // A T3 Code update, an extras update, or a manual apply tries again.
    if (
      auto &&
      state.failedFor &&
      state.failedFor.codeHash === build.codeHash &&
      sameBundle(state.failedFor.bundle, before)
    )
      return { status: "failed-before" };

    const current = inspect(app.asar);
    const version = current.version;
    const fail = (message) => {
      store.save({
        lastError: `${new Date().toISOString()} ${version}: ${message}`,
        failedFor: { bundle: before, codeHash: build.codeHash },
      });
      return { status: "failed", version, error: message };
    };
    const fuse = macos.asarIntegrityFuse(app);
    const plistHash = macos.readIntegrityHash(app.infoPlist);
    const usesIntegrity = fuse === "on";
    // An unreadable fuse is only acceptable when Info.plist has no hash: then there is nothing for
    // Electron to check against.
    if (fuse === "unknown" && plistHash !== null)
      return fail("cannot read Electron's asar integrity setting; refusing to patch (the app might not start)");
    if (usesIntegrity && plistHash === null)
      return fail("Electron's asar integrity check is on but Info.plist has no hash; refusing to patch");

    if (current.current) {
      // Our current patch is in place; make sure Electron will also accept it.
      if (usesIntegrity && plistHash !== headerHash(app.asar)) {
        await installStaged(app, before, (staged) => {
          staged.infoPlist = macos.stageIntegrityHash(app.infoPlist, headerHash(app.asar));
        });
        log(`Repaired the integrity hash of ${app.name}`);
      }
      const facts = { bundle: bundleFacts(app), version, patched: true, codeHash: build.codeHash };
      store.save({ ...facts, disabled: false, lastError: null });
      return { status: "current", version };
    }
    log(`${current.patched ? "Updating" : "Applying"} t3code-extras ${build.codeHash} on ${app.name} ${version}`);

    const writeError = macos.bundleWriteError(app);
    if (writeError)
      return fail(
        `cannot write into the app (${writeError}). Allow your terminal in System Settings > Privacy & Security > App Management, then run ${isSandboxed() ? "install again (or the background job's sandbox blocked it)" : "it again"}.`,
      );

    // The source is always an original archive: the app itself, or its backup when already patched.
    const backup = store.backup(version);
    let source = app.asar;
    let originalSha;
    if (current.patched) {
      const problem = await backupProblem(backup, version, usesIntegrity);
      if (problem) return fail(`cannot rebuild: ${problem}`);
      source = backup.archive;
      originalSha = firstWord(backup.checksum);
    } else {
      if (usesIntegrity && plistHash !== headerHash(app.asar))
        return fail("Info.plist's hash does not match the unpatched app.asar; reinstall T3 Code");
      originalSha = await sha256File(app.asar);
    }

    const { built, skipped, notNeeded, files } =
      prebuilt?.files && prebuilt.originalSha === originalSha
        ? prebuilt
        : await buildFeatures(source, features, { log });
    for (const b of built) {
      for (const line of b.report) log(`  ${b.feature.id}: ${line}`);
      for (const line of b.warnings) log(`  ${b.feature.id}: WARNING: ${line}`);
    }
    for (const s of skipped) log(`  ${s.feature.id}: skipped (${s.reason})`);
    for (const n of notNeeded) log(`  ${n.feature.id}: not needed (${n.reason})`);
    if (files.length === 0) return fail("no feature could be applied to this T3 Code version");

    try {
      assertUnchanged(app, before);
      if (!current.patched) await writeBackup(store, backup, app, originalSha, log);
      for (const removed of store.pruneBackups(version)) log(`Removed the backup of ${removed}`);
      await installStaged(app, before, (staged) => {
        staged.asar = tempPath(app.asar, `${process.pid}.tmp`);
        fs.rmSync(staged.asar, { force: true });
        const newHash = writePatchedArchive(source, staged.asar, files);
        if (usesIntegrity) staged.infoPlist = macos.stageIntegrityHash(app.infoPlist, newHash);
      });
    } catch (error) {
      return fail(plainMessage(error));
    }

    store.save({
      bundle: bundleFacts(app),
      version,
      patched: true,
      disabled: false,
      codeHash: build.codeHash,
      appliedAt: new Date().toISOString(),
      originalSha256: originalSha,
      lastError: null,
      failedFor: null,
      warnings: built.flatMap((b) => b.warnings.map((line) => `${b.feature.id}: ${line}`)),
      skipped: skipped.map((s) => `${s.feature.id}: ${s.reason}`),
      notNeeded: notNeeded.map((n) => `${n.feature.id} (${n.reason})`),
    });
    // T3 Code's main process started before the new archive: it runs the old code. Leftover helpers
    // of a closed T3 Code don't count (the same test as status and the automatic restart).
    const running = runsOldCode(mainProcess(app, macos.processTable()), fs.statSync(app.asar).mtimeMs);
    const updated = state.version !== undefined && state.version !== version;
    return { status: "applied", version, built, skipped, notNeeded, running, updated };
  });
}

// After a T3 Code update the archive may still be being written; wait until it stops changing.
export async function waitUntilSettled(file, { timeoutMs = 3 * 60 * 1000, pollMs = 5000, quietMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let previous = null;
  for (;;) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    const signature = stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : null;
    if (stat && signature === previous && Date.now() - stat.mtimeMs > quietMs) return;
    if (Date.now() > deadline) throw new Error("the app archive kept changing; try again later");
    previous = signature;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// ---- revert
// Puts the original archive and Info.plist back (exact bytes) and pauses automatic re-applying.
// Everything is checked before the first change.
export async function revert(app) {
  const store = appStore(app.path);
  return store.withLock(async () => {
    repairInterruptedSwap(app, () => {});
    const before = bundleFacts(app);
    const current = inspect(app.asar);
    if (!current.patched) {
      store.save({ app: app.path, patched: false, disabled: true });
      return { status: "not-patched", version: current.version };
    }
    const backup = store.backup(current.version);
    const problem = await backupProblem(backup, current.version, macos.asarIntegrityFuse(app) === "on");
    // A refused revert leaves auto-apply as it was: the app is still patched.
    if (problem) throw new Error(`cannot restore: ${problem}`);
    const writeError = macos.bundleWriteError(app);
    if (writeError)
      throw new Error(
        `cannot write into the app (${writeError}); allow your terminal in System Settings > Privacy & Security > App Management`,
      );
    const wasDisabled = store.load().disabled;
    store.save({ app: app.path, disabled: true });
    try {
      await installStaged(app, before, async (staged) => {
        staged.asar = tempPath(app.asar, `${process.pid}.tmp`);
        fs.copyFileSync(backup.archive, staged.asar);
        if ((await sha256File(staged.asar)) !== firstWord(backup.checksum))
          throw new Error("the restored copy does not match the backup");
        if (fs.existsSync(backup.infoPlist)) {
          staged.infoPlist = tempPath(app.infoPlist, `${process.pid}.tmp`);
          fs.copyFileSync(backup.infoPlist, staged.infoPlist);
        }
      });
    } catch (error) {
      store.save({ disabled: wasDisabled }); // still patched: keep re-applying after updates as before
      throw error;
    }
    const facts = { bundle: bundleFacts(app), version: current.version, patched: false };
    store.save({ ...facts, revertedAt: new Date().toISOString(), lastError: null });
    return { status: "reverted", version: current.version, running: macos.runningProcesses(app).length > 0 };
  });
}
