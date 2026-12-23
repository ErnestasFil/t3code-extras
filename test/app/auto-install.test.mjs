// "Install updates automatically" for real, on a stand-in app: a bundle in a temp folder with the
// original T3 Code archive, patched by a release bundle of this checkout (v9.0.0). The update service
// is the one in that patched archive; it finds v9.1.0 on a fake GitHub, and its download, checks and
// install run as they would in T3 Code (with Node.js as the runtime). Nothing outside temp folders is
// touched: see test/helpers/isolate.mjs. Skipped without the app, and anywhere but on macOS.
import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { headerHash, openArchive } from "../../src/archive.mjs";
import * as launchAgent from "../../src/launch-agent.mjs";
import * as macos from "../../src/macos.mjs";
import { inspect, integrityProblem } from "../../src/patcher.mjs";
import { appStore } from "../../src/state.mjs";
import { createToolConfig } from "../../src/tool-config.js";
import { updateServiceFeature } from "../../src/features/update-notice/index.mjs";
import {
  apiUrl,
  appRequest,
  fakeMainProcess,
  fakeRelease,
  jsonResponse,
  loadService,
} from "../../src/features/update-notice/selftest.mjs";
import { createFakeApp, tempDir } from "../helpers/fake-app.mjs";
import { isolate } from "../helpers/isolate.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const run = promisify(childProcess.execFile);

// The T3 nightly check runs the app tests on Linux.
const skipWithoutMacApp =
  process.platform === "darwin"
    ? skipWithoutApp
    : { skip: "needs macOS: the stand-in app and the real install use its plutil" };

// A release bundle of this checkout under another version number.
async function buildRelease(version) {
  const copy = tempDir();
  for (const name of ["src", "bin", "scripts", "docs/INSTALL.txt", "install.sh", "uninstall.sh"])
    fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true });
  fs.symlinkSync(path.join(root, "node_modules"), path.join(copy, "node_modules"));
  const info = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  fs.writeFileSync(path.join(copy, "package.json"), JSON.stringify({ ...info, version }));
  await run(process.execPath, [path.join(copy, "scripts/build.mjs")]);
  return path.join(copy, "dist/t3code-extras.mjs");
}

// An app with T3 Code's real archive and Electron's integrity check on.
function standInApp() {
  const app = createFakeApp(process.env.T3CODE_EXTRAS_APP_DIRS, { files: {}, integrity: "on" });
  fs.copyFileSync(archive.path, app.asar, fs.constants.COPYFILE_FICLONE);
  fs.renameSync(macos.stageIntegrityHash(app.infoPlist, headerHash(app.asar)), app.infoPlist);
  return app;
}

test(
  "a new release is installed by itself on a stand-in app, and only loads at a restart",
  skipWithoutMacApp,
  async () => {
    isolate();
    const home = process.env.T3CODE_EXTRAS_HOME;
    const [older, newer] = await Promise.all([buildRelease("9.0.0"), buildRelease("9.1.0")]);
    const app = standInApp();
    await run(process.execPath, [older, "install"]);
    const before = inspect(app.asar);
    assert.ok(before.patched);
    const open = fs.openSync(app.asar, "r"); // as a running T3 Code keeps it
    const header = Buffer.alloc(4096);
    fs.readSync(open, header, 0, header.length, 0);

    // T3 Code's main process, from the patched archive.
    const patched = openArchive(app.asar);
    const main = patched.readText(updateServiceFeature.findTarget(patched));
    const url = (name) => fakeRelease("9.1.0").assets.find((a) => a.name === name).browser_download_url;
    const fake = fakeMainProcess({
      home,
      routes: {
        [apiUrl()]: jsonResponse([fakeRelease("9.1.0")]),
        [url("t3code-extras.mjs")]: new Response(fs.readFileSync(newer)),
        [url("t3code-extras.mjs.sha256")]: new Response(fs.readFileSync(`${newer}.sha256`)),
      },
    });
    const runs = [];
    const processes = {
      execFile(file, args, options, callback) {
        assert.equal(file, app.executable, "T3 Code's own runtime");
        runs.push(args.slice(1));
        return childProcess.execFile(process.execPath, args, options, callback);
      },
    };
    Object.assign(fake.host.process, {
      env: { ...process.env, PATH: process.env.PATH },
      execPath: app.executable,
      resourcesPath: path.dirname(app.asar),
      uptime: () => 60,
    });
    const service = loadService(main, {
      host: fake.host,
      require: (name) => (name === "node:child_process" ? processes : fake.require(name)),
    });
    const status = async () => (await service.handle(appRequest("status"))).json();
    assert.equal((await status()).status, "available", "off: only offered");
    assert.deepEqual(runs, []);

    createToolConfig(fs, path.join(home, "config.json")).write({ autoInstall: true });
    let answer = await status();
    assert.equal(answer.status, "installing");
    for (const deadline = Date.now() + 5 * 60_000; answer.status === "installing" && Date.now() < deadline;) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      answer = await status();
    }
    assert.equal(answer.status, "restart", answer.error);
    assert.equal(answer.auto.installed.version, "9.1.0");
    assert.deepEqual(runs, [["install", "--auto"]]);
    assert.deepEqual(fake.calls.app, [], "nothing restarts");
    assert.equal(service.internals.restartState().needed, true, "the background job sees the restart that is due");

    const after = inspect(app.asar);
    assert.deepEqual(after.features, before.features, "every feature is there again");
    assert.notDeepEqual(after.patchedFiles, before.patchedFiles, "from the new version");
    assert.equal(integrityProblem(app), null);
    assert.equal(launchAgent.isLoaded(), true);
    assert.match(
      fs.readFileSync(path.join(home, "t3code-extras.mjs"), "utf8").slice(0, 400),
      /T3 Code Extras 9\.1\.0 /,
    );
    assert.match(fs.readFileSync(path.join(home, "apply.log"), "utf8"), /9\.1\.0 was installed automatically/);
    const { archive: backup } = appStore(app.path).backup(after.version);
    assert.equal(headerHash(backup), headerHash(archive.path), "the original's backup is untouched");
    const still = Buffer.alloc(4096);
    fs.readSync(open, still, 0, still.length, 0);
    fs.closeSync(open);
    assert.ok(still.equals(header), "a running T3 Code keeps the archive it opened");
  },
);
