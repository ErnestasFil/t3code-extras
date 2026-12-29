// The header of the "T3 Code Extras" section in Settings > Labs: the version of the build that made
// the patch, links to GitHub, and a newer release when the update service knows one.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { aboutInfo } from "../../src/features/settings/about.mjs";
import { buildSettingsPatch } from "../../src/features/settings/index.mjs";
import { CLIENT, planHeader } from "../../src/features/settings/locate.mjs";
import { aboutOf, pageStubs, withFetch, withStorageAsync } from "../../src/features/settings/selftest.mjs";
import { elements } from "../../src/features/update-notice/selftest.mjs";
import { createUpdateNoticeClient } from "../../src/features/update-notice/client.js";
import { OPEN_EVENT } from "../../src/features/update-notice/locate.mjs";
import { REPOSITORY } from "../../src/repository.mjs";

const ALL = [
  "usage",
  "quick-actions",
  "update-service",
  "update-notice",
  "review-service",
  "review-reminders",
  "new-branch",
  "new-branch-service",
  "pinned-drag",
];
const RELEASE = { bundled: true, version: "0.4.0", codeHash: "0123456789ab" };
const CHECKOUT = { bundled: false, version: "0.4.0", codeHash: "ba9876543210" };
const GITHUB = `https://github.com/${REPOSITORY}`;

// A Labs chunk in miniature, its section (R) imported from the settings layout chunk.
const labs = `
import { j as K, r as G } from "./react.js";
import { c as R, o as B, L } from "./settingsLayout.js";
import { W } from "./main.js";
function A() {
  const [on, set] = (0, G.useState)(false);
  return (0, K.jsx)(B, { title: \`A\`, description: \`About A\`, control: (0, K.jsx)(W, { checked: on, onCheckedChange: set }) });
}
function Page() {
  return (0, K.jsx)(L, { children: (0, K.jsxs)(R, { id: \`beta\`, title: \`Beta\`, children: [(0, K.jsx)(A, {})] }) });
}
`;
const layout = (props) => `function ir(e){let n,u,d;({${props}}=e);return u}function x(){}export{x as a,ir as c};`;
const archiveWith = (files) => ({
  readText: (file) => {
    if (!(file in files)) throw new Error(`not a file in the archive: ${file}`);
    return files[file];
  },
});
const RELPATH = "assets/_chat.settings.labs-X.js";
const withTitleAction = archiveWith({ "assets/settingsLayout.js": layout("title:u,titleAction:d,children:n") });

async function render(buildInfo, options = {}) {
  const { code, plan, report } = await buildSettingsPatch(labs, { built: ALL, buildInfo, ...options });
  return { code, plan, report, client: () => evaluatePrelude(code, CLIENT, pageStubs(plan.bindings)) };
}
const linksOf = (node) =>
  Object.fromEntries(
    elements(node)
      .filter((e) => e.type === "a")
      .map((a) => [a.props["data-t3code-extras-link"], a]),
  );
const versionOf = (node) => elements(node).find((e) => e.props["data-t3code-extras-version"])?.props.children;

const saved = { dispatchEvent: globalThis.dispatchEvent };
afterEach(() => {
  if (saved.dispatchEvent) globalThis.dispatchEvent = saved.dispatchEvent;
  else delete globalThis.dispatchEvent;
});

test("a release names its version and links to GitHub and its release notes", () => {
  assert.deepEqual(aboutInfo(RELEASE), {
    repository: REPOSITORY,
    release: true,
    version: "0.4.0",
    codeHash: "0123456789ab",
    label: "v0.4.0",
    tooltip: "t3code-extras 0.4.0 (0123456789ab) patched this T3 Code",
    github: GITHUB,
    releaseNotes: `${GITHUB}/releases/tag/v0.4.0`,
  });
  assert.equal(aboutInfo({ ...RELEASE, version: "1.2.3-beta.1" }).releaseNotes, `${GITHUB}/releases/tag/v1.2.3-beta.1`);
});

test("a build from a checkout says dev build and its hash, with no release notes", () => {
  const about = aboutInfo(CHECKOUT);
  assert.equal(about.release, false);
  assert.equal(about.label, "dev build ba9876543210");
  assert.equal(about.releaseNotes, null);
  assert.equal(about.github, GITHUB);
  // A bundle without a usable version is no release either; a hash that isn't one isn't shown.
  assert.equal(aboutInfo({ ...RELEASE, version: "v0.4.0<script>" }).label, "dev build 0123456789ab");
  assert.equal(aboutInfo({ ...CHECKOUT, codeHash: "<b>" }).label, "dev build unknown");
  assert.throws(() => aboutInfo(RELEASE, "evil.com/../x y"), /not a GitHub repository/);
});

test("the version is baked into the patched code, not read when the page runs", async () => {
  const { code } = await render(RELEASE);
  assert.match(code, /"label":"v0\.4\.0"/);
  assert.match(code, new RegExp(`"releaseNotes":"${GITHUB}/releases/tag/v0\\.4\\.0"`));
  assert.doesNotMatch(code, /package\.json|build-info/);
  const { code: dev } = await render(CHECKOUT);
  assert.match(dev, /"label":"dev build ba9876543210"/);
  assert.match(dev, /"releaseNotes":null/);
});

test("release and dev build headers: the version, GitHub, and release notes only for a release", async () => {
  await withStorageAsync(async () => {
    const release = (await render(RELEASE)).client();
    const header = aboutOf(release.internals.Extras());
    assert.equal(versionOf(header), "v0.4.0");
    const links = linksOf(header);
    assert.deepEqual(Object.keys(links).sort(), ["github", "release-notes"]);
    assert.equal(links.github.props.href, GITHUB);
    assert.equal(links["release-notes"].props.href, `${GITHUB}/releases/tag/v0.4.0`);
    for (const a of Object.values(links)) {
      assert.equal(a.props.target, "_blank", "the system browser, not the app window");
      assert.equal(a.props.rel, "noreferrer");
      assert.equal(a.props.children, a === links.github ? "GitHub" : "Release notes");
    }
    const dev = (await render(CHECKOUT)).client();
    const devHeader = aboutOf(dev.internals.Extras());
    assert.equal(versionOf(devHeader), "dev build ba9876543210");
    assert.deepEqual(Object.keys(linksOf(devHeader)), ["github"]);
    assert.equal(devHeader.props["data-t3code-extras-about"], "dev");
  });
});

test("only https://github.com/ErnestasFil/t3code-extras pages are linked", async () => {
  await withStorageAsync(async () => {
    const { allowedLink } = (await render(RELEASE)).client().internals;
    for (const url of [GITHUB, `${GITHUB}/releases/tag/v0.4.0`, `${GITHUB}/issues?q=a`])
      assert.equal(allowedLink(url), url, url);
    for (const url of [
      `${GITHUB}-fake`,
      `${GITHUB}-fake/releases`,
      `${GITHUB}/../evil/releases`,
      `http://github.com/${REPOSITORY}`,
      `https://github.com.evil.com/${REPOSITORY}`,
      `https://user:pass@github.com/${REPOSITORY}`,
      `https://gist.github.com/${REPOSITORY}`,
      `https://github.com/ErnestasFil/other`,
      "https://example.com/",
      "javascript:alert(1)",
      "/releases",
      "",
      null,
      42,
    ])
      assert.equal(allowedLink(url), null, String(url));
  });
});

test("the header goes into T3's titleAction when its section takes one, otherwise into the title", async () => {
  assert.deepEqual(planHeader(labs, "R", { archive: withTitleAction, relPath: RELPATH }), {
    slot: "titleAction",
    reason: null,
  });
  const without = archiveWith({ "assets/settingsLayout.js": layout("title:u,children:n") });
  assert.equal(planHeader(labs, "R", { archive: without, relPath: RELPATH }).slot, "title");
  assert.match(planHeader(labs, "R", { archive: archiveWith({}), relPath: RELPATH }).reason, /could not be read/);
  assert.equal(planHeader(labs, "R").slot, "title", "no archive: the title");
  // The section defined in the chunk itself.
  const local = `function R({title, titleAction, children}){return null}\n${labs.replace(/c as R, /, "")}`;
  assert.equal(planHeader(local, "R", { archive: archiveWith({}), relPath: RELPATH }).slot, "titleAction");

  await withStorageAsync(async () => {
    const slotted = await render(RELEASE, { archive: withTitleAction, relPath: RELPATH });
    assert.match(slotted.report.join("\n"), /header: v0\.4\.0 after the title \(T3's titleAction\)/);
    const section = slotted.client().internals.Extras();
    assert.equal(section.props.title, "T3 Code Extras");
    assert.equal(versionOf(aboutOf(section)), "v0.4.0");

    const inTitle = await render(RELEASE, { archive: without, relPath: RELPATH });
    assert.match(inTitle.report.join("\n"), /header: v0\.4\.0 in the title \(the section takes no titleAction\)/);
    const fallback = inTitle.client().internals.Extras();
    assert.equal(fallback.props.titleAction, undefined);
    assert.equal(fallback.props.title.props.children[0], "T3 Code Extras");
    assert.equal(versionOf(aboutOf(fallback)), "v0.4.0");
  });
});

const updateService = (answer) => {
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url: String(url), header: options?.headers?.["x-t3code-extras"] });
    return new Response(JSON.stringify({ t3codeExtrasUpdate: 1, ...answer }), {
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, requests };
};
const updateLink = (client) => linksOf(aboutOf(client.internals.Extras())).update;

test("a newer release: 'v0.4.1 available' opens the sidebar's update dialog", async () => {
  await withStorageAsync(async () => {
    const client = (await render(RELEASE)).client();
    assert.equal(updateLink(client), undefined, "nothing before the update service answered");
    const service = updateService({ status: "available", latest: "0.4.1" });
    await withFetch(service.fetch, client.internals.loadUpdate);
    assert.deepEqual(service.requests, [{ url: "/__t3code-extras/update/status", header: "1" }]);
    const link = updateLink(client);
    assert.equal(link.props.children, "v0.4.1 available");
    assert.equal(link.props.href, `${GITHUB}/releases/tag/v0.4.1`);
    const order = elements(aboutOf(client.internals.Extras()))
      .map((e) => (e.props["data-t3code-extras-version"] ? "version" : e.props["data-t3code-extras-link"]))
      .filter(Boolean);
    assert.deepEqual(order, ["version", "update", "github", "release-notes"], "right after the version");

    // The notice answers the event: the dialog opens, the page isn't followed.
    const sent = [];
    globalThis.dispatchEvent = (event) => (sent.push(event), event.preventDefault(), !event.defaultPrevented);
    let prevented = false;
    link.props.onClick({ preventDefault: () => (prevented = true) });
    assert.equal(sent[0].type, OPEN_EVENT);
    assert.equal(sent[0].cancelable, true);
    assert.equal(prevented, true);

    // Nothing answers (the sidebar isn't shown): the link opens the release page instead.
    globalThis.dispatchEvent = () => true;
    prevented = false;
    link.props.onClick({ preventDefault: () => (prevented = true) });
    assert.equal(prevented, false);
  });
});

test("an installed update says so; none, an odd version or another answer shows nothing", async () => {
  await withStorageAsync(async () => {
    const { updateText } = (await render(RELEASE)).client().internals;
    assert.equal(updateText({ status: "restart", latest: "0.4.1" }), "v0.4.1 installed");
    assert.equal(updateText({ status: "failed", latest: "0.4.1" }), "v0.4.1 available");
    assert.equal(updateText({ status: "none", latest: null }), null);
    assert.equal(updateText({ status: "available", latest: "0.4.1/../../x" }), null);
    assert.equal(updateText(null), null);
    const client = (await render(RELEASE)).client();
    const html = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
    await withFetch(html, client.internals.loadUpdate);
    assert.equal(client.internals.getUpdate(), null, "T3's index page is no answer");
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await withFetch(offline, client.internals.loadUpdate);
    assert.equal(updateLink(client), undefined);
  });
});

test("no update check while the update notice is off, or without its patches", async () => {
  await withStorageAsync(async (storage) => {
    storage.set("t3code-extras:features:v1", JSON.stringify({ "update-notice": false }));
    const service = updateService({ status: "available", latest: "0.4.1" });
    const off = (await render(RELEASE)).client();
    await withFetch(service.fetch, off.internals.loadUpdate);
    assert.deepEqual(service.requests, [], "switched off: not asked");
    storage.clear();
    const { code, plan } = await buildSettingsPatch(labs, {
      built: ["usage", "quick-actions"],
      buildInfo: RELEASE,
    });
    const unpatched = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    await withFetch(service.fetch, unpatched.internals.loadUpdate);
    assert.deepEqual(service.requests, [], "no update service: not asked");
    assert.equal(versionOf(aboutOf(unpatched.internals.Extras())), "v0.4.0", "the version is still shown");
  });
});

test("the sidebar's notice opens its dialog for the event, once, and only with something to show", () => {
  const flags = { isEnabled: () => true, subscribe: () => () => {} };
  const notice = createUpdateNoticeClient(() => ({}), flags, { repository: REPOSITORY, openEvent: OPEN_EVENT });
  const { answerOpen, setState } = notice.internals;
  const event = () => new Event(OPEN_EVENT, { cancelable: true });
  let opened = 0;
  const open = () => opened++;
  assert.equal(answerOpen(event(), open), false, "nothing known yet");
  setState({ status: "none", latest: null });
  assert.equal(answerOpen(event(), open), false, "no update");
  setState({ status: "available", current: "0.4.0", latest: "0.4.1" });
  const e = event();
  assert.equal(answerOpen(e, open), true);
  assert.equal(e.defaultPrevented, true, "the sender learns it was handled");
  assert.equal(answerOpen(e, open), false, "a second notice leaves it");
  assert.equal(opened, 1);
  const offFlags = { isEnabled: () => false, subscribe: () => () => {} };
  const off = createUpdateNoticeClient(() => ({}), offFlags, { repository: REPOSITORY, openEvent: OPEN_EVENT });
  off.internals.setState({ status: "available", latest: "0.4.1" });
  assert.equal(off.internals.answerOpen(event(), open), false, "switched off");
});

test("Check now asks the update service at once, says what it found, and tells the sidebar", async () => {
  await withStorageAsync(async () => {
    const client = (await render(RELEASE)).client();
    const { CheckRow, checkUpdateNow, checkText, getUpdate } = client.internals;
    const row = () => CheckRow();
    assert.equal(row().props.control.props.children[1], "Check now");
    const checkedAt = Date.now() - 1000;
    const service = updateService({
      status: "available",
      latest: "0.4.1",
      checkNow: "checked",
      check: { checkedAt, failed: false, limitedUntil: null },
    });
    const sent = [];
    globalThis.dispatchEvent = (event) => (sent.push(event.type), true);
    await withFetch(service.fetch, checkUpdateNow);
    assert.deepEqual(service.requests, [{ url: "/__t3code-extras/update/check", header: "1" }]);
    assert.deepEqual(sent, ["t3code-extras:update-checked"], "the sidebar's notice is told");
    assert.equal(checkText(getUpdate()).text, "Checked just now · v0.4.1 available.");
    // Too soon: the service says when it may be asked again.
    const soon = updateService({
      status: "none",
      latest: null,
      checkNow: "too-soon",
      retryAt: Date.now() + 20_000,
      check: { checkedAt, failed: false, limitedUntil: null },
    });
    await withFetch(soon.fetch, checkUpdateNow);
    assert.match(checkText(getUpdate()).text, /up to date · you can check again in 20 s\.$/);
    // Rate limited: a warning with the time.
    const limited = checkText({
      check: { checkedAt, failed: true, limitedUntil: Date.now() + 15 * 60_000 },
      status: "none",
    });
    assert.equal(limited.tone, "warn");
    assert.match(limited.text, /rate limit is used up; it can be asked again at \d\d:\d\d\.$/);
    // No answer.
    await withFetch(async () => {
      throw new TypeError("fetch failed");
    }, checkUpdateNow);
    assert.equal(checkText(getUpdate()).tone, "warn");
  });
});

test("Check now is off with the update notice, and not there without its patches", async () => {
  await withStorageAsync(async (storage) => {
    storage.set("t3code-extras:features:v1", JSON.stringify({ "update-notice": false }));
    const off = (await render(RELEASE)).client();
    const button = off.internals.CheckRow().props.control;
    assert.equal(button.props.disabled, true);
    const service = updateService({ status: "none" });
    await withFetch(service.fetch, off.internals.checkUpdateNow);
    assert.deepEqual(service.requests, [], "not asked");
    storage.clear();
    const { code, plan } = await buildSettingsPatch(labs, { built: ["usage", "quick-actions"], buildInfo: RELEASE });
    const unpatched = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
    assert.equal(unpatched.internals.CheckRow(), null);
  });
});

test("the Updates tab says whether the extras work with the T3 Code build T3's updater offers", async () => {
  await withStorageAsync(async (storage) => {
    const client = (await render(RELEASE)).client();
    const { T3UpdateRow, loadUpdate } = client.internals;
    const offered = "9.9.9-nightly.20300102.7140";
    const load = (t3Check) => withFetch(updateService({ status: "none", latest: null, t3Check }).fetch, loadUpdate);
    const facts = (broken) => ({
      ...{ offered, installed: "2.4.0", newer: [], soon: false },
      current: { version: "2.4.0", ok: broken.length === 0, broken },
    });
    const said = () => {
      const row = T3UpdateRow();
      return row && [row.props.title, row.props.description.props.children, row.props.description.props.className];
    };
    assert.equal(said(), null, "nothing known yet");
    await load(facts([]));
    assert.deepEqual(said(), ["T3 Code build 7140", "Works with your T3 Code Extras.", undefined]);
    await load(facts(["quick-actions"]));
    assert.deepEqual(said(), [
      "T3 Code build 7140",
      "Wait with this update: Quick actions don't work on it yet.",
      "t3x-x-warn",
    ]);
    for (const odd of [undefined, null, "x", { offered: 5 }]) {
      await load(odd);
      assert.equal(said(), null, JSON.stringify(odd));
    }
    await load(facts([]));
    storage.set("t3code-extras:features:v1", JSON.stringify({ "update-notice": false }));
    const off = (await render(RELEASE)).client();
    await withFetch(
      updateService({ status: "none", latest: null, t3Check: facts([]) }).fetch,
      off.internals.loadUpdate,
    );
    assert.equal(off.internals.T3UpdateRow(), null, "switched off");
  });
});
