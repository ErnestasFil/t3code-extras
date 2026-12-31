import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  checkAll,
  checkAttribution,
  checkBody,
  checkCiChanges,
  checkDocs,
  checkScreenshots,
  checkTitle,
  approvalsFromTimeline,
  headPushedAt,
  labelsToRemove,
  approvalNotes,
  staleLabels,
  renderSummary,
  sections,
  workflowCommand,
} from "../../scripts/pr-rules.mjs";

const template = fs.readFileSync(new URL("../../.github/pull_request_template.md", import.meta.url), "utf8");
const filled = template.replace(
  "## What and why\n",
  "## What and why\n\nThe review timer shows seconds, because minutes hid short reviews.\n",
);
const withShots = (body, light, dark) => body.replace(/\| {7}\| {6}\|/, `| ${light} | ${dark} |`);

test("titles from the history and CONTRIBUTING pass", () => {
  for (const title of [
    "Reviews: a clear chevron shows whether a section is open or collapsed",
    "Labs: tabs per feature; a new thread provider per repository",
    "Usage: work on T3 Code 0.1.11 to 0.1.17",
    "Reviews: SVG icons instead of text symbols; every count in one font",
    "Quick actions: a movable section of the thread panel, with its own grip",
    "CI: readable check names",
    "Updates: restart T3 Code from the GitHub release dialog",
  ]) {
    assert.ok(checkTitle(title).ok, `${title}: ${checkTitle(title).problems}`);
  }
});

test("bad titles fail with the reason", () => {
  const problems = (title) => checkTitle(title).problems.join(" ");
  assert.match(problems("Fix the timer"), /doesn't start with an area/);
  assert.match(problems("Timer: seconds in the review timer"), /not a known area/);
  assert.match(problems("Reviews:no space after the colon"), /doesn't start with an area/);
  assert.match(problems("Reviews: show seconds in the timer."), /full stop/);
  assert.match(problems("Reviews: Show Seconds In The Review Timer"), /sentence case/);
  assert.match(problems("Reviews: fixes"), /what changes/);
  assert.match(problems(`Reviews: ${"a very long title ".repeat(6)}`), /characters long/);
  assert.match(problems(" Reviews: a leading space"), /space/);
});

test("the body: the template with a filled-in What and why passes, comments may stay", () => {
  assert.ok(checkBody(filled).ok, checkBody(filled).problems.join(" "));
});

test("the body: an untouched template or missing sections fail", () => {
  assert.deepEqual(checkBody(template).problems, ['"## What and why" is empty.']);
  assert.equal(checkBody("").problems.length, 3);
  assert.equal(checkBody(null).ok, false);
  const noChecklist = filled.slice(0, filled.indexOf("## Checklist"));
  assert.deepEqual(checkBody(noChecklist).problems, ['The "## Checklist" section is missing.']);
  // A heading inside an HTML comment doesn't count.
  assert.equal(checkBody("<!-- ## What and why -->\n## How it was tested\n## Checklist\n").ok, false);
  assert.ok(checkBody(filled.replace(/\n/g, "\r\n")).ok, "Windows line ends");
});

test("screenshots: needed only when UI code changed", () => {
  assert.ok(checkScreenshots(filled, ["src/features/usage/aggregator.mjs", "README.md"]).ok);
  for (const file of [
    "src/features/usage/client.js",
    "src/features/review-reminders/views.js",
    "src/features/settings/picker.js",
  ]) {
    assert.equal(checkScreenshots(filled, [file]).ok, false, file);
  }
});

test("screenshots: images or links in both columns pass, one column or none fails", () => {
  const ui = ["src/features/usage/client.js"];
  const md = withShots(filled, "![light](https://example.com/l.png)", "![dark](https://example.com/d.png)");
  assert.ok(checkScreenshots(md, ui).ok);
  const html = withShots(filled, '<img src="https://example.com/l.png">', '<img width="300" src="x.png">');
  assert.ok(checkScreenshots(html, ui).ok);
  const links = withShots(filled, "https://github.com/user-attachments/a", "https://github.com/user-attachments/b");
  assert.ok(checkScreenshots(links, ui).ok);
  const uploaded = withShots(
    filled,
    "![Light, open](https://github.com/user-attachments/assets/1b2c3d4e-0000-4000-8000-000000000001)",
    '<img alt="Dark, open" src="https://github.com/user-attachments/assets/1b2c3d4e-0000-4000-8000-000000000002" />',
  );
  assert.ok(checkScreenshots(uploaded, ui).ok, "images uploaded by gh --attach or drag and drop");
  assert.equal(checkScreenshots(withShots(filled, "![light](l.png)", "not updated"), ui).ok, false);
  assert.equal(checkScreenshots(withShots(filled, "<!-- ![a](b) -->", "<!-- ![a](b) -->"), ui).ok, false);
  assert.match(checkScreenshots(filled.replace("## Screenshots", "## Pictures"), ui).problems[0], /missing/);
});

test("screenshots: a reminder about docs/images, unless one changed", () => {
  const md = withShots(filled, "![l](https://e.com/l.png)", "![d](https://e.com/d.png)");
  assert.equal(checkScreenshots(md, ["src/features/usage/client.js"]).notes.length, 1);
  assert.equal(checkScreenshots(md, ["src/features/usage/client.js", "docs/images/usage.png"]).notes.length, 0);
});

test("docs with code: a feature's code needs its docs, or the maintainer's label", () => {
  assert.ok(checkDocs(["scripts/pr-rules.mjs", "src/features/index.mjs", "src/patcher.mjs"], []).ok, "not a feature");
  const code = ["src/features/usage/aggregator.mjs"];
  assert.match(checkDocs(code, []).problems[0], /src\/features\/usage/);
  assert.ok(checkDocs([...code, "docs/features/usage-per-account.md"], []).ok);
  assert.ok(checkDocs([...code, "README.md"], []).ok);
  assert.ok(checkDocs(code, ["no-docs-needed"]).ok);
  assert.equal(checkDocs([...code, "docs/how-it-works.md"], ["bug"]).ok, false, "not a feature page");
});

test("no AI attribution in the description or the commits", () => {
  const commit = (message) => ({ sha: "0123456789abcdef", message });
  assert.ok(
    checkAttribution(filled, [commit("Reviews: seconds\n\nCo-authored-by: Ada Lovelace <ada@example.com>")]).ok,
  );
  assert.ok(checkAttribution("Made the Claude Code tab clearer.", []).ok, "naming a tool is fine");
  const trailer = "Usage: a fix\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>";
  assert.deepEqual(checkAttribution("", [commit(trailer)]).problems, ["Commit 0123456 has an AI attribution line."]);
  assert.equal(checkAttribution("", [commit("x\n\nco-authored-by: GitHub Copilot <c@github.com>")]).ok, false);
  for (const body of [
    "Done.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)",
    "Generated by ChatGPT",
    "Generated with Codex",
  ]) {
    assert.deepEqual(checkAttribution(body, []).problems, ["The description has an AI attribution line."], body);
  }
});

test("all rules, and a summary that says what failed and how to fix it", () => {
  const results = checkAll({ title: "fix", body: template, files: ["src/features/usage/client.js"] });
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => r.rule),
    ["Title", "Body follows the template", "Screenshots", "Docs with code"],
  );
  const summary = renderSummary(results);
  assert.match(summary, /^## PR rules: 4 failed/);
  assert.match(summary, /- \*\*No AI attribution\*\*: passed/);
  assert.match(summary, /How to fix: Use "Area: what changes for the user"/);
  assert.match(summary, /Note: UI code changed/);
  const ok = checkAll({ title: "CI: a check of the pull request rules", body: filled, files: [".github/x.yml"] });
  assert.match(renderSummary(ok), /^## PR rules: all passed/);
});

test("titles: product names don't make a title Title Case", () => {
  for (const title of [
    "Reviews: Claude Code and Codex threads show the provider",
    "Updates: works on T3 Code Nightly with GitHub Copilot and Gemini",
    "Usage: Touch ID and macOS Keychain prompts are gone",
  ]) {
    assert.ok(checkTitle(title).ok, `${title}: ${checkTitle(title).problems}`);
  }
  assert.equal(checkTitle("Reviews: Claude Code Threads Show The Provider").ok, false);
});

test("AI attribution: prose and people called Claude are fine", () => {
  const commit = (message) => ({ sha: "abcdef0123456789", message });
  assert.ok(checkAttribution("Thread titles generated by Claude now show the model.", []).ok);
  assert.ok(checkAttribution("- Thread titles generated with Codex keep their case", []).ok);
  assert.ok(checkAttribution("", [commit("Fix\n\nCo-authored-by: Claude Monet <claude@example.com>")]).ok);
  assert.ok(checkAttribution("Mail noreply@anthropic.com is not a trailer.", []).ok);
  for (const message of [
    "Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>",
    "Fix\n\nCo-authored-by: Someone <bot@mail.anthropic.com>",
    "Fix\n\nCo-authored-by: Codex <codex@example.com>",
  ]) {
    assert.equal(checkAttribution("", [commit(message)]).ok, false, message);
  }
  for (const body of [
    "Done.\n\n- Generated with Claude Code",
    "> **Generated by Gemini**",
    "🤖️ Generated with Codex",
  ]) {
    assert.equal(checkAttribution(body, []).ok, false, body);
  }
});

test("CI changes need the maintainer's label", () => {
  const scripts = ["pr-rules", "design-lint", "release", "release-notes", "pack"].map((name) => `scripts/${name}.mjs`);
  for (const file of [".github/workflows/ci.yml", ...scripts]) {
    assert.match(checkCiChanges([file], []).problems[0], /maintainer reviews/, file);
    assert.ok(checkCiChanges([file], ["ci-change-reviewed"]).ok, file);
  }
  assert.ok(checkCiChanges(["scripts/build.mjs", ".github/pull_request_template.md", "CONTRIBUTING.md"], []).ok);
  const rules = checkAll({ title: "CI: x y", body: filled, files: [".github/workflows/pr-rules.yml"] });
  assert.deepEqual(
    rules.filter((r) => !r.ok).map((r) => r.rule),
    ["CI changes reviewed"],
  );
});

test("screenshots: the table's header row is not a screenshot", () => {
  const ui = ["src/features/usage/client.js"];
  const header = filled.replace("| Light | Dark |", "| ![l](https://e.com/l.png) | ![d](https://e.com/d.png) |");
  assert.equal(checkScreenshots(header, ui).ok, false);
  const noDivider = "## Screenshots\n\n| ![l](https://e.com/l.png) | ![d](https://e.com/d.png) |\n";
  assert.equal(checkScreenshots(noDivider, ui).ok, false, "a lone row is a header");
});

test("the body: an unclosed comment hides only its line; headings in code don't count", () => {
  const unclosed = "## What and why\n<!-- note\nReal text.\n## How it was tested\n## Checklist\n";
  assert.ok(checkBody(unclosed).ok, checkBody(unclosed).problems.join(" "));
  const fenced = "## What and why\n\n```md\n## Checklist\n```\n\n## How it was tested\n";
  assert.deepEqual([...sections(fenced).keys()], ["What and why", "How it was tested"]);
  assert.match(sections(fenced).get("What and why"), /## Checklist/);
  const tildes = "~~~\n```\n## Inside\n~~~\n## Outside\n";
  assert.deepEqual([...sections(tildes).keys()], ["Outside"]);
});

test("workflow commands are escaped", () => {
  assert.equal(
    workflowCommand("error", { title: "PR rules: a, b" }, "50% done\r\n::warning::x"),
    "::error title=PR rules%3A a%2C b::50%25 done%0D%0A::warning::x",
  );
  assert.equal(workflowCommand("warning", {}, "plain"), "::warning::plain");
});

// Approval labels: one-shot per head commit.
const SHA = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
const maintainers = new Set(["maintainer"]);
const labeled = (at, by = "maintainer", name = "ci-change-reviewed") => ({
  event: "labeled",
  created_at: at,
  actor: { login: by },
  label: { name },
});
const unlabeled = (at, by = "github-actions[bot]", name = "ci-change-reviewed") => ({
  event: "unlabeled",
  created_at: at,
  actor: { login: by },
  label: { name },
});
const committed = (date) => ({ event: "committed", committer: { date } });
const approvals = (timeline, runs = [{ created_at: "2026-12-18T10:00:00Z" }]) =>
  approvalsFromTimeline({ timeline, pushedAt: headPushedAt({ runs, timeline }), maintainers, headSha: SHA });

test("the head's push time: the first run for the head, force pushes and commit dates, the latest of them", () => {
  const runs = [{ created_at: "2026-12-18T10:05:00Z" }, { created_at: "2026-12-18T10:00:00Z" }];
  assert.equal(headPushedAt({ runs }), Date.parse("2026-12-18T10:00:00Z"));
  const forced = { event: "head_ref_force_pushed", created_at: "2026-12-18T11:00:00Z" };
  assert.equal(headPushedAt({ runs, timeline: [forced] }), Date.parse("2026-12-18T11:00:00Z"));
  assert.equal(
    headPushedAt({ timeline: [committed("2026-12-18T09:00:00Z")] }),
    Date.parse("2026-12-18T09:00:00Z"),
    "a commit dated later than any run",
  );
  assert.equal(headPushedAt({}), null);
});

test("approval: a maintainer's label added after the latest push approves the head", () => {
  assert.deepEqual(approvals([committed("2026-12-18T09:59:00Z"), labeled("2026-12-18T10:10:00Z")]), {
    "ci-change-reviewed": { by: "maintainer", at: "2026-12-18T10:10:00Z", sha: SHA },
  });
});

test("approval: a label added before a later push doesn't count", () => {
  assert.deepEqual(approvals([labeled("2026-12-18T09:30:00Z")]), {}, "before the head's first run");
  const forced = { event: "head_ref_force_pushed", created_at: "2026-12-18T10:20:00Z" };
  assert.deepEqual(approvals([labeled("2026-12-18T10:10:00Z"), forced]), {}, "before a force push");
});

test("approval: still counts after the workflow's bot removed the label, not after a person did", () => {
  const removedByBot = approvals([labeled("2026-12-18T10:10:00Z"), unlabeled("2026-12-18T10:11:00Z")]);
  assert.equal(removedByBot["ci-change-reviewed"].by, "maintainer");
  assert.deepEqual(
    approvals([labeled("2026-12-18T10:10:00Z"), unlabeled("2026-12-18T10:12:00Z", "maintainer")]),
    {},
    "withdrawn by hand",
  );
  const again = approvals([
    labeled("2026-12-18T10:10:00Z"),
    unlabeled("2026-12-18T10:12:00Z", "maintainer"),
    labeled("2026-12-18T10:15:00Z"),
  ]);
  assert.equal(again["ci-change-reviewed"].at, "2026-12-18T10:15:00Z");
});

test("approval: a label added by someone without write access, or another label, is ignored", () => {
  assert.deepEqual(approvals([labeled("2026-12-18T10:10:00Z", "contributor")]), {});
  assert.deepEqual(approvals([labeled("2026-12-18T10:10:00Z", "maintainer", "bug")]), {});
  assert.deepEqual(approvals([labeled("2026-12-18T10:10:00Z")], []), {}, "no push time known: no timeline approval");
  const docs = approvals([labeled("2026-12-18T10:10:00Z", "maintainer", "no-docs-needed")]);
  assert.deepEqual(Object.keys(docs), ["no-docs-needed"]);
});

test("the run after the bot removed the labels passes on the timeline's approvals", () => {
  const files = ["scripts/pr-rules.mjs", "src/features/usage/aggregator.mjs"];
  const input = { title: "CI: approval labels last one push", body: filled, files };
  const withLabels = checkAll({ ...input, labels: ["ci-change-reviewed", "no-docs-needed"] });
  assert.ok(withLabels.every((r) => r.ok));
  assert.deepEqual(labelsToRemove(withLabels, ["ci-change-reviewed", "no-docs-needed", "bug"]), [
    "ci-change-reviewed",
    "no-docs-needed",
  ]);
  // The unlabeled run: the labels are gone, the timeline still approves this head.
  const timeline = [
    labeled("2026-12-18T10:10:00Z"),
    labeled("2026-12-18T10:10:05Z", "maintainer", "no-docs-needed"),
    unlabeled("2026-12-18T10:12:00Z"),
    unlabeled("2026-12-18T10:12:01Z", "github-actions[bot]", "no-docs-needed"),
  ];
  const fromTimeline = approvals(timeline);
  const after = checkAll({ ...input, labels: [], approvals: fromTimeline });
  assert.ok(
    after.every((r) => r.ok),
    after.flatMap((r) => r.problems).join(" "),
  );
  assert.deepEqual(labelsToRemove(after, []), [], "nothing left to remove");
  const summary = renderSummary(after, { labels: [], approvals: fromTimeline });
  assert.match(summary, /`ci-change-reviewed`: Approved by @maintainer at 2026-12-18T10:10:00Z for 0a1b2c3d/);
  // A new push: the old approval is gone and the rule fails again.
  const pushed = approvals(timeline, [{ created_at: "2026-12-18T10:30:00Z" }]);
  assert.deepEqual(pushed, {});
  assert.equal(
    checkAll({ ...input, labels: [], approvals: pushed }).every((r) => r.ok),
    false,
  );
});

test("a failing run removes no labels", () => {
  const results = checkAll({ title: "nope", body: filled, labels: ["ci-change-reviewed"] });
  assert.deepEqual(labelsToRemove(results, ["ci-change-reviewed"]), []);
});

test("a label left on from before the latest push doesn't approve the new head, and is removed", () => {
  const input = { title: "CI: approval labels last one push", body: filled, files: [".github/workflows/ci.yml"] };
  const labels = ["ci-change-reviewed"];
  // Added at 10:10, then a push at 10:30 (the head's first run); the label is still on.
  const fresh = approvals([labeled("2026-12-18T10:10:00Z")], [{ created_at: "2026-12-18T10:30:00Z" }]);
  const stale = staleLabels(labels, fresh, true);
  assert.deepEqual(stale, ["ci-change-reviewed"]);
  const results = checkAll({ ...input, labels, approvals: fresh, stale });
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => r.rule),
    ["CI changes reviewed"],
  );
  assert.deepEqual(labelsToRemove(results, labels, stale), ["ci-change-reviewed"], "cleared for a fresh approval");
  assert.match(renderSummary(results, { labels, approvals: fresh, stale }), /doesn't approve this head; add it again/);
  // Without a readable timeline, a label on the pull request counts as it is.
  assert.deepEqual(staleLabels(labels, {}, false), []);
  assert.ok(checkAll({ ...input, labels, approvals: {}, stale: [] }).every((r) => r.ok));
});

test("approval notes for the removal job's summary", () => {
  const a = { by: "maintainer", at: "2026-12-18T10:10:00Z", sha: SHA };
  assert.deepEqual(
    approvalNotes({
      labels: ["ci-change-reviewed", "no-docs-needed", "bug"],
      approvals: { "ci-change-reviewed": a },
      stale: ["no-docs-needed"],
    }),
    {
      "no-docs-needed":
        "Added before the latest push or not by a maintainer, so it doesn't approve this head; add it again to approve",
      "ci-change-reviewed": `Approved by @maintainer at 2026-12-18T10:10:00Z for ${SHA}`,
    },
  );
  assert.deepEqual(approvalNotes({ labels: ["no-docs-needed"] }), { "no-docs-needed": "On the pull request" });
});
