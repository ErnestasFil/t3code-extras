// Self-tests of the patched files. `apply` writes nothing unless they pass.
//
// selfTestService runs the emitted main-process code with a fake GitHub and no real processes, and
// checks that T3 Code's own requests still reach its handler. selfTestNotice runs the emitted
// sidebar client with stand-ins for React and T3's components and checks what it shows and sends,
// selfTestT3Update what it says and asks before a T3 Code update.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { REPOSITORY, T3_CHECK } from "../../repository.mjs";
import { isIdentifier, parseModule, walk } from "../../ast.mjs";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT, DESCRIPTION_ID, OPEN_EVENT, ROUTE, SERVICE } from "./locate.mjs";

const ORIGIN = "t3code://app";

// ---- the main process
// A GitHub release as the API returns it.
export function fakeRelease(version, { repository = REPOSITORY } = {}) {
  const download = (name) => `https://github.com/${repository}/releases/download/v${version}/${name}`;
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/${repository}/releases/tag/v${version}`,
    draft: false,
    prerelease: false,
    published_at: "2026-01-02T03:04:05Z",
    body: `## What's new\n\n- Docs: made-up change for ${version} (#1)`,
    assets: ["t3code-extras.mjs", "t3code-extras.mjs.sha256", "install.sh"].map((name) => ({
      name,
      browser_download_url: download(name),
    })),
  };
}

export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// What the service gets from T3 Code's main process: `fetch` answers from `routes` (url -> Response
// or a function returning one; a missing url throws like being offline), a temp folder as
// ~/.t3code-extras, a child_process that records calls instead of running anything, and an
// electron whose app records relaunch() and quit() instead of quitting.
export function fakeMainProcess({ routes = {}, home, run = () => ({ error: new Error("not found") }) } = {}) {
  const realRequire = createRequire(import.meta.url);
  const calls = { fetch: [], exec: [], app: [] };
  const electron = { app: { relaunch: () => calls.app.push("relaunch"), quit: () => calls.app.push("quit") } };
  const childProcess = {
    execFile(file, args, options, callback) {
      calls.exec.push({ file, args, options });
      Promise.resolve()
        .then(() => run(file, args, options))
        .then(
          ({ error = null, stdout = "", stderr = "" } = {}) => callback(error, stdout, stderr),
          (error) => callback(error, "", ""),
        );
    },
  };
  const host = {
    fetch: async (url) => {
      calls.fetch.push(String(url));
      const route = routes[url];
      if (!route) throw new TypeError("fetch failed");
      return typeof route === "function" ? route() : route.clone();
    },
    process: {
      env: { T3CODE_EXTRAS_HOME: home, T3CODE_EXTRAS_GH_FOLDERS: "", PATH: "" },
      pid: 1,
      execPath: "/fake/T3 Code",
    },
    setTimeout,
    clearTimeout,
    Response,
  };
  const require = (name) =>
    name === "node:child_process" ? childProcess : name === "electron" ? electron : realRequire(name);
  return { host, require, calls };
}

export const apiUrl = (repository = REPOSITORY) => `https://api.github.com/repos/${repository}/releases?per_page=20`;

// The T3 nightly check's public record, as the API returns it. A result: [T3 build, release, ...problems].
export const recordUrl = (repository = REPOSITORY) =>
  `https://api.github.com/repos/${repository}/commits/${T3_CHECK.commit}/check-runs?check_name=${encodeURIComponent(T3_CHECK.name)}`;
export const fakeRecord = (results, { trouble = null, ...changes } = {}) => ({
  total_count: 1,
  check_runs: [
    {
      id: 1,
      name: T3_CHECK.name,
      app: { slug: "github-actions" },
      output: {
        text: JSON.stringify({
          schema: 1,
          results: results.map(([t3, extras, ...broken]) => ({
            t3,
            extras,
            ok: broken.length === 0,
            broken: broken.map((feature) => ({ feature, title: "Demo", reason: "made up" })),
          })),
          trouble,
        }),
      },
      ...changes,
    },
  ],
});
export const T3_OFFERED = "9.9.9-nightly.20300102.7140";

export const appRequest = (action, { method = "GET", headers = { "x-t3code-extras": "1" }, body } = {}) =>
  new Request(`${ORIGIN}${ROUTE}${action}`, { method, headers, body });

export function loadService(patchedSource, fake) {
  return evaluatePrelude(
    patchedSource,
    SERVICE,
    new Map([
      ["require", fake.require],
      ["globalThis", fake.host],
    ]),
  );
}

// The methods of our object that the patched file calls.
function calledMethods(patchedSource, name) {
  const methods = [];
  walk.full(parseModule(patchedSource), (node) => {
    if (node.type === "CallExpression" && isIdentifier(node.callee.object, name))
      methods.push(node.callee.property.name);
  });
  return methods;
}

// `menu`: T3's native question before an update is patched too.
export async function selfTestService(patchedSource, { version, menu = false }) {
  const report = [];
  assert.match(patchedSource, new RegExp(`${SERVICE}\\.protocolHandler\\((async )?(function|\\()`));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-selftest-"));
  try {
    const newer = version.replace(/^(\d+)\./, (_, major) => `${Number(major) + 1}.`);
    const original = [];
    const t3Handler = (request) => {
      original.push(request.url);
      return Promise.resolve(new Response("index"));
    };

    // T3 Code's own requests are untouched.
    let fake = fakeMainProcess({ home, routes: { [apiUrl()]: jsonResponse([fakeRelease(newer)]) } });
    let handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    assert.equal(await (await handler(new Request(`${ORIGIN}/assets/main.js`))).text(), "index");
    assert.deepEqual(original, [`${ORIGIN}/assets/main.js`]);
    assert.equal((await handler(appRequest("status", { headers: {} }))).status, 403, "needs the page's header");
    assert.equal(
      (await handler(appRequest("status", { headers: { "x-t3code-extras": "1", origin: "https://example.com" } })))
        .status,
      403,
      "other origins are refused",
    );
    assert.deepEqual(fake.calls.fetch, [], "nothing is checked for T3's own or refused requests");
    report.push("T3 Code's app protocol: ok");

    // A newer release; the answer is cached.
    let status = await (await handler(appRequest("status"))).json();
    assert.equal(status.status, "available");
    assert.equal(status.latest, newer);
    assert.equal(status.current, version);
    await handler(appRequest("status"));
    assert.deepEqual(fake.calls.fetch, [apiUrl()], "checked once, then cached");
    assert.equal(status.notes?.[0]?.version, newer, "with the release's notes");
    assert.deepEqual(fake.calls.exec, [], "nothing is installed by itself unless that is switched on");
    assert.equal(status.auto?.on, false);
    report.push("update check: ok");

    // Check now: past the cache, then not again within 30 seconds.
    const checkNow = async () => (await handler(appRequest("check", { method: "POST" }))).json();
    assert.equal((await checkNow()).checkNow, "checked");
    assert.equal(fake.calls.fetch.length, 2, "asked GitHub again");
    assert.equal((await checkNow()).checkNow, "too-soon");
    assert.equal(fake.calls.fetch.length, 2);
    report.push("check now: ok");

    // T3's updater offers a build: the record says what works on it; one anonymous request.
    assert.equal((await (await handler(appRequest("status"))).json()).t3Check, null, "nothing offered, nothing read");
    fake = fakeMainProcess({
      home,
      routes: { [recordUrl()]: jsonResponse(fakeRecord([[T3_OFFERED, version, "quick-actions"]])) },
    });
    let service = loadService(patchedSource, fake);
    handler = service.protocolHandler(t3Handler);
    status = await (await handler(appRequest(`status?offered=${T3_OFFERED}`))).json();
    assert.deepEqual(fake.calls.fetch, [recordUrl()]);
    assert.deepEqual(status.t3Check?.current, { version, ok: false, broken: ["quick-actions"] });
    const note = JSON.stringify({ version: T3_OFFERED, text: "Demo: wait" });
    assert.equal((await handler(appRequest("t3-note", { method: "POST", body: note }))).status, 200);
    assert.equal(service.installDetail("Restart now?", T3_OFFERED), "Restart now?\n\nDemo: wait");
    assert.equal(service.installDetail("Restart now?", "9.9.9"), "Restart now?", "only for the build it is about");
    assert.equal(calledMethods(patchedSource, SERVICE).filter((name) => name === "installDetail").length, menu ? 1 : 0);
    fs.rmSync(path.join(home, "t3-check.json"), { force: true });
    fake = fakeMainProcess({ home });
    service = loadService(patchedSource, fake);
    status = await (await service.protocolHandler(t3Handler)(appRequest(`status?offered=${T3_OFFERED}`))).json();
    assert.equal(status.t3Check, null, "without the record: nothing is said");
    report.push("the T3 Code build offered: ok");

    // Offline (a fresh cache): nothing to show, no error.
    fs.rmSync(path.join(home, "update-check.json"), { force: true });
    fake = fakeMainProcess({ home });
    handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    status = await (await handler(appRequest("status"))).json();
    assert.equal(status.status, "none");
    assert.deepEqual(fake.calls.exec, [], "no process is started while checking without gh");
    report.push("offline: ok");

    // Restart: refused while no installed update waits for it; then relaunch() and quit(), after
    // the answer.
    assert.equal((await handler(appRequest("restart", { method: "POST" }))).status, 409, "nothing to restart for");
    assert.equal((await handler(appRequest("restart"))).status, 404, "POST only");
    fs.writeFileSync(path.join(home, "t3code-extras.mjs"), `#!/usr/bin/env node\n// T3 Code Extras ${newer} (x). \n`);
    assert.equal((await handler(appRequest("restart", { headers: {}, method: "POST" }))).status, 403);
    status = await (await handler(appRequest("restart", { method: "POST" }))).json();
    assert.equal(status.status, "restarting");
    assert.deepEqual(fake.calls.app, [], "the answer goes out before the quit");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(fake.calls.app, ["relaunch", "quit"]);
    report.push("restart: ok");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  return report;
}

// ---- the sidebar
const jsx = (type, props, key) => ({ type, props, key });
const component = (name) => Object.defineProperty(function () {}, "name", { value: name });

export const fakeReact = {
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useRef: (current) => ({ current }),
  Component: class {
    constructor(props) {
      this.props = props;
    }
  },
};

export function pageStubs(bindings) {
  const stubs = new Map([
    [bindings.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [bindings.React, fakeReact],
    [bindings.Item, component("Item")],
    [bindings.Icon, component("Icon")],
    [bindings.Button, component("Button")],
  ]);
  for (const [part, name] of Object.entries(bindings.Dialog)) stubs.set(name, component(`Dialog.${part}`));
  if (bindings.toasts) stubs.set(bindings.toasts, { add: () => {} });
  if (bindings.Tooltip)
    for (const [part, name] of Object.entries(bindings.Tooltip)) stubs.set(name, component(`Tooltip.${part}`));
  return stubs;
}

// Every element in a tree of { type, props } (also elements passed as props, e.g. `render`).
export function elements(node, out = []) {
  if (Array.isArray(node)) for (const child of node) elements(child, out);
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    for (const value of Object.values(node.props ?? {})) elements(value, out);
  }
  return out;
}
export const typeName = (element) => (typeof element.type === "string" ? element.type : element.type?.name);
export const textOf = (node) =>
  elements(node)
    .flatMap((e) => [e.props.children].flat())
    .filter((c) => typeof c === "string")
    .join(" ");

// Timers the client starts (the re-check after a restart) are cleared when the page goes, so they
// can't fire later into another test's fetch.
export async function withPage(fn) {
  const saved = {
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    desktopBridge: Object.getOwnPropertyDescriptor(globalThis, "desktopBridge"),
  };
  const timers = new Set();
  globalThis.setTimeout = (...args) => {
    const timer = saved.setTimeout(...args);
    timers.add(timer);
    return timer;
  };
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    return await fn(data);
  } finally {
    for (const timer of timers) clearTimeout(timer);
    globalThis.setTimeout = saved.setTimeout;
    globalThis.fetch = saved.fetch;
    for (const name of ["localStorage", "desktopBridge"])
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
  }
}

export async function selfTestNotice(patchedSource, plan) {
  const report = [];
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one indicator in the sidebar's update widget");
  report.push(`emitted code: ${inserted} inserted indicator wired correctly`);
  await withPage(async (storage) => {
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    const { Notice, Dialog, setState, refresh, install } = client.internals;
    assert.equal(Notice({}), null, "nothing before the main process answered");

    // Answers that aren't the service's (T3's index page) are ignored.
    globalThis.fetch = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
    await refresh();
    assert.equal(Notice({}), null);

    const available = { status: "available", current: "1.0.0", latest: "1.1.0", machine: "Mac", url: null };
    setState(available);
    const item = Notice({});
    assert.equal(typeName(item), "Item");
    assert.equal(item.props["data-sidebar-update"], "", "styled as a sidebar update item");
    const icon = elements(item).find((e) => typeName(e) === "Icon");
    assert.equal(icon?.props.status, "available", "T3's update icon");
    assert.match(
      textOf(item) + (elements(item).find((e) => e.type === "button")?.props["aria-label"] ?? ""),
      /v1\.1\.0 available/,
    );

    // The dialog: Cancel and Update; Update asks the main process to install.
    const dialog = Dialog({ open: true, onOpenChange: () => {}, s: available });
    assert.equal(typeName(dialog), "Dialog.Root");
    const parts = new Set(elements(dialog).map(typeName));
    for (const part of ["Dialog.Popup", "Dialog.Header", "Dialog.Title", "Dialog.Footer", "Dialog.Close"])
      assert.ok(parts.has(part), `uses T3's ${part}`);
    assert.match(textOf(dialog), /Update t3code-extras\?/);
    assert.match(textOf(dialog), /restart/);
    const update = elements(dialog).find((e) => typeName(e) === "Button" && e.props.children === "Update");
    assert.ok(update, "an Update button");
    const sent = [];
    globalThis.fetch = async (url, options) => {
      sent.push({ url, method: options.method, header: options.headers["x-t3code-extras"] });
      return new Response(JSON.stringify({ t3codeExtrasUpdate: 1, ...available, status: "restart" }), {
        headers: { "content-type": "application/json" },
      });
    };
    update.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(sent, [{ url: `${ROUTE}install`, method: "POST", header: "1" }]);

    // What's new: the notes of the releases it brings, as text, links only to this repository.
    const notes = [
      {
        version: "1.1.0",
        url: `https://github.com/${REPOSITORY}/releases/tag/v1.1.0`,
        publishedAt: null,
        body: "## What's new\n\n- Docs: a made-up change (#9) <b>x</b> [elsewhere](https://example.com)",
      },
    ];
    const whatsNew = client.internals.WhatsNew({ s: { ...available, notes } });
    assert.match(textOf(whatsNew), /What's new in v1\.1\.0/);
    assert.deepEqual(
      elements(whatsNew)
        .filter((e) => e.type === "a")
        .map((e) => e.props.href),
      [`https://github.com/${REPOSITORY}/pull/9`],
    );
    assert.doesNotMatch(textOf(whatsNew), /<b>|example\.com/);
    const restart = Notice({});
    assert.equal(elements(restart).find((e) => typeName(e) === "Icon")?.props.status, "downloaded");
    const restartDialog = Dialog({ open: true, onOpenChange: () => {}, s: client.internals.getState() });
    assert.ok(!elements(restartDialog).some((e) => e.props.children === "Update"), "nothing more to install");
    assert.match(textOf(restartDialog), /stops running agents/, "warns before restarting");
    const restartButton = elements(restartDialog).find(
      (e) => typeName(e) === "Button" && e.props.children === "Restart T3 Code",
    );
    assert.ok(restartButton, "a Restart T3 Code button");
    sent.length = 0;
    globalThis.fetch = async (url, options) => {
      sent.push({ url, method: options.method, header: options.headers["x-t3code-extras"] });
      return new Response(JSON.stringify({ t3codeExtrasUpdate: 1, ...available, status: "restarting" }), {
        headers: { "content-type": "application/json" },
      });
    };
    restartButton.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(sent, [{ url: `${ROUTE}restart`, method: "POST", header: "1" }]);
    assert.equal(client.internals.getState().status, "restarting");
    report.push("indicator and dialog: ok");

    // The extras settings' "v… available" asks for the dialog with a cancelable window event.
    setState(available);
    const ask = new Event(OPEN_EVENT, { cancelable: true });
    let opened = false;
    assert.equal(
      client.internals.answerOpen(ask, () => (opened = true)),
      true,
      "the dialog opens for the event",
    );
    assert.ok(opened && ask.defaultPrevented, "and the sender learns it was handled");
    assert.equal(
      client.internals.answerOpen(ask, () => {}),
      false,
      "only one notice answers",
    );
    assert.match(patchedSource, new RegExp(`"openEvent":"${OPEN_EVENT}"`), "the event name is baked in");
    report.push("opened from the extras settings: ok");

    // A failed install is shown, and can be tried again.
    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    setState(available);
    await install();
    assert.equal(client.internals.getState().status, "failed");
    assert.match(textOf(Dialog({ open: true, onOpenChange: () => {}, s: client.internals.getState() })), /Could not/);

    // Switched off: nothing.
    storage.set("t3code-extras:features:v1", JSON.stringify({ "update-notice": false }));
    const off = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings));
    off.internals.setState(available);
    assert.equal(off.internals.Notice({}), null, "switched off");
    report.push("failures and switch: ok");
  });
  if (plan.t3Update) report.push(...(await selfTestT3Update(patchedSource, plan)));
  return report;
}

// T3's desktop bridge, as far as the client asks it, with an update downloaded.
export const fakeUpdater = (changes = {}) => {
  const listeners = new Set();
  const updater = {
    state: {
      enabled: true,
      status: "downloaded",
      currentVersion: "9.9.9-nightly.20300101.7100",
      availableVersion: T3_OFFERED,
      downloadedVersion: T3_OFFERED,
      ...changes,
    },
    listeners,
    set(next) {
      updater.state = { ...updater.state, ...next };
      for (const listener of [...listeners]) listener(updater.state);
    },
    bridge: {
      getUpdateState: async () => updater.state,
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  return updater;
};
export const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

async function selfTestT3Update(patchedSource, plan) {
  // T3's functions and elements go through ours, once each.
  const calls = calledMethods(patchedSource, CLIENT).sort();
  const optional = [plan.t3Update.confirm ? "confirming" : null, calls.includes("notes") ? "notes" : null];
  assert.deepEqual(calls, ["installing", "mark", "tip", ...optional.filter(Boolean)].sort());

  await withPage(async () => {
    globalThis.desktopBridge = fakeUpdater().bridge;
    const version = "1.0.0";
    let broken = ["quick-actions"];
    globalThis.fetch = async () =>
      jsonResponse({
        t3codeExtrasUpdate: 1,
        status: "none",
        t3Check: {
          offered: T3_OFFERED,
          installed: version,
          current: { version, ok: broken.length === 0, broken },
          newer: [],
          soon: false,
        },
      });
    const stubs = pageStubs(plan.bindings);
    stubs.set(plan.bindings.React, { ...fakeReact, useEffect: (effect) => void effect() });
    const client = evaluatePrelude(patchedSource, CLIENT, stubs);
    const { Question, QuestionDialog, Line, Dot, getQuestion, start, stop, refresh } = client.internals;
    const did = [];
    const install = (build = T3_OFFERED) =>
      client.installing(build, async () => (did.push(build), true), false).then((result) => did.push(result));

    // Nothing known yet: T3's install runs as it is.
    Question({});
    await install();
    assert.deepEqual(did.splice(0), [T3_OFFERED, true]);

    start();
    try {
      await settled();
      assert.match(textOf(Line({})), /^Wait with this update: Quick actions/);
      assert.ok(Dot({}), "a dot on T3's button");
      assert.ok(elements(Question({})).some((e) => e.props.id === DESCRIPTION_ID && e.props.hidden));
      for (const [method, own] of [
        ["mark", "icon"],
        ["tip", "text"],
        ["notes", "text"],
      ])
        assert.equal(client[method](own).props.children[0], own, `${method} keeps T3's own`);

      // Asked first: "Wait for the fix" installs nothing, "Update anyway" goes on.
      for (const [label, expected] of [
        ["Wait for the fix", [false]],
        ["Update anyway", [T3_OFFERED, true]],
      ]) {
        const waiting = install();
        await settled();
        assert.deepEqual(did, [], "nothing happens before the answer");
        const dialog = QuestionDialog({ verdict: getQuestion().verdict });
        assert.match(textOf(dialog), /Update T3 Code now\?/);
        elements(dialog)
          .find((e) => typeName(e) === "Button" && e.props.children === label)
          .props.onClick();
        await waiting;
        assert.deepEqual(did.splice(0), expected, label);
        assert.equal(getQuestion(), null);
      }

      // It works: no question.
      broken = [];
      await refresh();
      assert.match(textOf(Line({})), /^Works with/);
      assert.equal(Dot({}), null);
      await install();
      assert.deepEqual(did, [T3_OFFERED, true]);
    } finally {
      stop();
    }
  });
  return ["before a T3 Code update: ok"];
}
