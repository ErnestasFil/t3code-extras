import { test } from "node:test";
import assert from "node:assert/strict";
import { changesSince, renderNotes } from "../../scripts/release-notes.mjs";

test("the workflow's own release commits are not changes", () => {
  assert.deepEqual(changesSince(["Release v0.1.1"]), [], "nothing to release");
  assert.deepEqual(changesSince(["Release v0.1.1", "Fix (#9)", "Release notes wording"]), [
    "Fix (#9)",
    "Release notes wording",
  ]);
});

test("the notes: one line per change, then the install text", () => {
  const notes = renderNotes({ intro: "Install like this.\n", changes: ["Fix (#9)", "A direct commit"] });
  assert.equal(notes, "## What's new\n\n- Fix (#9)\n- A direct commit\n\nInstall like this.\n");
});
