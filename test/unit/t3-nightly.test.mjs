import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHECK_NAME,
  MAX_RECORD_LENGTH,
  MAX_RESULTS,
  NOT_READY_LIMIT_MS,
  PermanentError,
  TROUBLE_REPEAT_MS,
  TROUBLE_RUNS,
  brokenIssue,
  checkRunFor,
  clean,
  decide as decideFor,
  evaluate,
  extractAsar,
  isDailyWindow,
  isReady,
  newestNightly,
  parseT3Version,
  planIssues,
  readDoc,
  readIssue,
  readResult,
  recordResult,
  recordTrouble,
  stoppedIssue,
  summaryFor,
  titleFor,
  troubleIssue,
  zipFacts,
  zipName,
} from "../../scripts/t3-nightly.mjs";
import { createFakeApp, tempDir } from "../helpers/fake-app.mjs";
import { runWithFakeGitHub } from "../helpers/fake-github.mjs";

const OLD = "0.9.1-nightly.20300101.100";
const NEW = "0.9.1-nightly.20300102.104";
const NOW = Date.parse("2030-01-02T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

const nightly = (version, { ready = true, published = ago(60_000) } = {}) => ({
  tag_name: `v${version}`,
  prerelease: true,
  draft: false,
  published_at: published,
  assets: ready ? [zipName(version), "nightly-mac.yml"].map((name) => ({ name, state: "uploaded" })) : [],
});
const works = { ok: true, broken: [] };
const broken = (...ids) => ({ ok: false, broken: ids.map((id) => ({ feature: id, title: id, reason: "gone" })) });
const facts = { mainCommit: "abcdef1234", checkedAt: ago(0), run: "https://x.test/1" };
const record = (doc, t3, release, main, extras = "2.4.0") =>
  recordResult(doc, { ...facts, t3, extras, release, main }).doc;
const decide = (args) => decideFor({ extras: "2.4.0", ...args });

// ---- finding
test("a T3 version is accepted only in its exact format", () => {
  assert.equal(parseT3Version(NEW).build, 104);
  for (const bad of ["", undefined, "0.9.1", `v${NEW}`, `${NEW};id`, `${NEW}\n`, "0.9.1-nightly.$(id).1", `${NEW} x`])
    assert.equal(parseT3Version(bad), null, String(bad));
});

test("the newest nightly: by date and build, without other releases", () => {
  const releases = [
    { ...nightly("0.9.1-nightly.20300103.200"), draft: true },
    { ...nightly("0.9.1-nightly.20300103.201"), prerelease: false },
    { tag_name: "v9.9.9-nightly.oops.1", prerelease: true },
    nightly("0.9.1-nightly.20300102.99"),
    nightly(NEW),
    nightly(OLD),
  ];
  assert.equal(newestNightly(releases).tag_name, `v${NEW}`);
  assert.throws(() => decide({ release: newestNightly([]), doc: null }), /no T3 Code nightly/);
});

test("a new build is checked", () => {
  assert.equal(decide({ release: nightly(NEW), doc: null, now: NOW }).action, "check");
  const doc = record(null, OLD, works, works);
  assert.deepEqual(decide({ release: nightly(NEW), doc, now: NOW }).t3, NEW);
});

test("a build whose files are still being uploaded waits, and is trouble after two hours", () => {
  const half = nightly(NEW);
  half.assets[0].state = "starter";
  assert.equal(isReady(half, NEW), false);
  for (const release of [half, nightly(NEW, { ready: false })])
    assert.equal(decide({ release, doc: null, now: NOW }).action, "none");
  const stuck = nightly(NEW, { ready: false, published: ago(NOT_READY_LIMIT_MS + 1) });
  assert.throws(() => decide({ release: stuck, doc: null, now: NOW }), /has no T3-Code-/);
  assert.throws(() => decide({ release: half, doc: null, manual: true, now: NOW }), /has no T3-Code-/);
});

test("a checked build is not checked again, whatever the result, except by hand", () => {
  for (const release of [works, broken("usage")]) {
    const doc = record(null, NEW, release, works);
    assert.equal(decide({ release: nightly(NEW), doc, now: NOW }).action, "none");
    assert.equal(decide({ release: nightly(NEW), doc, manual: true, now: NOW }).action, "check");
  }
});

test("a new Extras release: the same build is checked again, and both results stay", () => {
  assert.equal(readDoc(undefined), null);
  const doc = record(null, NEW, broken("usage"), works);
  assert.equal(decide({ release: nightly(NEW), extras: "2.5.0", doc, now: NOW }).action, "check");
  const next = record(doc, NEW, works, works, "2.5.0");
  assert.equal(decide({ release: nightly(NEW), extras: "2.5.0", doc: next, now: NOW }).action, "none");
  assert.deepEqual(
    next.results.map((r) => [r.extras, r.ok]),
    [
      ["2.5.0", true],
      ["2.4.0", false],
    ],
  );
});

test("trouble that is over is cleared when there is nothing to check", () => {
  const { doc } = recordTrouble(record(null, NEW, works, works), { message: "HTTP 502", now: NOW });
  assert.equal(decide({ release: nightly(NEW), doc, now: NOW }).action, "clear");
});

// ---- checksums and the archive
test("the zip's own checksum is read from nightly-mac.yml", () => {
  const sha = (c) => `${c.repeat(86)}==`;
  const yml = `version: '${NEW}'\nfiles:\n  - url: other.zip\n    sha512: ${sha("a")}\n    size: 1\n  - url: ${zipName(NEW)}\n    sha512: ${sha("b")}\n    size: 22\nreleaseDate: 'x'\n`;
  assert.deepEqual(zipFacts(yml, zipName(NEW)), { sha512: sha("b"), size: 22 });
  assert.throws(() => zipFacts(yml, zipName(OLD)), /no checksum/);
  assert.throws(() => zipFacts(yml.replace(sha("b"), "short"), zipName(NEW)), /no checksum/);
});

test("only the app's app.asar is taken out of the zip", { skip: spawnSync("zip", ["-v"]).error && "no zip" }, () => {
  const dir = tempDir();
  const add = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  add("Demo (Nightly).app/Contents/Resources/app.asar", "archive");
  add("Demo (Nightly).app/Contents/Frameworks/Helper.app/Contents/Resources/app.asar", "helper");
  execFileSync("zip", ["-qr", "one.zip", "Demo (Nightly).app"], { cwd: dir });
  extractAsar(path.join(dir, "one.zip"), path.join(dir, "out.asar"));
  assert.equal(fs.readFileSync(path.join(dir, "out.asar"), "utf8"), "archive");
  add("Second.app/Contents/Resources/app.asar", "archive");
  execFileSync("zip", ["-qr", "two.zip", "Demo (Nightly).app", "Second.app"], { cwd: dir });
  assert.throws(() => extractAsar(path.join(dir, "two.zip"), path.join(dir, "no.asar")), /found 2/);
});

// ---- the verdict
const probe = { features: [{ id: "usage", title: "Usage" }], skipped: [], warnings: [] };
const pass = { name: "a", ok: true, skipped: false, suite: false };

test("works: every feature built and the tests that ran passed", () => {
  const verdict = evaluate({ probe, tests: [pass, { ...pass, skipped: true }] });
  assert.deepEqual(verdict, { ok: true, broken: [], tests: { passed: 1, failed: 0, skipped: 1 } });
});

test("a skipped feature or one that works in part is broken, even when every test passes", () => {
  const skipped = evaluate({ probe: { ...probe, skipped: [{ id: "usage", reason: "locate: gone" }] }, tests: [pass] });
  assert.deepEqual(skipped.broken, [{ feature: "usage", title: "Usage", reason: "locate: gone" }]);
  const partly = evaluate({ probe: { ...probe, warnings: [{ id: "usage", text: "no ranges" }] }, tests: [pass] });
  assert.equal(partly.ok, false);
  assert.equal(partly.broken[0].reason, "works only in part: no ranges");
});

test("a feature T3 does by itself is fine; a checkout from before that outcome is read too", () => {
  const asar = createFakeApp(tempDir(), { files: { "assets/x.js": "x" } }).asar;
  const script = fileURLToPath(new URL("../../scripts/t3-nightly.mjs", import.meta.url));
  const patcher = new URL("../../src/patcher.mjs", import.meta.url).href;
  const probed = (feature, build) => {
    const checkout = tempDir();
    fs.mkdirSync(path.join(checkout, "src/features"), { recursive: true });
    fs.writeFileSync(path.join(checkout, "src/features/index.mjs"), `export const features = [${feature}];`);
    fs.writeFileSync(path.join(checkout, "src/patcher.mjs"), build);
    const out = path.join(checkout, "probe.json");
    const log = execFileSync(process.execPath, [script, "probe", asar, checkout, out], { encoding: "utf8" });
    return { log, verdict: evaluate({ probe: JSON.parse(fs.readFileSync(out, "utf8")), tests: [pass] }) };
  };
  const theirs = `{ id: "drag", title: "Drag", findTarget: () => "assets/x.js", build: () => ({ notNeeded: "T3 Code does it itself" }) }`;
  const now = probed(theirs, `export { buildFeatures } from ${JSON.stringify(patcher)};`);
  assert.deepEqual([now.verdict.ok, now.verdict.broken], [true, []]);
  assert.match(now.log, /drag: not needed \(T3 Code does it itself\)/);
  const before = probed(theirs, "export const buildFeatures = async () => ({ built: [], skipped: [] });");
  assert.equal(before.verdict.ok, true);
});

test("failing tests alone are broken too", () => {
  const verdict = evaluate({ probe, tests: [pass, { ...pass, ok: false, name: "b", message: "boom" }] });
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.broken[0].feature, "app-tests");
  assert.match(verdict.broken[0].reason, /b \(boom\)/);
});

test("no test ran, or nothing was built: never green", () => {
  for (const tests of [[], [{ ...pass, skipped: true }], [{ ...pass, suite: true }]])
    assert.throws(() => evaluate({ probe, tests }), PermanentError);
  assert.throws(() => evaluate({ probe: { ...probe, features: [] }, tests: [pass] }), PermanentError);
});

// ---- the record
test("the result says what is broken and whether main fixes it", () => {
  const fixed = record(null, NEW, broken("settings", "usage"), works).results[0];
  assert.equal(fixed.ok, false);
  assert.equal(fixed.fixedOnMain, true);
  assert.equal(
    titleFor(fixed),
    "T3 Code 0.9.1 build 104 breaks Extras 2.4.0: settings, usage (fixed on main, a new release is enough)",
  );
  const open = record(null, NEW, broken("usage"), broken("usage")).results[0];
  assert.equal(open.fixedOnMain, false);
  assert.match(titleFor(open), /not fixed on main, a fix is needed/);
  const mainOnly = record(null, NEW, works, broken("usage")).results[0];
  assert.equal(mainOnly.fixedOnMain, null);
  assert.equal(titleFor(mainOnly), "T3 Code 0.9.1 build 104: Extras 2.4.0 works, but main is broken: usage");
  assert.match(summaryFor(mainOnly), /Fix main before the next release/);
});

test("results: one per build, newest first, a bounded number, and trouble is over", () => {
  let doc = recordTrouble(null, { message: "x", now: NOW }).doc;
  doc = record(doc, NEW, broken("usage"), works);
  assert.equal(doc.trouble, null);
  doc = record(doc, OLD, works, works);
  doc = record(doc, NEW, works, works);
  assert.deepEqual(
    doc.results.map((r) => [r.t3, r.ok]),
    [
      [NEW, true],
      [OLD, true],
    ],
  );
  const long = { ok: false, broken: Array(20).fill({ feature: "f".repeat(40), title: "t", reason: "r".repeat(200) }) };
  for (let i = 0; i < MAX_RESULTS + 5; i++) doc = record(doc, `0.9.1-nightly.20300103.${i}`, long, works);
  assert.ok(doc.results.length > 1 && doc.results.length <= MAX_RESULTS);
  assert.ok(JSON.stringify(doc).length <= MAX_RECORD_LENGTH);
  assert.equal(doc.results[0].t3, `0.9.1-nightly.20300103.${MAX_RESULTS + 4}`);
});

test("the check run holds the JSON and is never a failure", () => {
  const doc = record(null, NEW, broken("usage"), works);
  const run = checkRunFor(doc);
  assert.equal(run.name, CHECK_NAME);
  assert.equal(run.conclusion, "neutral");
  assert.deepEqual(readDoc(run.output.text), doc);
  assert.equal(checkRunFor(record(null, NEW, works, works)).conclusion, "success");
  assert.equal(checkRunFor(recordTrouble(null, { message: "x" }).doc).conclusion, "neutral");
});

test("a crash is not 'broken'; it fails one run after an hour, then one a day", () => {
  let doc = null;
  const fails = [];
  const step = 30 * 60_000;
  const runs = TROUBLE_RUNS + TROUBLE_REPEAT_MS / step + 1;
  for (let i = 1; i <= runs; i++) {
    const next = recordTrouble(doc, { message: "HTTP 502", now: NOW + i * step });
    doc = next.doc;
    if (next.fail) fails.push(i);
  }
  assert.deepEqual(fails, [TROUBLE_RUNS, TROUBLE_RUNS + TROUBLE_REPEAT_MS / step]);
  assert.deepEqual(doc.results, []);
  assert.equal(decide({ release: nightly(NEW), doc, now: NOW }).action, "check", "a later run tries again");
});

test("trouble that trying again won't cure fails at once, and only once", () => {
  const first = recordTrouble(null, { message: "no app test ran", permanent: true, now: NOW });
  assert.equal(first.fail, true);
  assert.equal(recordTrouble(first.doc, { message: "x", permanent: true, now: NOW + 600_000 }).fail, false);
});

// ---- foreign text
test("foreign text is one bounded line, and no markup in the summary", () => {
  assert.equal(clean("a\n::error::b\u202e\t c"), "a ::error::b c");
  assert.equal(clean("x".repeat(500)).length, 200);
  const nasty = { ok: false, broken: [{ feature: "usage", title: "Usage", reason: "<img> | [x](y) @someone `z`" }] };
  const text = summaryFor(record(null, NEW, nasty, works).results[0]);
  assert.doesNotMatch(text, /<img>|\[x\]|@someone|`z`/);
});

test("the check job's result is taken over field by field, and never contradicts itself", () => {
  const release = { ...broken("usage"), extra: 1 };
  release.broken[0].reason = "a\nb";
  const result = readResult(JSON.stringify({ release, main: works }));
  assert.deepEqual(result.release, { ok: false, broken: [{ feature: "usage", title: "usage", reason: "a b" }] });
  for (const bad of ["{}", "nonsense", JSON.stringify({ release: { ok: true, broken: [{}] }, main: works })])
    assert.throws(() => readResult(bad));
});

test("the reporter counts skipped tests as skipped, though node exits with 0", () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, "x.test.mjs"),
    'import { test } from "node:test";\ntest("s", { skip: "no app" }, () => {});\ntest("p", () => {});\n',
  );
  const reporter = fileURLToPath(new URL("../../scripts/t3-nightly-reporter.mjs", import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ["--test", `--test-reporter=${reporter}`, path.join(dir, "x.test.mjs")], {
    env,
    encoding: "utf8",
  });
  const tests = out
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(evaluate({ probe, tests }).tests, { passed: 1, failed: 0, skipped: 1 });
});

// ---- issues
const BOT = { login: "github-actions[bot]" };
const issueFor = (result, number = 1, state = "open") => ({ number, state, user: BOT, body: brokenIssue(result).body });
const resultOf = (t3, release, main, extras) => record(null, t3, release, main, extras).results[0];
const plan = (issues, result) => planIssues(issues.map(readIssue).filter(Boolean), result);
const closed = (issues, result) => plan(issues, result).close.map((c) => c.number);

test("an issue says what is broken, whether main fixes it, and where the run is", () => {
  const fixed = brokenIssue(resultOf(NEW, broken("usage"), works));
  assert.equal(
    fixed.title,
    "T3 Code 0.9.1 build 104 breaks Extras 2.4.0: usage (fixed on main, a new release is enough)",
  );
  assert.match(fixed.body, /main already fixes it/);
  assert.match(fixed.body, /- `usage` \(`usage`\): `gone`/);
  assert.match(fixed.body, /main \(abcdef1\): works/);
  assert.match(fixed.body, /\(https:\/\/x\.test\/1\)/);
  assert.match(brokenIssue(resultOf(NEW, broken("usage"), broken("usage"))).body, /a fix is needed/);
  assert.match(brokenIssue(resultOf(NEW, works, broken("usage"))).title, /works, but main is broken: usage/);
});

test("one issue per T3 build and Extras release", () => {
  const result = resultOf(NEW, broken("usage"), works);
  assert.ok(plan([], result).open);
  const again = plan([issueFor(result)], result);
  assert.equal(again.open, null);
  assert.equal(again.update.number, 1);
  assert.deepEqual(again.close, []);
  assert.deepEqual(plan([issueFor(result, 1, "closed")], result), { open: null, update: null, close: [] });
  assert.ok(plan([issueFor(result)], resultOf(NEW, broken("usage"), works, "2.5.0")).open);
  assert.ok(plan([issueFor(resultOf(OLD, broken("usage"), works))], result).open);
  assert.equal(plan([], resultOf(NEW, works, works)).open, null);
});

test("an issue is closed when a later release works on that build or a newer one", () => {
  const issue = issueFor(resultOf(NEW, broken("usage"), works, "2.9.0"));
  const newer = "0.9.1-nightly.20300103.1";
  assert.deepEqual(closed([issue], resultOf(NEW, works, works, "2.10.0")), [1]);
  assert.deepEqual(closed([issue], resultOf(newer, works, broken("x"), "2.10.0")), [1], "main doesn't matter");
  assert.deepEqual(closed([issue], resultOf(NEW, works, works, "2.9.0")), [1], "checked again");
  assert.deepEqual(closed([issue], resultOf(newer, works, works, "2.9.0")), [], "the same release, another build");
  assert.deepEqual(closed([issue], resultOf(OLD, works, works, "2.10.0")), [], "an older build");
  assert.deepEqual(closed([issue], resultOf(newer, broken("usage"), works, "2.10.0")), []);
  assert.match(plan([issue], resultOf(NEW, works, works, "2.10.0")).close[0].comment, /^Extras 2\.10\.0 works on/);
});

test("an issue about main alone is closed when main works", () => {
  const issue = issueFor(resultOf(OLD, works, broken("usage")));
  assert.deepEqual(closed([issue], resultOf(NEW, works, broken("usage"))), []);
  assert.deepEqual(closed([issue], resultOf(NEW, broken("usage"), works)), [1]);
});

test("a result ends trouble's issue, but not the stopped watch's; other issues are never touched", () => {
  const bot = (number, body, extra) => ({ number, state: "open", user: BOT, body, ...extra });
  const trouble = troubleIssue({ message: "x", runs: 6, since: "y" }, "https://x.test/1").body;
  const { body } = issueFor(resultOf(OLD, broken("usage"), works));
  const issues = [
    bot(1, trouble),
    bot(2, stoppedIssue("x", "https://x.test/1").body),
    bot(3, body, { user: { login: "someone" } }),
    bot(4, `Look: ${body}`),
    bot(5, body, { pull_request: {} }),
    bot(6, null),
    bot(7, "<!-- t3-nightly: oops 1.2.3 release -->"),
  ];
  assert.deepEqual(closed(issues, resultOf(NEW, works, works, "2.5.0")), [1]);
  assert.deepEqual(closed(issues, resultOf(NEW, broken("usage"), works, "2.5.0")), [1]);
});

test("foreign text in an issue stays inside code spans: no mentions, links or markup", () => {
  const evil = "`@someone` <!-- x --> [a](https://evil.test) #1\n# Big | **b**";
  const side = { ok: false, broken: [{ feature: "@someone`", title: evil, reason: evil }] };
  const outside = (text) => text.replace(/`[^`\n]*`/g, "");
  const { title, body } = brokenIssue(resultOf(NEW, side, side));
  const trouble = troubleIssue({ message: evil, runs: 6, since: "y" }, "https://x.test/1");
  for (const text of [body, trouble.body, trouble.comment, stoppedIssue(evil, "https://x.test/1").body]) {
    assert.match(text, /someone/);
    assert.doesNotMatch(outside(text), /someone|evil|Big|`/);
  }
  assert.doesNotMatch(title, /[@`#<[]/);
  assert.match(
    brokenIssue(resultOf(NEW, { ok: false, broken: [{ feature: "", title: "", reason: "" }] }, works)).body,
    /`\?`/,
  );
});

// ---- the report command, against a fake GitHub
const CHECK_RUNS = "/check-runs?check_name";
const SAVED = "/check-runs";
const checkRun = (doc) => ({
  check_runs: doc
    ? [{ id: 5, app: { slug: "github-actions" }, started_at: new Date().toISOString(), ...checkRunFor(doc) }]
    : [],
});
const report = (doc, issues, env, routes = {}) =>
  runWithFakeGitHub("t3-nightly.mjs", ["report"], {
    env: { RUN_URL: "https://x.test/9", GITHUB_SHA: "abcdef1234", MANUAL: "false", ...env },
    routes: { [`GET ${CHECK_RUNS}`]: checkRun(doc), "GET /issues?": issues, ...routes },
  });
const isIssueWrite = (c) => c.method !== "GET" && c.url.includes("/issues");
const checked = (release, main) => ({
  ACTION: "check",
  T3: NEW,
  EXTRAS: "v2.4.0",
  RESULT: JSON.stringify({ release, main }),
});

test("report: a broken build opens an assigned issue, then records, and fails the run", () => {
  const { calls, outputs } = report(null, [], checked(broken("usage"), works));
  const writes = calls.filter((c) => c.method !== "GET");
  assert.match(writes[0].url, /\/issues$/);
  assert.deepEqual(writes[0].body.assignees, ["owner"]);
  assert.ok(writes[1].url.endsWith(SAVED));
  assert.equal(outputs.fail, "true");
});

test("report: when the issue can't be opened, nothing is recorded, so the next run tries again", () => {
  const env = checked(broken("usage"), works);
  const down = report(null, [], env, { "POST /issues": 502 });
  assert.equal(down.status, 1);
  assert.equal(down.outputs.fail, "true");
  assert.ok(!down.calls.some((c) => c.method === "POST" && c.url.endsWith(SAVED)));
  const off = report(null, [], env, { "GET /issues?": 410 });
  assert.equal(off.status, 0, "a repository without issues");
  assert.ok(off.calls.some((c) => c.method === "POST" && c.url.endsWith(SAVED)));
});

test("report: a build that works closes the older release's issue with a comment", () => {
  const issue = issueFor(resultOf(OLD, broken("usage"), works, "2.3.0"), 7);
  const { calls, outputs } = report(null, [issue], checked(works, works));
  const writes = calls.filter(isIssueWrite);
  assert.deepEqual(
    writes.map((c) => c.method),
    ["PATCH", "POST"],
  );
  assert.equal(writes[0].body.state, "closed");
  assert.match(writes[1].url, /\/issues\/7\/comments$/);
  assert.equal(outputs.fail, "false");
});

test("report: trouble is quiet for an hour, then opens one issue, comments once a day, and closes it", () => {
  const trouble = (runs, reportedAt) => ({
    schema: 1,
    results: [],
    trouble: { message: "x", runs, since: ago(0), reportedAt },
  });
  const env = { ACTION: "", TROUBLE: "HTTP 502" };
  const quiet = report(trouble(1, null), [], env);
  assert.equal(quiet.calls.filter(isIssueWrite).length, 0);
  assert.equal(quiet.outputs.fail, "false");
  const loud = report(trouble(TROUBLE_RUNS - 1, null), [], env);
  assert.match(loud.calls.find(isIssueWrite).body.title, /can't finish/);
  assert.equal(loud.outputs.fail, "true");

  const body = troubleIssue({ message: "x", runs: 6, since: "y" }, "https://x.test/1").body;
  const open = [{ number: 3, state: "open", user: BOT, body }];
  const dayAgo = new Date(Date.now() - TROUBLE_REPEAT_MS).toISOString();
  const daily = report(trouble(150, dayAgo), open, env).calls.filter(isIssueWrite);
  assert.deepEqual(
    daily.map((c) => c.url.split("/repo/")[1]),
    ["issues/3/comments"],
  );
  const over = report(trouble(150, dayAgo), open, { ACTION: "clear" }).calls.filter(isIssueWrite);
  assert.equal(over[0].body.state, "closed");
});

test("without a record, only one short window a day tells anyone", () => {
  assert.equal(isDailyWindow(Date.parse("2030-01-02T07:39:59Z")), true);
  // As in the workflow's verdict job.
  for (const time of ["06:59", "07:40", "17:05"])
    assert.equal(isDailyWindow(Date.parse(`2030-01-02T${time}:00Z`)), false);
});
