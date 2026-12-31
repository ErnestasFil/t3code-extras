// Running the release workflow again after publishing failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { git } from "../helpers/made-up-repository.mjs";
import { assertReleased, makeGitHub, runUpToPublish } from "../helpers/release-run.mjs";

test("publishing failed after the push: running the workflow again releases that version", () => {
  for (const mode of ["upload", "stopped"]) {
    const github = makeGitHub();
    github.merge("Reviews");
    github.fail(mode);
    const first = runUpToPublish(github).publish();
    assert.ok(!first.ok, mode);
    assert.match(first.text, /start the workflow again: it releases v1\.0\.1 as it is/);
    const main = github.main();
    assert.equal(git(github.remote, "log", "-1", "--format=%s", "main"), "Release v1.0.1");
    // A draft by hand stays.
    const mine = { id: 7, tag_name: "v1.0.1", draft: true, author: "maintainer", assets: {} };
    github.setReleases([...github.releases(), mine]);

    github.fail("");
    const run = runUpToPublish(github);
    assert.equal(run.version, "v1.0.1", mode);
    const again = run.publish();
    assert.ok(again.ok, again.text);
    const release = assertReleased(github, run, "v1.0.1");
    assert.match(release.notes, /- Add Reviews\n/);
    assert.equal(github.main(), main, "not raised again");
    const drafts = github.releases().filter((entry) => entry.draft);
    assert.deepEqual(drafts, [mine], "the draft that was left behind is gone");
  }
});

test("publishing failed after the push: re-running only the failed job works, unless main moved on", () => {
  const github = makeGitHub();
  github.merge("Reviews");
  github.fail("stopped");
  const run = runUpToPublish(github);
  assert.ok(!run.publish().ok);
  const main = github.main();
  github.fail("");
  const again = run.publish();
  assert.ok(again.ok, again.text);
  assertReleased(github, run, "v1.0.1");
  assert.equal(github.main(), main);
  assert.match(run.publish().text, /::error::v1\.0\.1 is already released or tagged/);
});
