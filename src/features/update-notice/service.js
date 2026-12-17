// The main-process half of the update notice: checks for a newer t3code-extras release and installs
// it when the user asks. The sidebar indicator (client.js) reaches it through T3 Code's own app
// protocol: requests to <app origin>/__t3code-extras/update/... are answered here, all others go to
// T3 Code's handler unchanged. So no network request is made from the page, and the GitHub CLI can
// be used, which only the main process can run.
//
// Where the release comes from: GitHub's public API first (no sign-in needed once the repository is
// public). While the repository is private that answers 404; then the GitHub CLI (`gh`) is used
// when it is installed and signed in with access to the repository. Otherwise nothing is shown.
//
// This function runs inside T3 Code's main process (its source is injected with
// Function.prototype.toString), so it must be self-contained: everything comes in through
// `require` (Node's), `config` ({ repository, version, route }) and `host` (globalThis: fetch,
// process, timers).
export function createUpdateService(require, config, host) {
  const childProcess = require("node:child_process");
  const crypto = require("node:crypto");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
  const RETRY_AFTER_MS = 60 * 60 * 1000; // after a failed check (offline, rate limited)
  const REQUEST_TIMEOUT_MS = 15_000;
  const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
  const BUNDLE = "t3code-extras.mjs";
  const CHECKSUM = `${BUNDLE}.sha256`;
  const VERSION = /^\d+\.\d+\.\d+$/;
  // A GUI app gets a minimal PATH; Homebrew and the official installer put gh in these folders.
  const GH_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

  const home = () => host.process.env.T3CODE_EXTRAS_HOME || path.join(os.homedir(), ".t3code-extras");
  const cacheFile = () => path.join(home(), "update-check.json");

  // "1.2.3" > "1.2.0"? Both are checked against VERSION first.
  function isNewer(candidate, current) {
    const a = candidate.split(".").map(Number);
    const b = current.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  }

  function run(file, args, options = {}) {
    return new Promise((resolve, reject) => {
      childProcess.execFile(
        file,
        args,
        { timeout: REQUEST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, ...options },
        (error, stdout, stderr) => {
          if (error) reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }));
          else resolve(String(stdout));
        },
      );
    });
  }

  function findGh() {
    const folders = [...String(host.process.env.PATH || "").split(":"), ...GH_FOLDERS].filter(Boolean);
    for (const folder of folders) {
      const file = path.join(folder, "gh");
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
    return null;
  }

  // GitHub's release JSON -> { version, url, assets: { name: download url }, source }, or null when
  // it is not a usable t3code-extras release.
  function parseRelease(json, source) {
    const version = String(json?.tag_name ?? "").replace(/^v/, "");
    if (!VERSION.test(version) || json.draft || json.prerelease) return null;
    const assets = {};
    for (const asset of Array.isArray(json.assets) ? json.assets : [])
      if (typeof asset?.name === "string") assets[asset.name] = String(asset.browser_download_url ?? "");
    if (!assets[BUNDLE] || !assets[CHECKSUM]) return null;
    return { version, tag: String(json.tag_name), url: String(json.html_url ?? ""), assets, source };
  }

  async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = host.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await host.fetch(url, { ...options, signal: controller.signal });
    } finally {
      host.clearTimeout(timer);
    }
  }

  // The latest release, or null when there is none we can see. Throws when GitHub can't be reached.
  async function latestRelease() {
    const api = `https://api.github.com/repos/${config.repository}/releases/latest`;
    const response = await fetchWithTimeout(api, {
      headers: { accept: "application/vnd.github+json", "user-agent": "t3code-extras" },
    });
    if (response.ok) return parseRelease(await response.json(), "public");
    // 404: the repository is private (or has no release yet); 401/403: signed-out limits. The
    // GitHub CLI may still see it.
    if (![401, 403, 404].includes(response.status)) throw new Error(`GitHub answered ${response.status}`);
    const gh = findGh();
    if (!gh) return null;
    try {
      return parseRelease(JSON.parse(await run(gh, ["api", `repos/${config.repository}/releases/latest`])), "gh");
    } catch {
      return null; // not signed in, or no access
    }
  }

  // ---- the check, cached in memory and on disk (shared by every window, survives restarts)
  let cache = null; // { checkedAt, release, failed }
  let checking = null;

  function loadCache() {
    if (cache) return cache;
    try {
      const saved = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
      if (saved && typeof saved.checkedAt === "number" && saved.repository === config.repository) cache = saved;
    } catch {
      // no cache yet
    }
    return cache;
  }

  function saveCache(next) {
    cache = next;
    try {
      fs.mkdirSync(home(), { recursive: true });
      const tmp = `${cacheFile()}.${host.process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...next, repository: config.repository }));
      fs.renameSync(tmp, cacheFile());
    } catch {
      // the in-memory cache still spares GitHub until the app restarts
    }
  }

  function check() {
    const saved = loadCache();
    const age = saved ? Date.now() - saved.checkedAt : Infinity;
    if (age < (saved?.failed ? RETRY_AFTER_MS : CHECK_EVERY_MS)) return Promise.resolve(saved);
    checking ??= latestRelease()
      .then((release) => saveCache({ checkedAt: Date.now(), release, failed: false }))
      .catch(() => saveCache({ checkedAt: Date.now(), release: saved?.release ?? null, failed: true }))
      .then(() => cache)
      .finally(() => (checking = null));
    return checking;
  }

  // A release bundle names its version near the top, after the "#!" line:
  // "// T3 Code Extras 1.2.3 (hash). ...".
  const bundleVersion = (head) => head.match(/^\/\/ T3 Code Extras (\d+\.\d+\.\d+) /m)?.[1] ?? null;

  // The version of the installed tool (the launch agent runs it). Newer than this app's patch after
  // an update, until T3 Code restarts.
  function installedVersion() {
    try {
      const fd = fs.openSync(path.join(home(), BUNDLE), "r");
      try {
        const head = Buffer.alloc(400);
        const length = fs.readSync(fd, head, 0, head.length, 0);
        return bundleVersion(head.toString("utf8", 0, length));
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  }

  // ---- installing
  let install = { state: "idle", error: null }; // state: idle | installing | failed
  let installing = null;

  async function download(release, dir) {
    if (release.source === "public") {
      try {
        for (const name of [BUNDLE, CHECKSUM]) {
          const response = await fetchWithTimeout(release.assets[name]);
          if (!response.ok) throw new Error(`${name}: GitHub answered ${response.status}`);
          fs.writeFileSync(path.join(dir, name), Buffer.from(await response.arrayBuffer()));
        }
        return;
      } catch (error) {
        if (!findGh()) throw error;
      }
    }
    const gh = findGh();
    if (!gh) throw new Error("the GitHub CLI (gh) is needed to download from a private repository");
    await run(
      gh,
      ["release", "download", release.tag, "--repo", config.repository].concat([
        "--pattern",
        BUNDLE,
        "--pattern",
        CHECKSUM,
        "--dir",
        dir,
        "--clobber",
      ]),
      { timeout: INSTALL_TIMEOUT_MS },
    );
  }

  // The bundle must match the checksum published with it, and be the release's version.
  function verify(release, dir) {
    const [expected, name] = fs.readFileSync(path.join(dir, CHECKSUM), "utf8").trim().split(/\s+/);
    if (!/^[0-9a-f]{64}$/.test(expected ?? "") || name?.replace(/^\*/, "") !== BUNDLE)
      throw new Error("the release's checksum file is not valid");
    const bundle = fs.readFileSync(path.join(dir, BUNDLE));
    if (crypto.createHash("sha256").update(bundle).digest("hex") !== expected)
      throw new Error("the download is damaged (checksum mismatch); nothing was changed");
    if (bundleVersion(bundle.toString("utf8", 0, 400)) !== release.version)
      throw new Error(`the download is not version ${release.version}; nothing was changed`);
  }

  // What went wrong, from a failed `install`: its last line of output.
  const lastLine = (error) =>
    String(error.stderr || error.stdout || "")
      .trim()
      .split("\n")
      .at(-1)
      ?.replace(/^(Error|t3code-extras):\s*/, "")
      .slice(0, 300) || error.message;

  async function installLatest() {
    const release = (await check())?.release;
    if (!release || !isNewer(release.version, config.version)) throw new Error("there is no newer release");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-update-"));
    try {
      await download(release, dir);
      verify(release, dir);
      // The same as install.sh: T3 Code's own runtime runs `install`, which copies the tool to
      // ~/.t3code-extras, re-applies it to the app and reloads the launch agent.
      try {
        await run(host.process.execPath, [path.join(dir, BUNDLE), "install"], {
          env: { ...host.process.env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: INSTALL_TIMEOUT_MS,
        });
      } catch (error) {
        throw new Error(lastLine(error));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  function startInstall() {
    installing ??= installLatest()
      .then(() => (install = { state: "idle", error: null }))
      .catch((error) => (install = { state: "failed", error: String(error?.message ?? error) }))
      .finally(() => (installing = null));
    install = { state: "installing", error: null };
    return installing;
  }

  // ---- what the indicator shows
  // status: none | available | installing | failed | restart (installed, T3 Code not restarted yet)
  function snapshot() {
    const release = cache?.release ?? null;
    const latest = release && isNewer(release.version, config.version) ? release.version : null;
    const installed = installedVersion();
    const restart = installed && isNewer(installed, config.version) && (!latest || !isNewer(latest, installed));
    const status =
      install.state === "installing"
        ? "installing"
        : restart
          ? "restart"
          : !latest
            ? "none"
            : install.state === "failed"
              ? "failed"
              : "available";
    return {
      t3codeExtrasUpdate: 1,
      status,
      current: config.version,
      latest: restart ? installed : latest,
      url: release?.url || null,
      machine: os.hostname().replace(/\.local$/, ""),
      error: status === "failed" ? install.error : null,
    };
  }

  const json = (body, status = 200) =>
    new host.Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });

  // Only the app's own pages may ask: the custom header can't be sent cross-origin without a CORS
  // preflight, which this handler never grants, and a request from another origin is refused.
  // (URL.origin is "null" for a custom scheme like t3code://, so the origin is put together here.)
  function allowed(request, url) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    return (
      request.headers.get("x-t3code-extras") === "1" &&
      (!origin || origin === `${url.protocol}//${url.host}`) &&
      (!site || site === "same-origin")
    );
  }

  // A Response promise for our requests, or null for anything else.
  function handle(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return null;
    }
    if (!url.pathname.startsWith(config.route)) return null;
    const action = url.pathname.slice(config.route.length);
    if (!allowed(request, url)) return Promise.resolve(json({ error: "forbidden" }, 403));
    if (action === "status" && request.method === "GET") return check().then(snapshot, snapshot).then(json);
    if (action === "install" && request.method === "POST") return startInstall().then(snapshot).then(json);
    return Promise.resolve(json({ error: "not found" }, 404));
  }

  return {
    // Wraps T3 Code's handler of its app protocol. Anything going wrong here falls through to it.
    protocolHandler(original) {
      return function (request, ...rest) {
        let response = null;
        try {
          response = handle(request);
        } catch {
          response = null;
        }
        return response ?? original.call(this, request, ...rest);
      };
    },
    handle,
    internals: { isNewer, parseRelease, check, snapshot, startInstall, installedVersion },
  };
}
