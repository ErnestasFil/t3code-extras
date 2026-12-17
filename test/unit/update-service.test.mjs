// The update notice's main-process side (src/features/update-notice/service.js): the release check
// (public API, then the GitHub CLI), its cache, and installing. GitHub and every process are fakes.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPOSITORY } from "../../src/repository.mjs";
import { ROUTE } from "../../src/features/update-notice/locate.mjs";
import { createUpdateService } from "../../src/features/update-notice/service.js";
import {
  apiUrl,
  appRequest,
  fakeMainProcess,
  fakeRelease,
  jsonResponse,
} from "../../src/features/update-notice/selftest.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

const CURRENT = "1.0.0";
let home;
beforeEach(() => (home = tempDir()));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function service(options = {}) {
  const fake = fakeMainProcess({ home, ...options });
  if (options.path) fake.host.process.env.PATH = options.path;
  const instance = createUpdateService(
    fake.require,
    { repository: REPOSITORY, version: CURRENT, route: ROUTE },
    fake.host,
  );
  return { ...instance, fake, status: async () => (await instance.handle(appRequest("status"))).json() };
}

// A folder with a `gh` the service will find (never run: child_process is a fake).
function ghFolder() {
  const dir = path.join(home, "bin");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "gh"), "#!/bin/sh\n", { mode: 0o755 });
  return dir;
}

// Like a real release bundle: the version is on the line after "#!".
const bundle = (version) =>
  `#!/usr/bin/env node\n// T3 Code Extras ${version} (abc). https://example.invalid (MIT)\nconsole.log(1);\n`;
const checksum = (content) => `${crypto.createHash("sha256").update(content).digest("hex")}  t3code-extras.mjs\n`;
const assetUrl = (version, name) => fakeRelease(version).assets.find((a) => a.name === name).browser_download_url;
function publicRelease(version, { content = bundle(version), sum = checksum(content) } = {}) {
  return {
    [apiUrl()]: jsonResponse(fakeRelease(version)),
    [assetUrl(version, "t3code-extras.mjs")]: new Response(content),
    [assetUrl(version, "t3code-extras.mjs.sha256")]: new Response(sum),
  };
}

// `install` as the installed tool does it: copies itself to the tool's folder.
const installs =
  (result = {}) =>
  (file, args) => {
    if (args[1] === "install") fs.copyFileSync(args[0], path.join(home, "t3code-extras.mjs"));
    return result;
  };

test("a newer public release is offered; the same or an older one, drafts and incomplete ones are not", async () => {
  assert.equal(
    (await service({ routes: { [apiUrl()]: jsonResponse(fakeRelease("1.0.1")) } }).status()).status,
    "available",
  );
  for (const json of [
    fakeRelease("1.0.0"),
    fakeRelease("0.9.9"),
    { ...fakeRelease("2.0.0"), draft: true },
    { ...fakeRelease("2.0.0"), assets: [] },
    { ...fakeRelease("2.0.0"), tag_name: "nightly" },
  ]) {
    fs.rmSync(path.join(home, "update-check.json"), { force: true });
    const status = await service({ routes: { [apiUrl()]: jsonResponse(json) } }).status();
    assert.equal(status.status, "none", JSON.stringify(json.tag_name));
  }
});

test("versions compare by number, not as text", () => {
  const { isNewer } = service().internals;
  assert.equal(isNewer("1.10.0", "1.9.9"), true);
  assert.equal(isNewer("1.0.0", "1.0.0"), false);
  assert.equal(isNewer("0.9.10", "1.0.0"), false);
});

test("private repository: the public API says 404, so the signed-in GitHub CLI is asked", async () => {
  const s = service({
    path: ghFolder(),
    routes: { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) },
    run: (file, args) => ({ stdout: JSON.stringify(fakeRelease("1.1.0")) }),
  });
  const status = await s.status();
  assert.equal(status.status, "available");
  assert.equal(status.latest, "1.1.0");
  assert.deepEqual(s.fake.calls.exec[0].args, ["api", `repos/${REPOSITORY}/releases/latest`]);
});

test("private repository without gh, or gh not signed in: nothing is shown", async () => {
  const routes = { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) };
  assert.equal((await service({ routes }).status()).status, "none");
  assert.equal(
    (await service({ routes, path: ghFolder(), run: () => ({ error: new Error("not logged in") }) }).status()).status,
    "none",
  );
});

test("the check is cached on disk for hours; offline it is retried after an hour, silently", async () => {
  const first = service({ routes: { [apiUrl()]: jsonResponse(fakeRelease("1.1.0")) } });
  await first.status();
  const second = service(); // offline, after a restart of T3 Code
  assert.equal((await second.status()).latest, "1.1.0", "from the cache");
  assert.deepEqual(second.fake.calls.fetch, []);

  const cache = path.join(home, "update-check.json");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedAt: Date.now() - 7 * 3600_000 }));
  const offline = service();
  assert.equal((await offline.status()).latest, "1.1.0", "a failed check keeps what was known");
  assert.equal(offline.fake.calls.fetch.length, 1);
  await offline.status();
  assert.equal(offline.fake.calls.fetch.length, 1, "not retried right away");
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), checkedAt: Date.now() - 3700_000 }),
  );
  await service().status();
  assert.ok(JSON.parse(fs.readFileSync(cache, "utf8")).checkedAt > Date.now() - 60_000, "retried after an hour");
});

test("Update downloads the release, verifies it and runs its install with T3 Code's runtime", async () => {
  const s = service({ routes: publicRelease("1.1.0"), run: installs() });
  await s.status();
  const after = await (await s.handle(appRequest("install", { method: "POST" }))).json();
  const run = s.fake.calls.exec.find((c) => c.args[1] === "install");
  assert.equal(run.file, "/fake/T3 Code");
  assert.equal(run.options.env.ELECTRON_RUN_AS_NODE, "1");
  assert.ok(!fs.existsSync(path.dirname(run.args[0])), "the download is removed afterwards");
  assert.equal(after.status, "restart", "installed; T3 Code still runs the old patch");
  assert.equal(after.latest, "1.1.0");
});

test("a damaged download, or one of another version, is not installed", async () => {
  for (const [release, reason] of [
    [publicRelease("1.1.0", { sum: checksum("something else") }), /checksum mismatch/],
    [publicRelease("1.1.0", { content: bundle("1.0.5") }), /not version 1\.1\.0/],
    [publicRelease("1.1.0", { sum: "nonsense" }), /checksum file/],
  ]) {
    fs.rmSync(path.join(home, "update-check.json"), { force: true });
    const s = service({ routes: release, run: installs() });
    await s.status();
    const after = await (await s.handle(appRequest("install", { method: "POST" }))).json();
    assert.equal(after.status, "failed");
    assert.match(after.error, reason);
    assert.deepEqual(s.fake.calls.exec, [], "nothing was run");
  }
});

test("a failing install reports its last line", async () => {
  const s = service({
    routes: publicRelease("1.1.0"),
    run: () => ({ error: new Error("exit 1"), stderr: "working\nError: cannot write into the app (App Management)\n" }),
  });
  await s.status();
  const after = await (await s.handle(appRequest("install", { method: "POST" }))).json();
  assert.equal(after.status, "failed");
  assert.equal(after.error, "cannot write into the app (App Management)");
});

test("private repository: the release is downloaded with gh", async () => {
  const s = service({
    path: ghFolder(),
    routes: { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) },
    run: (file, args) => {
      if (args[0] === "api") return { stdout: JSON.stringify(fakeRelease("1.1.0")) };
      if (args[0] === "release") {
        const dir = args[args.indexOf("--dir") + 1];
        fs.writeFileSync(path.join(dir, "t3code-extras.mjs"), bundle("1.1.0"));
        fs.writeFileSync(path.join(dir, "t3code-extras.mjs.sha256"), checksum(bundle("1.1.0")));
        return {};
      }
      return installs()(file, args);
    },
  });
  await s.status();
  const after = await (await s.handle(appRequest("install", { method: "POST" }))).json();
  assert.equal(after.status, "restart", after.error);
  const download = s.fake.calls.exec.find((c) => c.args[0] === "release").args;
  assert.deepEqual(download.slice(0, 4), ["release", "download", "v1.1.0", "--repo"]);
  assert.ok(download.includes(REPOSITORY));
});

test("only the app's own pages can ask; everything else goes to T3 Code's handler", async () => {
  const s = service({ routes: { [apiUrl()]: jsonResponse(fakeRelease("1.1.0")) } });
  const handler = s.protocolHandler(() => "T3");
  assert.equal(handler(new Request("t3code://app/settings")), "T3");
  const ask = (headers) => handler(appRequest("status", { headers: { "x-t3code-extras": "1", ...headers } }));
  assert.equal((await ask({ origin: "t3code://app" })).status, 200, "the app's own origin");
  assert.equal((await ask({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await ask({ origin: "https://example.com" })).status, 403);
  assert.equal((await handler(appRequest("install"))).status, 404, "install takes POST only");
});
