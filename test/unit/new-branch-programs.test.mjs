// Opening New branch's dialog reads the project and refreshes its branches. No program that the project's own
// git settings name may run for that; Create may use them. Real git, a local remote or a server in this
// process; the "program" only writes its name to a file in a temporary folder.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { ROUTE } from "../../src/features/new-branch/locate.mjs";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";
import { createNewBranchService } from "../../src/features/new-branch/service.js";
import { createPlainFiles } from "../../src/plain-files.js";
import { commit, env, git, makeRepository } from "../helpers/made-up-repository.mjs";

let dir;
let program;
let ran;
let server;
let login; // the address of a server that asks for a login
before(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3x-programs-")));
  ran = path.join(dir, "ran");
  program = path.join(dir, "program");
  fs.writeFileSync(program, `#!/bin/sh\necho ran >> "${ran}"\nexit 1\n`, { mode: 0o755 });
  // Stands for an installed remote helper.
  fs.mkdirSync(path.join(dir, "bin"));
  fs.copyFileSync(program, path.join(dir, "bin/git-remote-mark"));
  server = http.createServer((_, response) => {
    response.writeHead(401, { "www-authenticate": 'Basic realm="made up"' }).end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  login = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let count = 0;
const folder = () => {
  const at = path.join(dir, `p${++count}`);
  fs.mkdirSync(at);
  return at;
};
const helpers = () => ({ PATH: `${dir}/bin:${env.PATH}` });
const didRun = () => fs.existsSync(ran) && (fs.rmSync(ran), true);
const set = (root, ...pairs) => pairs.forEach(([key, value]) => git(root, "config", "--add", key, value));
function newBranch(more = {}) {
  const host = { process: { env: { ...env, T3CODE_EXTRAS_GIT_FOLDERS: "/usr/bin", ...more } }, Response };
  const require = createRequire(import.meta.url);
  return createNewBranchService(require, { route: ROUTE }, host, createNewBranchRules, createPlainFiles).internals;
}

// Plain git, first: otherwise the test would prove nothing. This process can answer as the server meanwhile.
async function plainRuns(root, more, args = ["fetch", "--quiet", "origin"]) {
  const options = { env: { ...env, GIT_TERMINAL_PROMPT: "0", ...more }, timeout: 20_000 };
  await new Promise((done) => execFile("git", ["-C", root, ...args], options, done));
  return didRun();
}
const globalFile = (pairs) => {
  const file = path.join(folder(), "gitconfig");
  fs.writeFileSync(file, "");
  for (const [key, value] of pairs) execFileSync("git", ["config", "--file", file, "--add", key, value], { env });
  return { GIT_CONFIG_GLOBAL: file };
};
const remoteAt = (root, address) => git(root, "config", "remote.origin.url", address);
const opened = async (root, more) => {
  const it = newBranch(more);
  await it.roots({ roots: [root] });
  await it.info({ root });
  await it.check({ root, branch: "SHOP-1" });
  return it.refresh({ root });
};

// The settings a fetch starts a program for: { url: the remote's address, set: [key, value], user: more
// settings in the user's own file }. Each is a function, as the paths are only known later.
const SSH = "ssh://git@example.invalid/shop.git";
const PROGRAMS = {
  "core.sshCommand": () => ({ url: SSH, set: ["core.sshCommand", program] }),
  "core.gitProxy": () => ({ url: "git://example.invalid/shop.git", set: ["core.gitProxy", program] }),
  "core.askPass": () => ({ url: login, set: ["core.askPass", program] }),
  "credential.helper": () => ({ url: login, set: ["credential.helper", program] }),
  "credential.<url>.helper": () => ({ url: login, set: [`credential.${login}.helper`, `!'${program}'`] }),
  "remote.<name>.uploadpack": () => ({ set: ["remote.origin.uploadpack", program] }),
  "remote.<name>.vcs": () => ({ set: ["remote.origin.vcs", "mark"] }),
  "an address with a helper": () => ({ url: null, set: ["remote.origin.url", "mark::shop"] }),
  "an address with an unknown protocol": () => ({ url: null, set: ["remote.origin.url", "mark://shop"] }),
  "url.<x>.insteadOf": () => ({ url: "shop:repo", set: ["url.mark::.insteadOf", "shop:"] }),
};
// The same place, with git looking for a program that isn't there.
const ALIASES = {
  "an alias in place of the user's credential helper": () => ({
    url: login,
    user: [["credential.helper", "gone"]],
    set: ["alias.credential-gone", `!'${program}'`],
  }),
  "an alias in place of the user's remote helper": () => ({
    url: "shop:repo",
    user: [["url.gone::.insteadOf", "shop:"]],
    set: ["alias.remote-gone", `!'${program}'`],
  }),
};
const SCOPES = {
  local: (root, [key, value]) => git(root, "config", "--add", key, value),
  "through an include": (root, [key, value]) => {
    const file = path.join(root, "more.config");
    git(root, "config", "--file", file, "--add", key, value);
    git(root, "config", "include.path", "../more.config");
  },
  worktree: (root, [key, value]) => {
    git(root, "config", "extensions.worktreeConfig", "true");
    git(root, "config", "--worktree", "--add", key, value);
  },
};
function pointed(url) {
  const made = makeRepository(folder() + "/git");
  if (url === null) git(made.root, "config", "--unset", "remote.origin.url");
  else if (url) remoteAt(made.root, url);
  return made;
}

for (const [name, make] of Object.entries({ ...PROGRAMS, ...ALIASES }))
  for (const [scope, put] of Object.entries(SCOPES)) {
    if (name in ALIASES && scope === "worktree") continue; // git doesn't look for aliases there
    test(`opening New branch's dialog doesn't run ${name} of the project (${scope})`, async () => {
      const { url, set: pair, user = [] } = make();
      const more = { ...helpers(), ...globalFile(user) };
      const { root } = pointed(url);
      put(root, pair);
      assert.equal(await plainRuns(root, more), true, "plain git runs it");
      assert.deepEqual(await opened(root, more), { refreshed: false, program: true });
      assert.equal(didRun(), false);
    });
  }

for (const [name, make] of Object.entries(PROGRAMS))
  test(`opening New branch's dialog still uses the user's own ${name}`, async () => {
    const { url, set: pair } = make();
    const { root } = pointed(url === null ? "shop:repo" : url);
    // An address of the user's own is one the project's is replaced with.
    const own = url === null ? [`url.${pair[1]}.insteadOf`, "shop:repo"] : pair;
    const { program: skipped } = await opened(root, { ...helpers(), ...globalFile([own]) });
    assert.equal(skipped, undefined);
    assert.equal(didRun(), true);
  });

for (const [name, make] of [
  [
    "an address put together from two settings",
    (root) => {
      remoteAt(root, "shop:repo");
      set(root, ["url.mark:.insteadOf", "shop"]);
    },
  ],
  [
    "an address in .git/remotes",
    (root) => {
      git(root, "config", "--unset", "remote.origin.url");
      git(root, "config", "--unset", "remote.origin.fetch");
      git(root, "config", "remote.origin.prune", "false");
      fs.mkdirSync(path.join(root, ".git/remotes"), { recursive: true });
      fs.writeFileSync(path.join(root, ".git/remotes/origin"), "URL: mark::shop\n");
    },
  ],
  ["a group of remotes with the remote's name", (root) => set(root, ["remotes.origin", "mark::shop mark::two"])],
])
  test(`opening New branch's dialog doesn't run a remote helper: ${name}`, async (t) => {
    const { root } = pointed();
    make(root);
    if (!(await plainRuns(root, helpers()))) return t.skip("this git doesn't know it");
    assert.deepEqual(await opened(root, helpers()), { refreshed: false, program: true });
    assert.equal(didRun(), false);
  });

test("opening New branch's dialog gets nothing that is missing from the remote, and shows no commit", async () => {
  const at = folder();
  const { root: full, remote } = makeRepository(path.join(at, "git"), { worky: "{}" });
  git(remote, "config", "uploadpack.allowFilter", "true");
  const partial = path.join(at, "partial");
  execFileSync("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", `file://${remote}`, partial], { env });
  remoteAt(partial, SSH);
  set(partial, ["core.sshCommand", program]);
  // A commit in the place of the file: `git show` runs a textconv for it.
  const head = git(full, "rev-parse", "HEAD");
  git(full, "rm", "-q", "worky.json");
  git(full, "update-index", "--add", "--cacheinfo", `160000,${head},worky.json`);
  git(full, "commit", "-qm", "Made up");
  git(full, "update-ref", "refs/remotes/origin/main", "HEAD");
  fs.writeFileSync(path.join(full, ".git/info/attributes"), "* diff=made\n");
  set(full, ["diff.made.textconv", program]);
  for (const root of [partial, full]) {
    assert.equal(await plainRuns(root, {}, ["show", "origin/main:worky.json"]), true, "plain git runs it");
    const it = newBranch();
    assert.equal((await it.info({ root })).base, "main");
    await it.check({ root, branch: "SHOP-1" });
    assert.equal(didRun(), false);
  }
});

test("a project whose settings name no program is refreshed, whatever else they say", async () => {
  const { root, other } = makeRepository(folder() + "/git");
  const address = git(root, "config", "remote.origin.url");
  remoteAt(root, "shop:repo");
  set(root, [`url.${address}.insteadOf`, "shop:repo"], ["credential.helper", ""], ["core.askPass", ""]);
  set(root, ["credential.username", "sam"], ["ssh.variant", "ssh"], ["alias.st", "!echo"]);
  commit(other, "newer");
  git(other, "push", "-q", "origin", "main");
  // With the settings that came with this git: Apple's name a credential helper.
  assert.deepEqual(await newBranch({ GIT_CONFIG_NOSYSTEM: undefined }).refresh({ root }), {
    refreshed: true,
    problem: null,
  });
  assert.equal(git(root, "rev-parse", "origin/main"), git(other, "rev-parse", "main"));
});

test("git settings that can't be read count as naming a program", async () => {
  const { root } = makeRepository(folder() + "/git");
  // Stands for git: fails only for the list of settings.
  const bin = folder();
  const real = execFileSync("/usr/bin/which", ["git"], { env, encoding: "utf8" }).trim();
  const text = `#!/bin/sh\nfor a in "$@"; do [ "$a" = --list ] && exit 3; done\nexec "${real}" "$@"\n`;
  fs.writeFileSync(path.join(bin, "git"), text, { mode: 0o755 });
  assert.deepEqual(await newBranch({ PATH: bin }).refresh({ root }), { refreshed: false, program: true });
});

test("a protocol the user forbids stays forbidden", async () => {
  const { root } = makeRepository(folder() + "/git");
  for (const more of [
    globalFile([["protocol.file.allow", "never"]]),
    globalFile([["protocol.allow", "never"]]),
    { GIT_ALLOW_PROTOCOL: "https" },
  ]) {
    const { refreshed, problem } = await newBranch(more).refresh({ root });
    assert.equal(refreshed, false);
    assert.match(problem, /'file' not allowed/);
  }
});

test("Create still fetches with the project's own program, also what a skipped refresh left out", async () => {
  const { root, other } = makeRepository(folder() + "/git");
  const own = path.join(folder(), "upload-pack");
  fs.writeFileSync(own, `#!/bin/sh\necho ran >> "${ran}"\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
  set(root, ["remote.origin.uploadpack", own]);
  for (const branch of ["main", "SHOP-7"]) {
    git(other, "switch", "-q", "-C", branch);
    commit(other, `newer on ${branch}`);
    git(other, "push", "-q", "origin", branch);
  }
  const more = { PATH: `${git(root, "--exec-path")}:${env.PATH}` };
  assert.deepEqual(await opened(root, more), { refreshed: false, program: true });
  assert.equal(didRun(), false);
  const it = newBranch(more);
  assert.equal((await it.prepare({ root, branch: "SHOP-8", base: "main" })).state, "new");
  assert.equal((await it.prepare({ root, branch: "SHOP-7", base: "main" })).state, "remote");
  assert.equal(didRun(), true);
  for (const branch of ["main", "SHOP-7"])
    assert.equal(git(root, "rev-parse", `origin/${branch}`), git(other, "rev-parse", branch));
  // The others that people set per project.
  for (const name of ["core.sshCommand", "credential.helper"]) {
    const { url, set: pair } = PROGRAMS[name]();
    const { root: project } = pointed(url);
    set(project, pair);
    await newBranch()
      .prepare({ root: project, branch: "SHOP-8", base: "main" })
      .catch(() => {});
    assert.equal(didRun(), true, name);
  }
});
