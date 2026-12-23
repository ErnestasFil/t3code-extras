// Self-tests of the patched files. `apply` writes nothing unless they pass.
//
// selfTestService runs the emitted main-process code with a fake GitHub and no real processes, and
// checks that T3 Code's own requests still reach its handler. selfTestNotice runs the emitted
// sidebar client with stand-ins for React and T3's components and checks what it shows and sends.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { REPOSITORY } from "../../repository.mjs";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT, OPEN_EVENT, ROUTE, SERVICE } from "./locate.mjs";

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

export const appRequest = (action, { method = "GET", headers = { "x-t3code-extras": "1" } } = {}) =>
  new Request(`${ORIGIN}${ROUTE}${action}`, { method, headers });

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

export async function selfTestService(patchedSource, { version }) {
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
async function withPage(fn) {
  const saved = {
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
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
    if (saved.localStorage) Object.defineProperty(globalThis, "localStorage", saved.localStorage);
    else delete globalThis.localStorage;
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
  return report;
}
