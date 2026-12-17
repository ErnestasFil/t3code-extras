// Release notes for the next release: "What's new" (one line per change merged since the previous
// release), then the short install text from .github/release-notes.md. Exits with an error when
// nothing was merged since the previous release, so the release workflow stops before publishing an
// empty release.
//
// Each line is a commit subject on main. Pull requests are squash-merged, so a subject is the pull
// request's title ending in "(#123)", which GitHub links to the pull request in release notes.
//
// Usage: node scripts/release-notes.mjs <out-file>
// Needs the git history with tags (checkout with fetch-depth: 0).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Commits since the previous release (subjects, oldest first), without the workflow's own
// "Release vX.Y.Z" commits: what this release would contain.
export function changesSince(subjects) {
  return subjects.filter((subject) => !/^Release v\d+\.\d+\.\d+$/.test(subject));
}

export function renderNotes({ intro, changes }) {
  const lines = changes.map((subject) => `- ${subject}`).join("\n");
  return `## What's new\n\n${lines}\n\n${intro.trim()}\n`;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function main(outFile) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let previous = null;
  try {
    previous = git("describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD");
  } catch {
    // no release yet: everything is new
  }
  const range = previous ? [`${previous}..HEAD`] : ["HEAD"];
  // --first-parent: main's own commits; a merged branch's commits are its pull request's.
  const subjects = git("log", "--first-parent", "--reverse", "--format=%s", ...range)
    .split("\n")
    .filter(Boolean);
  const changes = changesSince(subjects);
  if (changes.length === 0) {
    console.error(`::error::nothing changed since ${previous}: there is nothing to release`);
    process.exit(1);
  }
  const intro = fs.readFileSync(path.join(root, ".github/release-notes.md"), "utf8");
  fs.writeFileSync(outFile, renderNotes({ intro, changes }));
  console.log(`${changes.length} change(s) since ${previous ?? "the start"}; notes written to ${outFile}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2] ?? "release-notes.md");
