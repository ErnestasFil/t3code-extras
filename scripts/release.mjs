// The steps of the release workflow (.github/workflows/release.yml) that need more than a line of
// shell. No dependencies: the jobs that can write or sign run this without installing any package.
// Run from the root of a checkout of the commit the workflow started from.
//
//   plan                              which version to release (env BUMP) → output `version`
//   raise <version>                   sets it in package.json and package-lock.json → output `tree`,
//                                     the git tree of exactly these sources
//   files <version> <bundle> <out>    checks the build job's bundle (env BUNDLE_SHA256), writes the
//                                     release files into <out> → output `files`, their sha256
//   publish <version> <dir> <notes>   checks the files (env FILES) and the sources (env TREE), commits
//                                     the version to main and publishes the release
//
// <version> is the tag, "v1.2.3". GH_TOKEN and GITHUB_REPOSITORY are needed by plan and publish.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE, pack, sha256, zipName } from "./pack.mjs";

const VERSION_FILES = ["package.json", "package-lock.json"];
const BOT = { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" };

const run = (command, args, options) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
const git = (...args) => run("git", args);
// The checkout keeps no token; git asks gh for it (env GH_TOKEN) only when it talks to GitHub.
const remoteGit = (...args) =>
  git("-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", ...args);

function output(name, value) {
  console.log(`${name}: ${value}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

// "v1.2.3" → "1.2.3". Everything else is refused: the version ends up in file names and arguments.
export function plainVersion(tag) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) throw new Error(`"${tag}" is not a version like v1.2.3`);
  return tag.slice(1);
}

export function bumped(version, part) {
  const [major, minor, patch] = plainVersion(`v${version}`).split(".").map(Number);
  if (part === "major") return `${major + 1}.0.0`;
  if (part === "minor") return `${major}.${minor + 1}.0`;
  if (part === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`"${part}" is not patch, minor or major`);
}

// The text of package.json or package-lock.json with another version and nothing else changed.
export function withVersion(text, version) {
  const json = JSON.parse(text);
  const print = () => `${JSON.stringify(json, null, 2)}\n`;
  if (print() !== text)
    throw new Error("the file isn't formatted like npm does it: more than the version would change");
  json.version = version;
  if (json.packages) json.packages[""].version = version;
  return print();
}

// `dir` must hold exactly these files (name → sha256), as plain files.
export function checkFiles(dir, expected) {
  const names = Object.keys(expected).sort();
  const found = fs.readdirSync(dir).sort();
  if (found.join("\n") !== names.join("\n"))
    throw new Error(`expected the files ${names.join(", ")}, but got ${found.join(", ") || "none"}`);
  for (const name of names) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) throw new Error(`${name} is not a plain file`);
    if (sha256(file) !== expected[name]) throw new Error(`${name} is not the file that was built (its sha256 differs)`);
  }
}

export const releaseFiles = (version) => [zipName(version), BUNDLE, `${BUNDLE}.sha256`, "install.sh", "uninstall.sh"];

const repo = () => `repos/${process.env.GITHUB_REPOSITORY}`;

// Every release of this version. Drafts are only listed for a token that can write.
const releasesOf = (tag) =>
  run("gh", [
    "api",
    "--paginate",
    `${repo()}/releases?per_page=100`,
    "--jq",
    ".[] | {id, tag_name, draft, author: .author.login} | @json",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((release) => release.tag_name === tag);

// The commit of a branch or tag on GitHub, or null.
const remoteRef = (ref) => remoteGit("ls-remote", "origin", ref).split(/\s/)[0] || null;

const isReleased = (tag) => releasesOf(tag).some((release) => !release.draft) || remoteRef(`refs/tags/${tag}`) !== null;

function plan() {
  // A version in package.json without a release yet (a run whose publishing failed after it committed
  // the version, or a version raised by hand) is released as it is.
  const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const current = `v${version}`;
  plainVersion(current);
  if (!isReleased(current)) {
    console.log(
      `::notice::${current} is not released yet: releasing it as it is (the chosen "${process.env.BUMP}" is not applied)`,
    );
    return output("version", current);
  }
  const next = `v${bumped(version, process.env.BUMP)}`;
  if (isReleased(next)) throw new Error(`${next} is already released or tagged`);
  output("version", next);
}

// Sets the version and returns the git tree of the sources with it. The build job and the publish job
// both do this from the same commit; the same tree means the same sources, down to the last byte.
function raise(tag) {
  const version = plainVersion(tag);
  if (git("status", "--porcelain")) throw new Error("the checkout has changes");
  for (const file of VERSION_FILES) fs.writeFileSync(file, withVersion(fs.readFileSync(file, "utf8"), version));
  git("add", ...VERSION_FILES);
  return git("write-tree");
}

function files(tag, bundleDir, outdir) {
  const version = plainVersion(tag);
  checkFiles(bundleDir, { [BUNDLE]: process.env.BUNDLE_SHA256 });
  const bundle = path.join(bundleDir, BUNDLE);
  // The update notice reads the installed version from this line, the first after "#!".
  if (!fs.readFileSync(bundle, "utf8").split("\n", 2)[1]?.startsWith(`// T3 Code Extras ${version} (`))
    throw new Error(`${BUNDLE} doesn't say that it is ${tag}`);
  fs.mkdirSync(outdir);
  fs.copyFileSync(bundle, path.join(outdir, BUNDLE));
  pack({ root: ".", outdir, version });
  for (const name of ["install.sh", "uninstall.sh"]) fs.copyFileSync(name, path.join(outdir, name));
  const hashes = Object.fromEntries(releaseFiles(version).map((name) => [name, sha256(path.join(outdir, name))]));
  checkFiles(outdir, hashes);
  output("files", JSON.stringify(hashes));
}

// The commit to release: the one the workflow started from, or "Release v…" right after it on main.
function commitVersion(tag) {
  const base = git("rev-parse", "HEAD");
  const tree = raise(tag);
  if (tree !== process.env.TREE) throw new Error("the files were built from other sources than this commit's");
  if (tree === git("rev-parse", "HEAD^{tree}")) return base; // the version was raised before

  const subject = `Release ${tag}`;
  const main = remoteRef("refs/heads/main");
  if (main !== base) {
    // An earlier attempt of this run may have pushed the commit and then failed to publish.
    remoteGit("fetch", "--quiet", "origin", "refs/heads/main");
    const [parents, theirTree, theirSubject] = git("log", "-1", "--format=%P%n%T%n%s", "FETCH_HEAD").split("\n");
    if (parents !== base || theirTree !== tree || theirSubject !== subject)
      throw new Error("main moved on while this ran: nothing was published. Start the workflow again");
    console.log(`main already has "${subject}"`);
    return git("rev-parse", "FETCH_HEAD");
  }
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: BOT.name,
    GIT_AUTHOR_EMAIL: BOT.email,
    GIT_COMMITTER_NAME: BOT.name,
    GIT_COMMITTER_EMAIL: BOT.email,
  };
  const commit = run("git", ["commit-tree", tree, "-p", base, "-m", subject], { env });
  // Not forced: GitHub refuses it when main moved on in the meantime.
  remoteGit("push", "--quiet", "origin", `${commit}:refs/heads/main`);
  return commit;
}

function publish(tag, dir, notes) {
  const version = plainVersion(tag);
  const hashes = JSON.parse(process.env.FILES);
  const names = releaseFiles(version);
  if (Object.keys(hashes).sort().join() !== [...names].sort().join())
    throw new Error(`the list of files is not the expected one: ${Object.keys(hashes).join(", ")}`);
  checkFiles(dir, hashes);
  if (isReleased(tag)) throw new Error(`${tag} is already released or tagged`);

  const commit = commitVersion(tag);

  // `gh release create` uploads into a draft, publishes it once every file is there and deletes it when
  // that fails. A run that was stopped halfway can leave one behind; users never saw it.
  for (const { id, draft, author } of releasesOf(tag))
    if (draft && author === BOT.name) {
      console.log(`Deleting the draft that an earlier run left behind (${id})`);
      run("gh", ["api", "--method", "DELETE", `${repo()}/releases/${id}`]);
    }
  console.log(`Publishing ${tag}. If this fails, start the workflow again: it releases ${tag} as it is.`);
  run("gh", [
    ...["release", "create", tag, ...names.map((name) => path.join(dir, name))],
    ...["--repo", process.env.GITHUB_REPOSITORY, "--target", commit],
    ...["--title", `T3 Code Extras ${tag}`, "--notes-file", notes],
  ]);
  // GitHub may need a moment until it lists the new release everywhere.
  retry(() => checkPublished(tag, commit, hashes));
  console.log(`Published ${tag} from ${commit}`);
}

function retry(check, times = 5) {
  for (let left = times - 1; ; left--) {
    try {
      return check();
    } catch (error) {
      if (left === 0) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.RETRY_MS ?? 3000));
    }
  }
}

// What GitHub now shows to users: a published release with exactly our files, its tag on our commit.
function checkPublished(tag, commit, hashes) {
  const digests = run("gh", [
    ...["api", `${repo()}/releases/tags/${tag}`],
    ...["--jq", '.assets | map({key: .name, value: (.digest // "")}) | from_entries | @json'],
  ]);
  const found = JSON.parse(digests);
  const wrong = [...new Set([...Object.keys(hashes), ...Object.keys(found)])].filter(
    (name) => found[name] !== `sha256:${hashes[name]}`,
  );
  if (wrong.length) throw new Error(`${tag} is published, but these files are not the ones built: ${wrong.join(", ")}`);
  if (remoteRef(`refs/tags/${tag}`) !== commit) throw new Error(`${tag} is published, but its tag is not on ${commit}`);
}

function main([command, ...args]) {
  if (command === "plan") return plan();
  if (command === "raise") return output("tree", raise(...args));
  if (command === "files") return files(...args);
  if (command === "publish") return publish(...args);
  throw new Error(`unknown command "${command}"`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message.split("\n")[0]}`);
    process.exit(1);
  }
}
