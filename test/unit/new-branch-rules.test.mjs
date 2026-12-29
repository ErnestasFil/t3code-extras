// New branch: names, Linear links and failures in plain words. The names are compared with git itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";

const rules = createNewBranchRules();

test("a Linear link becomes its issue code, anything else stays as typed", () => {
  for (const [text, branch] of [
    ["https://linear.app/x/issue/SHOP-214/some-title", "SHOP-214"],
    ["https://linear.app/acme-shop/issue/shop-7", "SHOP-7"],
    [" https://linear.app/acme/issue/SHOP-214/round-totals?tab=activity#comment-1 \n", "SHOP-214"],
    ["linear.app/acme/issue/A1-3/", "A1-3"],
    ["SHOP-214", "SHOP-214"],
    ["  fix/Rounding_errors ", "fix/Rounding_errors"],
    ["shop-214", "shop-214"],
  ])
    assert.equal(rules.branchOf(text), branch, text);
  for (const text of [
    "https://linear.app/acme/project/shop-214",
    "https://linear.app.example.com/x/issue/SHOP-214",
    "https://example.com/linear.app/x/issue/SHOP-214",
    "https://linear.app/x/issue/SHOP-214/two words",
  ]) {
    assert.equal(rules.linearIssue(text), null, text);
    assert.ok(rules.branchProblem(rules.branchOf(text)), `${text} is not taken as a name`);
  }
});

const good = [
  "SHOP-214",
  "fix/rounding",
  "a/b/c",
  "ünï/çode",
  "v1.2",
  "feat/#12",
  "a@b",
  "x{y}",
  "@a",
  "a-",
  "1",
  "it's",
  "$(x)",
  "a;b",
  "a&b",
];
const bad = [
  "",
  "-x",
  "--force",
  "a b",
  "a..b",
  "a~1",
  "a^",
  "a:b",
  "a?",
  "a*",
  "a[b",
  "a\\b",
  "/a",
  "a/",
  "a//b",
  "a.",
  ".a",
  "a/.b",
  "a.lock",
  "a.lock/b",
  "a@{b",
  "@",
  "HEAD",
  "a\tb",
  "a\u0007b",
  "a\u007fb",
];
test("the names git takes, and only those", () => {
  for (const [names, ok] of [
    [good, true],
    [bad, false],
  ])
    for (const name of names) {
      const git = spawnSync("git", ["check-ref-format", "--branch", name]).status === 0;
      // git takes "@" there as "the current branch"; as the name of a new branch it doesn't.
      if (name !== "@" && name !== "HEAD") assert.equal(git, ok, `git on ${JSON.stringify(name)}`);
      const problem = rules.branchProblem(name);
      assert.equal(problem === null, ok, `${JSON.stringify(name)}: ${problem}`);
      if (problem) assert.ok(problem.length < 60 && !problem.endsWith("."), problem);
    }
  assert.ok(rules.branchProblem("refs/heads/x"));
  assert.ok(rules.branchProblem("x".repeat(201)));
  assert.ok(rules.branchProblem(undefined));
});

test("names that can't be next to each other", () => {
  assert.equal(rules.conflictOf("a/b", ["main", "a"]), "a");
  assert.equal(rules.conflictOf("a", ["a/b"]), "a/b");
  assert.equal(rules.conflictOf("shop-214", ["SHOP-214"]), "SHOP-214");
  assert.equal(rules.conflictOf("a/b", ["a/c", "ab", "a/b"]), null);
});

test("git's and T3's failures in plain words", () => {
  const about = { name: "development", remote: "origin" };
  const code = (stderr) => rules.fetchProblem(stderr, about).code;
  assert.deepEqual(rules.fetchProblem("fatal: couldn't find remote ref refs/heads/development", about), {
    code: "gone",
    message: "development is not on origin any more",
  });
  assert.equal(code("fatal: unable to access 'https://x/': Could not resolve host: x"), "network");
  assert.equal(
    code("ssh: connect to host x port 22: Connection refused\nfatal: Could not read from remote repository."),
    "network",
  );
  assert.equal(code("git@x: Permission denied (publickey).\nfatal: Could not read from remote repository."), "login");
  assert.equal(code("fatal: could not read Username for 'https://x': terminal prompts disabled"), "login");
  assert.equal(code("timed out"), "network");
  assert.match(rules.fetchProblem("fatal: something new", about).message, /: something new$/);
  const cause = { message: "Workspace preparation failed during provision worktree: the folder is taken" };
  assert.equal(rules.t3Problem({ _tag: "Failure", failure: cause }), "the folder is taken");
  assert.equal(rules.t3Problem({ _tag: "Failure" }), "T3 Code could not do it");
});
