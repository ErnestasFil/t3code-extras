// T3 Code's real, patched Usage page in headless Chrome, with made-up machines whose answers arrive when
// the test says so, and a log of what is on the page in every frame. For test/app/usage-projects-frames
// and for the pictures in the docs.
//
// The page is T3's own route component with T3's React, chart, styles and stores. Made up are only the
// list of machines and their answers: the two stores the page reads them from are replaced in the served
// copy of the chunk. Nothing of T3's app starts, no window opens, and Chrome gets a throwaway profile.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { applyEdits, isIdentifier, isMember, parseModule, walk } from "../../src/ast.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { usageFeature } from "../../src/features/usage/index.mjs";
import { buildUsageProjectsPatch } from "../../src/features/usage-projects/index.mjs";
import { MARKER, VERSION } from "../../src/features/usage-projects/locate-service.mjs";
import { madeUpUsage } from "./made-up-usage.js";

export const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const hasChrome = () => fs.existsSync(CHROME);

const CLIENT = path.posix.dirname(CLIENT_ASSETS);
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" };

// The feature "usage" reads T3's settings through this: the accounts of a provider are there.
function withMadeUpSettings(code) {
  const changed = code.replace(
    /get useSettings\(\)\{return ([\w$]+)\}/,
    "get useSettings(){return globalThis.__madeUp.useSettings??=globalThis.__madeUp.settings($1)}",
  );
  if (changed === code) throw new Error("test page: the settings not found");
  return changed;
}

// The chunk with the page's stores replaced: `import { x as B }` becomes `import { x as B$ }` and
// `var B = globalThis.__madeUp.server(B$, tools)`.
function withMadeUpStores(code) {
  const ast = parseModule(code);
  const objectOf = (property) => {
    const names = new Set();
    walk.full(ast, (node) => {
      if (isMember(node, property) && isIdentifier(node.object)) names.add(node.object.name);
    });
    const imported = [...names].filter((name) => specifierOf(name));
    if (imported.length !== 1) throw new Error(`test page: ${property} found on ${imported.join(", ") || "nothing"}`);
    return imported[0];
  };
  const imports = ast.body.filter((node) => node.type === "ImportDeclaration");
  const specifierOf = (name) => imports.flatMap((node) => node.specifiers).find((s) => s.local.name === name);
  // family((key) => make((get) => { ... get(X.presentationsAtom) ... }))
  let make = null;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (!isMember(node, "presentationsAtom")) return;
    const call = ancestors.findLast(
      (a) =>
        a.type === "CallExpression" && isIdentifier(a.callee) && a.arguments[0]?.type === "ArrowFunctionExpression",
    );
    if (call && specifierOf(call.callee.name)) make = call.callee.name;
  });
  if (!make) throw new Error("test page: Atom.make not found");
  const stores = {
    server: objectOf("usageModelFilterAtom"),
    presentations: objectOf("presentationsAtom"),
    sessions: objectOf("sessionStateAtom"),
  };
  const edits = Object.values(stores).map((name) => {
    const { local } = specifierOf(name);
    return { start: local.start, end: local.end, text: `${name}$real` };
  });
  const at = imports.at(-1).end;
  const text = Object.entries(stores)
    .map(([kind, name]) => `var ${name}=globalThis.__madeUp.${kind}(${name}$real,${make});`)
    .join("");
  return applyEdits(code, [...edits, { start: at, end: at, text: `\n${text}\n` }]);
}

// T3's main chunk starts the app when it is loaded. Here it hands its React root over instead.
function withoutStart(code) {
  const changed = code.replace(
    /([\w$]+)\.createRoot\(document\.getElementById\(`root`\)\)\.render\(/,
    "globalThis.__madeUp.root($1,",
  );
  if (changed === code) throw new Error("test page: T3's start not found");
  return changed;
}

export function patchedPage(archive) {
  const file = usageFeature.findTarget(archive);
  const usage = usageFeature.build(archive.readText(file), { archive }).code;
  return { file, code: buildUsageProjectsPatch(usage).code };
}

export async function openUsagePage(
  archive,
  {
    page = patchedPage(archive),
    dark = false,
    width = 1280,
    height = 1500,
    scale = 1,
    stored = {},
    machines = null,
  } = {},
) {
  const chunk = page.file.split("/").at(-1);
  const scripts = new Map([[page.file, withMadeUpSettings(withMadeUpStores(page.code))]]);
  const assets = archive.list(CLIENT_ASSETS);
  const css = assets.filter((name) => name.endsWith(".css"));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
${css.map((name) => `<link rel="stylesheet" href="/assets/${name}">`).join("\n")}
<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>
<script>for (const [key, value] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(key, value);</script>
<script>(${madeUpUsage.toString()})(${JSON.stringify({ marker: MARKER, version: VERSION })})</script>
<script type="module">
import { component } from "/assets/${chunk}";
${machines ? `globalThis.__madeUp.setMachines(${JSON.stringify(machines)});` : ""}
globalThis.__madeUp.draw(component);
</script></body></html>`;
  const missing = [];
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const send = (type, body) => {
      response.writeHead(200, { "content-type": type });
      response.end(body);
    };
    if (name === "/") return send("text/html", html);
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
    // Calls a function of made-up-usage.js in the page.
    const call = (name, ...args) =>
      evaluate(`globalThis.__madeUp.${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
    const until = Date.now() + 10_000;
    while (!(await evaluate("Boolean(globalThis.__madeUp?.isDrawn?.())"))) {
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
    return { call, evaluate, screenshot, errors, missing, close };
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
