// Release notes for the next release: the install instructions (.github/release-notes.md), then
// "What's changed": every pull request merged since the previous release, with its title, link
// and the "Changes" section of its description. Exits with an error when nothing was merged since
// the previous release, so the release workflow stops before publishing an empty release.
//
// Usage: node scripts/release-notes.mjs <out-file>
// Needs the git history with tags (checkout with fetch-depth: 0) and the GitHub CLI (GH_TOKEN).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The text under the "## Changes" heading of a pull request description, without template
// comments and images (screenshots belong to the pull request, not the release notes). A comment
// left unclosed is dropped to the end, and a "## " line inside a code block doesn't end the
// section: either would otherwise garble everything after it in the notes.
export function changesSection(body) {
  const lines = (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!--[\s\S]*$/, "")
    .split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Changes\s*$/i.test(line));
  if (start < 0) return "";
  let inCode = false;
  const end = lines.findIndex((line, i) => {
    if (i <= start) return false;
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    return !inCode && /^##\s/.test(line);
  });
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .filter((line) => !/^\s*(<img\b[^>]*>|!\[[^\]]*\]\([^)]*\))\s*$/i.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Commits since the previous release (subjects, oldest first), without the workflow's own
// "Release vX.Y.Z" commits: what this release would contain.
export function changesSince(subjects) {
  return subjects.filter((subject) => !/^Release v\d+\.\d+\.\d+$/.test(subject));
}

// A pull request's number: squash merges end their subject with "(#123)", merge commits start
// with "Merge pull request #123". (Rebase merges carry no number; they are listed by subject.)
export const pullNumber = (subject) =>
  Number(subject.match(/\(#(\d+)\)$/)?.[1] ?? subject.match(/^Merge pull request #(\d+)\b/)?.[1]) || null;

export function renderNotes({ intro, previous, entries }) {
  const sections = entries.map(({ subject, pull }) => {
    if (!pull) return `### ${subject}`;
    const changes = changesSection(pull.body);
    return `### ${pull.title} ([#${pull.number}](${pull.url}))${changes ? `\n\n${changes}` : ""}`;
  });
  const since = previous ? ` since ${previous}` : "";
  return `${intro.trim()}\n\n## What's changed${since}\n\n${sections.join("\n\n")}\n`;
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
  // "(#12)" may name an issue, not a pull request: then the commit is listed by its subject.
  const pullRequest = (number) => {
    try {
      const json = execFileSync("gh", ["pr", "view", String(number), "--json", "number,title,url,body"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return JSON.parse(json);
    } catch {
      return null;
    }
  };
  const entries = changes.map((subject) => {
    const number = pullNumber(subject);
    return { subject, pull: number ? pullRequest(number) : null };
  });
  const intro = fs.readFileSync(path.join(root, ".github/release-notes.md"), "utf8");
  fs.writeFileSync(outFile, renderNotes({ intro, previous, entries }));
  console.log(`${entries.length} change(s) since ${previous ?? "the start"}; notes written to ${outFile}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2] ?? "release-notes.md");
