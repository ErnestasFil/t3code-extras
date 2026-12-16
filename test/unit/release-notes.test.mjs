import { test } from "node:test";
import assert from "node:assert/strict";
import { changesSection, changesSince, pullNumber, renderNotes } from "../../scripts/release-notes.mjs";

const body = `<!-- Use bullet points when possible instead of a wall of text. -->

## Changes

<!-- What problem are we solving? -->

- **Problem:** the block disappeared.
- **Fix:** it shows in compact too.

<img src="https://example.test/shot.png" width="280" alt="screenshot">
![another](https://example.test/b.png)

## How did you test this code?

- npm test`;

test("the Changes section of a pull request, without template comments and screenshots", () => {
  assert.equal(changesSection(body), "- **Problem:** the block disappeared.\n- **Fix:** it shows in compact too.");
  assert.equal(changesSection("no sections here"), "");
  assert.equal(changesSection(null), "");
  assert.equal(changesSection("## Changes\n\n- last section"), "- last section", "up to the end");
  assert.equal(
    changesSection("## Changes\n- a\n```md\n## inner\n```\n- b\n## Next"),
    "- a\n```md\n## inner\n```\n- b",
    "a heading inside a code block doesn't end the section",
  );
  assert.equal(changesSection("## Changes\n- a\n<!-- half deleted\n- hidden"), "- a", "an unclosed comment is dropped");
});

test("the workflow's own release commits are not changes", () => {
  assert.deepEqual(changesSince(["Release v0.1.1"]), [], "nothing to release");
  assert.deepEqual(changesSince(["Release v0.1.1", "Fix (#9)", "Release notes wording"]), [
    "Fix (#9)",
    "Release notes wording",
  ]);
});

test("squash-merged pull requests are recognized by their number", () => {
  assert.equal(pullNumber("Quick actions: compact layout (#9)"), 9);
  assert.equal(pullNumber("Mention #9 in passing"), null);
  assert.equal(pullNumber("Merge pull request #12 from someone/branch"), 12);
});

test("the notes: install text first, then each change with its pull request's Changes", () => {
  const notes = renderNotes({
    intro: "Install like this.\n",
    previous: "v0.1.0",
    entries: [
      { subject: "Fix (#9)", pull: { number: 9, title: "Fix", url: "https://github.test/pull/9", body } },
      { subject: "A direct commit", pull: null },
    ],
  });
  assert.equal(
    notes,
    `Install like this.

## What's changed since v0.1.0

### Fix ([#9](https://github.test/pull/9))

- **Problem:** the block disappeared.
- **Fix:** it shows in compact too.

### A direct commit
`,
  );
});
