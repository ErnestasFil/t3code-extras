// T3 Code's real Search row with the New branch button and its dialog in headless Chrome, for
// test/app/new-branch.test.mjs and the pictures in the docs.
//
// Real are T3's chunk with the patch (T3's React, row, filter button, dialog, inputs, toasts and styles)
// and the feature's main-process part, on a git repository of the test. Made up are the list of projects,
// the threads around the row, and T3's server: `launch` makes the worktree with git as T3's server does,
// and the test says how its setup goes.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { parseModule } from "../../src/ast.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { buildNewBranchPatch } from "../../src/features/new-branch/index.mjs";
import { CLIENT, ROUTE } from "../../src/features/new-branch/locate.mjs";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";
import { createNewBranchService } from "../../src/features/new-branch/service.js";
import { createPlainFiles } from "../../src/plain-files.js";
import { reviewRemindersFeature } from "../../src/features/review-reminders/index.mjs";
import { openPage, stylesheets, withoutStart } from "./t3-page.mjs";

export async function patchedPage(archive) {
  const file = reviewRemindersFeature.findTarget(archive);
  const { code, plan } = await buildNewBranchPatch(archive.readText(file), { archive });
  return { file, code: withHandles(withMadeUpServer(withoutStart(code)), plan.bindings) };
}

// The feature gets these from the page instead of T3.
const MADE_UP = [
  "useRouter",
  "useMutation",
  "makeLaunch",
  "threadCommands",
  "vcs",
  "atomRegistry",
  "draftStore",
  "providersOf",
  "applyDefaults",
  "projectSettings",
];
function withMadeUpServer(code) {
  const at = code.indexOf(`var ${CLIENT}=(`);
  const end = code.indexOf("}),{flags:", at);
  let page = code.slice(code.lastIndexOf("(()=>({", end), end);
  for (const name of MADE_UP) {
    const before = page;
    page = page.replace(`get ${name}(){return `, `get ${name}(){return globalThis.__madeUp.${name};`);
    if (page === before) throw new Error(`test page: ${name} not found`);
  }
  return code.slice(0, code.lastIndexOf("(()=>({", end)) + page + code.slice(end);
}

// Hands T3's row, its filter button and the sidebar around them over to the page.
function withHandles(code, { jsx, React }) {
  const functions = parseModule(code).body.filter((node) => node.type === "FunctionDeclaration");
  const holds = (what, text) => {
    const found = functions.filter((node) => text.test(code.slice(node.start, node.end)));
    if (found.length !== 1) throw new Error(`test page: ${what} found ${found.length}x`);
    return `${what}:${found[0].id.name}`;
  };
  const handles = [
    holds("Row", /__t3xNewBranch\.Button,\{\}/),
    holds("Filter", /\{triggerRef:[^}]*onOpenAddProject:[^}]*\}=/),
    holds("Provider", /"data-slot":`sidebar-wrapper`/),
    holds("Sidebar", /"data-slot":`sidebar`/),
    holds("Content", /\{className:[^}]*fixedHeader:[^}]*\}=/),
    holds("Group", /"data-slot":`sidebar-group`/),
  ];
  return `${code}\n;globalThis.__madeUp.handles({${handles},React:${React},jsx:${jsx},client:${CLIENT}});`;
}

// T3's toasts are drawn by a component in another chunk. The hook it reads the open thread with needs T3's
// routes: here no thread is open.
function toastsOf(archive) {
  const [file, ...more] = archive.findScripts(CLIENT_ASSETS, (source) => source.includes("`toast-viewport`"));
  const code = file && archive.readText(file);
  const name = /function ([\w$]+)\(\w\)\{(?:(?!function )[^]){0,500}`top-right`/.exec(code)?.[1];
  const openThread = /=([\w$]+)\(\),\w=\w\?\.threadRef\?\?/.exec(code)?.[1];
  if (!name || !openThread || more.length) throw new Error("test page: T3's toasts not found");
  const without = code.replace(
    `function ${openThread}(`,
    (start) => `function ${openThread}(){return null}${start.replace("(", "$real(")}`,
  );
  return [file, `${without}\n;globalThis.__madeUp.Toasts=${name};`];
}

// In the page.
function madeUpSidebar({ projects, threads, rows, width, providers }) {
  const listeners = new Set();
  let setup = null;
  let drafts = {};
  const ok = (value) => ({ _tag: "Success", value });
  const state = () => ({
    draftsByThreadKey: drafts,
    getComposerDraft: ({ threadId }) => drafts[threadId],
    getDraftSession: () => null,
  });
  const calls = {
    launch: async ({ environmentId, input }) => {
      madeUp.log.push(["launch", input]);
      const answer = await (await fetch("/made-up/launch", { method: "POST", body: JSON.stringify(input) })).json();
      if (answer.failure) return { _tag: "Failure", failure: { message: answer.failure } };
      const { threadId: id, projectId, title, workspaceStrategy: how } = input;
      threads = [...threads, { id, environmentId, projectId, title, branch: how.branch, worktreePath: answer.path }];
      madeUp.client.sync(projects, threads);
      return ok({ threadId: id });
    },
    createWorktree: async ({ input }) => {
      madeUp.log.push(["createWorktree", input]);
      const answer = await (await fetch("/made-up/worktree", { method: "POST", body: JSON.stringify(input) })).json();
      return answer.failure ? { _tag: "Failure", failure: { message: answer.failure } } : ok({ worktree: answer });
    },
    startTurn: async ({ input }) => (madeUp.log.push(["startTurn", input]), ok({})),
    updateMetadata: async ({ input }) => (madeUp.log.push(["rename", input]), ok({})),
  };
  const router = { state: { matches: [{ params: {} }] }, navigate: async (to) => void madeUp.log.push(["open", to]) };
  const madeUp = (globalThis.__madeUp = {
    log: [],
    useRouter: () => router,
    useMutation: (name) => calls[name],
    makeLaunch: () => "launch",
    threadCommands: { startTurn: "startTurn", updateMetadata: "updateMetadata" },
    vcs: { createWorktree: "createWorktree", worktreeSetup: (key) => key },
    atomRegistry: {
      subscribe: (_atom, listener) => (listeners.add(listener), listener(ok(setup)), () => listeners.delete(listener)),
    },
    draftStore: { getState: state, setState: (changes) => (drafts = changes.draftsByThreadKey ?? drafts) },
    applyDefaults: ({ threadId }) =>
      (drafts = {
        ...drafts,
        [threadId]: {
          activeProvider: "codex",
          modelSelectionByProvider: { codex: { instanceId: "codex", model: providers[0].models[0].slug } },
        },
      }),
    providersOf: () => providers,
    setProviders: (next) => void (providers = next),
    projectSettings: () => ({ defaultRuntimeMode: "full-access" }),
    setup(next) {
      setup = next;
      for (const listener of [...listeners]) listener(ok(next));
    },
    handles: (own) => (Object.assign(madeUp, own), madeUp.app && madeUp.show()),
    root: (ReactDOM, element) => (Object.assign(madeUp, { ReactDOM, app: element }), madeUp.Row && madeUp.show()),
    show() {
      const { ReactDOM, app: element, client, Row, Filter } = madeUp;
      const { jsx } = madeUp.jsx;
      client.sync(projects, threads);
      const none = () => {};
      const filter = jsx(Filter, {
        triggerRef: { current: null },
        environments: [{ environmentId: "local", label: "Demo" }],
        excludedEnvironmentIds: new Set(),
        scopeGroups: [],
        scopedProjectGroups: [],
        projectScopeKeys: [],
        showProjectEnvironments: false,
        primaryEnvironmentId: "local",
        environmentMachineById: new Map(),
        keybindings: [],
        onChangeEnvironmentFilter: none,
        onSetProjectScopeKeys: none,
        onToggleProjectScopeKey: none,
        onOpenProjectSettings: none,
        onOpenAddProject: none,
      });
      const row = jsx(Row, {
        hasProjects: true,
        projectScope: filter,
        onNewThread: none,
        newThreadDisabled: false,
        searchInputRef: { current: null },
        searchQuery: "",
        onSearchQueryChange: none,
        onSearchFocus: none,
        onSearchKeyDown: none,
        isSearching: false,
        searchResultKeys: [],
        searchHighlight: { getState: () => ({}), getInitialState: () => ({}), subscribe: () => none },
        onClearSearch: none,
      });
      const line = ({ title, time, muted }) =>
        jsx(
          "div",
          {
            className: "flex items-center gap-2 text-sm",
            style: { height: 32, padding: "0 8px", color: muted ? "var(--sidebar-muted-foreground)" : undefined },
            children: [
              jsx("span", { className: "min-w-0 flex-1 truncate", children: title }, "title"),
              time && jsx("span", { className: "text-xs text-muted-foreground", children: time }, "time"),
            ],
          },
          title,
        );
      const { Provider, Sidebar, Content, Group, Toasts } = madeUp;
      const sidebar = jsx(Provider, {
        style: { "--sidebar-width": `${width}px` },
        children: jsx(Sidebar, {
          collapsible: "none",
          className: "border-r border-border",
          style: { height: "100vh" },
          children: jsx(Content, {
            fixedHeader: jsx(Group, { className: "z-[1]", children: row }),
            children: jsx(Group, { children: rows.map(line) }),
          }),
        }),
      });
      // T3's own shell (texts, toasts), with the sidebar alone in place of the routes.
      const inPlace = (outer, children) => ({ ...outer, props: { ...outer.props, children } });
      const app = element.props.children;
      function Shell() {
        const outer = app.type(app.props);
        const inner = outer.props.children;
        const [, routes] = inner.props.children;
        return inPlace(outer, inPlace(inner, inPlace(routes.type(routes.props), jsx(Toasts, { children: sidebar }))));
      }
      ReactDOM.createRoot(document.getElementById("root")).render({ ...element, type: Shell, props: {} });
    },
    isDrawn: () => document.querySelector("[data-t3code-extras-new-branch-button]") !== null,
  });
}

const run = promisify(execFile);

// As T3's server describes the models: the reasoning is an option of its own per provider.
const reasoning = (id, ...levels) => ({
  optionDescriptors: [
    { id, label: "Reasoning", type: "select", options: levels },
    { id: "fastMode", label: "Fast Mode", type: "boolean" },
  ],
});
const LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High", isDefault: true },
];
const CLAUDE = reasoning("effort", ...LEVELS, { id: "xhigh", label: "Extra High" });
export const PROVIDERS = [
  {
    instanceId: "codex",
    displayName: "Codex",
    models: [
      { slug: "gpt-6", name: "GPT-6", capabilities: reasoning("reasoningEffort", ...LEVELS) },
      { slug: "gpt-6-mini", name: "GPT-6 mini" },
    ],
  },
  {
    instanceId: "claude-work",
    displayName: "Claude Work",
    models: [
      { slug: "opus", name: "Opus 5", capabilities: CLAUDE },
      { slug: "sonnet", name: "Sonnet 5", capabilities: CLAUDE },
      { slug: "haiku", name: "Haiku 5" },
    ],
  },
  { instanceId: "claude-home", displayName: "Claude Home", enabled: false, models: [{ slug: "opus", name: "Opus 5" }] },
];

// `root`: the project's git checkout; `env`: git's environment. Worktrees are made next to it.
export async function openNewBranchPage(
  archive,
  { page, root, env, projects, threads = [], rows = [], stored = {}, sidebar = 256, providers = PROVIDERS, ...size },
) {
  const git = async (...args) => (await run("git", ["-C", root, ...args], { env })).stdout.trim();
  const host = { process: { env }, Response, Request, URL };
  const service = createNewBranchService(
    createRequire(import.meta.url),
    { route: ROUTE },
    host,
    createNewBranchRules,
    createPlainFiles,
  );
  const handler = service.protocolHandler(() => new Response("not there", { status: 404 }));
  const folderOf = (branch) => path.join(path.dirname(root), "worktrees", branch.replaceAll("/", "-"));
  const server = {
    async launch({ workspaceStrategy: how }) {
      if (how.type !== "worktree") return { path: how.worktreePath ?? null };
      const folder = folderOf(how.branch);
      await git("worktree", "add", "--quiet", "--no-track", "-b", how.branch, folder, how.baseRef);
      return { path: folder };
    },
    async worktree({ refName, newRefName }) {
      const branch = newRefName ?? refName;
      const folder = folderOf(branch);
      await git("worktree", "add", "--quiet", ...(newRefName ? ["-b", newRefName] : []), folder, refName);
      return { path: folder, refName: branch };
    },
  };
  const read = async (request) => {
    let text = "";
    for await (const part of request.setEncoding("utf8")) text += part;
    return text;
  };
  async function reply(request, response, name) {
    const body = await read(request);
    const send = (status, text) => (
      response.writeHead(status, { "content-type": "application/json" }),
      response.end(text)
    );
    if (name.startsWith("/made-up/")) {
      const answer = await server[name.slice("/made-up/".length)](JSON.parse(body)).catch((error) => ({
        failure: (error.stderr || error.message).trim(),
      }));
      return send(200, JSON.stringify(answer));
    }
    // As T3's app protocol hands it over.
    const headers = { "content-type": "application/json", "x-t3code-extras": request.headers["x-t3code-extras"] ?? "" };
    const answer = await handler(new Request(`t3code://app${name}`, { method: "POST", headers, body }));
    send(answer.status, await answer.text());
  }
  const scripts = new Map([[page.file, page.code], toastsOf(archive)]);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
${stylesheets(archive)}
<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>
<script>for (const [key, value] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(key, value);</script>
<script>(${madeUpSidebar.toString()})(${JSON.stringify({ projects, threads, rows, width: sidebar, providers })})</script>
<script type="module" src="/assets/${page.file.split("/").at(-1)}"></script></body></html>`;
  const own = await openPage(archive, {
    html,
    scripts,
    isDrawn: "globalThis.__madeUp?.isDrawn?.()",
    answer(request, response, name) {
      if (request.method !== "POST") return false;
      reply(request, response, name).catch((error) => (response.writeHead(500), response.end(String(error))));
      return true;
    },
    ...size,
  });
  const { evaluate, send } = own;
  const call = (name, ...args) =>
    evaluate(`globalThis.__madeUp.${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
  // Real key presses and clicks, so focus and T3's own handlers take part.
  const press = async (key) => {
    const event = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, Tab: 9, End: 35 }[key] };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  const type = (text) => send("Input.insertText", { text });
  // `find`: an expression for the element.
  const click = async (find, { times = 1 } = {}) => {
    const { x, y } = await evaluate(
      `(() => { const b = (${find}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
    );
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (let i = 1; i <= times; i++)
      for (const kind of ["mousePressed", "mouseReleased"])
        await send("Input.dispatchMouseEvent", { type: kind, x, y, button: "left", clickCount: i });
  };
  const until = async (expression, what = expression) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((done) => setTimeout(done, 30)))
      if (await evaluate(`Boolean(${expression})`)) return;
    throw new Error(`waited too long for: ${what}\n${await evaluate("document.body.innerText")}\n${own.errors}`);
  };
  return { ...own, call, press, type, click, until, git };
}
