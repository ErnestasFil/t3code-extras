// Releases that work, from the first step to the published release (test/helpers/release-run.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bumped, checkFiles, plainVersion, withVersion } from "../../scripts/release.mjs";
import { sha256 } from "../../scripts/pack.mjs";
import { tempDir } from "../helpers/fake-app.mjs";
import { git } from "../helpers/made-up-repository.mjs";
import { assertReleased, makeGitHub, runUpToPublish, startRun } from "../helpers/release-run.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => fs.readFileSync(file, "utf8");

test("versions", () => {
  assert.equal(bumped("0.7.16", "patch"), "0.7.17");
  assert.equal(bumped("0.7.16", "minor"), "0.8.0");
  assert.equal(bumped("0.7.16", "major"), "1.0.0");
  assert.throws(() => bumped("0.7.16", "huge"), /not patch, minor or major/);
  assert.throws(() => bumped("0.7.16-beta.1", "patch"), /not a version/);
  assert.equal(plainVersion("v1.2.3"), "1.2.3");
  for (const bad of ["1.2.3", "v1.2", "v1.2.3 --draft", "v1.2.3\n", "../v1.2.3", undefined])
    assert.throws(() => plainVersion(bad), /not a version/, bad);
});

test("raising the version changes the same bytes as npm version", () => {
  const dir = tempDir();
  for (const file of ["package.json", "package-lock.json"])
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  const before = ["package.json", "package-lock.json"].map((file) => read(path.join(dir, file)));
  execFileSync("npm", ["version", "98.76.54", "--no-git-tag-version"], { cwd: dir, stdio: "ignore" });
  const after = ["package.json", "package-lock.json"].map((file) => read(path.join(dir, file)));
  assert.deepEqual(
    before.map((text) => withVersion(text, "98.76.54")),
    after,
  );
  assert.throws(() => withVersion('{"version":"1.0.0"}', "1.0.1"), /more than the version would change/);
});

test("only the expected files, as plain files, with their sha256", () => {
  const dir = tempDir();
  const file = path.join(dir, "a");
  fs.writeFileSync(file, "a");
  const expected = { a: sha256(file) };
  checkFiles(dir, expected);
  fs.writeFileSync(path.join(dir, ".hidden"), "");
  assert.throws(() => checkFiles(dir, expected), /expected the files a, but got \.hidden, a/);
  fs.rmSync(path.join(dir, ".hidden"));
  fs.renameSync(file, path.join(tempDir(), "a"));
  assert.throws(() => checkFiles(dir, expected), /got none/);
  fs.symlinkSync("/dev/null", file);
  assert.throws(() => checkFiles(dir, expected), /not a plain file/);
});

test("a patch release: one commit that only raises the version, its tag and every file", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = runUpToPublish(github);
  const published = run.publish();
  assert.ok(published.ok, published.text);
  const release = assertReleased(github, run, "v1.0.1");
  assert.match(release.notes, /- Add Reviews\n/);
  assert.equal(
    git(github.remote, "log", "-1", "--format=%s|%an|%P", "main"),
    `Release v1.0.1|github-actions[bot]|${run.sha}`,
  );
  assert.equal(git(github.remote, "rev-parse", "v1.0.1"), github.main());
  assert.equal(git(github.remote, "diff", "--name-only", run.sha, "main"), "package-lock.json\npackage.json");
  const zip = execFileSync("unzip", ["-Z1", path.join(run.dir, "t3code-extras-v1.0.1.zip")], { encoding: "utf8" });
  assert.deepEqual(
    zip.trim().split("\n").sort(),
    ["", "INSTALL.txt", "install.sh", "t3code-extras.mjs", "t3code-extras.mjs.sha256", "uninstall.sh"].map(
      (name) => `t3code-extras/${name}`,
    ),
  );
});

test("minor and major", () => {
  const github = makeGitHub();
  github.merge("Labs");
  assert.equal(startRun(github, "minor").version, "v1.1.0");
  assert.equal(startRun(github, "major").version, "v2.0.0");
});

test("nothing changed: it stops before anything else", () => {
  assert.match(startRun(makeGitHub()).stopped, /::error::nothing changed since v1\.0\.0/);
});

test("the next version is taken already: it stops", () => {
  const github = makeGitHub();
  github.merge("Labs");
  // Not in main's history, or it would count as the previous release.
  git(github.dev, "tag", "v1.0.1", git(github.dev, "commit-tree", "HEAD^{tree}", "-m", "Elsewhere"));
  git(github.dev, "push", "-q", "origin", "v1.0.1");
  assert.match(startRun(github).stopped, /::error::v1\.0\.1 is already released or tagged/);
});

test("a version that is raised but not released is released as it is, without another commit", () => {
  const github = makeGitHub();
  for (const file of ["package.json", "package-lock.json"]) {
    const at = path.join(github.dev, file);
    fs.writeFileSync(at, withVersion(read(at), "1.4.0"));
  }
  github.merge("Usage");
  const main = github.main();
  const run = runUpToPublish(github, "major");
  assert.match(run.planned, /::notice::v1\.4\.0 is not released yet/);
  const published = run.publish();
  assert.ok(published.ok, published.text);
  assertReleased(github, run, "v1.4.0");
  assert.equal(github.main(), main);
  assert.equal(git(github.remote, "rev-parse", "v1.4.0"), main);
});
