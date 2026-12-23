// The update notice's main-process side (src/features/update-notice/service.js): the release check
// (public API, then the GitHub CLI), its cache, and installing. GitHub and every process are fakes.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appId } from "../../src/state.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPOSITORY } from "../../src/repository.mjs";
import { ROUTE } from "../../src/features/update-notice/locate.mjs";
import { createUpdateService } from "../../src/features/update-notice/service.js";
import { createToolConfig } from "../../src/tool-config.js";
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
    createToolConfig,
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
    [apiUrl()]: jsonResponse([fakeRelease(version)]),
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
    (await service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.0.1")]) } }).status()).status,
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
    const status = await service({ routes: { [apiUrl()]: jsonResponse([json]) } }).status();
    assert.equal(status.status, "none", JSON.stringify(json.tag_name));
  }
});

test("versions compare by number, not as text", () => {
  const { isNewer } = service().internals;
  assert.equal(isNewer("1.10.0", "1.9.9"), true);
  assert.equal(isNewer("1.0.0", "1.0.0"), false);
  assert.equal(isNewer("0.9.10", "1.0.0"), false);
});

test("the public API says 404, so the signed-in GitHub CLI is asked", async () => {
  const s = service({
    path: ghFolder(),
    routes: { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) },
    run: (file, args) => ({ stdout: JSON.stringify([fakeRelease("1.1.0")]) }),
  });
  const status = await s.status();
  assert.equal(status.status, "available");
  assert.equal(status.latest, "1.1.0");
  assert.deepEqual(s.fake.calls.exec[0].args, ["api", `repos/${REPOSITORY}/releases?per_page=20`]);
});

test("the public API says 404 and there is no gh, or gh is not signed in: nothing is shown", async () => {
  const routes = { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) };
  assert.equal((await service({ routes }).status()).status, "none");
  assert.equal(
    (await service({ routes, path: ghFolder(), run: () => ({ error: new Error("not logged in") }) }).status()).status,
    "none",
  );
});

test("the check is cached on disk for ten minutes; offline it is retried after half an hour, silently", async () => {
  const first = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  await first.status();
  const second = service(); // offline, after a restart of T3 Code
  assert.equal((await second.status()).latest, "1.1.0", "from the cache");
  assert.deepEqual(second.fake.calls.fetch, []);

  const cache = path.join(home, "update-check.json");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedAt: Date.now() - 11 * 60_000 }));
  const offline = service();
  assert.equal((await offline.status()).latest, "1.1.0", "a failed check keeps what was known");
  assert.equal(offline.fake.calls.fetch.length, 1);
  await offline.status();
  assert.equal(offline.fake.calls.fetch.length, 1, "not retried right away");
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), checkedAt: Date.now() - 31 * 60_000 }),
  );
  await service().status();
  assert.ok(JSON.parse(fs.readFileSync(cache, "utf8")).checkedAt > Date.now() - 60_000, "retried after half an hour");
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

test("Restart T3 Code: only after an installed update, POST only, the app's own pages only", async () => {
  const s = service({ routes: publicRelease("1.1.0"), run: installs() });
  await s.status();
  const restart = (options = {}) => s.handle(appRequest("restart", { method: "POST", ...options }));
  // An update is available but not installed: T3 Code is not quit.
  const refused = await restart();
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /no installed update/);
  await s.handle(appRequest("install", { method: "POST" }));
  assert.equal((await s.handle(appRequest("restart"))).status, 404, "GET is not enough");
  assert.equal((await restart({ headers: {} })).status, 403, "needs the page's header");
  assert.equal(
    (await restart({ headers: { "x-t3code-extras": "1", "sec-fetch-site": "cross-site" } })).status,
    403,
    "another site can't restart T3 Code",
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(s.fake.calls.app, [], "nothing refused reached Electron");

  const answer = await (await restart()).json();
  assert.equal(answer.status, "restarting");
  assert.equal((await s.status()).status, "restarting", "other windows see it too");
  // A second click while quitting (another window, a retried request) gets the same answer and asks once only.
  const again = await restart();
  assert.equal(again.status, 200);
  assert.equal((await again.json()).status, "restarting");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(s.fake.calls.app, ["relaunch", "quit"], "Electron relaunches after T3's own quit");
});

test("Restart T3 Code without a usable Electron app says so and quits nothing", async () => {
  const s = service({ routes: publicRelease("1.1.0"), run: installs() });
  await s.status();
  await s.handle(appRequest("install", { method: "POST" }));
  const realRequire = s.fake.require;
  const broken = createUpdateService(
    (name) => (name === "electron" ? {} : realRequire(name)),
    { repository: REPOSITORY, version: CURRENT, route: ROUTE },
    s.fake.host,
    createToolConfig,
  );
  await broken.handle(appRequest("status"));
  const response = await broken.handle(appRequest("restart", { method: "POST" }));
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /quit and reopen/);
  assert.equal((await (await broken.handle(appRequest("status"))).json()).status, "restart", "still offered");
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

test("a release found with gh is downloaded with gh", async () => {
  const s = service({
    path: ghFolder(),
    routes: { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) },
    run: (file, args) => {
      if (args[0] === "api") return { stdout: JSON.stringify([fakeRelease("1.1.0")]) };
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
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  const handler = s.protocolHandler(() => "T3");
  assert.equal(handler(new Request("t3code://app/settings")), "T3");
  const ask = (headers) => handler(appRequest("status", { headers: { "x-t3code-extras": "1", ...headers } }));
  assert.equal((await ask({ origin: "t3code://app" })).status, 200, "the app's own origin");
  assert.equal((await ask({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await ask({ origin: "https://example.com" })).status, 403);
  assert.equal((await handler(appRequest("install"))).status, 404, "install takes POST only");
});

test("the intervals: a success is kept for ten minutes, a failure for half an hour", async () => {
  const cache = path.join(home, "update-check.json");
  const write = (fields) =>
    fs.writeFileSync(
      cache,
      JSON.stringify({ release: null, notes: [], failed: false, repository: REPOSITORY, ...fields }),
    );
  const fetches = (fields) => {
    write(fields);
    const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
    return s.status().then(() => s.fake.calls.fetch.length);
  };
  assert.equal(await fetches({ checkedAt: Date.now() - 9 * 60_000 }), 0, "success, 9 minutes ago");
  assert.equal(await fetches({ checkedAt: Date.now() - 11 * 60_000 }), 1, "success, 11 minutes ago");
  assert.equal(await fetches({ checkedAt: Date.now() - 29 * 60_000, failed: true }), 0, "failure, 29 minutes ago");
  assert.equal(await fetches({ checkedAt: Date.now() - 31 * 60_000, failed: true }), 1, "failure, 31 minutes ago");
});

test("rate limited: GitHub's reset time is respected, gh is asked instead meanwhile", async () => {
  const cache = path.join(home, "update-check.json");
  const resetIn = 20 * 60; // seconds
  const limited = () =>
    new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
      status: 403,
      headers: {
        "content-type": "application/json",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + resetIn),
      },
    });
  const gh = ghFolder();
  const viaGh = () => ({ stdout: JSON.stringify([fakeRelease("1.2.0")]) });
  const first = service({ routes: { [apiUrl()]: limited }, path: gh, run: viaGh });
  assert.equal((await first.status()).latest, "1.2.0", "found with gh");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  assert.ok(Math.abs(saved.publicUntil - (Date.now() + resetIn * 1000)) < 5_000, "paused until the reset");
  // Ten minutes later the public API is still paused: gh only.
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedAt: Date.now() - 11 * 60_000 }));
  const second = service({ routes: { [apiUrl()]: limited }, path: gh, run: viaGh });
  await second.status();
  assert.equal(second.fake.calls.fetch.length, 0, "the public API is left alone");
  // Once the reset has passed, it is asked again.
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...saved, checkedAt: Date.now() - 11 * 60_000, publicUntil: Date.now() - 1000 }),
  );
  const third = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.2.0")]) }, path: gh, run: viaGh });
  await third.status();
  assert.equal(third.fake.calls.fetch.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(cache, "utf8")).publicUntil, undefined, "an expired pause is dropped");
});

test("gh that can't see the repository is not asked again for hours", async () => {
  const cache = path.join(home, "update-check.json");
  const routes = { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) };
  const blind = () => ({ error: new Error("not logged in") });
  const first = service({ routes, path: ghFolder(), run: blind });
  assert.equal((await first.status()).status, "none");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  assert.ok(saved.ghUntil > Date.now() + 5 * 3600_000, "gh paused");
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedAt: Date.now() - 11 * 60_000 }));
  const second = service({ routes, path: path.join(home, "bin"), run: blind });
  await second.status();
  assert.equal(second.fake.calls.fetch.length, 1, "the public API is still checked");
  assert.equal(second.fake.calls.exec.length, 0, "gh is not run");
});

test("a saved pause is never longer than GitHub or gh could have asked for", async () => {
  const cache = path.join(home, "update-check.json");
  const tenDays = Date.now() + 10 * 86400_000;
  fs.writeFileSync(
    cache,
    JSON.stringify({
      checkedAt: Date.now() - 31 * 60_000,
      release: null,
      failed: true,
      repository: REPOSITORY,
      publicUntil: tenDays,
      ghUntil: tenDays,
    }),
  );
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  assert.equal((await s.status()).latest, "1.1.0");
  assert.equal(s.fake.calls.fetch.length, 1, "the public API is asked");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  assert.equal(saved.publicUntil, undefined);
  assert.equal(saved.ghUntil, undefined);
});

test("an older cache file never replaces a newer check in memory", async () => {
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  await s.status();
  const cache = path.join(home, "update-check.json");
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  // The file falls behind (as on a disk that can't be written): an hour older than memory.
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedAt: saved.checkedAt - 3600_000 }));
  s.fake.calls.fetch.length = 0;
  await s.status();
  assert.equal(s.fake.calls.fetch.length, 0, "memory says it checked just now");
});

test("a check made by another T3 Code app (its own main process) is seen through the file", async () => {
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  await s.status();
  const cache = path.join(home, "update-check.json");
  // Eleven minutes later this process's own check is old, and another app has just checked and
  // found 1.3.0.
  const later = Date.now() + 11 * 60_000;
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  fs.writeFileSync(
    cache,
    JSON.stringify({
      ...saved,
      checkedAt: later - 1000,
      release: {
        ...saved.release,
        version: "1.3.0",
        tag: "v1.3.0",
        url: saved.release.url.replace("v1.1.0", "v1.3.0"),
      },
    }),
  );
  s.fake.calls.fetch.length = 0;
  const realNow = Date.now;
  Date.now = () => later;
  try {
    assert.equal((await s.status()).latest, "1.3.0");
    assert.equal(s.fake.calls.fetch.length, 0, "no request of its own");
  } finally {
    Date.now = realNow;
  }
});

test("rate limited without gh: the known release is kept, and the check is tried again after half an hour", async () => {
  await service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } }).status();
  const cache = path.join(home, "update-check.json");
  const age = (ms) =>
    fs.writeFileSync(
      cache,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), checkedAt: Date.now() - ms }),
    );
  age(11 * 60_000);
  const limited = () =>
    new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
      status: 403,
      headers: { "content-type": "application/json", "x-ratelimit-remaining": "0" },
    });
  const s = service({ routes: { [apiUrl()]: limited } });
  const status = await s.status();
  assert.equal(status.status, "available", "still offered");
  assert.equal(status.latest, "1.1.0");
  assert.equal(JSON.parse(fs.readFileSync(cache, "utf8")).failed, true, "counts as a failed check");
  // No reset time from GitHub: the public API rests for RETRY_AFTER_MS (half an hour).
  const paused = JSON.parse(fs.readFileSync(cache, "utf8"));
  assert.ok(paused.publicUntil > Date.now() + 29 * 60_000);
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...paused, checkedAt: Date.now() - 31 * 60_000, publicUntil: Date.now() - 1000 }),
  );
  const again = service({ routes: { [apiUrl()]: limited } });
  await again.status();
  assert.equal(again.fake.calls.fetch.length, 1, "retried after half an hour");
});

test("a passing gh failure (network) keeps the known release; gh that can't see the repository shows nothing", async () => {
  await service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } }).status();
  const cache = path.join(home, "update-check.json");
  fs.writeFileSync(cache, JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), checkedAt: 0 }));
  const routes = { [apiUrl()]: jsonResponse({ message: "Not Found" }, 404) };
  const flaky = service({
    routes,
    path: ghFolder(),
    run: () => ({ error: new Error("exit 1"), stderr: "error connecting to api.github.com" }),
  });
  assert.equal((await flaky.status()).latest, "1.1.0");
  fs.writeFileSync(
    cache,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(cache, "utf8")), checkedAt: 0, failed: false }),
  );
  const signedOut = service({
    routes,
    path: path.join(home, "bin"),
    run: () => ({ error: new Error("exit 4"), stderr: "To get started with GitHub CLI, please run:  gh auth login" }),
  });
  assert.equal((await signedOut.status()).status, "none");
});

test("a malformed or tampered cache is ignored, not trusted", async () => {
  const cache = path.join(home, "update-check.json");
  const base = { checkedAt: Date.now(), failed: false, repository: REPOSITORY };
  const good = { version: "1.1.0", tag: "v1.1.0", url: "", source: "public" };
  for (const saved of [
    "not json",
    JSON.stringify({ ...base, release: { ...good, version: "../../x" } }),
    JSON.stringify({ ...base, release: { ...good, tag: "v9.9.9" } }),
    JSON.stringify({ ...base, release: { ...good, source: "elsewhere" } }),
    JSON.stringify({ ...base, release: { ...good, url: "https://example.com/" } }),
    JSON.stringify({ ...base, checkedAt: "soon", release: good }),
  ]) {
    fs.writeFileSync(cache, saved);
    const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.0.1")]) } });
    const status = await s.status();
    assert.equal(status.latest, "1.0.1", saved);
    assert.equal(s.fake.calls.fetch.length, 1, "checked again");
  }
});

test("downloads come from this repository's release address, never from GitHub's answer, and are size-capped", async () => {
  const release = fakeRelease("1.1.0");
  for (const asset of release.assets) asset.browser_download_url = `https://example.com/${asset.name}`;
  const routes = {
    ...publicRelease("1.1.0"),
    [apiUrl()]: jsonResponse([{ ...release, html_url: "https://example.com/x" }]),
  };
  const s = service({ routes, run: installs() });
  const status = await s.status();
  assert.equal(status.url, null, "a release page elsewhere is not linked");
  assert.equal((await (await s.handle(appRequest("install", { method: "POST" }))).json()).status, "restart");
  assert.ok(s.fake.calls.fetch.every((url) => !url.startsWith("https://example.com")));

  fs.rmSync(path.join(home, "update-check.json"));
  fs.rmSync(path.join(home, "t3code-extras.mjs"));
  const big = service({
    routes: {
      ...publicRelease("1.1.0"),
      [assetUrl("1.1.0", "t3code-extras.mjs")]: () =>
        new Response("x", { headers: { "content-length": String(50 * 1024 * 1024) } }),
    },
    run: installs(),
  });
  await big.status();
  const after = await (await big.handle(appRequest("install", { method: "POST" }))).json();
  assert.equal(after.status, "failed");
  assert.match(after.error, /larger than expected/);
  assert.deepEqual(big.fake.calls.exec, []);
});

test("gh is only looked for in absolute folders", async () => {
  ghFolder();
  const s = service({
    routes: { [apiUrl()]: jsonResponse({}, 404) },
    path: "bin:./bin",
    run: () => ({ stdout: "{}" }),
  });
  const cwd = process.cwd();
  process.chdir(home);
  try {
    await s.status();
  } finally {
    process.chdir(cwd);
  }
  assert.ok(s.fake.calls.exec.every((call) => path.isAbsolute(call.file) && !call.file.startsWith(home)));
});

test("an error while looking at T3 Code's own requests still reaches T3's handler; no header, no answer", async () => {
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  const handler = s.protocolHandler(() => "T3");
  const broken = {
    get url() {
      throw new Error("boom");
    },
  };
  assert.equal(handler(broken), "T3");
  const odd = {
    url: "t3code://app/settings",
    get headers() {
      throw new Error("boom");
    },
  };
  assert.equal(handler(odd), "T3");
  const refused = await handler(appRequest("status", { headers: {} }));
  assert.equal(refused.status, 403);
  assert.deepEqual(s.fake.calls.fetch, [], "nothing checked");
});

test("a cache time in the future counts as stale, so checks don't stop", async () => {
  const cache = path.join(home, "update-check.json");
  const release = { version: "1.0.5", tag: "v1.0.5", url: "", source: "public" };
  fs.writeFileSync(
    cache,
    JSON.stringify({ checkedAt: Date.now() + 30 * 86400_000, release, failed: false, repository: REPOSITORY }),
  );
  const s = service({ routes: { [apiUrl()]: jsonResponse([fakeRelease("1.1.0")]) } });
  assert.equal((await s.status()).latest, "1.1.0");
  assert.equal(s.fake.calls.fetch.length, 1);
});

test("without a content-length, a too large download is given up while reading", async () => {
  let sent = 0;
  const endless = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          sent += 1024 * 1024;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      }),
    );
  const s = service({
    routes: { ...publicRelease("1.1.0"), [assetUrl("1.1.0", "t3code-extras.mjs")]: endless },
    run: installs(),
  });
  await s.status();
  const after = await (await s.handle(appRequest("install", { method: "POST" }))).json();
  assert.equal(after.status, "failed");
  assert.match(after.error, /larger than expected/);
  assert.ok(sent <= 25 * 1024 * 1024, `stopped reading early (read ${sent} bytes)`);
  assert.deepEqual(s.fake.calls.exec, []);
});

test("the tool's settings are read and written through the app protocol, validated, only by the app's pages", async () => {
  const { handle, fake } = service();
  const agents = path.join(home, "LaunchAgents");
  fake.host.process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR = agents;
  const settings = async (body, headers) => {
    const request = new Request(`t3code://app${ROUTE}settings`, {
      method: body === undefined ? "GET" : "POST",
      headers: headers ?? { "x-t3code-extras": "1", "content-type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const response = await handle(request);
    return { status: response.status, body: await response.json() };
  };
  const NOT_BY_ITSELF = { on: false, paused: null, installing: null, attempt: null, installed: null };
  const NOTHING_DUE = { needed: false, pendingSince: null, waiting: null, gaveUp: false, askAgainAt: null };
  const DEFAULTS = createToolConfig(fs, path.join(home, "none.json")).read();
  assert.deepEqual(
    (await settings()).body,
    {
      t3codeExtrasSettings: 1,
      ...DEFAULTS,
      launchAgent: false,
      restartState: NOTHING_DUE,
      autoInstallState: NOT_BY_ITSELF,
    },
    "never by default; no launch agent installed",
  );
  assert.equal(DEFAULTS.restartMode, "never");
  fs.mkdirSync(agents);
  fs.writeFileSync(path.join(agents, "dev.t3code-extras.apply.plist"), "");
  assert.deepEqual((await settings({ restartMode: "auto", restartIdleMinutes: 10 })).body, {
    t3codeExtrasSettings: 1,
    ...DEFAULTS,
    autoRestart: true,
    restartMode: "auto",
    restartIdleMinutes: 10,
    launchAgent: true,
    restartState: NOTHING_DUE,
    autoInstallState: NOT_BY_ITSELF,
  });
  const file = path.join(home, "config.json");
  const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved().restartMode, "auto", "saved for the launch agent");
  assert.equal(saved().autoRestart, true, "the old switch kept in step for older versions");
  for (const bad of [{ autoRestart: "yes" }, { restartMode: "soon" }, { other: true }, [true], "not json"])
    assert.equal((await settings(bad)).status, 400, `refused: ${JSON.stringify(bad)}`);
  assert.equal(saved().restartMode, "auto", "a refused change changes nothing");
  assert.equal((await settings({ restartMode: "never" }, { "content-type": "application/json" })).status, 403);
  assert.equal(saved().restartMode, "auto");
  assert.deepEqual(fake.calls.fetch, [], "no network");
});

test("in T3's main process app.asar is looked at with original-fs, not Electron's asar-aware fs", async () => {
  const fake = fakeMainProcess({ home });
  const app = path.join(home, "Apps", "T3 Code (Nightly).app");
  const resources = path.join(app, "Contents", "Resources");
  fs.mkdirSync(resources, { recursive: true });
  const asar = path.join(resources, "app.asar");
  fs.writeFileSync(asar, "");
  // The archive was written two hours ago; T3 Code started an hour ago: it runs the current code.
  const written = new Date(Date.now() - 2 * 3_600_000);
  fs.utimesSync(asar, written, written);
  fake.host.process.execPath = path.join(app, "Contents", "MacOS", "T3 Code (Nightly)");
  fake.host.process.resourcesPath = resources;
  fake.host.process.uptime = () => 3600;
  // Electron's node:fs: app.asar is a folder, and its stat says "just now".
  const asarAware = new Proxy(fs, {
    get: (target, key) =>
      key === "statSync"
        ? (file, ...rest) =>
            String(file).endsWith(".asar")
              ? { mtimeMs: Date.now(), isDirectory: () => true, isFile: () => false }
              : target.statSync(file, ...rest)
        : target[key],
  });
  const make = (withOriginal) =>
    createUpdateService(
      (name) =>
        name === "node:fs"
          ? asarAware
          : name === "original-fs"
            ? withOriginal
              ? fs
              : (() => {
                  throw new Error("Cannot find module 'original-fs'");
                })()
            : fake.require(name),
      { repository: REPOSITORY, version: CURRENT, route: ROUTE },
      fake.host,
      createToolConfig,
    );
  assert.equal(make(true).internals.restartState().needed, false, "no restart needed: the archive is older");
  // Without original-fs (as the bug was), the asar-aware stat would claim a restart is always needed.
  assert.equal(make(false).internals.restartState().needed, true, "the test can see the failure");
});

test("the settings page is told what the launch agent is doing about a restart of this T3 Code", async () => {
  const { fake, internals } = service();
  const app = path.join(home, "Apps", "T3 Code (Nightly).app");
  const resources = path.join(app, "Contents", "Resources");
  fs.mkdirSync(resources, { recursive: true });
  const asar = path.join(resources, "app.asar");
  fs.writeFileSync(asar, "");
  fake.host.process.execPath = path.join(app, "Contents", "MacOS", "T3 Code (Nightly)");
  fake.host.process.resourcesPath = resources;
  const { restartState, appStateFile } = internals;
  // The same file the launch agent writes (src/state.mjs).
  assert.equal(appStateFile(), path.join(home, "apps", appId(app), "state.json"));

  fake.host.process.uptime = () => 0; // started just now: runs the current code
  assert.equal(restartState().needed, false);
  fake.host.process.uptime = () => 3600; // started an hour ago, before app.asar changed
  const changedAt = fs.statSync(asar).mtimeMs;
  fs.mkdirSync(path.dirname(appStateFile()), { recursive: true });
  fs.writeFileSync(
    appStateFile(),
    JSON.stringify({ restartPendingSince: 1000, restartWaiting: "you are using T3 Code", restartGaveUpFor: changedAt }),
  );
  assert.deepEqual(restartState(), {
    needed: true,
    pendingSince: 1000,
    waiting: "you are using T3 Code",
    gaveUp: true,
    askAgainAt: null,
  });
  fs.writeFileSync(appStateFile(), "damaged");
  assert.deepEqual(restartState(), {
    needed: true,
    pendingSince: null,
    waiting: null,
    gaveUp: false,
    askAgainAt: null,
  });
});

// ---- release notes and "Check now"
const withNotes = (version, body, extra = {}) => ({
  ...fakeRelease(version),
  body,
  published_at: "2026-03-04T05:06:07Z",
  ...extra,
});
const checkNow = async (s) => (await s.handle(appRequest("check", { method: "POST" }))).json();

test("the notes of every release after this build come with the update, newest first", async () => {
  const list = [
    withNotes("1.1.0", "## What's new\r\n\r\n- Docs: a made-up change (#3)"),
    withNotes("1.3.0", "- Labs: the newest made-up change (#5)"),
    withNotes("1.2.0", "x".repeat(10_000)),
    withNotes("1.4.0", "- a draft", { draft: true }),
    withNotes("1.5.0", "- a prerelease", { prerelease: true }),
    withNotes("1.0.0", "- this build itself"),
    withNotes("0.9.0", "- older"),
  ];
  const s = service({ routes: { [apiUrl()]: jsonResponse(list) } });
  const status = await s.status();
  assert.equal(status.latest, "1.3.0");
  assert.deepEqual(
    status.notes.map((n) => n.version),
    ["1.3.0", "1.2.0", "1.1.0"],
  );
  assert.equal(status.notes[2].body, "## What's new\n\n- Docs: a made-up change (#3)", "line ends made plain");
  assert.equal(status.notes[1].body.length, 6000, "cut to length");
  assert.equal(status.notes[0].url, `https://github.com/${REPOSITORY}/releases/tag/v1.3.0`);
  assert.equal(status.notes[0].publishedAt, "2026-03-04T05:06:07Z");
  assert.equal(status.releases, `https://github.com/${REPOSITORY}/releases/`);
  assert.equal(s.fake.calls.fetch.length, 1, "one request for the release and its notes");
  // Kept with the cache: another T3 Code (a new main process) shows them without asking GitHub.
  const other = service({ routes: {} });
  assert.deepEqual(
    (await other.status()).notes.map((n) => n.version),
    ["1.3.0", "1.2.0", "1.1.0"],
  );
  assert.equal(other.fake.calls.fetch.length, 0);
});

test("once installed, the notes go up to the installed release", async () => {
  const list = ["1.3.0", "1.2.0", "1.1.0"].map((v) => withNotes(v, `- made-up ${v}`));
  await service({ routes: { [apiUrl()]: jsonResponse(list) } }).status();
  fs.writeFileSync(path.join(home, "t3code-extras.mjs"), bundle("1.2.0"));
  // 1.3.0 is newer than the installed 1.2.0: an update again, with every note.
  assert.equal((await service().status()).status, "available");
  const only = ["1.2.0", "1.1.0"].map((v) => withNotes(v, `- made-up ${v}`));
  fs.rmSync(path.join(home, "update-check.json"));
  await service({ routes: { [apiUrl()]: jsonResponse(only) } }).status();
  const status = await service().status();
  assert.equal(status.status, "restart");
  assert.deepEqual(
    status.notes.map((n) => n.version),
    ["1.2.0", "1.1.0"],
  );
});

test("notes from a tampered cache are dropped; a cache from before the notes is checked again, keeping its pause", async () => {
  const cache = path.join(home, "update-check.json");
  const release = {
    version: "1.1.0",
    tag: "v1.1.0",
    url: `https://github.com/${REPOSITORY}/releases/tag/v1.1.0`,
    source: "public",
  };
  const base = { checkedAt: Date.now() - 60_000, release, failed: false, repository: REPOSITORY };
  // Older file: no notes. The public API is paused, so nothing is fetched, but the check runs (and fails).
  fs.writeFileSync(cache, JSON.stringify({ ...base, publicUntil: Date.now() + 10 * 60_000 }));
  const s = service({ routes: { [apiUrl()]: jsonResponse([withNotes("1.1.0", "- made-up")]) } });
  const status = await s.status();
  assert.equal(status.latest, "1.1.0");
  assert.equal(s.fake.calls.fetch.length, 0, "the pause holds");
  assert.equal(status.check.failed, true);
  assert.ok(status.check.limitedUntil > Date.now());
  // Without a pause it asks again at once.
  fs.writeFileSync(cache, JSON.stringify(base));
  const again = service({ routes: { [apiUrl()]: jsonResponse([withNotes("1.1.0", "- made-up")]) } });
  assert.equal((await again.status()).notes.length, 1);
  assert.equal(again.fake.calls.fetch.length, 1);
  // A note pointing elsewhere is never kept.
  const bad = { version: "1.1.0", url: "https://example.com/x", publishedAt: null, body: "- x" };
  fs.writeFileSync(cache, JSON.stringify({ ...base, notes: [bad] }));
  const third = service({ routes: {} });
  assert.deepEqual((await third.status()).notes, []);
});

test("Check now asks GitHub at once, past both caches, at most every 30 seconds", async () => {
  const cache = path.join(home, "update-check.json");
  const s = service({ routes: { [apiUrl()]: jsonResponse([withNotes("1.1.0", "- made-up")]) } });
  await s.status();
  await s.status();
  assert.equal(s.fake.calls.fetch.length, 1, "cached");
  const answer = await checkNow(s);
  assert.equal(answer.checkNow, "checked");
  assert.equal(answer.latest, "1.1.0");
  assert.equal(s.fake.calls.fetch.length, 2, "asked again, though the cache was fresh");
  assert.ok(Date.now() - answer.check.checkedAt < 5_000);
  // Again right away: refused, in this app and in another one (the time is kept in the file).
  const soon = await checkNow(s);
  assert.equal(soon.checkNow, "too-soon");
  assert.ok(soon.retryAt > Date.now() && soon.retryAt <= Date.now() + 30_000);
  const other = service({ routes: { [apiUrl()]: jsonResponse([withNotes("1.1.0", "- made-up")]) } });
  assert.equal((await checkNow(other)).checkNow, "too-soon");
  assert.equal(s.fake.calls.fetch.length + other.fake.calls.fetch.length, 2);
  // 31 seconds later it may ask again.
  const saved = JSON.parse(fs.readFileSync(cache, "utf8"));
  fs.writeFileSync(cache, JSON.stringify({ ...saved, checkedNowAt: Date.now() - 31_000 }));
  assert.equal((await checkNow(other)).checkNow, "checked");
  assert.equal(other.fake.calls.fetch.length, 1);
  // GET is not accepted: it would let a page load trigger it.
  assert.equal((await s.handle(appRequest("check"))).status, 404);
  assert.equal((await s.handle(appRequest("check", { method: "POST", headers: {} }))).status, 403);
});

test("Check now leaves a rate-limited public API alone and says until when", async () => {
  const cache = path.join(home, "update-check.json");
  const limitedUntil = Date.now() + 15 * 60_000;
  fs.writeFileSync(
    cache,
    JSON.stringify({
      checkedAt: Date.now(),
      release: null,
      notes: [],
      failed: true,
      repository: REPOSITORY,
      publicUntil: limitedUntil,
    }),
  );
  const s = service({ routes: { [apiUrl()]: jsonResponse([withNotes("1.1.0", "- made-up")]) } });
  const answer = await checkNow(s);
  assert.equal(answer.checkNow, "checked");
  assert.equal(s.fake.calls.fetch.length, 0);
  assert.equal(answer.check.failed, true);
  assert.equal(answer.check.limitedUntil, limitedUntil);
  assert.equal(answer.status, "none");
});
