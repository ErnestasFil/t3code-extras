// Real git repositories in a temporary folder of the test. Nothing leaves this computer: the remote is a
// folder too, and git reads no settings of whoever runs the tests.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const env = {
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Dev Sam",
  GIT_AUTHOR_EMAIL: "sam@example.com",
  GIT_COMMITTER_NAME: "Dev Sam",
  GIT_COMMITTER_EMAIL: "sam@example.com",
};
export const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
export function commit(root, name, text = name) {
  fs.writeFileSync(path.join(root, name), text);
  git(root, "add", ".");
  git(root, "commit", "-qm", `Add ${name}`);
  return git(root, "rev-parse", "HEAD");
}

// A remote with main and development, the checkout `root` of it, and `other`: a colleague's checkout.
export function makeRepository(at, { worky } = {}) {
  const [remote, other, root] = ["remote.git", "other", "shop"].map((name) => path.join(at, name));
  fs.mkdirSync(at);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { env });
  execFileSync("git", ["init", "-q", "-b", "main", other], { env });
  commit(other, "readme");
  if (worky) commit(other, "worky.json", worky);
  git(other, "remote", "add", "origin", remote);
  git(other, "branch", "development");
  git(other, "push", "-q", "origin", "main", "development");
  execFileSync("git", ["clone", "-q", remote, root], { env });
  return { at, remote, other, root };
}
