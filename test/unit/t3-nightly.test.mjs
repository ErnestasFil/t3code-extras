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
  checkRunFor,
  clean,
  decide as decideFor,
  evaluate,
  extractAsar,
  isReady,
  newestNightly,
  parseT3Version,
  readDoc,
  readResult,
  recordResult,
  recordTrouble,
  summaryFor,
  titleFor,
  zipFacts,
  zipName,
} from "../../scripts/t3-nightly.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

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
  const step = 10 * 60_000;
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
