// The release workflow's steps, run in the order of .github/workflows/release.yml: each job in its own
// checkout, with a bare repository as GitHub and a fake `gh` (fake-gh.mjs).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseFiles } from "../../scripts/release.mjs";
import { sha256 } from "../../scripts/pack.mjs";
import { tempDir } from "./fake-app.mjs";
import { commit, env as gitEnv, git } from "./made-up-repository.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => fs.readFileSync(file, "utf8");

// GitHub with v1.0.0 released and one pull request merged since, and a runner for the workflow's jobs.
export function makeGitHub() {
  const at = tempDir();
  const [remote, dev, gh, bin] = ["remote.git", "dev", "gh", "bin"].map((name) => path.join(at, name));
  for (const dir of [gh, bin, path.join(dev, "docs"), path.join(dev, ".github")])
    fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(root, "test/helpers/fake-gh.mjs"), path.join(bin, "gh"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { env: gitEnv });
  execFileSync("git", ["init", "-q", "-b", "main", dev], { env: gitEnv });
  fs.cpSync(path.join(root, "scripts"), path.join(dev, "scripts"), { recursive: true });
  for (const file of ["install.sh", "uninstall.sh", "docs/INSTALL.txt", ".github/release-notes.md"])
    fs.writeFileSync(path.join(dev, file), `made-up ${file}\n`);
  const json = { name: "made-up", version: "1.0.0", type: "module" };
  const lock = { ...json, lockfileVersion: 3, packages: { "": { name: "made-up", version: "1.0.0" } } };
  fs.writeFileSync(path.join(dev, "package.json"), `${JSON.stringify(json, null, 2)}\n`);
  fs.writeFileSync(path.join(dev, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  commit(dev, "readme");
  git(dev, "remote", "add", "origin", remote);
  git(dev, "tag", "v1.0.0");
  git(dev, "push", "-q", "origin", "main", "v1.0.0");
  const setReleases = (list) => fs.writeFileSync(path.join(gh, "releases.json"), JSON.stringify(list));
  setReleases([{ id: 1, tag_name: "v1.0.0", draft: false, author: "github-actions[bot]", assets: {} }]);
  const merge = (name) => {
    git(dev, "pull", "-q", "origin", "main");
    commit(dev, name);
    git(dev, "push", "-q", "origin", "main");
  };
  return {
    at,
    remote,
    dev,
    merge,
    setReleases,
    releases: () => JSON.parse(read(path.join(gh, "releases.json"))),
    calls: () => read(path.join(gh, "calls.log")),
    fail: (mode) => fs.writeFileSync(path.join(gh, "fail"), mode),
    main: () => git(remote, "rev-parse", "main"),
    env: {
      ...gitEnv,
      PATH: `${bin}${path.delimiter}${gitEnv.PATH}`,
      FAKE_GH: gh,
      FAKE_GITHUB: remote,
      GITHUB_REPOSITORY: "made-up/shop",
      RETRY_MS: "1",
    },
  };
}

// One run of the workflow, up to the publish job. `run.job(…)` gives a fresh checkout of its commit.
export function startRun(github, bump = "patch") {
  const sha = github.main();
  const at = fs.mkdtempSync(path.join(github.at, "run-"));
  let count = 0;
  const step = (cwd, env, script, ...args) => {
    const out = path.join(at, `output-${count++}`);
    fs.writeFileSync(out, "");
    const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...github.env, ...env, GITHUB_OUTPUT: out },
    });
    const outputs = Object.fromEntries(
      read(out)
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    return { ok: result.status === 0, text: result.stdout + result.stderr, ...outputs };
  };
  const checkout = () => {
    const dir = path.join(at, `checkout-${count++}`);
    execFileSync("git", ["clone", "-q", github.remote, dir], { env: gitEnv });
    git(dir, "checkout", "-q", "--detach", sha);
    return dir;
  };
  const run = { sha, at, step, checkout };

  const plan = checkout();
  const notes = step(plan, {}, "release-notes", path.join(at, "notes.md"));
  if (!notes.ok) return { ...run, stopped: notes.text };
  const planned = step(plan, { BUMP: bump, GH_TOKEN: "read" }, "release", "plan");
  if (!planned.ok) return { ...run, stopped: planned.text };
  run.version = planned.version;
  run.planned = planned.text;

  // The build job, with a stand-in for esbuild: the bundle says which sources it was made from.
  const raised = step(checkout(), {}, "release", "raise", run.version);
  assert.ok(raised.ok, raised.text);
  run.tree = raised.tree;
  run.bundle = path.join(at, "bundle");
  fs.mkdirSync(run.bundle);
  const bundle = path.join(run.bundle, "t3code-extras.mjs");
  fs.writeFileSync(
    bundle,
    `#!/usr/bin/env node\n// T3 Code Extras ${run.version.slice(1)} (made-up)\n// ${run.tree}\n`,
  );
  run.bundleSha = sha256(bundle);

  run.dir = path.join(at, "release");
  run.makeFiles = () =>
    step(checkout(), { BUNDLE_SHA256: run.bundleSha }, "release", "files", run.version, run.bundle, run.dir);
  run.publish = (env) =>
    step(
      checkout(),
      { GH_TOKEN: "write", TREE: run.tree, FILES: run.files, ...env },
      ...["release", "publish", run.version, run.dir, path.join(at, "notes.md")],
    );
  return run;
}

export function runUpToPublish(github, bump) {
  const run = startRun(github, bump);
  assert.equal(run.stopped, undefined);
  const made = run.makeFiles();
  assert.ok(made.ok, made.text);
  run.files = made.files;
  return run;
}

export function assertReleased(github, run, version) {
  const release = github.releases().find((entry) => entry.tag_name === version && !entry.draft);
  assert.ok(release, `${version} is published`);
  assert.equal(release.title, `T3 Code Extras ${version}`);
  assert.deepEqual(Object.keys(release.assets).sort(), releaseFiles(version.slice(1)).sort());
  // The tag's commit has exactly the sources that the bundle was built from.
  assert.equal(git(github.remote, "rev-parse", `${version}^{tree}`), run.tree);
  assert.equal(JSON.parse(git(github.remote, "show", `${version}:package.json`)).version, version.slice(1));
  return release;
}
export const nothingHappened = (github, main, releases) => {
  assert.equal(github.main(), main, "main is as it was");
  assert.deepEqual(github.releases(), releases, "the releases are as they were");
  assert.equal(git(github.remote, "tag"), "v1.0.0");
};
