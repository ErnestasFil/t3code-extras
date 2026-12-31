// What the release workflow must refuse, before anything is pushed or published.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sha256 } from "../../scripts/pack.mjs";
import { git } from "../helpers/made-up-repository.mjs";
import { makeGitHub, nothingHappened, runUpToPublish, startRun } from "../helpers/release-run.mjs";

const read = (file) => fs.readFileSync(file, "utf8");

test("main moved on: nothing is pushed or published", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = runUpToPublish(github);
  github.merge("Labs");
  const [main, releases] = [github.main(), github.releases()];
  const published = run.publish();
  assert.match(published.text, /::error::main moved on while this ran/);
  assert.ok(!published.ok);
  nothingHappened(github, main, releases);
});

test("a commit that only looks like ours is not released", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = runUpToPublish(github);
  fs.writeFileSync(path.join(github.dev, "extra"), "");
  git(github.dev, "add", ".");
  git(github.dev, "commit", "-qm", "Release v1.0.1");
  git(github.dev, "push", "-q", "origin", "main");
  const [main, releases] = [github.main(), github.releases()];
  assert.match(run.publish().text, /::error::main moved on/);
  nothingHappened(github, main, releases);
});

test("a bundle that isn't the one that was built, or something next to it, is refused before signing", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = startRun(github);
  const bundle = path.join(run.bundle, "t3code-extras.mjs");
  const text = read(bundle);
  fs.appendFileSync(bundle, "changed");
  assert.match(run.makeFiles().text, /::error::t3code-extras\.mjs is not the file that was built/);
  fs.writeFileSync(bundle, text);
  fs.writeFileSync(path.join(run.bundle, "install.sh"), "made-up");
  assert.match(run.makeFiles().text, /::error::expected the files t3code-extras\.mjs, but got install\.sh, t3code-/);
  assert.ok(!fs.existsSync(run.dir));
});

test("a bundle of another version is refused", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = startRun(github);
  const bundle = path.join(run.bundle, "t3code-extras.mjs");
  fs.writeFileSync(bundle, "#!/usr/bin/env node\n// T3 Code Extras 9.9.9 (made-up)\n");
  run.bundleSha = sha256(bundle);
  assert.match(run.makeFiles().text, /::error::t3code-extras\.mjs doesn't say that it is v1\.0\.1/);
});

test("publish: a changed, extra or missing file, or other sources, and nothing is pushed or published", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  const run = runUpToPublish(github);
  const [main, releases] = [github.main(), github.releases()];
  const refused = (message, env) => {
    const published = run.publish(env);
    assert.ok(!published.ok);
    assert.match(published.text, message);
    nothingHappened(github, main, releases);
  };
  const install = path.join(run.dir, "install.sh");
  const [text, extra] = [read(install), path.join(run.dir, "extra.sh")];
  fs.appendFileSync(install, "changed");
  refused(/::error::install\.sh is not the file that was built/);
  fs.writeFileSync(install, text);
  fs.writeFileSync(extra, "extra");
  refused(/::error::expected the files .*, but got extra\.sh/);
  // Also when the job before names it.
  refused(/::error::the list of files is not the expected one/, {
    FILES: JSON.stringify({ ...JSON.parse(run.files), "extra.sh": sha256(extra) }),
  });
  fs.rmSync(extra);
  refused(/::error::the files were built from other sources/, { TREE: git(github.dev, "rev-parse", "HEAD^{tree}") });
  fs.rmSync(install);
  refused(/::error::expected the files/);
});
