// Whether the extras work with the T3 Code build T3's updater offers: the words (t3-fit.js), how the main
// process reads the T3 nightly check's record (service.js), and what the sidebar says and asks (client.js).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CHECK_NAME, RECORD_COMMIT } from "../../scripts/t3-nightly.mjs";
import { REPOSITORY, T3_CHECK } from "../../src/repository.mjs";
import { createUpdateNoticeClient } from "../../src/features/update-notice/client.js";
import { OPEN_EVENT, ROUTE } from "../../src/features/update-notice/locate.mjs";
import { createUpdateService } from "../../src/features/update-notice/service.js";
import { createT3Fit } from "../../src/features/update-notice/t3-fit.js";
import { createToolConfig } from "../../src/tool-config.js";
import {
  T3_OFFERED as T3,
  apiUrl,
  appRequest,
  elements,
  fakeMainProcess,
  fakeReact,
  fakeRecord,
  fakeRelease,
  fakeUpdater,
  jsonResponse,
  recordUrl,
  settled,
  textOf,
  withPage,
} from "../../src/features/update-notice/selftest.mjs";
import { tempDir } from "../helpers/fake-app.mjs";

const OLDER_T3 = "9.9.9-nightly.20300101.7100";
const allOn = { isEnabled: () => true, subscribe: () => () => {} };
const without = (...off) => ({ ...allOn, isEnabled: (id) => !off.includes(id) });

// ---- the words
const check = (broken, changes = {}) => ({
  offered: T3,
  installed: "2.4.0",
  current: broken && { version: "2.4.0", ok: broken.length === 0, broken },
  newer: [],
  soon: false,
  ...changes,
});
const works = (version, ...broken) => ({ version, ok: broken.length === 0, broken });
const say = (facts, flags = allOn) => createT3Fit(flags).verdict(facts);

test("each state in words", () => {
  const short = (v) => v && [v.state, v.tone, v.asks, v.line];
  assert.deepEqual(short(say(check([]))), ["works", "ok", false, "Works with your T3 Code Extras"]);
  assert.deepEqual(short(say(check(["review-service", "review-reminders", "quick-actions"]))), [
    "wait",
    "warn",
    true,
    "Wait with this update: Reviews and Quick actions don't work on it yet",
  ]);
  assert.equal(say(check(["update-service"])).line, "Wait with this update: the update notice doesn't work on it yet");
  assert.deepEqual(short(say(check(null, { soon: true }))), [
    "untested",
    "muted",
    false,
    "Not tested with T3 Code Extras yet, usually within 35 min",
  ]);
  assert.equal(say(check(null)).line, "Not tested with your T3 Code Extras");
  assert.equal(
    say(check(null, { newer: [works("2.4.1")] })).line,
    "Not tested with your T3 Code Extras. v2.4.1 works with it",
  );
  const first = say(check(["quick-actions"], { newer: [works("2.4.2", "usage"), works("2.4.1")] }));
  assert.deepEqual(short(first), ["extras-first", "warn", true, "Update T3 Code Extras to v2.4.1 first, then this"]);
  assert.deepEqual([first.newer, first.build, first.lost], ["2.4.1", "7140", ["Quick actions"]]);
});

test("only features the user has on count; what has no name is said vaguely", () => {
  const broken = ["review-reminders", "quick-actions"];
  assert.deepEqual(say(check(broken), without("review-reminders")).lost, ["Quick actions"]);
  assert.equal(say(check(broken), without("review-reminders", "quick-actions")).state, "works");
  assert.equal(say(check(["usage"]), without("usage-accounts")).state, "wait", "one of its switches is still on");
  assert.equal(say(check(["usage"]), without("usage-accounts", "usage-ranges")).state, "works");
  for (const id of ["usage-projects", "usage-projects-service"]) {
    assert.equal(say(check([id])).line, "Wait with this update: usage by project doesn't work on it yet");
    assert.equal(say(check([id]), without("usage-projects")).state, "works");
  }
  for (const id of ["app-tests", "something-new", "constructor"]) {
    const vague = say(check([id]));
    assert.equal(vague.line, "Wait with this update: something in Extras may not work on it yet", id);
    assert.deepEqual(vague.lost, []);
  }
  assert.deepEqual(say(check(["quick-actions", "app-tests"])).lost, [
    "Quick actions",
    "Maybe something else in Extras",
  ]);
});

test("anything missing or odd: no verdict", () => {
  for (const facts of [
    null,
    undefined,
    {},
    "x",
    check([], { offered: "9.9.9" }),
    check([], { offered: 5 }),
    check([], { installed: "next" }),
    check([], { current: undefined }),
    check([], { current: { ok: "yes", broken: [] } }),
    check([], { current: { ok: false, broken: [{}] } }),
  ])
    assert.equal(say(facts), null, JSON.stringify(facts));
});

// ---- the record, read by the main process
test("the record is looked for where the nightly check keeps it", () => {
  assert.deepEqual(T3_CHECK, { name: CHECK_NAME, commit: RECORD_COMMIT });
});

let home;
beforeEach(() => (home = tempDir()));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function service({ record, release = "2.4.0", version = "2.4.0", ...options } = {}) {
  const routes = { [apiUrl()]: jsonResponse([fakeRelease(release)]) };
  if (record)
    routes[recordUrl()] = record instanceof Response || typeof record === "function" ? record : jsonResponse(record);
  const fake = fakeMainProcess({ home, routes, ...options });
  const headers = [];
  const { fetch } = fake.host;
  fake.host.fetch = (url, init) => {
    if (url === recordUrl()) headers.push(init.headers);
    return fetch(url);
  };
  const instance = createUpdateService(
    fake.require,
    { repository: REPOSITORY, version, route: ROUTE, t3Check: T3_CHECK },
    fake.host,
    createToolConfig,
  );
  const ask = async (offered = T3) =>
    (await instance.handle(appRequest(offered === null ? "status" : `status?offered=${offered}`))).json();
  return {
    ...instance,
    headers,
    host: fake.host,
    routes,
    ask,
    fit: async (offered) => (await ask(offered)).t3Check,
    checkNow: async () => (await instance.handle(appRequest("check", { method: "POST" }))).json(),
    reads: () => fake.calls.fetch.filter((url) => url === recordUrl()).length,
  };
}
const recordFile = () => path.join(home, "t3-check.json");
const saved = () => JSON.parse(fs.readFileSync(recordFile(), "utf8"));
// As if everything kept had been read `minutes` earlier.
function age(minutes) {
  for (const file of [recordFile(), path.join(home, "update-check.json")]) {
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const key of ["checkedAt", "readAt", "checkedNowAt"]) if (json[key]) json[key] -= minutes * 60_000;
    fs.writeFileSync(file, JSON.stringify(json));
  }
}

test("read only when T3 offers a build, once, anonymously; final once the pair works", async () => {
  const s = service({ record: fakeRecord([[T3, "2.4.0"]]) });
  assert.equal(await s.fit(null), null);
  assert.equal(await s.fit(""), null);
  assert.equal(await s.fit("9.9.9"), null, "another channel");
  assert.equal(s.reads(), 0);
  assert.deepEqual((await s.fit()).current, works("2.4.0"));
  assert.deepEqual(Object.keys(s.headers[0]).sort(), ["accept", "user-agent"], "no token, nothing about the user");
  assert.equal(s.headers[0]["user-agent"], "t3code-extras");
  age(60 * 24 * 3);
  const later = service({ record: fakeRecord([[T3, "2.4.0", "usage"]]) });
  assert.deepEqual((await later.fit()).current, works("2.4.0"), "known for good");
  assert.equal(later.reads(), 0);
});

test("while it doesn't work or isn't tested it is read again after 10 minutes, by Check now at once", async () => {
  const record = fakeRecord([[T3, "2.4.0", "quick-actions"]]);
  let s = service({ record });
  assert.deepEqual((await s.fit()).current, works("2.4.0", "quick-actions"));
  await s.fit();
  assert.equal(s.reads(), 1);
  s.routes[recordUrl()] = jsonResponse(fakeRecord([[T3, "2.4.0"]]));
  assert.equal((await s.checkNow()).t3Check.current.ok, true);
  assert.equal(s.reads(), 2);
  fs.rmSync(recordFile());
  await service({ record }).fit();
  age(9);
  s = service({ record });
  await s.fit();
  assert.equal(s.reads(), 0);
  age(2);
  s = service({ record });
  await s.fit();
  assert.equal(s.reads(), 1);
});

test("the exact pair counts: the build offered and the Extras release installed", async () => {
  const record = fakeRecord([
    [OLDER_T3, "2.4.0"],
    [T3, "2.4.1"],
    [T3, "2.4.0", "quick-actions"],
    [T3, "2.4.2"],
  ]);
  const facts = await service({ record, release: "2.4.1" }).fit();
  assert.equal(facts.installed, "2.4.0");
  assert.equal(facts.current.ok, false);
  assert.deepEqual(facts.newer, [works("2.4.1")], "2.4.2 can't be installed yet");
  // Installed since, though this T3 Code still runs with 2.4.0.
  fs.writeFileSync(path.join(home, "t3code-extras.mjs"), "#!/usr/bin/env node\n// T3 Code Extras 2.4.1 (abc). \n");
  const after = await service({ record, release: "2.4.1" }).fit();
  assert.deepEqual([after.installed, after.current, after.newer], ["2.4.1", works("2.4.1"), []]);
});

test("not tested: soon only for the newest build and release, while the check runs", async () => {
  const soon = async (results, options = {}, changes = {}) => {
    fs.rmSync(recordFile(), { force: true });
    const facts = await service({ record: fakeRecord(results, changes), ...options }).fit();
    assert.equal(facts.current, null);
    return facts.soon;
  };
  assert.equal(await soon([[OLDER_T3, "2.4.0"]]), true);
  assert.equal(await soon([["9.9.9-nightly.20300103.7200", "2.4.0"]]), false, "a newer build was tested already");
  assert.equal(await soon([], {}, { trouble: { reason: "made up" } }), false, "the check has trouble of its own");
  fs.rmSync(path.join(home, "update-check.json"));
  assert.equal(await soon([], { release: "2.4.1" }), false, "the check takes the latest release");
});

test("features this T3 Code doesn't have can't get lost", async () => {
  const s = service({ record: fakeRecord([[T3, "2.4.0", "usage", "quick-actions"]]) });
  s.host.process.execPath = path.join(home, "Demo.app", "Contents", "MacOS", "Demo");
  const file = s.internals.appStateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ skipped: ["usage: not found"] }));
  assert.deepEqual((await s.fit()).current, works("2.4.0", "quick-actions"));
});

test("a record that never finishes is given up, and the answer still comes", async () => {
  const s = service({ record: fakeRecord([]) });
  const { fetch, setTimeout: later } = s.host;
  s.host.setTimeout = (run, ms) => later(run, Math.min(ms, 20));
  s.host.fetch = (url, init) =>
    url === recordUrl()
      ? Promise.resolve(
          new Response(
            new ReadableStream({
              start(body) {
                body.enqueue(new TextEncoder().encode("{"));
                init.signal.addEventListener("abort", () => body.error(new Error("aborted")));
              },
            }),
          ),
        )
      : fetch(url, init);
  const status = await s.ask();
  assert.deepEqual([status.t3Check, status.status, saved().failed], [null, "none", true]);
});

test("a malformed record says nothing, and is read again after half an hour", async () => {
  const run = (changes) => fakeRecord([[T3, "2.4.0"]], changes);
  const text = (value) => run({ output: { text: typeof value === "string" ? value : JSON.stringify(value) } });
  for (const [name, record] of Object.entries({
    "not JSON": new Response("<html>"),
    "no check runs": {},
    null: jsonResponse(null),
    "none of ours": run({ name: "Other" }),
    "by another app": run({ app: { slug: "someone" } }),
    "no text": run({ output: null }),
    "text that isn't JSON": text("{"),
    "another format": text({ schema: 2, results: [] }),
    "no results": text({ schema: 1, results: "x" }),
    "too big": new Response("x".repeat(1024 * 1024 + 1)),
  })) {
    fs.rmSync(recordFile(), { force: true });
    const s = service({ record });
    const status = await s.ask();
    assert.equal(status.t3Check, null, name);
    assert.equal(status.status, "none", `${name}: the update check works as before`);
    assert.equal(saved().failed, true, name);
    age(20);
    const again = service({ record: fakeRecord([[T3, "2.4.0"]]) });
    assert.equal(await again.fit(), null, name);
    assert.equal(again.reads(), 0, name);
    age(11);
    assert.equal((await service({ record: fakeRecord([[T3, "2.4.0"]]) }).fit()).current.ok, true, name);
  }
});

test("of a readable record only results of the right shape are kept, and never a text", () => {
  const { parseRecord } = service().internals;
  const good = { t3: T3, extras: "2.4.0", ok: false, broken: [{ feature: "usage", title: "<b>", reason: "x" }] };
  const parse = (...results) => {
    const record = fakeRecord([]);
    record.check_runs[0].output.text = JSON.stringify({ schema: 1, results });
    return parseRecord(record).results;
  };
  assert.deepEqual(parse(good), [{ t3: T3, extras: "2.4.0", ok: false, broken: ["usage"] }]);
  for (const bad of [
    { t3: "x" },
    { t3: `${T3}<script>` },
    { extras: "2.4" },
    { extras: `2.4.${"0".repeat(40)}` },
    { ok: "no" },
    { ok: true },
    { broken: [] },
    { broken: "usage" },
    { broken: [{ feature: "<b>" }] },
    { broken: [{ feature: "a".repeat(60) }] },
    { broken: Array(31).fill({ feature: "usage" }) },
  ])
    assert.deepEqual(parse({ ...good, ...bad }, null, 5, good).length, 1, JSON.stringify(bad));
  assert.equal(parse(...Array(80).fill(good)).length, 50);
});

test("offline: nothing is said, or what is known for a day", async () => {
  assert.equal(await service().fit(), null);
  fs.rmSync(recordFile());
  await service({ record: fakeRecord([[T3, "2.4.0", "usage"]]) }).fit();
  age(60 * 23);
  assert.equal((await service().fit()).current.ok, false);
  age(60 * 2);
  assert.equal(await service().fit(), null, "an old problem holds nobody back");
});

test("a rate limit pauses the record and the update check together", async () => {
  const limited = new Response("", { status: 429, headers: { "retry-after": "3600" } });
  const s = service({ record: limited });
  const status = await s.ask();
  assert.equal(status.t3Check, null);
  assert.ok(saved().publicUntil > Date.now());
  age(45);
  const later = service({ record: fakeRecord([[T3, "2.4.0"]]) });
  assert.equal(await later.fit(), null);
  assert.equal(later.reads(), 0);
});

test("a damaged file or no config: as if nothing were known", async () => {
  fs.writeFileSync(recordFile(), "{");
  const s = service({ record: fakeRecord([[T3, "2.4.0"]]) });
  assert.equal((await s.fit()).current.ok, true);
  const fake = fakeMainProcess({ home, routes: {} });
  const old = createUpdateService(
    fake.require,
    { repository: REPOSITORY, version: "2.4.0", route: ROUTE },
    fake.host,
    createToolConfig,
  );
  const answer = await old.handle(appRequest(`status?offered=${T3}`));
  assert.equal(answer.status, 200);
  assert.ok(!fake.calls.fetch.includes(recordUrl()));
});

test("the line in T3's menu question: for that build, as one line of text, not for long", async () => {
  const s = service();
  const note = (body) => s.handle(appRequest("t3-note", { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await note({ version: T3, text: `Wait\n\u202e  with\u0000 it ${"x".repeat(500)}` })).status, 200);
  const detail = s.installDetail("Restart?", T3);
  assert.match(detail, /^Restart\?\n\nWait with it x+$/);
  assert.ok(detail.length < 320);
  assert.equal(s.installDetail("Restart?", OLDER_T3), "Restart?");
  const { now } = Date;
  Date.now = () => now() + 16 * 60_000;
  try {
    assert.equal(s.installDetail("Restart?", T3), "Restart?", "the page went quiet");
  } finally {
    Date.now = now;
  }
  await note({});
  assert.equal(s.installDetail("Restart?", T3), "Restart?");
  assert.equal((await s.handle(appRequest("t3-note", { method: "POST", body: "{" }))).status, 400);
  assert.equal((await note(null)).status, 400);
});

// ---- the sidebar
const jsx = (type, props) => ({ type, props });
const part = (name) => Object.defineProperty(function () {}, "name", { value: name });
const named = (...names) => Object.fromEntries(names.map((n) => [n, part(n)]));

// The client with T3's updater, the main process's answer in `answer` and T3's toasts in `toasts`.
async function sidebar(
  run,
  { facts = check(["quick-actions"]), flags = allOn, updater = {}, mounted = true, ...page } = {},
) {
  await withPage(async (storage) => {
    const t3 = fakeUpdater(updater);
    globalThis.desktopBridge = t3.bridge;
    const toasts = [];
    const sent = [];
    const answer = { status: "none", t3Check: facts };
    globalThis.fetch = async (url, options) => {
      sent.push([options.method, url.slice(ROUTE.length), options.body ? JSON.parse(options.body) : null]);
      return jsonResponse({ t3codeExtrasUpdate: 1, ...answer });
    };
    const effects = [];
    const bindings = {
      jsx,
      jsxs: jsx,
      Fragment: "Fragment",
      React: { ...fakeReact, useEffect: (effect) => effects.push(effect()) },
      ...named("Item", "Icon", "Button"),
      Dialog: named("Root", "Popup", "Header", "Footer", "Title", "Description", "Close"),
      Tooltip: null,
      toasts: { add: (toast) => toasts.push(toast) },
      ...page,
    };
    const config = { repository: REPOSITORY, openEvent: OPEN_EVENT, t3Update: { descriptionId: "line" } };
    const open = () => createUpdateNoticeClient(() => bindings, flags, config, createT3Fit);
    const client = open();
    const c = client.internals;
    if (mounted) c.Question({});
    c.start();
    await settled();
    const did = [];
    const go = (what) => async () => (did.push(what), true);
    try {
      await run({
        ...{ client, c, t3, toasts, sent, answer, storage, did, bindings, open, unmount: () => effects[0]() },
        install: (version = T3) => client.installing(version, go("installed"), false),
        confirm: (version = T3) => client.confirming({ downloadedVersion: version }, go("T3 asked")),
        dialog: () => c.QuestionDialog({ verdict: c.getQuestion().verdict }),
        press: (label) =>
          elements(c.QuestionDialog({ verdict: c.getQuestion().verdict }))
            .find((e) => e.type?.name === "Button" && e.props.children === label)
            .props.onClick(),
        wait: () => JSON.parse(storage.get(c.WAIT_KEY) ?? "null"),
      });
    } finally {
      c.stop();
    }
  });
}

test("the main process is told what T3 offers, and gets the words for T3's menu", () =>
  sidebar(async ({ sent, t3, c }) => {
    assert.deepEqual(sent[0], ["GET", "status", null], "before T3's updater answered");
    assert.deepEqual(sent[1], ["GET", `status?offered=${T3}`, null]);
    assert.deepEqual(sent.at(-1), [
      "POST",
      "t3-note",
      { version: T3, text: "T3 Code Extras: Wait with this update: Quick actions don't work on it yet." },
    ]);
    t3.set({ status: "up-to-date", availableVersion: null, downloadedVersion: null });
    await settled();
    assert.equal(c.currentVerdict(), null);
    assert.deepEqual(sent.slice(-2), [
      ["GET", "status?offered=", null],
      ["POST", "t3-note", {}],
    ]);
    c.stop();
    assert.equal(t3.listeners.size, 0, "T3's updater isn't listened to any longer");
  }));

test("nothing breaks: T3 asks and installs at once, without a question", async () => {
  const cases = {
    works: { facts: check([]) },
    "not tested": { facts: check(null) },
    "not known": { facts: null },
    "about another build": { facts: check(["usage"], { offered: OLDER_T3 }) },
    odd: { facts: check(["usage"], { current: "x" }) },
    "switched off": { flags: without("update-notice") },
    "its features are off": { flags: without("quick-actions") },
    "nobody to answer": { mounted: false },
    "T3 can't install it here": { updater: { status: "manual" } },
    "no updates": { updater: { enabled: false } },
    "flags that throw": {
      flags: {
        ...allOn,
        isEnabled: () => {
          throw new Error("made up");
        },
      },
      mounted: false,
    },
  };
  for (const [name, options] of Object.entries(cases))
    await sidebar(async ({ confirm, install, c, did }) => {
      assert.equal(await confirm(), true, name);
      assert.equal(await install(), true, name);
      assert.deepEqual(did, ["T3 asked", "installed"], name);
      assert.equal(c.getQuestion(), null, name);
    }, options);
});

test("without T3's desktop bridge or an answer, T3's install runs too", () =>
  sidebar(async ({ open }) => {
    for (const bridge of [
      undefined,
      {},
      {
        onUpdateState: () => {
          throw new Error("made up");
        },
      },
    ]) {
      globalThis.desktopBridge = bridge;
      globalThis.fetch = async () => {
        throw new TypeError("fetch failed");
      };
      const client = open();
      client.internals.Question({});
      client.internals.start();
      await settled();
      assert.equal(await client.installing(T3, async () => "installed", false), "installed");
      client.internals.stop();
    }
  }));

test("both ways to the install ask first; Update anyway goes on, and asks only once", () =>
  sidebar(async ({ client, c, confirm, install, press, did, dialog }) => {
    const clicked = client.confirming({ downloadedVersion: T3 }, async () => {
      did.push("T3 asked");
      await install();
    });
    await settled();
    assert.deepEqual(did, []);
    assert.match(textOf(dialog()), /Update T3 Code now\?/);
    assert.match(textOf(dialog()), /Quick actions/);
    press("Update anyway");
    await clicked;
    assert.deepEqual(did.splice(0), ["T3 asked", "installed"], "not asked again behind T3's question");

    const direct = install();
    await settled();
    assert.ok(c.getQuestion(), "asked again the next time");
    press("Update anyway");
    assert.equal(await direct, true);
    assert.equal(await install(OLDER_T3), true, "another build than the verdict's isn't held back");
    did.length = 0;
    const no = confirm();
    await settled();
    press("Wait for the fix");
    assert.equal(await no, undefined);
    assert.deepEqual(did, []);
  }));

test("closing the question or losing it installs nothing and remembers nothing; a second click replaces it", () =>
  sidebar(async ({ install, dialog, c, did, wait, unmount }) => {
    let waiting = install();
    await settled();
    dialog().props.onOpenChange(false);
    assert.equal(await waiting, false);
    waiting = install();
    await settled();
    const second = install();
    assert.equal(await waiting, false);
    await settled();
    c.answer(false);
    assert.equal(await second, false);
    waiting = install();
    await settled();
    unmount();
    assert.equal(await waiting, false);
    assert.deepEqual([did, wait()], [[], null]);
  }));

test("a problem without a name: no list, and no missing features", () =>
  sidebar(
    async ({ install, c, dialog }) => {
      const waiting = install();
      await settled();
      assert.ok(!elements(dialog()).some((e) => e.type === "ul"));
      assert.match(textOf(dialog()), /something in Extras may not work\..*A fix comes with the next Extras release/);
      assert.doesNotMatch(textOf(dialog()), /missing features/);
      c.answer(false);
      await waiting;
    },
    { facts: check(["app-tests"]) },
  ));

test("a question that can't be drawn lets T3 go on", () =>
  sidebar(async ({ client, install, unmount }) => {
    const [, question] = client.Indicator({}).props.children;
    const waiting = install();
    await settled();
    unmount();
    const boundary = new question.type(question.props);
    const { warn } = console;
    console.warn = () => {};
    try {
      boundary.componentDidCatch(new Error("made up"));
    } finally {
      console.warn = warn;
    }
    assert.equal(await waiting, true);
    assert.equal(await install(), true, "and nobody is asked again");
  }));

test("Update Extras first: opens Extras' own update and doesn't remember a wait", () =>
  sidebar(
    async ({ install, press, dialog, wait }) => {
      const events = [];
      const saved = globalThis.dispatchEvent;
      globalThis.dispatchEvent = (event) => events.push(event.type);
      try {
        const waiting = install();
        await settled();
        assert.match(textOf(dialog()), /Update T3 Code Extras to v2\.4\.1 first/);
        press("Update Extras first");
        assert.equal(await waiting, false);
      } finally {
        if (saved) globalThis.dispatchEvent = saved;
        else delete globalThis.dispatchEvent;
      }
      assert.deepEqual([events, wait()], [[OPEN_EVENT], null]);
    },
    { facts: check(["quick-actions"], { newer: [works("2.4.1")] }) },
  ));

test("after Wait for the fix one toast says when it works, once per build", () =>
  sidebar(async ({ install, press, c, answer, toasts, wait, open, t3 }) => {
    const waitForIt = async () => {
      const waiting = install(t3.state.downloadedVersion);
      await settled();
      press("Wait for the fix");
      await waiting;
    };
    await waitForIt();
    assert.equal(wait().build, T3);
    await c.refresh();
    assert.deepEqual(toasts, [], "still broken");
    answer.t3Check = check([], { installed: "2.4.1" });
    await c.refresh();
    assert.deepEqual(toasts, [
      {
        type: "success",
        title: "You can update T3 Code now",
        description: "Extras v2.4.1 is installed and works with build 7140.",
      },
    ]);
    await c.refresh();
    const reopened = open().internals;
    reopened.start();
    await settled();
    reopened.stop();
    assert.equal(toasts.length, 1, "not again, also after a restart");

    // Broken and fixed once more, the same build: said already.
    answer.t3Check = check(["quick-actions"]);
    await c.refresh();
    await waitForIt();
    answer.t3Check = check([]);
    await c.refresh();
    assert.equal(toasts.length, 1);

    // Waited, and T3 offers a newer build that works: that one is said.
    answer.t3Check = check(["quick-actions"]);
    await c.refresh();
    await waitForIt();
    const next = "9.9.9-nightly.20300103.7200";
    answer.t3Check = check([], { offered: next });
    t3.set({ availableVersion: next, downloadedVersion: next });
    await settled();
    assert.match(toasts[1]?.description ?? "", /build 7200/);
  }));

test("no toast without a wait, when T3 was updated another way, or after Update anyway", () =>
  sidebar(async ({ install, press, c, answer, toasts, wait, t3 }) => {
    const fix = async () => {
      answer.t3Check = check([]);
      await c.refresh();
      answer.t3Check = check(["quick-actions"]);
      await c.refresh();
    };
    await fix();
    for (const label of ["Wait for the fix", "Update anyway"]) {
      const asked = install();
      await settled();
      press(label);
      await asked;
    }
    assert.equal(wait().build, undefined);
    await fix();
    const asked = install();
    await settled();
    press("Wait for the fix");
    await asked;
    t3.state.currentVersion = "9.9.9-nightly.20300102.7139";
    await fix();
    assert.deepEqual(toasts, []);
  }));

test("tooltip, dot and the line for screen readers; T3's own parts stay as they are", async () => {
  await sidebar(async ({ client, c, bindings }) => {
    assert.equal(textOf(c.Line({})), "Wait with this update: Quick actions don't work on it yet");
    assert.equal(c.Dot({}).props["aria-hidden"], true);
    const line = elements(c.Question({})).find((e) => e.props.id === "line");
    assert.deepEqual([line.props.hidden, line.props.children], [true, textOf(c.Line({}))]);
    for (const method of ["mark", "tip", "notes"]) assert.equal(client[method]("own").props.children[0], "own");
    bindings.jsxs = () => {
      throw new Error("made up");
    };
    for (const method of ["mark", "tip", "notes"]) assert.equal(client[method]("own"), "own", "an error of ours");
  });
  await sidebar(
    async ({ c }) => {
      assert.equal(c.Dot({}), null, "no dot when it works");
      assert.equal(textOf(c.Line({})), "Works with your T3 Code Extras");
    },
    { facts: check([]) },
  );
  await sidebar(async ({ c }) => assert.deepEqual([c.Dot({}), c.Line({})], [null, null]), {
    flags: without("update-notice"),
  });
});
