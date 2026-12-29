import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { headerHash, readText } from "../../src/archive.mjs";
import { describeApp, readIntegrityHash } from "../../src/macos.mjs";
import { apply, inspect, integrityProblem, markerFor, revert, waitUntilSettled } from "../../src/patcher.mjs";
import { appStore } from "../../src/state.mjs";
import { createFakeApp, fakeFeature, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { execFileSync } from "node:child_process";

const files = {
  "assets/one.js": "const one = 'ONE';",
  "assets/two.js": "const two = 'TWO'; const also = 'ALSO';",
  "assets/three.js": "const three = 3;",
};
const quiet = { log: () => {} };
const snapshot = (app) => ({ asar: fs.readFileSync(app.asar), infoPlist: fs.readFileSync(app.infoPlist) });
const assertSame = (app, before, message) => {
  const now = snapshot(app);
  assert.ok(now.asar.equals(before.asar), `${message}: app.asar unchanged`);
  assert.ok(now.infoPlist.equals(before.infoPlist), `${message}: Info.plist unchanged`);
};

let restoreRename = null;
beforeEach(isolate);
afterEach(() => restoreRename?.());

// Makes fs.renameSync fail for destinations ending in `suffix` (simulates a failing disk operation).
function failRenameTo(suffix) {
  const original = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(to).endsWith(suffix))
      throw Object.assign(new Error(`simulated failure renaming to ${suffix}`), { code: "EIO" });
    return original(from, to);
  };
  restoreRename = () => {
    fs.renameSync = original;
    restoreRename = null;
  };
}

test("apply patches each feature's file and backs up the original; revert restores it exactly", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const original = snapshot(app);
  const features = [fakeFeature("one", "ONE"), fakeFeature("two", "TWO")];

  const result = await apply(app, features, quiet);
  assert.equal(result.status, "applied");
  assert.ok(readText(app.asar, "assets/one.js").endsWith(`/* one was here */\n${markerFor(["one"])}\n`));
  assert.equal(readText(app.asar, "assets/three.js"), files["assets/three.js"]);
  assert.equal(readIntegrityHash(app.infoPlist), headerHash(app.asar), "Electron accepts the new archive");
  assert.deepEqual(inspect(app.asar).features, ["one", "two"]);
  assert.ok(
    fs.readFileSync(appStore(app.path).backup("1.0.0").archive).equals(original.asar),
    "the backup is the original",
  );
  assert.equal((await apply(app, features, quiet)).status, "current", "a second apply does nothing");

  assert.equal((await revert(app)).status, "reverted");
  assertSame(app, original, "after revert");
  assert.equal(appStore(app.path).load().disabled, true, "auto-apply paused after revert");
  assert.equal((await apply(app, features, { ...quiet, auto: true })).status, "disabled");
});

test("several features can patch the same file; it gets one marker naming both", async () => {
  const app = createFakeApp(tempDir(), { files });
  const result = await apply(app, [fakeFeature("first", "TWO"), fakeFeature("second", "ALSO")], quiet);
  assert.equal(result.status, "applied");
  const code = readText(app.asar, "assets/two.js");
  assert.ok(code.includes("/* first was here */") && code.includes("/* second was here */"));
  assert.ok(code.endsWith(`${markerFor(["first", "second"])}\n`));
});

test("a feature that can't be located or fails its self-test is skipped; the rest applies", async () => {
  const app = createFakeApp(tempDir(), { files });
  const features = [
    fakeFeature("one", "ONE"),
    fakeFeature("missing", "NOT THERE"),
    fakeFeature("broken", "TWO", { fail: true }),
  ];
  const result = await apply(app, features, quiet);
  assert.equal(result.status, "applied");
  assert.deepEqual(
    result.skipped.map((s) => [s.feature.id, s.reason]),
    [
      ["missing", "NOT THERE found 0x"],
      ["broken", "self-test failed"],
    ],
  );
  assert.equal(readText(app.asar, "assets/two.js"), files["assets/two.js"]);
});

test("each feature is told which features were built before it (skipped ones are not)", async () => {
  const app = createFakeApp(tempDir(), { files });
  let seen = null;
  const last = fakeFeature("last", "three");
  const build = last.build;
  last.build = (source, context) => {
    seen = context.built;
    return build(source);
  };
  await apply(app, [fakeFeature("one", "ONE"), fakeFeature("missing", "NOT THERE"), last], quiet);
  assert.deepEqual(seen, ["one"]);
});

test("a feature T3 Code does by itself is not needed: not patched, no problem, and applied only once", async () => {
  const app = createFakeApp(tempDir(), { files });
  let seen = null;
  const theirs = { ...fakeFeature("theirs", "TWO"), build: () => ({ notNeeded: "T3 Code does it itself" }) };
  const last = { ...fakeFeature("last", "three"), build: (code, context) => ((seen = context), { code }) };
  const all = [fakeFeature("one", "ONE"), theirs, last];
  // What 0.7.12 left there: the feature skipped.
  appStore(app.path).save({ skipped: ["theirs: locate: gone"], codeHash: "0123456789ab" });
  const lines = [];
  const result = await apply(app, all, { log: (line) => lines.push(line) });
  assert.equal(result.status, "applied");
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.notNeeded.map((n) => [n.feature.id, n.reason]),
    [["theirs", "T3 Code does it itself"]],
  );
  assert.ok(lines.includes("  theirs: not needed (T3 Code does it itself)"), lines.join("\n"));
  assert.deepEqual([seen.built, seen.notNeeded], [["one"], ["theirs"]]);
  assert.equal(readText(app.asar, "assets/two.js"), files["assets/two.js"], "T3's own code is untouched");
  assert.deepEqual(inspect(app.asar).features, ["one", "last"]);
  const { skipped, notNeeded, lastError } = appStore(app.path).load();
  assert.deepEqual([skipped, notNeeded, lastError], [[], ["theirs (T3 Code does it itself)"], null]);
  const auto = { ...quiet, auto: true, settle: { timeoutMs: 1000, pollMs: 1, quietMs: 0 } };
  assert.equal((await apply(app, all, auto)).status, "current", "the regular check has nothing to do");
});

test("nothing applicable: the app is left untouched and the error is recorded", async () => {
  const app = createFakeApp(tempDir(), { files });
  const before = snapshot(app);
  const result = await apply(app, [fakeFeature("missing", "NOT THERE")], quiet);
  assert.equal(result.status, "failed");
  assertSame(app, before, "after a failed apply");
  assert.match(appStore(app.path).load().lastError, /no feature could be applied/);
});

test("the same failure is not retried by the launch agent until the app or the extras change", async () => {
  const app = createFakeApp(tempDir(), { files });
  const missing = [fakeFeature("missing", "NOT THERE")];
  const auto = { ...quiet, auto: true, settle: { timeoutMs: 1000, pollMs: 1, quietMs: 0 } };
  assert.equal((await apply(app, missing, auto)).status, "failed");
  assert.equal((await apply(app, missing, auto)).status, "failed-before", "the regular check stays quiet");
  assert.equal((await apply(app, missing, quiet)).status, "failed", "a manual apply tries again");
  // The app changes (an update): tried again, and a success clears the record.
  fs.appendFileSync(app.infoPlist, " ");
  assert.equal((await apply(app, [fakeFeature("one", "ONE")], auto)).status, "applied");
  assert.equal(appStore(app.path).load().failedFor, null);
});

test("patches are found without the feature definitions (older or removed features)", async () => {
  const app = createFakeApp(tempDir(), { files });
  await apply(app, [fakeFeature("retired", "ONE")], quiet);
  const found = inspect(app.asar);
  assert.ok(found.patched && found.current);
  assert.deepEqual(found.features, ["retired"]);
  assert.equal((await revert(app)).status, "reverted", "revert needs no feature definitions");
});

test("new patch code rebuilds from the backup, not from the patched archive", async () => {
  const app = createFakeApp(tempDir(), { files });
  const features = [fakeFeature("one", "ONE")];
  await apply(app, features, quiet);
  const older = readText(app.asar, "assets/one.js").replace(markerFor(["one"]), markerFor(["one"], "000000000000"));
  fs.copyFileSync(createFakeApp(tempDir(), { files: { ...files, "assets/one.js": older } }).asar, app.asar);
  assert.equal(inspect(app.asar).current, false);
  assert.equal((await apply(app, features, quiet)).status, "applied");
  assert.equal(readText(app.asar, "assets/one.js").match(/was here/g).length, 1, "patched once, from the original");
});

test("a T3 Code update (new version) is patched again, with a new backup", async () => {
  const app = createFakeApp(tempDir(), { files, version: "1.0.0" });
  const features = [fakeFeature("one", "ONE")];
  await apply(app, features, quiet);
  fs.copyFileSync(createFakeApp(tempDir(), { files, version: "1.1.0" }).asar, app.asar);
  const result = await apply(app, features, quiet);
  assert.equal(result.status, "applied");
  assert.equal(result.updated, true);
  assert.ok(fs.existsSync(appStore(app.path).backup("1.1.0").archive));
  assert.ok(fs.existsSync(appStore(app.path).backup("1.0.0").archive), "the previous version's backup is kept");
});

test("a damaged backup is replaced before patching, and never used for a restore", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const original = snapshot(app);
  const features = [fakeFeature("one", "ONE")];
  await apply(app, features, quiet);
  await revert(app);
  fs.appendFileSync(appStore(app.path).backup("1.0.0").archive, "x"); // damaged while unpatched
  assert.equal((await apply(app, features, quiet)).status, "applied");
  assert.equal((await revert(app)).status, "reverted", "a fresh backup was made");
  assertSame(app, original, "after the second revert");

  await apply(app, features, quiet);
  const patched = snapshot(app);
  fs.appendFileSync(appStore(app.path).backup("1.0.0").archive, "x"); // damaged while patched
  await assert.rejects(() => revert(app), /checksum mismatch/);
  assertSame(app, patched, "a refused revert changes nothing");
});

test("revert of an unpatched app (e.g. after an update) changes nothing", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  // A re-released build with the same version replaces the patched app.
  fs.copyFileSync(
    createFakeApp(tempDir(), { files: { ...files, "assets/three.js": "rebuilt" }, integrity: "on" }).asar,
    app.asar,
  );
  const rebuilt = createFakeApp(tempDir(), { files: { ...files, "assets/three.js": "rebuilt" }, integrity: "on" });
  fs.copyFileSync(rebuilt.infoPlist, app.infoPlist);
  const before = snapshot(app);
  assert.equal((await revert(app)).status, "not-patched");
  assertSame(app, before, "after revert");
  assert.equal(integrityProblem(app), null);
});

test("Info.plist cannot be staged: nothing changes", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const before = snapshot(app);
  const contents = path.dirname(app.infoPlist);
  fs.chmodSync(contents, 0o555); // Resources stays writable, Contents does not
  try {
    const result = await apply(app, [fakeFeature("one", "ONE")], quiet);
    assert.equal(result.status, "failed");
  } finally {
    fs.chmodSync(contents, 0o755);
  }
  assertSame(app, before, "after the failed apply");
  assert.equal(integrityProblem(app), null);
  const leftovers = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith("."));
  assert.deepEqual([...leftovers(contents), ...leftovers(path.dirname(app.asar))], [], "no staged files left behind");
});

test("Info.plist rename fails after the archive was swapped: the previous archive is put back", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const before = snapshot(app);
  failRenameTo("Info.plist");
  const result = await apply(app, [fakeFeature("one", "ONE")], quiet);
  restoreRename();
  assert.equal(result.status, "failed");
  assert.match(result.error, /simulated failure/);
  assertSame(app, before, "after the rolled-back apply");
  assert.equal(integrityProblem(app), null);
  assert.deepEqual(
    fs.readdirSync(path.dirname(app.asar)).filter((f) => f.startsWith(".")),
    [],
    "no leftovers",
  );
});

test("a swap interrupted by a crash is repaired on the next run", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const original = snapshot(app);
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  // Crash between the two renames: new archive in place, Info.plist still has the old hash.
  fs.writeFileSync(path.join(path.dirname(app.asar), ".app.asar.t3code-extras-previous"), original.asar);
  fs.writeFileSync(app.infoPlist, original.infoPlist);
  assert.ok(integrityProblem(app));
  const logged = [];
  await apply(app, [fakeFeature("one", "ONE")], { log: (line) => logged.push(line) });
  assert.ok(logged.some((line) => line.includes("Repaired an interrupted change")));
  assert.equal(integrityProblem(app), null);
  assert.ok(inspect(app.asar).current);
});

test("the integrity check is on but Info.plist has no hash, or the setting is unreadable: refuses", async () => {
  const noHash = createFakeApp(tempDir(), { files, integrity: "on" });
  execFileSync("plutil", ["-remove", "ElectronAsarIntegrity", noHash.infoPlist]);
  assert.match((await apply(noHash, [fakeFeature("one", "ONE")], quiet)).error, /no hash/);

  const unreadable = createFakeApp(tempDir(), { files, integrity: "on" });
  fs.writeFileSync(unreadable.electronFramework, "no fuses here");
  assert.match((await apply(unreadable, [fakeFeature("one", "ONE")], quiet)).error, /integrity setting/);
});

test("the app changing while a run works on it: nothing is written", async () => {
  const app = createFakeApp(tempDir(), { files });
  const update = createFakeApp(tempDir(), { files, version: "2.0.0" });
  const racing = {
    ...fakeFeature("one", "ONE"),
    build(source) {
      fs.copyFileSync(update.asar, app.asar); // an update lands during the build
      return { code: `${source}/* patched */`, report: [] };
    },
  };
  const result = await apply(app, [racing], quiet);
  assert.equal(result.status, "failed");
  assert.match(result.error, /changed while working/);
  assert.ok(fs.readFileSync(app.asar).equals(fs.readFileSync(update.asar)), "the update is left alone");
});

test("waitUntilSettled returns once the file stops changing", async () => {
  const file = path.join(tempDir(), "app.asar");
  fs.writeFileSync(file, "x");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
  await waitUntilSettled(file, { pollMs: 10, quietMs: 1000, timeoutMs: 1000 });
  fs.utimesSync(file, new Date(), new Date());
  await assert.rejects(() => waitUntilSettled(file, { pollMs: 10, quietMs: 60_000, timeoutMs: 100 }), /kept changing/);
});

test("putting the previous files back fails too: they are kept, and the next run repairs the app", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const features = [fakeFeature("one", "ONE")];
  // The Info.plist swap fails, and so does moving the previous archive back.
  const original = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(to).endsWith("Info.plist") || String(from).endsWith(".t3code-extras-previous"))
      throw Object.assign(new Error("simulated failure"), { code: "EIO" });
    return original(from, to);
  };
  restoreRename = () => {
    fs.renameSync = original;
    restoreRename = null;
  };
  const result = await apply(app, features, quiet);
  restoreRename();
  assert.equal(result.status, "failed");
  assert.match(result.error, /the next run repairs the app/);
  assert.ok(integrityProblem(app), "archive and hash disagree for now");
  assert.ok(
    fs.existsSync(path.join(path.dirname(app.asar), ".app.asar.t3code-extras-previous")),
    "the previous archive is kept",
  );
  await apply(app, features, quiet);
  assert.equal(integrityProblem(app), null, "repaired and applied");
  assert.ok(inspect(app.asar).current);
});

test("an interrupted revert is repaired even while auto-apply is paused", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const original = snapshot(app);
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  const patchedPlist = fs.readFileSync(app.infoPlist);
  await revert(app); // pauses auto-apply
  // Crash between revert's renames: original archive in place, Info.plist still the patched one.
  fs.writeFileSync(path.join(path.dirname(app.infoPlist), ".Info.plist.t3code-extras-previous"), original.infoPlist);
  fs.writeFileSync(app.infoPlist, patchedPlist);
  assert.ok(integrityProblem(app));
  const result = await apply(app, [fakeFeature("one", "ONE")], {
    ...quiet,
    auto: true,
    settle: { pollMs: 1, quietMs: -1 },
  });
  assert.equal(result.status, "disabled");
  assert.equal(integrityProblem(app), null);
  assertSame(app, original, "the original is complete again");
});

test("revert restores Info.plist byte for byte, formatting and comments included", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const xml = fs.readFileSync(app.infoPlist, "utf8").replace("<dict>", "<dict>\n\t<!-- keep me -->\n\n");
  fs.writeFileSync(app.infoPlist, xml);
  const original = snapshot(app);
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  await revert(app);
  assertSame(app, original, "after revert");
});

test("a tampered Info.plist backup is refused; a new unpatched Info.plist replaces the old backup", async () => {
  const app = createFakeApp(tempDir(), { files, integrity: "on" });
  const features = [fakeFeature("one", "ONE")];
  await apply(app, features, quiet);
  const backup = appStore(app.path).backup("1.0.0");
  execFileSync("plutil", ["-replace", "CFBundleExecutable", "-string", "DOES_NOT_EXIST", backup.infoPlist]);
  await assert.rejects(() => revert(app), /Info.plist is damaged/);

  const fresh = createFakeApp(tempDir(), { files, integrity: "on" });
  execFileSync("plutil", ["-insert", "CFBundleVersion", "-string", "2", fresh.infoPlist]);
  fs.copyFileSync(fresh.asar, app.asar);
  fs.copyFileSync(fresh.infoPlist, app.infoPlist);
  const updated = snapshot(app);
  await apply(app, features, quiet);
  await revert(app);
  assertSame(app, updated, "the newer Info.plist comes back, not the stale backup");
});

test("too many features on one file is refused before writing (the marker must stay findable)", async () => {
  const app = createFakeApp(tempDir(), { files });
  const many = Array.from({ length: 80 }, (_, i) => fakeFeature(`feature-number-${i}`, "ONE"));
  const result = await apply(app, many, quiet);
  assert.equal(result.status, "applied");
  assert.ok(result.skipped.some((s) => /too many features/.test(s.reason)));
  assert.ok(inspect(app.asar).patched, "what was written is found again");
});

test("the launch agent's run: applies, then takes the fast path while nothing changed", async () => {
  const app = createFakeApp(tempDir(), { files });
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(app.asar, past, past);
  const auto = { ...quiet, auto: true, settle: { pollMs: 1, quietMs: 1000 } };
  assert.equal((await apply(app, [fakeFeature("one", "ONE")], auto)).status, "applied");
  const second = await apply(app, [fakeFeature("one", "ONE")], { ...auto, settle: { pollMs: 1, quietMs: -1 } });
  // The full path also answers "current", but with the version it read from the archive.
  assert.deepEqual(second, { status: "current" }, "answered by the fast path, without inspecting the archive");
});

test("one app reached by two spellings of its path shares one state, lock and backup", async () => {
  const dir = tempDir();
  const app = createFakeApp(path.join(dir, "CaseDir"), { files });
  const otherSpelling = describeApp(path.join(dir, "casedir", "T3 Code (Nightly).app"));
  assert.equal(otherSpelling.path, app.path);
  fs.symlinkSync(path.join(dir, "CaseDir"), path.join(dir, "linked"));
  assert.equal(describeApp(path.join(dir, "linked", "T3 Code (Nightly).app")).path, app.path);
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  assert.equal((await revert(otherSpelling)).status, "reverted", "the backup is found through the other spelling");
});

test("a refused revert does not pause auto-apply", async () => {
  const app = createFakeApp(tempDir(), { files });
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  fs.appendFileSync(appStore(app.path).backup("1.0.0").archive, "x");
  await assert.rejects(() => revert(app), /checksum mismatch/);
  assert.notEqual(appStore(app.path).load().disabled, true);
});

test("waitUntilSettled starts over when the file changes while waiting", async () => {
  const file = path.join(tempDir(), "app.asar");
  fs.writeFileSync(file, "x");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
  setTimeout(() => fs.writeFileSync(file, "a new version"), 5); // before the second look
  const started = Date.now();
  await waitUntilSettled(file, { pollMs: 20, quietMs: 200, timeoutMs: 2000 });
  assert.ok(Date.now() - started >= 200, "waited for the new file to be quiet");
});

test("a revert that fails while writing leaves auto-apply on (the app is still patched)", async () => {
  const app = createFakeApp(tempDir(), { files });
  await apply(app, [fakeFeature("one", "ONE")], quiet);
  const resources = path.dirname(app.asar);
  fs.chmodSync(resources, 0o555);
  try {
    await assert.rejects(() => revert(app), /cannot write into the app/);
  } finally {
    fs.chmodSync(resources, 0o755);
  }
  assert.ok(inspect(app.asar).patched);
  assert.notEqual(appStore(app.path).load().disabled, true);
});
