// A page of T3 Code's own chunks in headless Chrome, for the tests in test/app and the pictures in the docs.
// The chunks come from the archive; T3's app itself is not started, no window opens and Chrome gets a
// throwaway profile.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const hasChrome = () => fs.existsSync(CHROME);

const CLIENT = path.posix.dirname(CLIENT_ASSETS);
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" };

export const stylesheets = (archive) =>
  archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => `<link rel="stylesheet" href="/assets/${name}">`)
    .join("\n");

// T3's main chunk starts the app when it is loaded. Here it hands its React root over instead.
export function withoutStart(code) {
  const changed = code.replace(
    /([\w$]+)\.createRoot\(document\.getElementById\(`root`\)\)\.render\(/,
    "globalThis.__madeUp.root($1,",
  );
  if (changed === code) throw new Error("test page: T3's start not found");
  return changed;
}

// `scripts`: chunks served instead of the archive's, by their path. `isDrawn`: an expression that is true
// once the page can be used. `answer(request, response, name)`: true if it answers a request itself.
export async function openPage(
  archive,
  { html, scripts, isDrawn, answer, dark = false, width = 1280, height = 1500, scale = 1 },
) {
  const missing = [];
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const send = (type, body) => {
      response.writeHead(200, { "content-type": type });
      response.end(body);
    };
    if (name === "/") return send("text/html", html);
    if (answer?.(request, response, name)) return;
    const file = `${CLIENT}${name}`;
    try {
      if (!archive.has(file)) throw new Error("not there");
      if (/\/main-[\w-]+\.js$/.test(name) && !scripts.has(file))
        scripts.set(file, withoutStart(archive.readText(file)));
      return send(MIME[path.extname(name)] ?? "application/octet-stream", scripts.get(file) ?? archive.readText(file));
    } catch (error) {
      missing.push(`${name}: ${error.message}`);
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-usage-page-"));
  const chrome = await startChrome(profile, { width, height });
  const errors = [];
  chrome.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => errors.push(e.exception?.description ?? e.text));
  chrome.on("Runtime.consoleAPICalled", ({ type, args }) => {
    if (type === "error" || type === "warning") errors.push(args.map((a) => a.value ?? a.description).join(" "));
  });
  const close = async () => {
    await chrome.close();
    server.close();
    server.closeAllConnections();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    await chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    // T3 follows the system's appearance.
    const features = [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }];
    await chrome.send("Emulation.setEmulatedMedia", { features });
    await chrome.send("Runtime.enable");
    await chrome.send("Page.enable");
    await chrome.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
    const evaluate = async (expression) => {
      const { result, exceptionDetails: failed } = await chrome.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (failed) throw new Error(failed.exception?.description ?? failed.text);
      return result.value;
    };
    const until = Date.now() + 10_000;
    while (!(await evaluate(`Boolean(${isDrawn})`))) {
      if (Date.now() > until) throw new Error(`the page was not drawn: ${[...errors, ...missing].join("\n")}`);
      await new Promise((done) => setTimeout(done, 50));
    }
    const screenshot = async (file, clip) => {
      const { data } = await chrome.send("Page.captureScreenshot", {
        format: "png",
        ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
      });
      fs.writeFileSync(file, Buffer.from(data, "base64"));
    };
    return { send: chrome.send, evaluate, screenshot, errors, missing, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// Chrome's DevTools protocol over a pipe: no port is opened.
async function startChrome(profile, { width, height }) {
  const child = spawn(
    CHROME,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      // Nothing but the test's own server is reached.
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      "--use-mock-keychain",
      "--password-store=basic",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "--remote-debugging-pipe",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const exited = new Promise((done) => child.once("exit", done));
  const waiting = new Map();
  const listeners = new Map();
  let next = 1;
  let rest = "";
  child.stdio[4].setEncoding("utf8");
  child.stdio[4].on("data", (data) => {
    const messages = (rest + data).split("\0");
    rest = messages.pop();
    for (const message of messages.map((m) => JSON.parse(m))) {
      if (message.id) {
        const { done, fail } = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) fail(new Error(message.error.message));
        else done(message.result);
      } else for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    }
  });
  exited.then(() => {
    for (const { fail } of waiting.values()) fail(new Error("Chrome ended"));
  });
  let sessionId;
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      const id = next++;
      waiting.set(id, { done, fail });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  const { targetInfos } = await send("Target.getTargets");
  const { targetId } = targetInfos.find(({ type }) => type === "page");
  ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
  return {
    send,
    on: (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener]),
    async close() {
      child.kill();
      await exited;
    },
  };
}
