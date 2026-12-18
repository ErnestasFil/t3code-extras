// Checks a pull request against the rules in CONTRIBUTING.md and the pull request template: the
// title, the body, docs with code, screenshots for UI changes, and no AI attribution lines. The
// "PR rules" workflow runs it on every pull request; run it yourself before opening one:
//
//   node scripts/pr-rules.mjs --title "Area: what changes" --body-file body.md [--base origin/main]
//
// Locally, the changed files and commit messages come from git (`<base>...HEAD`). In CI they come
// from the GitHub API (env PR_NUMBER, GITHUB_REPOSITORY, GH_TOKEN), and so do the title, body and
// labels, so a re-run sees the current ones. No dependencies: it runs without `npm ci`.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// The area before the colon in a title. Add one here (and in CONTRIBUTING.md) for a new feature.
export const AREAS = [
  "Reviews",
  "Labs",
  "Usage",
  "Quick actions",
  "Updates",
  "Settings",
  "Install",
  "Patcher",
  "Docs",
  "README",
  "CI",
  "Release",
  "Security",
];

// Long enough for "Area: what changes for the user" plus " (#123)" in the release notes.
export const MAX_TITLE_LENGTH = 90;

// Labels only the maintainer can set (contributors can't label their own pull requests).
export const NO_DOCS_LABEL = "no-docs-needed";

export const REQUIRED_SECTIONS = ["What and why", "How it was tested", "Checklist"];

// Code that draws UI in T3 Code: a change here needs screenshots.
const UI_FILE = /^src\/features\/[^/]+\/(?:client|views|picker)\.js$/;
// A feature's own code (not the shared files directly in src/features).
const FEATURE_FILE = /^src\/features\/([^/]+)\//;
const DOCS_FILE = /^(?:docs\/features\/[^/]+\.md|README\.md)$/;

// AI tools by name; not words that are also people's names.
const AI_NAMES = "claude|anthropic|codex|openai|chatgpt|copilot|gemini";
const ATTRIBUTION = [
  new RegExp(`^\\s*co-authored-by:.*\\b(?:${AI_NAMES})\\b`, "im"),
  new RegExp(`generated (?:with|by)\\s*\\[?\\s*(?:${AI_NAMES})\\b`, "i"),
  /noreply@anthropic\.com/i,
];

const result = (rule, problems, fix, notes = []) => ({ rule, ok: problems.length === 0, problems, fix, notes });

export function checkTitle(title) {
  const problems = [];
  const t = title ?? "";
  const match = /^([^:]+): (\S.*)$/.exec(t);
  if (!match) {
    problems.push(`"${t}" doesn't start with an area and ": " (e.g. "Reviews: …").`);
  } else {
    const [, area, rest] = match;
    if (!AREAS.includes(area)) problems.push(`"${area}" is not a known area (${AREAS.join(", ")}).`);
    if (isTitleCase(rest)) problems.push("The text after the colon is in Title Case; use sentence case.");
    if (rest.trim().split(/\s+/).length < 2) problems.push("Say what changes for the user, in a few words.");
  }
  if (/\.$/.test(t)) problems.push("It ends with a full stop.");
  if (t !== t.trim()) problems.push("It starts or ends with a space.");
  if (t.length > MAX_TITLE_LENGTH) problems.push(`It is ${t.length} characters long (at most ${MAX_TITLE_LENGTH}).`);
  return result(
    "Title",
    problems,
    `Use "Area: what changes for the user": a known area, sentence case, no full stop, at most ${MAX_TITLE_LENGTH} characters. It becomes the line in the release notes.`,
  );
}

// Title Case: most words of three or more letters (after the first) are capitalised. Acronyms
// (SVG, PR) and names with inner capitals (GitHub) don't count, so names stay possible.
export function isTitleCase(text) {
  const words = text
    .split(/\s+/)
    .slice(1)
    .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""))
    .filter((w) => w.length >= 3 && /^\p{L}+$/u.test(w) && !/^\p{Lu}+$/u.test(w) && !/.\p{Lu}/u.test(w));
  const capitalised = words.filter((w) => /^\p{Lu}/u.test(w)).length;
  return capitalised >= 2 && capitalised * 2 > words.length;
}

const stripComments = (text) => text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");

// The body under each "## " heading, by heading text.
export function sections(body) {
  const out = new Map();
  let current = null;
  for (const line of (body ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      out.set(current, "");
    } else if (current !== null) {
      out.set(current, out.get(current) + line + "\n");
    }
  }
  return out;
}

export function checkBody(body) {
  const problems = [];
  const found = sections(stripComments(body ?? ""));
  for (const name of REQUIRED_SECTIONS) {
    if (!found.has(name)) problems.push(`The "## ${name}" section is missing.`);
  }
  if (found.has("What and why") && !found.get("What and why").trim()) {
    problems.push(`"## What and why" is empty.`);
  }
  return result(
    "Body follows the template",
    problems,
    "Keep the template's sections (What and why, How it was tested, Checklist) and say what the change does and why. The template's comments may stay.",
  );
}

const hasImageOrLink = (cell) => /!\[[^\]]*\]\([^)]+\)|<img\b[^>]*\bsrc=|https?:\/\/\S+/i.test(cell);

export function checkScreenshots(body, files) {
  const ui = files.filter((f) => UI_FILE.test(f));
  if (!ui.length) return result("Screenshots", [], "");
  const problems = [];
  const section = sections(stripComments(body ?? "")).get("Screenshots");
  if (section === undefined) {
    problems.push(`UI code changed (${ui.join(", ")}) but the "## Screenshots" section is missing.`);
  } else {
    const rows = section
      .split("\n")
      .filter((l) => l.trim().startsWith("|"))
      .map((l) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|"),
      );
    const filled = rows.some((cells) => cells.length >= 2 && cells.slice(0, 2).every(hasImageOrLink));
    if (!filled) {
      problems.push(`UI code changed (${ui.join(", ")}) but the Light | Dark table has no screenshot in both columns.`);
    }
  }
  // Which image shows which UI can't be told from a file list: a reminder, not a failure.
  const notes = files.some((f) => f.startsWith("docs/images/"))
    ? []
    : [
        "UI code changed and no image in docs/images/ did: if one of them shows this UI, update it in this pull request.",
      ];
  return result(
    "Screenshots",
    problems,
    "Add a light and a dark theme screenshot (an image or a link in each column of the table) of every visible change, with fake data only.",
    notes,
  );
}

export function checkDocs(files, labels) {
  const features = [...new Set(files.map((f) => FEATURE_FILE.exec(f)?.[1]).filter(Boolean))];
  const problems = [];
  if (features.length && !files.some((f) => DOCS_FILE.test(f)) && !labels.includes(NO_DOCS_LABEL)) {
    problems.push(`Feature code changed (src/features/${features.join(", src/features/")}) but no docs did.`);
  }
  return result(
    "Docs with code",
    problems,
    `Update the feature's page in docs/features/ (or the README). If nothing a user sees or reads changed, ask the maintainer for the "${NO_DOCS_LABEL}" label.`,
  );
}

export function checkAttribution(body, commits) {
  const problems = [];
  const hit = (text) => ATTRIBUTION.some((re) => re.test(text ?? ""));
  if (hit(stripComments(body ?? ""))) problems.push("The description has an AI attribution line.");
  for (const c of commits) {
    if (hit(c.message)) problems.push(`Commit ${c.sha.slice(0, 7)} has an AI attribution line.`);
  }
  return result(
    "No AI attribution",
    problems,
    'Remove Co-authored-by trailers and "Generated with …" lines that name an AI tool, from the description and every commit (amend or rebase, then force-push).',
  );
}

export function checkAll({ title, body, labels = [], files = [], commits = [] }) {
  return [
    checkTitle(title),
    checkBody(body),
    checkScreenshots(body, files),
    checkDocs(files, labels),
    checkAttribution(body, commits),
  ];
}

export function renderSummary(results) {
  const failed = results.filter((r) => !r.ok);
  const lines = [failed.length ? `## PR rules: ${failed.length} failed` : "## PR rules: all passed", ""];
  for (const r of results) {
    lines.push(`- **${r.rule}**: ${r.ok ? "passed" : "failed"}`);
    for (const p of r.problems) lines.push(`  - ${p}`);
    if (!r.ok) lines.push(`  - How to fix: ${r.fix}`);
    for (const n of r.notes) lines.push(`  - Note: ${n}`);
  }
  lines.push("", 'The rules are in CONTRIBUTING.md, under "Pull request rules".');
  return lines.join("\n") + "\n";
}

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function fromGitHub(repo, number) {
  const api = (path) => JSON.parse(run("gh", ["api", path]));
  const pages = (path, jq) =>
    run("gh", ["api", "--paginate", path, "--jq", jq])
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const pr = api(`repos/${repo}/pulls/${number}`);
  return {
    title: pr.title,
    body: pr.body ?? "",
    labels: pr.labels.map((l) => l.name),
    files: pages(`repos/${repo}/pulls/${number}/files?per_page=100`, ".[] | .filename | tojson"),
    commits: pages(
      `repos/${repo}/pulls/${number}/commits?per_page=100`,
      ".[] | {sha: .sha, message: .commit.message} | tojson",
    ),
  };
}

function fromGit(base) {
  const files = run("git", ["diff", "--name-only", `${base}...HEAD`])
    .split("\n")
    .filter(Boolean);
  const commits = run("git", ["log", "--format=%H%x00%B%x01", `${base}..HEAD`])
    .split("\x01")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, message] = entry.split("\x00");
      return { sha, message };
    });
  return { files, commits };
}

function parseArgs(argv) {
  const args = { labels: [] };
  for (let i = 0; i < argv.length; i++) {
    const [key, value] = [argv[i], argv[i + 1]];
    if (key === "--title") args.title = value;
    else if (key === "--body") args.body = value;
    else if (key === "--body-file") args.body = fs.readFileSync(value, "utf8");
    else if (key === "--base") args.base = value;
    else if (key === "--label") args.labels.push(value);
    else throw new Error(`unknown option ${key}`);
    i++;
  }
  return args;
}

function main(argv) {
  const { PR_NUMBER, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
  let input;
  if (PR_NUMBER && GITHUB_REPOSITORY) {
    input = fromGitHub(GITHUB_REPOSITORY, PR_NUMBER);
  } else {
    const args = parseArgs(argv);
    if (args.title === undefined || args.body === undefined) {
      console.error('Usage: node scripts/pr-rules.mjs --title "Area: …" --body-file body.md [--base origin/main]');
      process.exit(2);
    }
    input = { ...args, ...fromGit(args.base ?? "origin/main") };
  }
  const results = checkAll(input);
  const summary = renderSummary(results);
  process.stdout.write(summary);
  if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, summary);
  for (const r of results.filter((r) => !r.ok)) {
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=PR rules: ${r.rule}::${r.problems.join(" ")} ${r.fix}`);
  }
  for (const n of results.flatMap((r) => r.notes)) {
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=PR rules::${n}`);
  }
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
