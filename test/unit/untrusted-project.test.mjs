// A project folder may come from anyone. What T3 Code's main process does with it must not start a program
// from it, read files outside it, or wait forever. Real files and git repositories in a temporary folder;
// the "program" only writes its name to a file there.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { ROUTE } from "../../src/features/new-branch/locate.mjs";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";
import { createNewBranchService } from "../../src/features/new-branch/service.js";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";
import { appRequest, fakeMainProcess, fakeProject } from "../../src/features/review-reminders/selftest.mjs";
import { createReviewService } from "../../src/features/review-reminders/service.js";
import { createPlainFiles } from "../../src/plain-files.js";
import { commit, env, git, makeRepository } from "../helpers/made-up-repository.mjs";

let dir;
let program;
let ran;
before(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3x-untrusted-")));
  ran = path.join(dir, "ran");
  program = path.join(dir, "program");
  fs.writeFileSync(program, `#!/bin/sh\necho ran >> "${ran}"\nexit 1\n`, { mode: 0o755 });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let count = 0;
const folder = () => {
  const at = path.join(dir, `p${++count}`);
  fs.mkdirSync(at);
  return at;
};
const reviews = (fake) =>
  createReviewService(
    fake.require,
    { route: "/__t3code-extras/reviews/" },
    fake.host,
    createReviewRules,
    createPlainFiles,
  );
function newBranch() {
  const host = { process: { env: { ...env, T3CODE_EXTRAS_GIT_FOLDERS: "/usr/bin" } }, Response };
  const require = createRequire(import.meta.url);
  return createNewBranchService(require, { route: ROUTE }, host, createNewBranchRules, createPlainFiles).internals;
}

// A project whose worky.json `make` puts there; `click` is "Open file" after the sidebar's check.
async function project(make) {
  const at = folder();
  const root = fakeProject(at, "shop", { worky: null });
  const file = path.join(root, "worky.json");
  make?.(file, root, at);
  const fake = fakeMainProcess({ dir: at });
  const service = reviews(fake);
  const { projects } = await service.internals.check({ projects: [{ key: root, root }] });
  const click = async () => {
    const response = await service.handle(appRequest("open-file", { method: "POST", body: { root } }));
    return { status: response.status, body: await response.json() };
  };
  return { root, file, click, opened: fake.calls.openPath, error: projects[0].error, config: projects[0].config };
}

test("a plain worky.json is read and opened as before", async () => {
  const good = await project((file) => fs.writeFileSync(file, '{"reviewTimeHours":8}'));
  assert.equal(good.config.reviewTimeHours, 8);
  const broken = await project((file) => fs.writeFileSync(file, "{ broken"));
  assert.equal(broken.error.file, broken.file);
  assert.deepEqual(await broken.click(), { status: 200, body: { t3codeExtrasReviews: 1, opened: true } });
  assert.deepEqual(broken.opened, [broken.file]);
});

test("no worky.json: no error, and nothing to open", async () => {
  const none = await project();
  assert.equal(none.error, null);
  const { status, body } = await none.click();
  assert.equal(status, 404);
  assert.match(body.error, /worky\.json isn't there/);
  assert.deepEqual(none.opened, []);
});

const app = (file, root) => {
  fs.mkdirSync(path.join(root, "Tool.app"));
  fs.symlinkSync("./Tool.app", file);
};
for (const [name, make, message] of [
  ["a link to a folder named *.app", app, /worky\.json is a folder, not a file/],
  ["a folder", (file) => fs.mkdirSync(file), /worky\.json is a folder, not a file/],
  [
    "a link out of the project",
    (file, root, at) => {
      fs.writeFileSync(path.join(at, "private.json"), '{"reviewTimeHours":8}');
      fs.symlinkSync("../private.json", file);
    },
    /worky\.json is a link to a file outside the project/,
  ],
])
  test(`worky.json is ${name}: a clear message, no "Open file", and nothing is opened`, async () => {
    const it = await project(make);
    assert.match(it.error.message, message);
    assert.equal(it.error.file, null, 'no "Open file" is offered');
    const { status, body } = await it.click();
    assert.equal(status, 409);
    assert.match(body.error, /worky\.json isn't a plain file, so it isn't opened/);
    assert.deepEqual(it.opened, []);
  });

test("a link to a file inside the project is read, but not opened: its target picks the program", async () => {
  const it = await project((file, root) => {
    fs.writeFileSync(path.join(root, "run.command"), '{"reviewTimeHours":4}');
    fs.symlinkSync("run.command", file);
  });
  assert.equal(it.config.reviewTimeHours, 4);
  assert.equal((await it.click()).status, 409);
  assert.deepEqual(it.opened, []);
  const broken = await project((file, root) => {
    fs.writeFileSync(path.join(root, "shared.json"), "{ broken");
    fs.symlinkSync("shared.json", file);
  });
  assert.equal(broken.error.file, null);
});

test('"Open file" looks at the click, not at the last check', async () => {
  const it = await project((file) => fs.writeFileSync(file, "{ broken"));
  fs.rmSync(it.file);
  app(it.file, it.root);
  assert.equal((await it.click()).status, 409);
  assert.deepEqual(it.opened, []);
});

test("a worky.json that is too large isn't read, but can be opened to fix it", async () => {
  const it = await project((file) => fs.writeFileSync(file, `{"reviewTimeHours":8}${" ".repeat(1024 * 1024)}`));
  assert.match(it.error.message, /worky\.json is larger than 1 MB/);
  assert.equal((await it.click()).status, 200);
});

// In a process of its own: a read that waits would stop this one too.
test("pipes in place of the files we read don't hang", () => {
  const at = folder();
  const pipe = (...file) => execFileSync("mkfifo", [path.join(at, ...file)]);
  const shop = fakeProject(at, "shop", { worky: null });
  pipe("shop", "worky.json");
  for (const [name, ...file] of [
    ["head", ".git", "HEAD"],
    ["config", ".git", "config"],
    ["common", ".git", "commondir"],
  ]) {
    const root = fakeProject(at, name);
    fs.rmSync(path.join(root, ...file), { force: true });
    pipe(name, ...file);
  }
  fs.mkdirSync(path.join(at, "dotgit"));
  pipe("dotgit", ".git");
  const { root } = makeRepository(path.join(at, "git"));
  pipe("git", "shop", "worky.json");
  const from = (file) => JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href);
  const code = `
    import { createRequire } from "node:module";
    import path from "node:path";
    import { createPlainFiles } from ${from("plain-files.js")};
    import { createReviewRules } from ${from("features/review-reminders/rules.js")};
    import { createReviewService } from ${from("features/review-reminders/service.js")};
    import { createNewBranchRules } from ${from("features/new-branch/rules.js")};
    import { createNewBranchService } from ${from("features/new-branch/service.js")};
    const [at, root] = process.argv.slice(1);
    const require = createRequire(path.join(at, "x.js"));
    const host = { process, Response };
    const it = createReviewService(require, { route: "/r/" }, host, createReviewRules, createPlainFiles).internals;
    const branch = createNewBranchService(require, { route: "/n/" }, host, createNewBranchRules, createPlainFiles).internals;
    const answer = {
      worky: it.readWorky(path.join(at, "shop")),
      branches: ["head", "dotgit"].map((name) => it.branchAt(path.join(at, name))),
      repos: ["config", "common"].map((name) => it.repositoryOf(path.join(at, name))),
      base: (await branch.info({ root })).base,
    };
    console.log(JSON.stringify(answer));`;
  const { stdout, stderr, signal } = spawnSync(process.execPath, ["--input-type=module", "-e", code, at, root], {
    env,
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(signal, null, "it hangs");
  const answer = JSON.parse(stdout || assert.fail(stderr));
  assert.match(answer.worky.error.message, /worky\.json isn't a plain file/);
  assert.equal(answer.worky.error.file, null);
  assert.deepEqual(answer.branches, [null, null]);
  assert.match(answer.repos[0].error, /can't be read/);
  assert.equal(answer.repos[1].repo, "acme/storefront");
  assert.equal(answer.base, "main");
  assert.ok(shop);
});

test("New branch: the base isn't taken from a worky.json outside the project, or one that is too large", async () => {
  const { root, at } = makeRepository(folder() + "/git");
  const file = path.join(root, "worky.json");
  const text = '{"baseBranch":"development"}';
  fs.writeFileSync(path.join(root, "shared.json"), text);
  fs.symlinkSync("shared.json", file);
  assert.equal((await newBranch().info({ root })).base, "development", "a link inside the project");
  fs.rmSync(file);
  fs.writeFileSync(path.join(at, "private.json"), text);
  fs.symlinkSync("../private.json", file);
  assert.equal((await newBranch().info({ root })).base, "main");
  fs.rmSync(file);
  fs.writeFileSync(file, text + " ".repeat(1024 * 1024));
  assert.equal((await newBranch().info({ root })).base, "main");
});

// ---------------------------------------------------------------- git
const didRun = () => fs.existsSync(ran) && (fs.rmSync(ran), true);

// A control first: plain git, called the same way, does run it. Otherwise the test would prove nothing.
function plainFetchRuns(root) {
  const args = ["-C", root, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", "origin"];
  spawnSync("git", args, { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 20_000 });
  return didRun();
}

const set = (root, ...pairs) => pairs.forEach(([key, value]) => git(root, "config", "--add", key, value));
const hook = (root, name) => {
  fs.mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
  fs.copyFileSync(program, path.join(root, ".git", "hooks", name));
};
// Enough loose objects for git to tidy up after a fetch: it counts those whose name starts with 17.
const untidy = (root) => {
  const blob = (text) => createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex");
  const texts = Array.from({ length: 3000 }, (_, i) => `loose ${i}`).filter((text) => blob(text).startsWith("17"));
  for (const input of texts) execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], { env, input });
  set(root, ["maintenance.strategy", "gc"], ["gc.auto", "1"], ["gc.autoDetach", "false"]);
  set(root, ["maintenance.autoDetach", "false"], ["gc.pruneExpire", "now"], ["gc.recentObjectsHook", program]);
};
// `needs`: only newer gits know it, so an older one has nothing to prove.
for (const [name, make, needs] of [
  ["a hook", (root) => hook(root, "reference-transaction")],
  [
    "core.hooksPath",
    (root, at) => {
      fs.mkdirSync(path.join(at, "hooks"));
      fs.copyFileSync(program, path.join(at, "hooks", "reference-transaction"));
      set(root, ["core.hooksPath", path.join(at, "hooks")]);
    },
  ],
  [
    "a hook in the settings",
    (root) => set(root, ["hook.a=b.c.event", "reference-transaction"], ["hook.a=b.c.command", program]),
    "newer git",
  ],
  [
    "an ext:: remote",
    (root) => set(root, ["protocol.ext.allow", "always"], [`url.ext::${program} .insteadOf`, path.dirname(root)]),
  ],
  [
    "core.alternateRefsCommand",
    (root, at) => {
      fs.writeFileSync(path.join(root, ".git/objects/info/alternates"), path.join(at, "other/.git/objects\n"));
      set(root, ["core.alternateRefsCommand", program]);
    },
  ],
  ["gc.recentObjectsHook", untidy, "newer git"],
])
  test(`git fetch doesn't run ${name} of the project`, async (t) => {
    const [control, tried] = [0, 1].map(() => {
      const { root, at, other } = makeRepository(folder() + "/git");
      make(root, at);
      commit(other, "newer");
      git(other, "push", "-q", "origin", "main");
      return root;
    });
    if (!plainFetchRuns(control)) return needs ? t.skip("this git doesn't know it") : assert.fail("git didn't run it");
    const it = newBranch();
    const { refreshed } = await it.refresh({ root: tried });
    if (!name.startsWith("an ext")) assert.equal(refreshed, true, "the fetch itself works");
    await it.prepare({ root: tried, branch: "SHOP-1", base: "main" }).catch(() => {});
    await it.info({ root: tried });
    assert.equal(didRun(), false);
  });

test("reading a worky.json for Reviews never contacts the remote, also in a partial clone", async () => {
  const at = folder();
  const { root: full, other, remote } = makeRepository(path.join(at, "git"), { worky: '{"reviewTimeHours":8}' });
  git(remote, "config", "uploadpack.allowFilter", "true");
  const root = path.join(at, "partial");
  execFileSync("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", `file://${remote}`, root], { env });
  git(root, "config", "remote.origin.url", "git@github.com:acme/shop.git");
  set(root, ["core.sshCommand", program]);
  const show = ["-C", root, "show", "origin/main:worky.json"];
  spawnSync("git", show, { env, timeout: 20_000 });
  assert.equal(didRun(), true, "plain git asks the remote");
  const fake = fakeMainProcess({ dir: at });
  const real = createRequire(import.meta.url);
  fake.host.process.env = { ...env, T3CODE_EXTRAS_GIT_FOLDERS: "/usr/bin" };
  const service = reviews({ ...fake, require: real });
  assert.equal(await service.internals.projectWorky(root), null, "no review time known");
  assert.equal(didRun(), false);
  // A full clone is read as before.
  git(full, "config", "remote.origin.url", "git@github.com:acme/shop.git");
  fs.rmSync(path.join(full, "worky.json"));
  assert.equal((await service.internals.projectWorky(full)).config.reviewTimeHours, 8);
  assert.ok(other);
});

// Two projects, the second one the user's: each with a worktree. The tests make up the first one's list.
function twoProjects() {
  const [project, other] = ["shop", "other"].map((name) => {
    const { root, at } = makeRepository(path.join(folder(), name));
    const tree = path.join(at, "tree");
    git(root, "worktree", "add", "-q", "-b", "SHOP-1", tree);
    return { root, tree, entry: path.join(root, ".git/worktrees/tree") };
  });
  return { project, other };
}
const listed = (root) => git(root, "worktree", "list", "--porcelain");
async function notOffered(root, tree) {
  assert.ok(listed(root).includes(`worktree ${tree}\n`), "git itself lists it");
  const it = newBranch();
  const found = await it.check({ root, branch: "SHOP-1" });
  assert.deepEqual([found.worktree, found.foreign, found.isMain], [null, tree, false]);
  await assert.rejects(it.prepare({ root, branch: "SHOP-1", base: "main" }), (error) => {
    assert.equal(error.code, "worktree");
    assert.equal(error.message, `The worktree listed for SHOP-1 isn't part of this project: ${tree}`);
    return true;
  });
}

for (const [name, target] of [
  ["another project's checkout", ({ other }) => other.root],
  ["another project's worktree", ({ other }) => other.tree],
  ["a folder without git", () => folder()],
  [
    "a folder whose .git is a link to a file that leads here",
    ({ project }) => {
      const at = folder();
      fs.symlinkSync(path.join(project.tree, ".git"), path.join(at, ".git"));
      return at;
    },
  ],
  [
    "a folder whose .git is too large",
    ({ project }) => {
      const at = folder();
      fs.writeFileSync(path.join(at, ".git"), `gitdir: ${project.entry}${"\n".repeat(64 * 1024)}`);
      return at;
    },
  ],
  [
    "a folder that leads to the repository, not to its worktrees",
    ({ project }) => {
      const at = folder();
      fs.writeFileSync(path.join(at, ".git"), `gitdir: ${project.root}/.git\n`);
      return at;
    },
  ],
])
  test(`a made-up worktree in New branch is never opened: ${name}`, async () => {
    const projects = twoProjects();
    const tree = target(projects);
    fs.writeFileSync(path.join(projects.project.entry, "gitdir"), `${tree}/.git\n`);
    await notOffered(projects.project.root, tree);
  });

for (const [name, link] of [
  ["the worktrees folder", (entry) => path.dirname(entry)],
  ["one entry", (entry) => entry],
])
  test(`a link to another project's git files doesn't make its worktree this project's: ${name}`, async () => {
    const { project, other } = twoProjects();
    fs.rmSync(link(project.entry), { recursive: true });
    fs.symlinkSync(link(other.entry), link(project.entry));
    await notOffered(project.root, other.tree);
  });

test("core.worktree doesn't move the main checkout that New branch sees", async () => {
  const { project, other } = twoProjects();
  git(project.root, "config", "core.worktree", other.root);
  assert.equal(git(project.root, "rev-parse", "--show-toplevel"), other.root, "git itself works there");
  for (const root of [project.root, project.tree]) {
    const { worktree, isMain, isProject, elsewhere } = await newBranch().check({ root, branch: "main" });
    const own = root === project.root;
    assert.deepEqual(
      [isMain, isProject, worktree, elsewhere],
      [true, own, ...(own ? [root, null] : [null, project.root])],
    );
    assert.equal((await newBranch().check({ root, branch: "SHOP-1" })).worktree, project.tree);
  }
});

// ---------------------------------------------------------------- a .git borrowed from another repository
for (const [name, borrow] of [
  ["a file that leads to it", (at, other) => fs.writeFileSync(`${at}/.git`, `gitdir: ${other.root}/.git\n`)],
  ["a file that leads to its worktree", (at, other) => fs.writeFileSync(`${at}/.git`, `gitdir: ${other.entry}\n`)],
  ["a link to it", (at, other) => fs.symlinkSync(`${other.root}/.git`, `${at}/.git`)],
  [
    "a folder with a commondir file",
    (at, other) => {
      fs.mkdirSync(`${at}/.git`);
      fs.writeFileSync(`${at}/.git/HEAD`, "ref: refs/heads/SHOP-5\n");
      fs.writeFileSync(`${at}/.git/commondir`, `${other.root}/.git\n`);
    },
  ],
  [
    "a folder of its own with a commondir file, made to look like a worktree and a submodule",
    (at, other) => {
      git(other.root, "config", "extensions.worktreeConfig", "true");
      fs.mkdirSync(`${at}/worktrees/own`, { recursive: true });
      fs.writeFileSync(`${at}/.git`, "gitdir: worktrees/own\n");
      fs.writeFileSync(`${at}/worktrees/own/HEAD`, "ref: refs/heads/SHOP-5\n");
      fs.writeFileSync(`${at}/worktrees/own/commondir`, `${other.root}/.git\n`);
      fs.writeFileSync(`${at}/worktrees/own/gitdir`, `${at}/.git\n`);
      fs.writeFileSync(`${at}/worktrees/own/config.worktree`, `[core]\n\tworktree = ${at}\n`);
    },
  ],
])
  test(`a project whose .git is ${name} doesn't get the other repository's worktrees`, async () => {
    const { other } = twoProjects();
    const at = folder();
    borrow(at, other);
    await notOffered(at, other.tree);
    // Also not inside that repository's folder, as with a repository of the whole home folder.
    const inside = path.join(other.root, "unpacked");
    fs.mkdirSync(inside);
    borrow(inside, other);
    await notOffered(inside, other.tree);
    assert.equal((await newBranch().check({ root: other.root, branch: "SHOP-1" })).worktree, other.tree);
  });

test("a submodule's own worktrees are used", async () => {
  const { root, remote, at } = makeRepository(folder() + "/žalias repo");
  git(root, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", remote, "libs/a b");
  const sub = path.join(root, "libs/a b");
  assert.ok(fs.statSync(path.join(sub, ".git")).isFile());
  const [one, two] = [path.join(at, "one"), path.join(at, "two")];
  git(sub, "worktree", "add", "-q", "-b", "SHOP-1", one);
  git(sub, "worktree", "add", "-q", "-b", "SHOP-2", two);
  const used = async () => {
    for (const project of [sub, two]) {
      const found = await newBranch().prepare({ root: project, branch: "SHOP-1", base: "main" });
      assert.deepEqual([found.worktree, found.isMain], [one, false], project);
    }
  };
  await used();
  // Git lists it with the path of its git folder, but its branch is open in the project's folder.
  const main = await newBranch().prepare({ root: sub, branch: "main", base: "main" });
  assert.deepEqual([main.isMain, main.isProject, main.elsewhere], [true, true, null]);
  // Then core.worktree is in config.worktree.
  git(sub, "config", "extensions.worktreeConfig", "true");
  git(sub, "config", "--worktree", "core.worktree", git(sub, "config", "core.worktree"));
  git(sub, "config", "--local", "--unset", "core.worktree");
  await used();
});

test("a separate git folder: an existing worktree isn't reused, a new branch works", async () => {
  const { root, at } = makeRepository(folder() + "/git");
  git(root, "init", "-q", "--separate-git-dir", path.join(at, "separate"));
  const tree = path.join(at, "tree");
  git(root, "worktree", "add", "-q", "-b", "SHOP-1", tree);
  await notOffered(root, tree);
  assert.equal((await newBranch().prepare({ root, branch: "main", base: "main" })).isProject, true);
  const found = await newBranch().prepare({ root, branch: "SHOP-2", base: "main" });
  assert.deepEqual([found.state, found.baseRef], ["new", "origin/main"]);
  git(root, "branch", "SHOP-3");
  assert.equal((await newBranch().prepare({ root, branch: "SHOP-3", base: "main" })).state, "local");
  // From the linked worktree the way back is there.
  assert.equal((await newBranch().check({ root: tree, branch: "SHOP-1" })).worktree, tree);
});
