// Checks new T3 Code nightlies against T3 Code Extras: the latest release (what people have installed)
// and main. The "T3 watch" workflow runs `find` about every 30 minutes and starts the "T3 nightly" workflow
// for a new build (scripts/t3-watch.mjs). Each job runs one command, so that none has both a write token and
// foreign code:
//
//   find                      is there a T3 build + Extras release that wasn't checked yet?
//   download <version> <dir>  T3's Mac zip, checksums verified -> <dir>/app.asar
//   check <asar> <release checkout> <main checkout>   runs their app tests and builds every feature
//   report                    records the result, tells the maintainer with an issue, and decides whether
//                             the run fails
//
// `check` also works by hand, on a copy of an original app.asar.
//
// The results are kept as JSON in a check run named CHECK_NAME on RECORD_COMMIT: what was checked already,
// and what the app can read without a login (docs/t3-nightly-check.md).
//
// "Broken" is only what the check found. When the check itself can't finish (network, download), that is
// "trouble": a later run tries again, and only trouble that lasts fails a run.
//
// T3's version, release texts and code are foreign: versions must match T3_VERSION, texts are cleaned
// before they are shown, and nothing of it reaches a shell. No dependencies: runs without `npm ci`.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const T3_REPOSITORY = "pingdotgg/t3code";
export const CHECK_NAME = "T3 nightly check";
// This repository's first commit. Not a release's or main's newest: GitHub puts a check run in the suite of
// a workflow run on the same commit, where re-running that workflow hides it, and only looks at a commit's
// 1000 newest suites, which the scheduled runs on main's newest commit use up in a week. No workflow runs
// on this one.
export const RECORD_COMMIT = "b2200b8af58e671b1dc30a6c2d45e3cf8ad6394d";
// GitHub deletes checks after 400 days, so the record moves to a new check run well before that.
const RECORD_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const T3_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}-nightly\.(\d{8})\.(\d{1,8})$/;
const EXTRAS_TAG = /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/;

// Who the workflows' token acts as.
const BOT = "github-actions[bot]";

const MINUTE = 60 * 1000;
// A release without its Mac files after this long is trouble (T3 renamed them?), not "not ready yet".
export const NOT_READY_LIMIT_MS = 2 * 60 * MINUTE;
// Trouble fails a run once it lasted this many runs in a row (about an hour), then once a day.
export const TROUBLE_RUNS = 3;
export const TROUBLE_REPEAT_MS = 24 * 60 * MINUTE;
// Results kept; fewer when they are long. A check run holds 65535 characters.
export const MAX_RESULTS = 20;
export const MAX_RECORD_LENGTH = 60_000;
const MAX_BROKEN = 20;
const MAX_REASON = 200;

// Trouble that trying again won't cure fails the run right away.
export class PermanentError extends Error {}

// ---- versions and texts
export function parseT3Version(version) {
  const match = T3_VERSION.exec(version ?? "");
  return match ? { version, date: Number(match[1]), build: Number(match[2]) } : null;
}

const newestFirst = (a, b) => {
  const [x, y] = [parseT3Version(a), parseT3Version(b)];
  return y.date - x.date || y.build - x.build;
};

// "0.1.18-nightly.20261223.6656" -> "T3 Code 0.1.18 build 6656"
export const t3Name = (version) => `T3 Code ${version.split("-")[0]} build ${parseT3Version(version).build}`;
export const zipName = (version) => `T3-Code-${version}-arm64.zip`;

// One line of plain text of a bounded length.
export function clean(text, max = MAX_REASON) {
  const line = String(text ?? "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
// The same for Markdown: no markup, links, HTML or mentions.
const md = (text, max) => clean(text, max).replace(/[\\`*_[\]<>|#@&~!]/g, (c) => `&#${c.codePointAt(0)};`);

// ---- finding
export function newestNightly(releases) {
  return releases
    .filter((r) => !r.draft && r.prerelease && r.tag_name?.startsWith("v") && parseT3Version(r.tag_name.slice(1)))
    .sort((a, b) => newestFirst(a.tag_name.slice(1), b.tag_name.slice(1)))[0];
}

export function isReady(release, version) {
  const uploaded = (name) => release.assets?.some((a) => a.name === name && a.state === "uploaded");
  return Boolean(uploaded(zipName(version)) && uploaded("nightly-mac.yml"));
}

// What this run should do. `release` is T3's, `extras` the latest Extras version, `doc` the record (or null),
// `manual` a run started by hand: it checks again even when a result is recorded.
export function decide({ release, extras, doc, manual = false, now = Date.now() }) {
  if (!release) throw new Error("no T3 Code nightly found among T3's releases");
  const t3 = release.tag_name.slice(1);
  const known = doc?.results.some((r) => r.t3 === t3 && r.extras === extras);
  const nothing = (why) => ({ action: doc?.trouble ? "clear" : "none", t3, why });
  if (known && !manual) return nothing(`${t3Name(t3)} is already checked with Extras ${extras}`);
  if (!isReady(release, t3)) {
    const late = now - Date.parse(release.published_at) > NOT_READY_LIMIT_MS;
    if (late || manual) throw new Error(`${t3Name(t3)} has no ${zipName(t3)} or nightly-mac.yml`);
    return { action: "none", t3, why: `${t3Name(t3)} is not ready yet: its Mac files are still being uploaded` };
  }
  return { action: "check", t3, why: `${t3Name(t3)} is not checked yet` };
}

// ---- checksums
// The zip's SHA-512 (base64) and size in nightly-mac.yml, the file T3 Code's own updater trusts.
export function zipFacts(yml, name) {
  const entries = String(yml).split(/^\s*- url:\s*/m);
  const entry = entries.slice(1).find((e) => e.split(/\r?\n/)[0].trim() === name);
  const sha512 = /^\s*sha512:\s*([A-Za-z0-9+/]{86}==)\s*$/m.exec(entry ?? "")?.[1];
  const size = Number(/^\s*size:\s*(\d+)\s*$/m.exec(entry ?? "")?.[1]);
  if (!sha512 || !size) throw new Error(`nightly-mac.yml has no checksum for ${name}`);
  return { sha512, size };
}

// ---- the verdict on one Extras checkout
// `probe`: { features: [{ id, title }], skipped: [{ id, reason }], warnings: [{ id, text }] };
// `tests`: the reporter's lines. Works only when tests ran and passed and every feature was built.
export function evaluate({ probe, tests }) {
  const titles = new Map(probe.features.map((f) => [f.id, f.title]));
  if (titles.size === 0) throw new PermanentError("the build tried no features at all");
  const cases = tests.filter((t) => !t.suite);
  const passed = cases.filter((t) => t.ok && !t.skipped).length;
  const failed = cases.filter((t) => !t.ok);
  if (passed + failed.length === 0) throw new PermanentError("no app test ran (all skipped, or none found)");
  const broken = new Map();
  const add = (id, reason) => {
    if (!broken.has(id)) broken.set(id, { feature: id, title: clean(titles.get(id) ?? id, 80), reason: clean(reason) });
  };
  for (const s of probe.skipped) add(s.id, s.reason);
  for (const w of probe.warnings) add(w.id, `works only in part: ${w.text}`);
  // Failing tests are usually the same features again; on their own they are the finding.
  if (failed.length > 0 && broken.size === 0)
    add("app-tests", `${failed.length} app tests failed: ${failed.map((t) => `${t.name} (${t.message})`).join("; ")}`);
  return {
    ok: broken.size === 0,
    broken: [...broken.values()].slice(0, MAX_BROKEN),
    tests: { passed, failed: failed.length, skipped: cases.length - passed - failed.length },
  };
}

// ---- the record
const emptyDoc = () => ({ schema: 1, results: [], trouble: null });

export function readDoc(text) {
  if (!text) return null;
  const doc = JSON.parse(text);
  if (doc.schema !== 1 || !Array.isArray(doc.results)) throw new Error("the recorded results are unreadable");
  return { ...emptyDoc(), ...doc };
}

// One result per T3 build and Extras release, the newest T3 build first; of one build, the latest check.
export function recordResult(doc, { t3, extras, release, main, mainCommit, checkedAt, run }) {
  const result = {
    t3,
    extras,
    ok: release.ok,
    broken: release.broken,
    // null: nothing to fix.
    fixedOnMain: release.ok ? null : main.ok,
    checkedAt,
    main: { commit: mainCommit, ok: main.ok, broken: main.broken },
    run,
  };
  const others = (doc?.results ?? []).filter((r) => r.t3 !== t3 || r.extras !== extras);
  const results = [result, ...others].sort((a, b) => newestFirst(a.t3, b.t3)).slice(0, MAX_RESULTS);
  const next = { ...emptyDoc(), results };
  while (results.length > 1 && JSON.stringify(next).length > MAX_RECORD_LENGTH) results.pop();
  return { doc: next, result };
}

// Counts trouble; `fail` says whether this run should fail for it.
export function recordTrouble(doc, { message, permanent = false, now = Date.now() }) {
  const at = new Date(now).toISOString();
  const before = doc?.trouble;
  const runs = (before?.runs ?? 0) + 1;
  const reported = before?.reportedAt ?? null;
  const fail = reported ? now - Date.parse(reported) >= TROUBLE_REPEAT_MS : permanent || runs >= TROUBLE_RUNS;
  const trouble = { message: clean(message), runs, since: before?.since ?? at, reportedAt: fail ? at : reported };
  return { doc: { ...emptyDoc(), ...doc, trouble }, fail };
}

// ---- words
const names = (broken) => broken.map((b) => b.feature).join(", ");

export function titleFor({ t3, extras, ok, broken, fixedOnMain, main }) {
  if (ok && main.ok) return `${t3Name(t3)}: Extras ${extras} works`;
  if (ok) return `${t3Name(t3)}: Extras ${extras} works, but main is broken: ${names(main.broken)}`;
  const next = fixedOnMain ? "fixed on main, a new release is enough" : "not fixed on main, a fix is needed";
  return `${t3Name(t3)} breaks Extras ${extras}: ${names(broken)} (${next})`;
}

function nextStep(result) {
  if (!result.ok && result.fixedOnMain) return "**main already fixes it: a new release is enough.**";
  if (!result.ok) return "**main doesn't fix it: a fix is needed.**";
  if (!result.main.ok) return "**The release is fine. Fix main before the next release.**";
  return "Nothing to do.";
}

export function summaryFor(result) {
  const part = (heading, { ok, broken }) =>
    ok
      ? `### ${heading}: works\n\nEvery feature is applied and the app tests pass.\n`
      : `### ${heading}: broken\n\n| Feature | Why |\n| --- | --- |\n${broken
          .map((b) => `| ${md(b.title)} (${md(b.feature)}) | ${md(b.reason)} |`)
          .join("\n")}\n`;
  return [
    `## ${md(titleFor(result), 400)}`,
    nextStep(result),
    part(`Extras ${result.extras} (latest release)`, result),
    part(`main (${result.main.commit.slice(0, 7)})`, result.main),
    `T3 Code ${result.t3}, checked ${result.checkedAt}.`,
  ].join("\n\n");
}

// The JSON goes in the check run's `text`, on its own, so the app parses it as it is.
export function checkRunFor(doc) {
  const newest = doc.results[0];
  const title = newest ? titleFor(newest) : "No T3 nightly checked yet";
  return {
    name: CHECK_NAME,
    status: "completed",
    // Never "failure": the commit it is kept on isn't at fault.
    conclusion: newest?.ok ? "success" : "neutral",
    output: {
      title: clean(title, 250),
      summary: "Written by the T3 nightly workflow. The JSON below is read by T3 Code Extras.",
      text: JSON.stringify(doc),
    },
  };
}

// ---- issues
// GitHub notifies the one who started a run, and the watch's runs are started by github-actions[bot]. So the
// maintainer is told by an issue assigned to them. An issue is recognised by its author and first line:
//   <!-- t3-nightly: <T3 version> <Extras version> release|main -->   that release, or only main, is broken
//   <!-- t3-nightly: trouble -->   the check can't finish
//   <!-- t3-nightly: stopped -->   the watch stopped
const MARKER = /^<!-- t3-nightly: (?:(trouble|stopped)|(\S+) (\S+) (release|main)) -->/;
const marker = (text) => `<!-- t3-nightly: ${text} -->\n`;

export function readIssue({ number, state, body, user, pull_request: pull }) {
  const match = user?.login === BOT && !pull && MARKER.exec(body ?? "");
  if (!match) return null;
  const [, kind, t3, extras, what] = match;
  if (!kind && !(parseT3Version(t3) && EXTRAS_TAG.test(`v${extras}`))) return null;
  return { number, open: state === "open", kind: kind ?? "broken", t3, extras, what };
}

// Foreign text in an issue is a code span: GitHub shows it as it is, without mentions, links or markup.
// (Entities, as in the summary, aren't enough: "&#64;name" still mentions.)
const code = (text, max) => `\`${clean(text, max).replaceAll("`", "'") || "?"}\``;
// Issue titles show plain text, so only what could be read as markup or a mention goes.
const issueTitle = (text) => clean(text.replace(/[`@#<>[\]*~|\\&]/g, ""), 250);

export function brokenIssue(result) {
  const part = (heading, { ok, broken }) =>
    ok
      ? `### ${heading}: works`
      : `### ${heading}: broken\n\n${broken.map((b) => `- ${code(b.feature, 40)} (${code(b.title, 80)}): ${code(b.reason)}`).join("\n")}`;
  const { t3, extras, ok, main, run } = result;
  return {
    title: issueTitle(titleFor(result)),
    body: [
      marker(`${t3} ${extras} ${ok ? "main" : "release"}`) + nextStep(result),
      part(`Extras ${extras} (latest release)`, result),
      part(`main (${main.commit.slice(0, 7)})`, main),
      `T3 Code ${t3}, checked ${result.checkedAt}: [the run](${run}).`,
      ok
        ? "Closed automatically once main works on this T3 build or a newer one."
        : "Closed automatically once a later release works on this T3 build or a newer one.",
    ].join("\n\n"),
  };
}

const extrasOrder = (a, b) => a.localeCompare(b, "en", { numeric: true });

function isSolved(issue, result) {
  if (newestFirst(result.t3, issue.t3) > 0) return false;
  if (issue.what === "main") return result.main.ok;
  const later = extrasOrder(result.extras, issue.extras);
  return result.ok && (later > 0 || (later === 0 && result.t3 === issue.t3));
}

// What a result changes: at most one issue is opened or updated, and those it solves are closed.
// `issues`: readIssue's. One that was closed stays closed.
export function planIssues(issues, result) {
  const works = result.ok && result.main.ok;
  const same = issues.find((i) => i.kind === "broken" && i.t3 === result.t3 && i.extras === result.extras);
  const plan = { open: null, update: null, close: [] };
  if (!works && !same) plan.open = brokenIssue(result);
  if (!works && same?.open) plan.update = { number: same.number, ...brokenIssue(result) };
  for (const issue of issues.filter((i) => i.open && (works || i !== same))) {
    if (issue.kind === "trouble") plan.close.push({ number: issue.number, comment: "The check works again." });
    if (issue.kind !== "broken" || !isSolved(issue, result)) continue;
    const what = issue.what === "main" ? "main" : `Extras ${result.extras}`;
    plan.close.push({
      number: issue.number,
      comment: `${what} works on ${t3Name(result.t3)}: [the run](${result.run}).`,
    });
  }
  return plan;
}

export function troubleIssue({ message, runs, since }, run) {
  const text = `${code(message)}\n\n${runs} runs in a row since ${since}, the last one: [the run](${run}).`;
  return {
    title: "The T3 nightly check can't finish",
    body: `${marker("trouble")}${text}\n\nThis says nothing about Extras. It is tried again about every 30 minutes; a comment follows once a day while it lasts, and the issue is closed automatically once the check works.`,
    comment: `Still failing: ${text}`,
  };
}

export function stoppedIssue(why, run) {
  return {
    title: "The T3 watch stopped",
    body: `${marker("stopped")}The watch for new T3 Code builds didn't start its next run: ${code(why)}\n\n[The run](${run}). The schedule tries again, but GitHub may start it only every few hours. [What to do](https://github.com/${ownRepository()}/blob/main/docs/t3-nightly-check.md#start-stop-and-restart).\n\nClose this issue once it is solved: while it is open, no new one is opened.`,
  };
}

const issuesRoute = () => `repos/${ownRepository()}/issues`;

async function ownIssues() {
  const query = `state=all&creator=${encodeURIComponent(BOT)}&per_page=100`;
  return (await github(`${issuesRoute()}?${query}`)).map(readIssue).filter(Boolean);
}

async function openIssue({ title, body }) {
  const post = (assignees) => github(issuesRoute(), { method: "POST", body: { title, body, assignees } });
  try {
    await post([process.env.GITHUB_REPOSITORY_OWNER]);
  } catch (error) {
    // An organisation can't be assigned.
    if (error.status !== 422) throw error;
    await post([]);
  }
}

const comment = (number, body) => github(`${issuesRoute()}/${number}/comments`, { method: "POST", body: { body } });

async function closeIssue({ number, comment: text }) {
  await github(`${issuesRoute()}/${number}`, { method: "PATCH", body: { state: "closed", state_reason: "completed" } });
  await comment(number, text);
}

// In a repository without issues the failed run is all there is.
async function tell(change) {
  try {
    await change(await ownIssues());
  } catch (error) {
    if (error.status !== 410) throw error;
    console.log("::warning::Issues are switched off in this repository, so nobody is told.");
  }
}

const tellResult = (result) =>
  tell(async (issues) => {
    const { open, update, close } = planIssues(issues, result);
    if (open) await openIssue(open);
    if (update) {
      const { number, ...body } = update;
      await github(`${issuesRoute()}/${number}`, { method: "PATCH", body });
    }
    for (const issue of close) await closeIssue(issue);
  });

const tellTrouble = (trouble, run) =>
  tell(async (issues) => {
    const known = issues.find((i) => i.kind === "trouble" && i.open);
    const issue = troubleIssue(trouble, run);
    await (known ? comment(known.number, issue.comment) : openIssue(issue));
  });

const tellTroubleIsOver = () =>
  tell(async (issues) => {
    for (const { number } of issues.filter((i) => i.kind === "trouble" && i.open))
      await closeIssue({ number, comment: "The check works again." });
  });

export const tellStopped = (why, run) =>
  tell(async (issues) => {
    if (!issues.some((i) => i.kind === "stopped" && i.open)) await openIssue(stoppedIssue(why, run));
  });

// ---- GitHub
export async function github(route, { method = "GET", body, missing } = {}) {
  const token = process.env.GH_TOKEN;
  const response = await fetch(`https://api.github.com/${route}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404 && missing !== undefined) return missing;
  if (!response.ok) {
    const error = new Error(`GitHub answered ${response.status} to ${method} ${route.split("?")[0]}`);
    throw Object.assign(error, { status: response.status });
  }
  return response.status === 204 ? null : response.json();
}

export const ownRepository = () => process.env.GITHUB_REPOSITORY;

async function latestExtras() {
  const tag = (await github(`repos/${ownRepository()}/releases/latest`)).tag_name;
  if (!EXTRAS_TAG.test(tag)) throw new Error("the latest Extras release has an unexpected tag");
  return tag;
}

async function loadRecord() {
  const query = `check_name=${encodeURIComponent(CHECK_NAME)}`;
  const { check_runs: runs } = await github(`repos/${ownRepository()}/commits/${RECORD_COMMIT}/check-runs?${query}`);
  const run = runs.filter((r) => r.app?.slug === "github-actions").sort((a, b) => b.id - a.id)[0];
  const fresh = run && Date.now() - Date.parse(run.started_at) < RECORD_MAX_AGE_MS;
  return { id: fresh ? run.id : null, doc: readDoc(run?.output?.text) };
}

function saveRecord(id, doc) {
  const checkRuns = `repos/${ownRepository()}/check-runs`;
  if (id) return github(`${checkRuns}/${id}`, { method: "PATCH", body: checkRunFor(doc) });
  return github(checkRuns, { method: "POST", body: { ...checkRunFor(doc), head_sha: RECORD_COMMIT } });
}

// ---- workflow plumbing
export function output(values) {
  for (const [key, value] of Object.entries(values)) {
    const line = String(value).replace(/[\r\n]+/g, " ");
    console.log(`${key}: ${line}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${line}\n`);
  }
}
export function summary(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

// ---- commands
async function find() {
  const manual = process.env.MANUAL === "true";
  const requested = process.env.T3_VERSION?.trim().replace(/^v/, "");
  if (requested && !parseT3Version(requested))
    throw new Error("the T3 version must look like 0.1.18-nightly.20261223.6656");
  const tag = await latestExtras();
  output({ extras: tag });
  const { doc } = await loadRecord();
  const release = requested
    ? await github(`repos/${T3_REPOSITORY}/releases/tags/v${requested}`, { missing: null })
    : newestNightly(await github(`repos/${T3_REPOSITORY}/releases?per_page=30`));
  if (requested && !release) throw new Error(`T3 has no release ${requested}`);
  const { action, t3, why } = decide({ release, extras: tag.slice(1), doc, manual });
  output({ action, t3 });
  summary(`${why} (Extras ${tag.slice(1)}).`);
}

async function download(version, dir) {
  if (!parseT3Version(version)) throw new Error("not a T3 nightly version");
  const name = zipName(version);
  const release = await github(`repos/${T3_REPOSITORY}/releases/tags/v${version}`);
  const base = `https://github.com/${T3_REPOSITORY}/releases/download/v${version}`;
  const get = async (file, ms) => {
    const response = await fetch(`${base}/${file}`, { signal: AbortSignal.timeout(ms) });
    if (!response.ok) throw new Error(`downloading ${file}: HTTP ${response.status}`);
    return response;
  };
  const expected = zipFacts(await (await get("nightly-mac.yml", 30_000)).text(), name);
  // GitHub's own digest of the upload; T3's SHA256SUMS doesn't list the Mac zip.
  const digest = release.assets.find((a) => a.name === name)?.digest;

  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, "t3.zip");
  const [sha512, sha256] = [crypto.createHash("sha512"), crypto.createHash("sha256")];
  let size = 0;
  const file = fs.openSync(zip, "w");
  try {
    for await (const chunk of (await get(name, 10 * MINUTE)).body) {
      size += chunk.length;
      if (size > expected.size) break;
      sha512.update(chunk);
      sha256.update(chunk);
      fs.writeSync(file, chunk);
    }
  } finally {
    fs.closeSync(file);
  }
  if (size !== expected.size || sha512.digest("base64") !== expected.sha512)
    throw new Error(`${name} doesn't match the checksum in nightly-mac.yml`);
  if (digest && digest !== `sha256:${sha256.digest("hex")}`) throw new Error(`${name} doesn't match GitHub's digest`);

  extractAsar(zip, path.join(dir, "app.asar"));
  fs.rmSync(zip);
  console.log(`${name}: ${size} bytes, checksums match`);
}

// Only app.asar is taken out of the zip; nothing else is unpacked.
export function extractAsar(zip, dest) {
  const unzip = (args, stdio) => {
    const result = spawnSync("unzip", args, { stdio, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`unzip failed (${result.error?.message ?? `exit ${result.status}`})`);
    return result.stdout;
  };
  const entries = unzip(["-Z1", zip], ["ignore", "pipe", "inherit"]).toString("utf8").split("\n");
  // unzip reads []*?\ in a name as a pattern, so such a name is refused.
  const found = entries.filter((e) => /^[^/[\]*?\\]+\.app\/Contents\/Resources\/app\.asar$/.test(e));
  if (found.length !== 1) throw new Error(`expected one app.asar in the zip, found ${found.length}`);
  const out = fs.openSync(dest, "wx");
  try {
    unzip(["-p", zip, found[0]], ["ignore", out, "inherit"]);
  } finally {
    fs.closeSync(out);
  }
}

// Child processes get no token and none of the workflow's files, an empty home, and no installed apps:
// the tests must use the given archive and never start a T3 Code they find.
function sandboxEnv(asar, home) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    T3CODE_EXTRAS_HOME: path.join(home, "extras"),
    T3CODE_EXTRAS_APP_DIRS: path.join(home, "apps"),
    T3CODE_EXTRAS_NO_NOTIFY: "1",
    T3CODE_EXTRAS_TEST_ASAR: asar,
  };
}

function runNode(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ["ignore", "inherit", "inherit"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("the app tests or the build took longer than 25 minutes"));
    }, 25 * MINUTE);
    child.on("error", reject);
    child.on("exit", (code) => (clearTimeout(timer), resolve(code)));
  });
}

const TEST_FILE = /\.test\.mjs$/;
const testFiles = (dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .filter((f) => TEST_FILE.test(f))
    .sort()
    .map((f) => path.join(dir, f));

export async function checkExtras(asar, checkout) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "t3-nightly-"));
  try {
    const options = { cwd: checkout, env: sandboxEnv(asar, home) };
    const probeFile = path.join(home, "probe.json");
    const self = fileURLToPath(import.meta.url);
    if ((await runNode([self, "probe", asar, checkout, probeFile], options)) !== 0)
      throw new Error("building the features crashed");
    const lines = path.join(home, "tests.jsonl");
    const files = testFiles(path.join(checkout, "test/app"));
    if (files.length === 0) throw new PermanentError("no app tests found");
    const reporter = pathToFileURL(fileURLToPath(new URL("./t3-nightly-reporter.mjs", import.meta.url))).href;
    const to = [`--test-reporter=${reporter}`, `--test-reporter-destination=${lines}`];
    const code = await runNode(["--test", `--test-concurrency=${process.env.CI ? 2 : 1}`, ...to, ...files], options);
    const tests = fs.readFileSync(lines, "utf8").split("\n").filter(Boolean).map(JSON.parse);
    const slowest = [...tests].sort((a, b) => b.seconds - a.seconds).slice(0, 5);
    console.log(`Slowest tests:\n${slowest.map((t) => `  ${t.seconds} s  ${t.name}`).join("\n")}`);
    const verdict = evaluate({ probe: JSON.parse(fs.readFileSync(probeFile, "utf8")), tests });
    if (code !== 0 && verdict.tests.failed === 0) throw new Error(`the test runner stopped with exit code ${code}`);
    return verdict;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// Runs in its own process: builds every feature of that checkout on the archive, writes nothing to it. A feature
// T3 does by itself now (`notNeeded`; releases before 0.7.13 have no such list) works: it is only logged.
async function probe(asar, checkout, outFile) {
  const load = (file) => import(pathToFileURL(path.join(checkout, file)).href);
  const { features } = await load("src/features/index.mjs");
  const { buildFeatures } = await load("src/patcher.mjs");
  const { built, skipped, notNeeded = [] } = await buildFeatures(asar, features);
  for (const n of notNeeded) console.log(`${n.feature.id}: not needed (${n.reason})`);
  // Like test/app/features.test.mjs: parts a feature left out show up in its report too.
  const partial = (b) => [...b.warnings, ...b.report.filter((line) => /warning|skipped/.test(line))];
  const result = {
    features: features.map((f) => ({ id: f.id, title: f.title })),
    skipped: skipped.map((s) => ({ id: s.feature.id, reason: s.reason })),
    warnings: built.flatMap((b) => partial(b).map((text) => ({ id: b.feature.id, text }))),
  };
  fs.writeFileSync(outFile, JSON.stringify(result));
}

async function check(asar, releaseDir, mainDir) {
  const result = {};
  const run = async (name, dir) => {
    const start = Date.now();
    result[name] = await checkExtras(path.resolve(asar), path.resolve(dir));
    console.log(`${name}: ${JSON.stringify(result[name])} in ${((Date.now() - start) / 1000).toFixed(1)} s`);
  };
  // Side by side on a CI runner (separate processes and homes); one after the other on a Mac in use.
  const release = run("release", releaseDir);
  if (process.env.CI) await Promise.all([release, run("main", mainDir)]);
  else await release.then(() => run("main", mainDir));
  output({ result: JSON.stringify(result) });
}

// The check job ran foreign code, so its result is read as data: known fields only, cleaned.
export function readResult(json) {
  const side = (s) => {
    if (typeof s?.ok !== "boolean" || !Array.isArray(s.broken) || s.ok !== (s.broken.length === 0))
      throw new Error("the check job's result is unreadable");
    const broken = s.broken.slice(0, MAX_BROKEN).map((b) => ({
      feature: clean(b.feature, 40),
      title: clean(b.title, 80),
      reason: clean(b.reason),
    }));
    return { ok: s.ok, broken };
  };
  const { release, main } = JSON.parse(json);
  return { release: side(release), main: side(main) };
}

// The maintainer is told before the result is recorded: when telling fails, the next run does both again, and
// planIssues doesn't open a second issue.
async function recordOutcome() {
  const { ACTION, EXTRAS, T3, RESULT, TROUBLE, PERMANENT, GITHUB_SHA, RUN_URL } = process.env;
  const manual = process.env.MANUAL === "true";
  const { id, doc } = await loadRecord();
  if (ACTION === "clear") {
    if (doc.trouble?.reportedAt) await tellTroubleIsOver();
    await saveRecord(id, { ...doc, trouble: null });
    output({ fail: false });
    return;
  }

  let outcome = null;
  let trouble = TROUBLE;
  if (ACTION === "check" && RESULT) {
    if (!parseT3Version(T3) || !EXTRAS_TAG.test(EXTRAS)) throw new Error("unexpected T3 or Extras version");
    outcome = readResult(RESULT);
  } else trouble ||= `the ${ACTION === "check" ? "check" : "find"} job stopped without a result`;

  if (outcome) {
    const facts = { t3: T3, extras: EXTRAS.slice(1), mainCommit: GITHUB_SHA, run: RUN_URL };
    const next = recordResult(doc, { ...facts, ...outcome, checkedAt: new Date().toISOString() });
    const { result } = next;
    summary(summaryFor(result));
    output({ fail: !(result.ok && result.main.ok), title: clean(titleFor(result), 250) });
    await tellResult(result);
    await saveRecord(id, next.doc);
    return;
  }
  const text = `The T3 nightly check couldn't finish: ${clean(trouble)}`;
  if (manual) {
    // Whoever started it is watching; the scheduled runs' count stays as it is.
    summary(`## ${md(text, 400)}`);
    output({ fail: true, title: text });
    return;
  }
  const counted = recordTrouble(doc, { message: trouble, permanent: PERMANENT === "true" });
  if (counted.fail) await tellTrouble(counted.doc.trouble, RUN_URL);
  await saveRecord(id, counted.doc);
  const { runs, since } = counted.doc.trouble;
  summary(
    `## ${md(text, 400)}\n\n${runs} runs in a row since ${since}. This says nothing about Extras; the next run tries again.`,
  );
  output({ fail: counted.fail, title: text });
}

// Without a record nothing counts the failures, so the clock limits them: only runs between 07:00 and 07:40 UTC
// tell anyone. The workflow's verdict job fails in the same minutes.
export const isDailyWindow = (now = Date.now()) => /T07:[0-3]/.test(new Date(now).toISOString());

async function report() {
  try {
    await recordOutcome();
  } catch (error) {
    if (process.env.MANUAL !== "true" && isDailyWindow()) {
      const now = new Date().toISOString();
      const trouble = { message: `the result couldn't be recorded: ${error.message}`, runs: 1, since: now };
      await tellTrouble(trouble, process.env.RUN_URL).catch(console.error);
    }
    throw error;
  }
}

const COMMANDS = { find, download, check, probe, report };

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(COMMANDS, command)) throw new Error(`unknown command; use ${Object.keys(COMMANDS).join(", ")}`);
    await COMMANDS[command](...args);
  } catch (error) {
    console.error(error);
    // find, download and check hand their trouble to the report job.
    if (command !== "probe") output({ trouble: clean(error.message), permanent: error instanceof PermanentError });
    process.exitCode = 1;
  }
}
