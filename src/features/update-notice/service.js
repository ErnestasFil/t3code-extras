// The main-process half of the update notice: checks for a newer t3code-extras release, installs
// it when the user asks (or by itself, see "installing by itself"), and restarts T3 Code to load it when they ask again. The sidebar indicator
// (client.js) reaches it through T3 Code's own app protocol: requests to
// <app origin>/__t3code-extras/update/... are answered here, all others go to T3 Code's handler
// unchanged. So no network request is made from the page, and the GitHub CLI can
// be used, which only the main process can run.
//
// Where the release comes from: GitHub's public API first (no sign-in needed). One request asks for
// the most recent releases: the newest one is the update, and the notes of every release newer than
// this build are shown in the dialog (a user who skipped versions sees all of them). When it doesn't
// answer with a list (rate limited, or a repository it can't see), the GitHub CLI (`gh`) is asked if
// it is installed and signed in. Otherwise nothing is shown.
//
// This function runs inside T3 Code's main process (its source is injected with
// Function.prototype.toString), so it must be self-contained: everything comes in through
// `require` (Node's), `config` ({ repository, version, route, t3Check: { name, commit } }), `host` (globalThis: fetch,
// process, timers) and `createToolConfig` (src/tool-config.js, the tool's own settings file).
//
// It also serves those settings to the Labs page (src/features/settings): the launch agent, which
// runs outside T3 Code, reads them from that file.
export function createUpdateService(require, config, host, createToolConfig) {
  const childProcess = require("node:child_process");
  const crypto = require("node:crypto");
  const fs = require("node:fs");
  // Electron's `fs` treats app.asar as a folder (its stat is not the archive's), so the archive
  // itself is looked at with `original-fs`, Electron's plain version (src/fs.mjs does the same).
  const plainFs = (() => {
    try {
      return require("original-fs");
    } catch {
      return fs; // plain Node: node:fs already is the plain version
    }
  })();
  const os = require("node:os");
  const path = require("node:path");

  // The least time between two checks, not a schedule: a check only runs when the sidebar asks
  // (every five minutes). Six an hour per T3 Code; GitHub's limit of 60 unauthenticated requests an
  // hour is shared by everything on the same address (an office network, a VPN).
  const CHECK_EVERY_MS = 10 * 60 * 1000;
  // After a failed check (offline, rate limited): longer, so a rate limit has time to reset.
  const RETRY_AFTER_MS = 30 * 60 * 1000;
  // GitHub reports when its rate limit resets; the public API is left alone until then, within these bounds.
  const RATE_LIMIT_WAIT = { min: 60 * 1000, max: 60 * 60 * 1000 };
  // After gh said it can't see the repository (not signed in, no access): don't run it again for a while.
  const GH_BLIND_MS = 6 * 60 * 60 * 1000;
  // "Check now" (Settings → T3 Code Extras → Updates) skips the 10 minutes, but not more often than
  // this, in all windows and apps together: a click held down or a window per project must not use
  // up the shared limit. A rate limit GitHub reported (publicUntil) is still respected.
  const CHECK_NOW_EVERY_MS = 30 * 1000;
  // How many releases one check asks for: their notes are what a user that far behind sees.
  const RELEASES_PER_CHECK = 20;
  // A release's notes as kept: anything longer is cut (the dialog links the full notes).
  const MAX_NOTES_CHARS = 6000;
  const REQUEST_TIMEOUT_MS = 15_000;
  const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
  const BUNDLE = "t3code-extras.mjs";
  const CHECKSUM = `${BUNDLE}.sha256`;
  const VERSION = /^\d+\.\d+\.\d+$/;
  const TAG = /^v?\d+\.\d+\.\d+$/;
  // The bundle is about 1 MB; anything far bigger is not what we expect.
  const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
  const RELEASES = `https://github.com/${config.repository}/releases/`;
  // A GUI app gets a minimal PATH; Homebrew and the official installer put gh in these folders.
  const GH_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

  const home = () => host.process.env.T3CODE_EXTRAS_HOME || path.join(os.homedir(), ".t3code-extras");
  const cacheFile = () => path.join(home(), "update-check.json");
  const toolConfig = () => createToolConfig(fs, path.join(home(), "config.json"));
  // The launch agent does the automatic restart; without it the setting does nothing.
  // (Tests point T3CODE_EXTRAS_LAUNCH_AGENTS_DIR at a temp folder, as for src/launch-agent.mjs.)
  const launchAgentFile = () =>
    path.join(
      host.process.env.T3CODE_EXTRAS_LAUNCH_AGENTS_DIR || path.join(os.homedir(), "Library/LaunchAgents"),
      "dev.t3code-extras.apply.plist",
    );
  const settings = (values) => ({
    t3codeExtrasSettings: 1,
    ...values,
    launchAgent: fs.existsSync(launchAgentFile()),
    restartState: restartState(),
    autoInstallState: autoState(),
  });

  // Where the launch agent keeps this app's state: ~/.t3code-extras/apps/<id>/state.json, the id
  // made as in src/state.mjs (appId) from the app bundle this main process runs from.
  function appStateFile() {
    const exe = String(host.process.execPath || "");
    const at = exe.indexOf(".app/");
    if (at < 0) return null;
    const appPath = path.resolve(exe.slice(0, at + 4));
    const slug = path
      .basename(appPath, ".app")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase();
    const hash = crypto.createHash("sha256").update(appPath).digest("hex").slice(0, 8);
    return path.join(home(), "apps", `${slug}-${hash}`, "state.json");
  }

  // What the extras settings page shows about a restart: { needed, pendingSince, waiting, gaveUp, askAgainAt }.
  // needed: this T3 Code started before its app.asar last changed (it runs the old code). The rest
  // comes from the launch agent (src/restart.mjs); anything unreadable is left out.
  function restartState() {
    const out = { needed: false, pendingSince: null, waiting: null, gaveUp: false, askAgainAt: null };
    try {
      const changedAt = plainFs.statSync(path.join(host.process.resourcesPath, "app.asar")).mtimeMs;
      const startedAt = Date.now() - host.process.uptime() * 1000;
      out.needed = startedAt + 1000 <= changedAt;
      const file = appStateFile();
      const state = file ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      const time = (value) => (Number.isFinite(value) ? value : null);
      if (out.needed) {
        out.pendingSince = time(state.restartPendingSince);
        out.waiting = typeof state.restartWaiting === "string" ? state.restartWaiting.slice(0, 200) : null;
        out.gaveUp = state.restartGaveUpFor === changedAt;
        out.askAgainAt = time(state.restartAskAgainAt);
      }
    } catch {
      // not packaged (no app.asar), or no state yet
    }
    return out;
  }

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
    // Relative PATH entries would resolve against the app's working folder: never used.
    // (Tests replace the usual folders with T3CODE_EXTRAS_GH_FOLDERS, so a real gh is never found. It
    // only replaces the fallback folders; PATH, searched first, can already point anywhere, so it
    // adds no new ability in T3's main process.)
    const usual = host.process.env.T3CODE_EXTRAS_GH_FOLDERS?.split(":") ?? GH_FOLDERS;
    const folders = [...String(host.process.env.PATH || "").split(":"), ...usual].filter((folder) =>
      path.isAbsolute(folder),
    );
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

  // Only pages of this repository's releases are linked from the dialog.
  const releasePage = (url) => (typeof url === "string" && url.startsWith(RELEASES) ? url : "");
  // Download addresses are built here, never taken from GitHub's answer.
  const downloadUrl = (release, name) => `${RELEASES}download/${release.tag}/${name}`;

  // A release as kept in memory and in the cache: { version, tag, url, source }.
  const isRelease = (release) =>
    Boolean(release) &&
    typeof release.version === "string" &&
    VERSION.test(release.version) &&
    typeof release.tag === "string" &&
    TAG.test(release.tag) &&
    release.tag.replace(/^v/, "") === release.version &&
    (release.source === "public" || release.source === "gh") &&
    releasePage(release.url) === release.url;

  // GitHub's release JSON -> a release, or null when it is not a usable t3code-extras release.
  function parseRelease(json, source) {
    const tag = String(json?.tag_name ?? "");
    if (!TAG.test(tag) || json.draft || json.prerelease) return null;
    const names = new Set((Array.isArray(json.assets) ? json.assets : []).map((asset) => asset?.name));
    if (!names.has(BUNDLE) || !names.has(CHECKSUM)) return null;
    return { version: tag.replace(/^v/, ""), tag, url: releasePage(json.html_url), source };
  }

  // A release's notes as kept in memory and in the cache: { version, url, publishedAt, body }. The
  // body is GitHub's Markdown as written, only cut to length: the dialog draws a small part of
  // Markdown itself and never renders it as HTML.
  const ISO_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
  const isNote = (note) =>
    Boolean(note) &&
    typeof note.version === "string" &&
    VERSION.test(note.version) &&
    releasePage(note.url) === note.url &&
    (note.publishedAt === null || (typeof note.publishedAt === "string" && ISO_TIME.test(note.publishedAt))) &&
    typeof note.body === "string" &&
    note.body.length <= MAX_NOTES_CHARS;
  function parseNote(json) {
    const tag = String(json?.tag_name ?? "");
    if (!TAG.test(tag) || json.draft || json.prerelease) return null;
    const publishedAt =
      typeof json.published_at === "string" && ISO_TIME.test(json.published_at) ? json.published_at : null;
    const body =
      typeof json.body === "string" ? json.body.replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTES_CHARS) : "";
    return { version: tag.replace(/^v/, ""), url: releasePage(json.html_url), publishedAt, body };
  }

  // GitHub's list of releases -> { release, notes }: the newest usable release (null when there is
  // none), and the notes of every published release, newest first.
  function parseReleases(list, source) {
    if (!Array.isArray(list)) throw new Error("GitHub's answer is not a list of releases");
    let release = null;
    const notes = [];
    for (const json of list.slice(0, RELEASES_PER_CHECK)) {
      const found = parseRelease(json, source);
      if (found && (!release || isNewer(found.version, release.version))) release = found;
      const note = parseNote(json);
      if (note && !notes.some((n) => n.version === note.version)) notes.push(note);
    }
    notes.sort((a, b) => (isNewer(a.version, b.version) ? -1 : isNewer(b.version, a.version) ? 1 : 0));
    return { release, notes };
  }

  // `read`: what is read of the body within that time too.
  async function fetchWithTimeout(url, options = {}, read = (response) => response) {
    const controller = new AbortController();
    const timer = host.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await read(await host.fetch(url, { ...options, signal: controller.signal }));
    } finally {
      host.clearTimeout(timer);
    }
  }

  // gh's answer when it can't see the repository at all (not signed in, no access, no release),
  // as opposed to a passing failure (network, rate limit).
  const ghCannotSee = (error) =>
    /not logged in|gh auth login|HTTP 40[14]|Not Found|authentication/i.test(`${error?.stderr ?? ""}${error?.message}`);

  // How long GitHub asks to wait after a rate-limited answer (retry-after, or the limit's reset time).
  function rateLimitWait(response, now) {
    const retryAfter = Number(response.headers.get("retry-after"));
    const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
    const wait = retryAfter > 0 ? retryAfter * 1000 : reset > now ? reset - now : RETRY_AFTER_MS;
    return Math.min(RATE_LIMIT_WAIT.max, Math.max(RATE_LIMIT_WAIT.min, wait));
  }

  // { release, notes }: the latest release (null when there is none we can see: no release yet, or a
  // repository it can't see) and the notes of the recent releases. Throws on anything passing
  // (offline, rate limited, GitHub failing): the check then counts as failed, keeps what it knew and
  // is tried again after RETRY_AFTER_MS.
  // `pauses` ({ publicUntil, ghUntil }) is updated in place and kept with the cache:
  //  - publicUntil: GitHub said its unauthenticated limit is used up. Asking again before it resets
  //    would only keep the shared limit at zero for everyone on the same address.
  //  - ghUntil: gh said it can't see the repository (or that it has no release yet); spawning it
  //    every check would gain nothing, and the public API is still asked meanwhile.
  async function latestReleases(pauses) {
    const now = Date.now();
    let unseen = false;
    if (!(pauses.publicUntil > now)) {
      const api = `https://api.github.com/repos/${config.repository}/releases?per_page=${RELEASES_PER_CHECK}`;
      const response = await fetchWithTimeout(api, {
        headers: { accept: "application/vnd.github+json", "user-agent": "t3code-extras" },
      });
      if (response.ok) return parseReleases(await response.json(), "public");
      // 404 (no release yet, or a repository it can't see) and 401 are answers; 403/429 are rate
      // limited, or refused. The GitHub CLI may still see it.
      unseen = response.status === 404 || response.status === 401;
      const limited = response.status === 403 || response.status === 429;
      if (!unseen && !limited) throw new Error(`GitHub answered ${response.status}`);
      if (limited) pauses.publicUntil = now + rateLimitWait(response, now);
    }
    const gh = pauses.ghUntil > now ? null : findGh();
    if (!gh) {
      if (unseen) return { release: null, notes: [] };
      throw new Error("GitHub's public API is rate limited");
    }
    try {
      const answer = await run(gh, ["api", `repos/${config.repository}/releases?per_page=${RELEASES_PER_CHECK}`]);
      return parseReleases(JSON.parse(answer), "gh");
    } catch (error) {
      if (ghCannotSee(error)) {
        pauses.ghUntil = now + GH_BLIND_MS;
        if (unseen) return { release: null, notes: [] };
      }
      throw error;
    }
  }

  // ---- the check, cached in memory and on disk (shared by every window, survives restarts)
  let cache = null; // { checkedAt, release, notes, failed, publicUntil?, ghUntil?, checkedNowAt? }
  let checking = null;

  // A saved pause is kept only within its longest allowed length: a tampered file or a clock set back
  // must not silence the check for longer than GitHub or gh asked.
  const pauseUntil = (value, max) => (Number.isFinite(value) && value <= Date.now() + max ? value : undefined);

  // `fresh` re-reads the file: another T3 Code app (each has its own main process) may have checked.
  function loadCache({ fresh = false } = {}) {
    if (cache && !fresh) return cache;
    try {
      const saved = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
      // A file from an older version, edited or damaged, is ignored: the next check rewrites it.
      if (
        saved &&
        Number.isFinite(saved.checkedAt) &&
        saved.repository === config.repository &&
        (saved.release === null || isRelease(saved.release)) &&
        // Never trade newer knowledge for an older file (an unwritable disk, another app's older check).
        (!cache || saved.checkedAt >= cache.checkedAt)
      )
        cache = {
          // A file from before the release notes (or with damaged ones) is checked again soon, but
          // keeps its pauses: GitHub's rate limit still applies.
          checkedAt: Array.isArray(saved.notes) && saved.notes.every(isNote) ? saved.checkedAt : 0,
          release: saved.release,
          notes: Array.isArray(saved.notes) ? saved.notes.filter(isNote) : [],
          failed: saved.failed === true,
          publicUntil: pauseUntil(saved.publicUntil, RATE_LIMIT_WAIT.max),
          ghUntil: pauseUntil(saved.ghUntil, GH_BLIND_MS),
          checkedNowAt: pauseUntil(saved.checkedNowAt, 0),
        };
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

  // Asks GitHub (once, however many requests wait for it) and saves the answer. `extra` is saved with it.
  function runCheck(saved, extra = {}) {
    // Expired pauses are dropped, so they don't linger in the file.
    const pauses = {};
    const publicUntil = Math.max(saved?.publicUntil || 0, record?.publicUntil || 0);
    if (publicUntil > Date.now()) pauses.publicUntil = publicUntil;
    if (saved?.ghUntil > Date.now()) pauses.ghUntil = saved.ghUntil;
    if (Date.now() - saved?.checkedNowAt < CHECK_NOW_EVERY_MS) pauses.checkedNowAt = saved.checkedNowAt;
    Object.assign(pauses, extra);
    checking ??= latestReleases(pauses)
      .then(({ release, notes }) => saveCache({ checkedAt: Date.now(), release, notes, failed: false, ...pauses }))
      .catch(() =>
        saveCache({
          checkedAt: Date.now(),
          release: saved?.release ?? null,
          notes: saved?.notes ?? [],
          failed: true,
          ...pauses,
        }),
      )
      .then(() => cache)
      .finally(() => (checking = null));
    return checking;
  }

  function check() {
    // A time in the future (the clock was changed) counts as stale, or checks would stop.
    const due = (entry) => {
      if (!entry || entry.checkedAt > Date.now()) return true;
      return Date.now() - entry.checkedAt >= (entry.failed ? RETRY_AFTER_MS : CHECK_EVERY_MS);
    };
    let saved = loadCache();
    if (due(saved)) saved = loadCache({ fresh: true });
    if (!due(saved)) return Promise.resolve(saved);
    return runCheck(saved);
  }

  // "Check now": a check right away, whatever the memory and the file say, unless one was asked for
  // less than CHECK_NOW_EVERY_MS ago (in any window or app: the time is kept in the file). Answers
  // { checkNow: "checked" | "too-soon", retryAt? }, with the snapshot.
  async function checkNow() {
    if (checking) {
      await checking;
      return { checkNow: "checked" };
    }
    const saved = loadCache({ fresh: true });
    const now = Date.now();
    const last = saved?.checkedNowAt;
    if (Number.isFinite(last) && last <= now && now - last < CHECK_NOW_EVERY_MS)
      return { checkNow: "too-soon", retryAt: last + CHECK_NOW_EVERY_MS };
    await runCheck(saved, { checkedNowAt: now });
    await checkRecord({ now: true });
    return { checkNow: "checked" };
  }

  // ---- does the installed release work with the T3 Code build T3's updater offers?
  // The T3 nightly check (docs/t3-nightly-check.md) tests every new T3 build with the latest release and
  // keeps the results as JSON in a public check run. It is read here with one anonymous request, only while
  // the page says T3's updater offers a build, and no longer once that build's result can't change for this
  // user. It follows the update check's rhythm and pauses. (GitHub may answer from a cache of about a
  // minute; the next look gets the rest.) How a result is matched and worded: t3-fit.js.
  //
  // The record is outside data: only results of exactly this shape are kept, and of those only versions,
  // yes or no and feature ids, never a text. Anything else counts as "nothing known", which shows nothing.
  // Kept in t3-check.json next to the update check, for every window and app:
  //   { repository, checkedAt, readAt, failed, results, more, publicUntil? }
  //   readAt: when the record was last read; more: the check goes on (no trouble of its own)
  const T3_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}-nightly\.(\d{8})\.(\d{1,8})$/;
  const FEATURE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const MAX_RECORD_BYTES = 1024 * 1024;
  const MAX_RESULTS = 50;
  const MAX_BROKEN = 30;
  // Problems read longer ago than this, with GitHub out of reach since, are no longer held against a build.
  const RECORD_TRUSTED_MS = 24 * 60 * 60 * 1000;
  // The page repeats its offer every five minutes; one that stopped is forgotten.
  const NOTE_VALID_MS = 15 * 60 * 1000;
  const recordFile = () => path.join(home(), "t3-check.json");
  let record = null;
  let reading = null;
  let offered = null; // the T3 build T3's updater offers, as the page said last
  let note = null; // { version, text, at }: the page's words for T3's own "Restart to update?" (installDetail)

  const newerT3 = (a, b) => {
    const [x, y] = [T3_VERSION.exec(a), T3_VERSION.exec(b)];
    return x[1] !== y[1] ? Number(x[1]) > Number(y[1]) : Number(x[2]) > Number(y[2]);
  };

  // One result of the record -> { t3, extras, ok, broken: [feature id] }, or null when it isn't one.
  // `broken` holds ids in our own file, objects with a `feature` in GitHub's answer.
  function parseResult(json) {
    const t3 = json?.t3;
    const extras = json?.extras;
    if (typeof t3 !== "string" || !T3_VERSION.test(t3)) return null;
    if (typeof extras !== "string" || extras.length > 20 || !VERSION.test(extras)) return null;
    if (typeof json.ok !== "boolean" || !Array.isArray(json.broken) || json.broken.length > MAX_BROKEN) return null;
    const ids = json.broken.map((entry) => (typeof entry === "string" ? entry : entry?.feature));
    // "Works" with problems, or problems without one, contradicts itself.
    if (json.ok !== (ids.length === 0) || !ids.every((id) => typeof id === "string" && FEATURE_ID.test(id)))
      return null;
    return { t3, extras, ok: json.ok, broken: [...new Set(ids)] };
  }
  const parseResults = (list) => {
    if (!Array.isArray(list)) throw new Error("the record has no results");
    return list.slice(0, MAX_RESULTS).map(parseResult).filter(Boolean);
  };

  // GitHub's answer -> { results, more }. Throws when there is no readable record in it.
  function parseRecord(answer) {
    const runs = (Array.isArray(answer?.check_runs) ? answer.check_runs : []).filter(
      (run) => run?.name === config.t3Check.name && run.app?.slug === "github-actions" && Number.isSafeInteger(run.id),
    );
    if (!runs.length) throw new Error("there is no record");
    const newest = runs.reduce((a, b) => (b.id > a.id ? b : a));
    const doc = JSON.parse(newest.output?.text);
    if (doc?.schema !== 1) throw new Error("the record has another format");
    return { results: parseResults(doc.results), more: !doc.trouble };
  }

  function loadRecord({ fresh = false } = {}) {
    if (record && !fresh) return record;
    try {
      const saved = JSON.parse(fs.readFileSync(recordFile(), "utf8"));
      if (
        saved?.repository === config.repository &&
        Number.isFinite(saved.checkedAt) &&
        Number.isFinite(saved.readAt) &&
        (!record || saved.checkedAt >= record.checkedAt)
      )
        record = {
          checkedAt: saved.checkedAt,
          readAt: Math.min(saved.readAt, Date.now()),
          failed: saved.failed === true,
          results: parseResults(saved.results),
          more: saved.more === true,
          publicUntil: pauseUntil(saved.publicUntil, RATE_LIMIT_WAIT.max),
        };
    } catch {
      // none yet, or damaged: read again
    }
    return record;
  }

  function saveRecord(next) {
    record = next;
    try {
      fs.mkdirSync(home(), { recursive: true });
      const tmp = `${recordFile()}.${host.process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...next, repository: config.repository }));
      fs.renameSync(tmp, recordFile());
    } catch {
      // kept in memory
    }
  }

  // The release that will run after T3's update: the installed tool's (a click on Update may have replaced
  // it since T3 Code started), else the one this T3 Code was patched with.
  const extrasVersion = () => installedVersion() ?? config.version;
  const resultFor = (extras) => record?.results.find((r) => r.t3 === offered && r.extras === extras) ?? null;

  // Nothing more to learn: the installed release works with the offered build. (While it doesn't, a newer
  // release may; while it isn't tested, it may be soon.)
  const isFinal = () => resultFor(extrasVersion())?.ok === true;

  function readRecord(saved) {
    const before = saved ?? { readAt: 0, results: [], more: false };
    const failed = (changes) => saveRecord({ ...before, checkedAt: Date.now(), failed: true, ...changes });
    reading ??= (async () => {
      let answer;
      let limitedUntil;
      try {
        const { name, commit } = config.t3Check;
        answer = await fetchWithTimeout(
          `https://api.github.com/repos/${config.repository}/commits/${commit}/check-runs?check_name=${encodeURIComponent(name)}`,
          { headers: { accept: "application/vnd.github+json", "user-agent": "t3code-extras" } },
          async (response) => {
            const now = Date.now();
            if (response.status === 403 || response.status === 429) limitedUntil = now + rateLimitWait(response, now);
            if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
            return (await readCapped(response, "the record", MAX_RECORD_BYTES)).toString("utf8");
          },
        );
      } catch {
        return failed({ publicUntil: limitedUntil }); // out of reach: what is known stays, for a while
      }
      try {
        const now = Date.now();
        saveRecord({ checkedAt: now, readAt: now, failed: false, ...parseRecord(JSON.parse(answer)) });
      } catch {
        failed({ readAt: 0, results: [], more: false, publicUntil: undefined }); // unreadable: nothing is known
      }
    })().finally(() => (reading = null));
    return reading;
  }

  // Reads the record when it is due; `now`: "Check now", which skips the ten minutes. Never throws.
  async function checkRecord({ now = false } = {}) {
    try {
      if (!offered || !config.t3Check) return;
      const due = (entry) => {
        if (!entry || entry.checkedAt > Date.now()) return true;
        return now || Date.now() - entry.checkedAt >= (entry.failed ? RETRY_AFTER_MS : CHECK_EVERY_MS);
      };
      if (due(loadRecord())) loadRecord({ fresh: true });
      const limited = Math.max(record?.publicUntil || 0, cache?.publicUntil || 0) > Date.now();
      if (isFinal() || limited || !due(record)) return;
      await readRecord(record);
    } catch {
      // nothing known: T3 Code's update works as without us
    }
  }

  // What the page needs for its verdict (t3-fit.js), or null when nothing is offered or known:
  //   offered, installed   the pair
  //   current              its result { ok, broken }, or null: not tested
  //   newer                newer releases tested with that build, newest first, that can be installed here
  //   soon                 it is likely tested soon: the check runs, takes the newest T3 build and the latest release
  function t3Check() {
    if (!offered || !record?.readAt) return null;
    const installed = extrasVersion();
    const current = resultFor(installed);
    if (!current?.ok && Date.now() - record.readAt > RECORD_TRUSTED_MS) return null;
    const latest = cache?.release?.version ?? null;
    const skipped = skippedFeatures();
    const facts = ({ extras, ok, broken }) => ({
      version: extras,
      ok: ok || broken.every((id) => skipped.has(id)),
      broken: broken.filter((id) => !skipped.has(id)),
    });
    return {
      offered,
      installed,
      current: current && facts(current),
      newer: record.results
        .filter((r) => r.t3 === offered && isNewer(r.extras, installed) && latest && !isNewer(r.extras, latest))
        .sort((a, b) => (isNewer(a.extras, b.extras) ? -1 : 1))
        .slice(0, 5)
        .map(facts),
      soon:
        record.more && (!latest || !isNewer(latest, installed)) && !record.results.some((r) => newerT3(r.t3, offered)),
    };
  }

  // Features this T3 Code doesn't have now: they can't get lost. (state.json: "id: why" for each.)
  function skippedFeatures() {
    try {
      const file = appStateFile();
      const { skipped } = file ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      return new Set((Array.isArray(skipped) ? skipped : []).map((line) => String(line).split(":")[0]));
    } catch {
      return new Set();
    }
  }

  // The page says with its question what T3's updater offers: "?offered=<version>", empty for nothing.
  // Without it (the settings page) the last word stays.
  function noteOffer(url) {
    const version = url.searchParams.get("offered");
    if (version !== null) offered = T3_VERSION.test(version) ? version : null;
  }

  function saveNote({ version, text } = {}) {
    note =
      typeof version === "string" && T3_VERSION.test(version) && typeof text === "string" && text
        ? { version, text: text.replace(/[\p{C}\p{Z}\s]+/gu, " ").slice(0, 300), at: Date.now() }
        : null;
  }

  // T3's menu (Check for Updates…) asks in a native dialog before it installs: our line joins its text.
  function installDetail(text, version) {
    try {
      const age = Date.now() - note?.at;
      return note && note.version === version && age >= 0 && age < NOTE_VALID_MS ? `${text}\n\n${note.text}` : text;
    } catch {
      return text;
    }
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

  // ---- installing by itself
  // With "Install updates automatically" on (config.json `autoInstall`, off by default), a newer
  // release is installed without a click. It starts only from the sidebar's or the settings page's
  // regular question ("status"), which nobody asks while Update notice is off, and only with what
  // the regular check found: no timer and no GitHub request of its own. From there it is the click's
  // install (startInstall), except that the tool is told nobody is waiting (`install --auto`,
  // src/cli.mjs), so it gives way instead of overriding a revert or losing a feature.
  //
  // What came of it is kept in auto-install.json, for every window and app and across restarts:
  //   attempt    { version, state: "failed" | "blocked", reason, attempts, retryAt, archive }: the last
  //              version that could not be installed. A failure is tried again at retryAt; a blocked one
  //              (it would lose a feature) once app.asar changed, or when the user clicks Update.
  //   installed  { version, at }: the last version installed this way, written by `install --auto`
  const AUTO_RETRY_MS = [60 * 60 * 1000, 6 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
  // How `install --auto` ends when it changed nothing on purpose (UNATTENDED_EXIT in src/cli.mjs).
  const EXIT = { blocked: 3, paused: 4, busy: 75 };
  const autoFile = () => path.join(home(), "auto-install.json");
  const autoOn = () => toolConfig().read().autoInstall === true;

  function readAuto() {
    try {
      const saved = JSON.parse(fs.readFileSync(autoFile(), "utf8"));
      const known = (entry) => (entry && VERSION.test(String(entry.version)) ? entry : null);
      const attempt = known(saved?.attempt);
      const installed = known(saved?.installed);
      return {
        attempt: attempt && typeof attempt.reason === "string" ? attempt : null,
        installed: installed && Number.isFinite(installed.at) ? installed : null,
      };
    } catch {
      return { attempt: null, installed: null };
    }
  }
  // Kept in memory too: on a disk that can't be written, a failure must not be tried again every few minutes.
  let autoMemory = null;
  const auto = () => autoMemory ?? readAuto();
  function saveAuto(changes) {
    const next = { ...auto(), ...changes };
    try {
      fs.mkdirSync(home(), { recursive: true });
      const tmp = `${autoFile()}.${host.process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next));
      fs.renameSync(tmp, autoFile());
      autoMemory = null;
    } catch {
      autoMemory = next;
    }
  }

  function archiveChangedAt() {
    try {
      return plainFs.statSync(path.join(host.process.resourcesPath, "app.asar")).mtimeMs;
    } catch {
      return null;
    }
  }

  // Why nothing may be installed behind the user's back, or null: the extras were reverted (which
  // pauses re-applying), or there is no background job to keep them applied.
  function autoPaused() {
    try {
      const file = appStateFile();
      if (file && JSON.parse(fs.readFileSync(file, "utf8")).disabled === true) return "reverted";
    } catch {
      // no state yet
    }
    return fs.existsSync(launchAgentFile()) ? null : "no-background-job";
  }

  // The attempt that holds back `version`, or null when it may be tried (again) now.
  function heldBack(version) {
    const { attempt } = auto();
    if (attempt?.version !== version) return null;
    if (attempt.state === "blocked") return attempt.archive === archiveChangedAt() ? attempt : null;
    // A time further away than the longest pause (the clock was changed) doesn't count.
    const wait = attempt.retryAt - Date.now();
    return wait > 0 && wait <= AUTO_RETRY_MS.at(-1) ? attempt : null;
  }

  function installByItself() {
    const release = cache?.release;
    if (!release || !isNewer(release.version, config.version) || installing || restarting) return;
    if (!autoOn() || autoPaused()) return;
    const installed = installedVersion();
    if (installed && !isNewer(release.version, installed)) return; // waits for a restart, or is newer
    if (!heldBack(release.version)) void startInstall({ asked: false });
  }

  function noteFailure(version, reason) {
    const before = auto().attempt;
    const attempts = before?.version === version && before.state === "failed" ? before.attempts + 1 || 1 : 1;
    const retryAt = Date.now() + AUTO_RETRY_MS[Math.min(attempts, AUTO_RETRY_MS.length) - 1];
    saveAuto({ attempt: { version, state: "failed", reason, attempts, retryAt } });
  }

  // For the notice and the settings page:
  //   on, paused ("reverted" | "no-background-job" | null), installing (a version or null)
  //   attempt    { version, state, reason, retryAt } of the newer release, or null
  //   installed  { version, at, loaded }: the last version installed this way, or null
  function autoState() {
    const on = autoOn();
    const { attempt, installed } = auto();
    const latest = cache?.release?.version;
    const held = on && attempt && attempt.version === latest && isNewer(latest, config.version) ? attempt : null;
    return {
      on,
      paused: on ? autoPaused() : null,
      installing: installing && !asked ? (latest ?? null) : null,
      attempt: held && {
        version: held.version,
        state: held.state,
        reason: held.reason,
        retryAt: Number.isFinite(held.retryAt) ? held.retryAt : null,
      },
      installed: installed && {
        version: installed.version,
        at: installed.at,
        loaded: !isNewer(installed.version, config.version),
      },
    };
  }

  // ---- installing
  let asked = false; // did the user ask for the install that is running?
  let install = { state: "idle", error: null }; // state: idle | installing | failed
  let installing = null;

  const tooBig = (name) =>
    Object.assign(new Error(`${name} is larger than expected; nothing was changed`), { final: true });

  // The body, read piece by piece and given up as soon as it passes the cap (a missing or wrong
  // content-length can't make it buffer more).
  async function readCapped(response, name, max = MAX_DOWNLOAD_BYTES) {
    const chunks = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > max) {
        reader.cancel().catch(() => {}); // not waited for: nothing more is needed of it
        throw tooBig(name);
      }
      chunks.push(Buffer.from(value));
    }
  }

  async function download(release, dir) {
    if (release.source === "public") {
      try {
        for (const name of [BUNDLE, CHECKSUM]) {
          const response = await fetchWithTimeout(downloadUrl(release, name));
          if (!response.ok) throw new Error(`${name}: GitHub answered ${response.status}`);
          if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) throw tooBig(name);
          fs.writeFileSync(path.join(dir, name), await readCapped(response, name));
        }
        return;
      } catch (error) {
        if (error.final || !findGh()) throw error;
      }
    }
    const gh = findGh();
    if (!gh) throw new Error("the GitHub CLI (gh) found this release but is no longer available to download it");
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
    for (const name of [BUNDLE, CHECKSUM])
      if (fs.statSync(path.join(dir, name)).size > MAX_DOWNLOAD_BYTES) throw tooBig(name);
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
    // By itself: only what the regular check just found.
    const release = (asked ? await check() : cache)?.release;
    if (!release || !isNewer(release.version, config.version)) throw new Error("there is no newer release");
    try {
      const done = await installRelease(release);
      if (done) saveAuto({ attempt: null });
    } catch (error) {
      if (autoOn()) noteFailure(release.version, String(error?.message ?? error));
      throw error;
    }
  }

  // Resolves to whether it was installed; false only when nobody asked and it gave way.
  async function installRelease(release) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-update-"));
    try {
      await download(release, dir);
      verify(release, dir);
      // Switched off, or reverted, while it was downloading: nothing is installed. From here on an
      // install runs to its end.
      const unattended = !asked;
      if (unattended && (!autoOn() || autoPaused())) return false;
      // The same as install.sh: T3 Code's own runtime runs `install`, which copies the tool to
      // ~/.t3code-extras, re-applies it to the app and reloads the launch agent.
      try {
        await run(host.process.execPath, [path.join(dir, BUNDLE), "install", ...(unattended ? ["--auto"] : [])], {
          env: { ...host.process.env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: INSTALL_TIMEOUT_MS,
        });
        return true;
      } catch (error) {
        const reason = lastLine(error);
        if (unattended && error.code === EXIT.blocked) {
          saveAuto({ attempt: { version: release.version, state: "blocked", reason, archive: archiveChangedAt() } });
          return false;
        }
        // Busy or paused: looked at again with the next question. A click meanwhile gets the reason.
        if (unattended && !asked && [EXIT.busy, EXIT.paused].includes(error.code)) return false;
        throw new Error(reason);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // One at a time: a click while it installs by itself joins that install.
  function startInstall({ asked: byUser = true } = {}) {
    asked = byUser || (Boolean(installing) && asked);
    installing ??= installLatest()
      .then(() => (install = { state: "idle", error: null }))
      .catch((error) => (install = { state: "failed", error: String(error?.message ?? error) }))
      .finally(() => (installing = null));
    install = { state: "installing", error: null };
    return installing;
  }

  // ---- restarting T3 Code to load an installed update
  // The same way T3 Code relaunches itself after some settings changes: Electron's app.relaunch()
  // marks the app to start again once it exits, and app.quit() goes through T3's normal quit (its
  // before-quit handler shuts its server, agents and terminals down itself). Nothing is killed.
  //
  // The answer goes back to the page first; the quit follows a moment later, so the dialog can show
  // that T3 Code is restarting. If T3 hasn't quit after RESTART_RETRY_MS (its quit was held up), the
  // button is offered again. relaunch() is called once only: each call would start one more instance.
  // Its mark can't be undone, so if the quit was held up, T3 Code also reopens after the next quit.
  const RESTART_DELAY_MS = 300;
  const RESTART_RETRY_MS = 60 * 1000;
  let restarting = false;
  let relaunched = false;

  function startRestart() {
    // Only when an installed update waits for it: this endpoint can't be used to quit T3 Code otherwise.
    // "restarting" is accepted too, so a second window's click (or a retried request) gets the same answer.
    if (!["restart", "restarting"].includes(snapshot().status))
      return json({ error: "there is no installed update waiting for a restart" }, 409);
    if (!restarting) {
      // main.cjs's own require: the electron module of the running app (a fake in the self-tests).
      const { app } = require("electron");
      if (typeof app?.relaunch !== "function" || typeof app?.quit !== "function")
        return json({ error: "T3 Code can't be restarted from here; quit and reopen it" }, 500);
      restarting = true;
      host.setTimeout(() => {
        if (!relaunched) app.relaunch();
        relaunched = true;
        app.quit();
      }, RESTART_DELAY_MS);
      // unref: this timer alone must not keep a process alive (the self-tests run in apply's).
      host.setTimeout(() => (restarting = false), RESTART_RETRY_MS).unref?.();
    }
    return json(snapshot());
  }

  // ---- what the indicator shows
  // The notes of the releases after this build, up to `upTo`, newest first.
  const notesAfter = (upTo) =>
    (cache?.notes ?? []).filter(
      (note) => upTo && isNewer(note.version, config.version) && !isNewer(note.version, upTo),
    );

  // status: none | available | installing | failed | restart (installed, T3 Code not restarted yet)
  //   | restarting (asked to restart, T3 Code is quitting)
  // notes: the release notes from this build up to the one offered (or installed), newest first.
  // check: when GitHub was last asked, whether that failed, and until when its rate limit holds.
  function snapshot() {
    const release = cache?.release ?? null;
    const latest = release && isNewer(release.version, config.version) ? release.version : null;
    const installed = installedVersion();
    const restart = installed && isNewer(installed, config.version) && (!latest || !isNewer(latest, installed));
    const byItself = autoState();
    const failed = install.state === "failed" || byItself.attempt?.state === "failed";
    const status =
      install.state === "installing"
        ? "installing"
        : restart
          ? restarting
            ? "restarting"
            : "restart"
          : !latest
            ? "none"
            : failed
              ? "failed"
              : "available";
    return {
      t3codeExtrasUpdate: 1,
      status,
      current: config.version,
      latest: restart ? installed : latest,
      url: release?.url || null,
      machine: os.hostname().replace(/\.local$/, ""),
      error: status === "failed" ? (install.error ?? byItself.attempt?.reason ?? null) : null,
      auto: byItself,
      notes: notesAfter(restart ? installed : latest),
      releases: RELEASES,
      t3Check: t3Check(),
      check: {
        checkedAt: cache?.checkedAt || null,
        failed: cache?.failed === true,
        limitedUntil: cache?.publicUntil > Date.now() ? cache.publicUntil : null,
      },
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
    if (action === "status" && request.method === "GET")
      return Promise.resolve(noteOffer(url))
        .then(check)
        .then(installByItself)
        .catch(() => {})
        .then(() => checkRecord())
        .then(snapshot)
        .then(json);
    if (action === "install" && request.method === "POST") return startInstall().then(snapshot).then(json);
    if (action === "check" && request.method === "POST")
      return checkNow()
        .then((result) => json({ ...snapshot(), ...result }))
        .catch(() => json({ ...snapshot(), checkNow: "checked" }));
    if (action === "restart" && request.method === "POST")
      return Promise.resolve()
        .then(startRestart)
        .catch((error) => json({ error: String(error?.message ?? error) }, 500));
    if (action === "t3-note" && request.method === "POST")
      return request
        .json()
        .then(saveNote)
        .then(() => json({ ok: true }))
        .catch(() => json({ error: "not a note" }, 400));
    if (action === "settings" && request.method === "GET") return Promise.resolve(json(settings(toolConfig().read())));
    if (action === "settings" && request.method === "POST")
      return request
        .json()
        .then((changes) => {
          const before = autoOn();
          const saved = toolConfig().write(changes);
          // Switched on: a release that could not be installed before is tried at once.
          if (!before && saved.autoInstall) saveAuto({ attempt: null });
          return json(settings(saved));
        })
        .catch((error) => json({ error: String(error?.message ?? error) }, 400));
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
    installDetail,
    internals: {
      isNewer,
      parseRelease,
      parseReleases,
      check,
      checkNow,
      snapshot,
      startInstall,
      installByItself,
      autoState,
      startRestart,
      installedVersion,
      toolConfig,
      restartState,
      appStateFile,
      parseRecord,
      t3Check,
    },
  };
}
