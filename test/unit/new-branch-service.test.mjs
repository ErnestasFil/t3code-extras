// New branch's main-process part on real git repositories in a temporary folder: a "remote" that is a
// folder too, so nothing leaves this computer.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { ROUTE } from "../../src/features/new-branch/locate.mjs";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";
import { request } from "../../src/features/new-branch/selftest.mjs";
import { createNewBranchService } from "../../src/features/new-branch/service.js";
import { createPlainFiles } from "../../src/plain-files.js";
import { commit, env, git, makeRepository } from "../helpers/made-up-repository.mjs";

let dir;
before(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3x-new-branch-git-")));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let count = 0;
const repository = (options) => makeRepository(path.join(dir, `r ž${++count}`), options);
const push = (other, branch, name) => {
  git(other, "switch", "-q", "-C", branch);
  const sha = commit(other, name);
  git(other, "push", "-q", "-f", "origin", branch);
  return sha;
};
const refsOf = (root) => git(root, "for-each-ref", "refs/heads", "--format=%(refname) %(objectname)");

const commands = [];
function service() {
  const real = createRequire(import.meta.url);
  const childProcess = {
    execFile: (file, args, ...rest) => (commands.push(args), real("node:child_process").execFile(file, args, ...rest)),
  };
  const host = { process: { env: { ...env, T3CODE_EXTRAS_GIT_FOLDERS: "/usr/bin" } }, Response };
  const require = (name) => (name === "node:child_process" ? childProcess : real(name));
  return createNewBranchService(require, { route: ROUTE }, host, createNewBranchRules, createPlainFiles);
}
const { internals: it, protocolHandler } = service();
const refused = (promise, code, message) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    assert.match(error.message, message);
    return true;
  });

test("the base: worky.json's baseBranch, else the remote's default branch", async () => {
  const plain = repository();
  assert.deepEqual(await it.info({ root: plain.root }), {
    remote: "origin",
    bases: ["development", "main"],
    base: "main",
  });
  fs.writeFileSync(path.join(plain.root, "worky.json"), '{"baseBranch":"development"}');
  assert.equal((await it.info({ root: plain.root })).base, "development");
  fs.writeFileSync(path.join(plain.root, "worky.json"), '{"baseBranch":"origin/development"}');
  assert.equal((await it.info({ root: plain.root })).base, "development");
  for (const text of ["{ broken", '{"baseBranch":"--upload-pack=x"}', '{"baseBranch":7}']) {
    fs.writeFileSync(path.join(plain.root, "worky.json"), text);
    assert.equal((await it.info({ root: plain.root })).base, "main", text);
  }
  // Not in the checkout, but on the remote's default branch.
  const shared = repository({ worky: '{"baseBranch":"development"}' });
  fs.rmSync(path.join(shared.root, "worky.json"));
  assert.equal((await it.info({ root: shared.root })).base, "development");
});

test("a new branch: the base is fetched, and nothing local changes", async () => {
  const { root, other } = repository();
  const newest = push(other, "development", "newer");
  const before = refsOf(root);
  const found = await it.prepare({ root, branch: "SHOP-214", base: "development" });
  assert.equal(found.state, "new");
  assert.equal(found.baseRef, "origin/development");
  assert.equal(git(root, "rev-parse", "refs/remotes/origin/development"), newest);
  assert.equal(refsOf(root), before, "no branch is made or moved here");
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("a branch that exists here keeps its commits", async () => {
  const { root, other } = repository();
  git(root, "branch", "SHOP-1");
  push(other, "SHOP-1", "theirs");
  const before = refsOf(root);
  const found = await it.prepare({ root, branch: "SHOP-1", base: "main" });
  assert.deepEqual([found.state, found.worktree], ["local", null]);
  assert.equal(refsOf(root), before);
});

test("a branch that is only on the remote, pushed a moment ago", async () => {
  const { root, other } = repository();
  const sha = push(other, "SHOP-2", "theirs");
  assert.equal((await it.check({ root, branch: "SHOP-2" })).state, "new", "not known here yet");
  assert.equal((await it.refresh({ root })).refreshed, true);
  assert.equal((await it.check({ root, branch: "SHOP-2" })).state, "remote");
  const found = await it.prepare({ root, branch: "SHOP-2", base: "main" });
  assert.equal(found.state, "remote");
  assert.equal(git(root, "rev-parse", "refs/remotes/origin/SHOP-2"), sha);
  // Deleted there since: a new branch.
  git(other, "push", "-q", "origin", "--delete", "SHOP-2");
  assert.equal((await it.prepare({ root, branch: "SHOP-2", base: "main" })).state, "new");
});

test("a branch with a worktree, in the project's folder, and with a folder that is gone", async () => {
  const { root, at } = repository();
  const tree = path.join(at, "tree");
  git(root, "worktree", "add", "-q", "-b", "SHOP-3", tree);
  const found = await it.prepare({ root, branch: "SHOP-3", base: "main" });
  assert.deepEqual([found.state, found.worktree, found.isMain], ["local", tree, false]);
  const main = await it.check({ root, branch: "main" });
  assert.deepEqual([main.worktree, main.isMain], [root, true]);
  // From the worktree's own folder too: T3 may have a project there.
  assert.equal((await it.check({ root: tree, branch: "SHOP-3" })).worktree, tree);
  assert.deepEqual((await it.roots({ roots: [root, tree, "/not/there", "relative"] })).roots, [
    { root, here: true, worktree: false },
    { root: tree, here: true, worktree: true },
    { root: "/not/there", here: false, worktree: false },
  ]);
  fs.rmSync(tree, { recursive: true });
  await refused(it.prepare({ root, branch: "SHOP-3", base: "main" }), "worktree", /gone from .*git worktree prune/);
  assert.match(git(root, "worktree", "list"), /tree/, "it is not pruned by us");
});

for (const [name, make] of [
  ["spaces, quotes and other letters", (root, at) => ["worktree", "add", "-q", "-b", "SHOP-3", `${at}/ą ž "日本" \\n`]],
  ["locked", (root, at) => ["worktree", "add", "-q", "--lock", "--reason", "a\n\nb", "-b", "SHOP-3", `${at}/tree`]],
  [
    "moved",
    (root, at) => {
      git(root, "worktree", "add", "-q", "-b", "SHOP-3", `${at}/tree`);
      return ["worktree", "move", `${at}/tree`, `${at}/moved`];
    },
  ],
  [
    "a path with a link in it",
    (root, at) => {
      fs.mkdirSync(`${at}/real`);
      fs.symlinkSync(`${at}/real`, `${at}/link`);
      return ["worktree", "add", "-q", "-b", "SHOP-3", `${at}/link/tree`];
    },
  ],
  [
    "relative paths",
    (root, at) => ["-c", "worktree.useRelativePaths=true", "worktree", "add", "-q", "-b", "SHOP-3", `${at}/tree`],
  ],
])
  test(`a real worktree is used: ${name}`, async (t) => {
    const { root, at } = repository();
    git(root, ...make(root, at));
    git(root, "worktree", "add", "-q", "-b", "SHOP-4", `${at}/project`);
    // The project itself: the main checkout, one of its folders, a linked worktree, and through a link.
    fs.mkdirSync(`${root}/packages`);
    fs.symlinkSync(root, `${at}/shortcut`);
    for (const project of [root, `${root}/packages`, `${at}/project`, `${at}/shortcut`]) {
      const found = await it.prepare({ root: project, branch: "SHOP-3", base: "main" });
      assert.ok(found.worktree, project);
      assert.equal(found.isMain, false);
      assert.equal(git(found.worktree, "branch", "--show-current"), "SHOP-3");
      if (name !== "relative paths") continue;
      if (!/^gitdir: \.\./.test(fs.readFileSync(`${found.worktree}/.git`, "utf8")))
        return t.skip("this git has no relative worktrees");
    }
  });

// What each project sees of a branch: [worktree, isMain, isProject, elsewhere].
const seen = async (root, branch) => {
  const found = await it.check({ root, branch });
  return [found.worktree, found.isMain, found.isProject, found.elsewhere];
};
test("which branch is open in the project's own folder: the main checkout, a worktree, a folder in them, a link", async () => {
  const { root, at } = repository();
  const [tree, other] = [path.join(at, "tree"), path.join(at, "second")];
  git(root, "worktree", "add", "-q", "-b", "SHOP-1", tree);
  git(root, "worktree", "add", "-q", "-b", "SHOP-2", other);
  git(root, "branch", "SHOP-3");
  for (const [folder, name] of [
    [root, "main"],
    [tree, "tree"],
  ]) {
    fs.mkdirSync(path.join(folder, "packages"));
    fs.symlinkSync(folder, path.join(at, `link to ${name}`));
  }
  const free = [null, false, false, null];
  for (const project of [root, path.join(root, "packages"), path.join(at, "link to main")]) {
    assert.deepEqual(await seen(project, "main"), [root, true, true, null], project);
    assert.deepEqual(await seen(project, "SHOP-1"), [tree, false, false, null], project);
    assert.deepEqual(await seen(project, "SHOP-3"), free, project);
  }
  for (const project of [tree, path.join(tree, "packages"), path.join(at, "link to tree")]) {
    assert.deepEqual(await seen(project, "main"), [null, true, false, root], project);
    assert.deepEqual(await seen(project, "SHOP-1"), [tree, false, true, null], project);
    assert.deepEqual(await seen(project, "SHOP-2"), [other, false, false, null], project);
    assert.deepEqual(await seen(project, "SHOP-3"), free, project);
    await refused(
      it.prepare({ root: project, branch: "main", base: "main" }),
      "elsewhere",
      /^The branch main is open in /,
    );
    for (const branch of ["SHOP-1", "SHOP-2", "SHOP-3", "SHOP-4"])
      assert.equal((await it.prepare({ root: project, branch, base: "main" })).elsewhere, null);
  }
});

test("names in other letters than on the disk are the same folder", async (t) => {
  const { root, at } = repository();
  const shout = path.join(at, "SHOP");
  if (!fs.existsSync(shout)) return t.skip("this disk tells the letter case apart");
  assert.deepEqual((await seen(shout, "main")).slice(1), [true, true, null]);
  git(root, "worktree", "add", "-q", "-b", "SHOP-1", path.join(at, "tree"));
  assert.deepEqual((await seen(path.join(at, "TREE"), "SHOP-1")).slice(1), [false, true, null]);
});

test("names git can't have next to each other", async () => {
  const { root } = repository();
  git(root, "branch", "shop/a");
  await refused(it.prepare({ root, branch: "shop", base: "main" }), "conflict", /shop\/a exists/);
  await refused(it.prepare({ root, branch: "Shop/A", base: "main" }), "conflict", /shop\/a exists/);
});

test("the base is gone, the remote can't be reached", async () => {
  const { root, other, remote } = repository();
  git(other, "push", "-q", "origin", "--delete", "development");
  await refused(
    it.prepare({ root, branch: "SHOP-4", base: "development" }),
    "gone",
    /^development is not on origin any more$/,
  );
  fs.renameSync(remote, `${remote}-moved`);
  await assert.rejects(it.prepare({ root, branch: "SHOP-4", base: "main" }), /origin|main|SHOP-4/);
  const { refreshed, problem } = await it.refresh({ root });
  assert.equal(refreshed, false);
  assert.ok(problem);
  assert.equal((await it.check({ root, branch: "SHOP-4" })).state, "new", "what is known here still works");
});

test("a repository without a remote starts from a branch here", async () => {
  const { root } = repository();
  git(root, "remote", "remove", "origin");
  assert.deepEqual(await it.info({ root }), { remote: null, bases: ["main"], base: "main" });
  const found = await it.prepare({ root, branch: "SHOP-5", base: "main" });
  assert.deepEqual([found.state, found.baseRef, found.remote], ["new", "main", null]);
  await refused(it.prepare({ root, branch: "SHOP-5", base: "nope" }), "gone", /no branch nope/);
  assert.equal((await it.refresh({ root })).refreshed, false);
});

test("what reaches git is checked, and git never writes a branch, a worktree or the remote", async () => {
  const { root } = repository();
  const from = commands.length;
  for (const branch of ["--force", "a b", "a..b", "", null, { a: 1 }, "x\n--all"])
    await refused(it.prepare({ root, branch, base: "main" }), "name", /./);
  for (const base of ["--upload-pack=touch x", "", undefined])
    await refused(it.prepare({ root, branch: "ok", base }), "base", /./);
  for (const folder of ["relative", "/", 7, undefined, path.join(dir, "nowhere"), dir])
    await refused(it.prepare({ root: folder, branch: "ok", base: "main" }), "folder", /project's folder/);
  assert.ok(!commands.slice(from).some((args) => args.some((arg) => /force|upload-pack|all$/.test(arg))));
  const allowed = new Set([
    "rev-parse",
    "remote",
    "for-each-ref",
    "symbolic-ref",
    "cat-file",
    "worktree",
    "fetch",
    "config",
  ]);
  for (const [, , command, ...args] of commands) {
    assert.ok(allowed.has(command), command);
    if (command === "worktree") assert.deepEqual(args, ["list", "--porcelain"]);
    if (command === "remote") assert.deepEqual(args, []);
    if (command === "fetch")
      assert.ok(!args.some((arg) => /^--(prune|force)|^-f|:refs\/heads/.test(arg)), args.join(" "));
  }
});

test("only the app's own pages get an answer; T3's requests go on to T3", async () => {
  const { root } = repository();
  const handler = protocolHandler(() => "T3");
  assert.equal(handler(new Request("t3code://app/index.html")), "T3");
  assert.equal((await handler(request("info", { root }, {}))).status, 403);
  assert.equal(
    (await handler(request("info", { root }, { "x-t3code-extras": "1", origin: "https://example.com" }))).status,
    403,
  );
  assert.equal((await handler(request("nothing", {}))).status, 404);
  const answer = await (await handler(request("info", { root }))).json();
  assert.equal(answer.base, "main");
  const failed = await (await handler(request("info", { root: "/not/there" }))).json();
  assert.deepEqual(failed.error, { code: "folder", message: "The project's folder isn't on this Mac" });
});
