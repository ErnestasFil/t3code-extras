// install.sh and uninstall.sh, run the way users run them, against a fake T3 Code app: the release
// bundle is built into a temp folder and "downloaded" from there (file://), and every place the
// tool writes is a temp folder (see test/helpers/isolate.mjs), so nothing real is touched.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFakeApp, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let release; // folder with the built bundle and its checksum
// The scripts run with macOS's own bash (3.2) and only system tools on PATH, like on a fresh Mac:
// no newer bash, and no GitHub CLI that could fall back to a real download.
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

before(() => {
  release = tempDir();
  execFileSync(process.execPath, [path.join(root, "scripts/build.mjs"), "--outdir", release], { stdio: "ignore" });
});

let app;
beforeEach(() => {
  isolate();
  app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS);
  // The scripts look for T3 Code's executable but must not run it: running a program inside an
  // unsigned app bundle makes macOS check the bundle and warn that it is "damaged". Node.js runs
  // the tool instead (T3CODE_EXTRAS_RUNTIME, set below).
  fs.writeFileSync(path.join(app.path, "Contents/MacOS/T3 Code (Nightly)"), "", { mode: 0o755 });
  process.env.T3CODE_EXTRAS_RUNTIME = process.execPath;
});

const run = (script, downloads = release) =>
  spawnSync("/bin/bash", [path.join(root, script)], {
    encoding: "utf8",
    env: { ...process.env, PATH: SYSTEM_PATH, T3CODE_EXTRAS_DOWNLOADS: `file://${downloads}` },
  });
const home = () => process.env.T3CODE_EXTRAS_HOME;
const agent = () => path.join(process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR, "dev.t3code-extras.apply.plist");

test("install.sh installs the tool and its launch agent; uninstall.sh removes both", () => {
  const installed = run("install.sh");
  // A fake app has nothing the features can patch, so the tool reports it; installing still works.
  assert.match(installed.stdout, /Applying t3code-extras/, installed.stderr);
  assert.ok(fs.existsSync(path.join(home(), "t3code-extras.mjs")), "the tool is copied to its home");
  assert.match(fs.readFileSync(agent(), "utf8"), /t3code-extras\.mjs<\/string>/, "the launch agent runs that copy");

  const reinstalled = run("install.sh");
  assert.match(reinstalled.stdout, /Automatic re-apply after T3 Code updates is on/, "running it again updates");

  const removed = run("uninstall.sh");
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.match(removed.stdout, /uninstalled/);
  assert.ok(!fs.existsSync(home()) && !fs.existsSync(agent()), "nothing is left");
});

// The release zip, unpacked: install.sh uses the bundle next to it and downloads nothing.
function unzipRelease() {
  const dir = tempDir();
  const [zip] = fs.readdirSync(release).filter((name) => name.endsWith(".zip"));
  execFileSync("unzip", ["-q", path.join(release, zip), "-d", dir]);
  return path.join(dir, "t3code-extras");
}

test("from the unzipped release, install.sh and uninstall.sh work without downloading", () => {
  const folder = unzipRelease();
  const nowhere = tempDir(); // an empty download folder: any download would fail
  const installed = spawnSync("/bin/bash", [path.join(folder, "install.sh")], {
    encoding: "utf8",
    env: { ...process.env, PATH: SYSTEM_PATH, T3CODE_EXTRAS_DOWNLOADS: `file://${nowhere}` },
  });
  assert.doesNotMatch(installed.stdout, /Downloading/);
  assert.match(installed.stdout, /Applying t3code-extras/, installed.stderr);
  assert.ok(fs.existsSync(path.join(home(), "t3code-extras.mjs")) && fs.existsSync(agent()));

  const removed = spawnSync("/bin/bash", [path.join(folder, "uninstall.sh")], {
    encoding: "utf8",
    env: { ...process.env, PATH: SYSTEM_PATH },
  });
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.ok(!fs.existsSync(home()) && !fs.existsSync(agent()));
});

test("a damaged bundle in the unzipped release is refused", () => {
  const folder = unzipRelease();
  fs.appendFileSync(path.join(folder, "t3code-extras.mjs"), "\n// changed\n");
  const result = spawnSync("/bin/bash", [path.join(folder, "install.sh")], {
    encoding: "utf8",
    env: { ...process.env, PATH: SYSTEM_PATH },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum mismatch/);
  assert.ok(!fs.existsSync(agent()));
});

test("a damaged download is refused before anything runs", () => {
  const damaged = tempDir();
  fs.copyFileSync(path.join(release, "t3code-extras.mjs.sha256"), path.join(damaged, "t3code-extras.mjs.sha256"));
  fs.writeFileSync(path.join(damaged, "t3code-extras.mjs"), "console.log('not the release');\n");
  const result = run("install.sh", damaged);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum mismatch/);
  assert.ok(!fs.existsSync(path.join(home(), "t3code-extras.mjs")) && !fs.existsSync(agent()));
});

test("a download that fails says what to do, and changes nothing", () => {
  const result = run("install.sh", tempDir()); // nothing to download there, and no GitHub CLI on PATH
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not download t3code-extras\.mjs.*internet connection.*release zip/s);
  assert.ok(!fs.existsSync(agent()));
});

test("install.sh stops when T3 Code Nightly is not installed", () => {
  fs.rmSync(app.path, { recursive: true });
  const result = run("install.sh");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /T3 Code Nightly was not found/);
});

test("uninstall.sh without the installed copy still removes the launch agent and the empty home", () => {
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(agent(), "<plist/>");
  const result = run("uninstall.sh");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!fs.existsSync(agent()) && !fs.existsSync(home()));
});
