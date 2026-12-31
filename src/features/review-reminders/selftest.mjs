// Self-tests of the patched files. `apply` writes nothing unless they pass.
//
// selfTestReviewService runs the emitted main-process code with a fake gh (no process is started)
// and a made-up project folder, and checks that T3 Code's own requests still reach its handler.
// selfTestReviews runs the emitted sidebar client with stand-ins for React and T3's hooks, and
// checks what it shows and what it asks T3 to do. All data is made up.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { checkInsertedProps, evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT, ROUTE, SERVICE } from "./locate.mjs";

const ORIGIN = "t3code://app";
export const VIEWER = "dev-sam";
export const REPO = "acme/storefront";

// ---- made-up GitHub data
const iso = (time) => new Date(time).toISOString();

// A pull request as GitHub's GraphQL search returns it (the fields service.js asks for).
export function fakePullRequest({
  number = 412,
  title = "Fix checkout rounding",
  author = "dev-kim",
  requested = [VIEWER],
  teams = [],
  requestedAt,
  labels = [],
  head = "fix/checkout-rounding",
  repo = REPO,
  mine = null,
} = {}) {
  const user = (login) => ({ __typename: "User", login });
  const node = {
    id: `PR_${number}`,
    number,
    title,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    headRefName: head,
    isCrossRepository: false,
    author: { login: author },
    repository: { nameWithOwner: repo },
    labels: { nodes: labels.map((name) => ({ name })) },
    reviewRequests: {
      nodes: [...requested.map(user), ...teams.map((slug) => ({ __typename: "Team", slug }))].map((r) => ({
        requestedReviewer: r,
      })),
    },
    timelineItems: {
      nodes: requested.map((login) => ({
        __typename: "ReviewRequestedEvent",
        createdAt: requestedAt,
        requestedReviewer: user(login),
      })),
    },
  };
  if (!mine) return node;
  return {
    ...node,
    merged: false,
    mergedAt: null,
    reviewDecision: mine.decision ?? null,
    mergeable: "MERGEABLE",
    latestReviews: {
      nodes: (mine.reviews ?? []).map((r) => ({ author: { login: r.author }, state: r.state, submittedAt: r.at })),
    },
    reviews: { nodes: [] },
    comments: {
      nodes: (mine.comments ?? []).map((c) => ({
        author: { login: c.author },
        createdAt: c.at,
        body: c.body,
        url: `${node.url}#c`,
      })),
    },
    reviewThreads: { nodes: [] },
    commits: {
      nodes: [
        { commit: { statusCheckRollup: { state: mine.ci ?? "SUCCESS", contexts: { totalCount: 2, nodes: [] } } } },
      ],
    },
  };
}

// One check run as GitHub's GraphQL returns it (the fields service.js asks for); without a
// `workflow` it is another app's.
export const fakeCheckRun = ({
  id,
  name = "test",
  conclusion = "SUCCESS",
  status = conclusion ? "COMPLETED" : "QUEUED",
  workflow = 7,
  event = "pull_request",
  run = 1,
  suite = run,
  app = 15368,
  at = "2026-12-17T09:00:00Z",
}) => ({
  __typename: "CheckRun",
  databaseId: id,
  name,
  status,
  conclusion,
  checkSuite: {
    databaseId: suite,
    createdAt: at,
    app: { databaseId: app },
    workflowRun: workflow === null ? null : { runNumber: run, event, workflow: { databaseId: workflow } },
  },
});

// The checks of the pull requests asked for (`p0`, `p1`, …). `pages`: per pull request id its pages
// of checks, or null for one GitHub can't read.
export function checksBody(args, pages, { oid = () => "c0ffee", rateLimit = {} } = {}) {
  const variables = new Map(
    args.flatMap((arg) => {
      const match = /^([pc]\d+)=(.*)$/s.exec(arg);
      return match ? [[match[1], match[2]]] : [];
    }),
  );
  const data = {
    rateLimit: { limit: 5000, remaining: 4899, resetAt: iso(Date.now() + 3600e3), cost: 1, ...rateLimit },
  };
  for (const [name, id] of variables) {
    if (name[0] !== "p") continue;
    const at = Number(variables.get(`c${name.slice(1)}`) ?? 0);
    const nodes = pages[id]?.[at];
    const pageInfo = { hasNextPage: at + 1 < (pages[id]?.length ?? 0), endCursor: String(at + 1) };
    data[name] = nodes && {
      commits: { nodes: [{ commit: { oid: oid(id, at), statusCheckRollup: { contexts: { pageInfo, nodes } } } }] },
    };
  }
  return { data };
}

// What `gh api graphql -i` prints: the status line, headers, a blank line and the body.
export const ghOutput = (body, { status = 200, headers = {} } = {}) =>
  [
    `HTTP/2.0 ${status} ${status === 200 ? "OK" : "Error"}`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    "",
    JSON.stringify(body),
  ].join("\r\n");

export function graphqlBody({ requests = [], mine = [], viewer = VIEWER, repos = 1 } = {}) {
  const data = {
    viewer: { login: viewer },
    rateLimit: { remaining: 4900, resetAt: iso(Date.now() + 3600e3), cost: 1 },
  };
  for (let i = 0; i < repos; i++) {
    data[`r${i}`] = { nodes: i === 0 ? requests : [] };
    data[`m${i}`] = { nodes: i === 0 ? mine : [] };
    data[`g${i}`] = { nodes: [] };
  }
  return { data };
}

// A made-up project folder: a git checkout of `repo` on `branch`, with a worky.json unless `worky` is null.
export function fakeProject(parent, name, { repo = REPO, worky = { reviewTimeHours: 8 }, branch = "main" } = {}) {
  const root = path.join(parent, name);
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  fs.writeFileSync(path.join(root, ".git", "config"), `[remote "origin"]\n\turl = git@github.com:${repo}.git\n`);
  if (worky !== null)
    fs.writeFileSync(path.join(root, "worky.json"), typeof worky === "string" ? worky : JSON.stringify(worky));
  return root;
}

// What the service gets from T3 Code's main process: a child_process whose gh answers with `gh`
// (args -> { stdout, stderr, error }) and whose git answers with `git` (the same, or "real" to run
// the real git, for tests on real repositories; by default git fails), a temp folder holding a fake
// gh, a fake git and VS Code settings, and an electron whose shell records openPath().
export function fakeMainProcess({
  dir,
  gh = () => ({ stdout: ghOutput(graphqlBody()) }),
  git = () => ({ error: new Error("fatal: not a git repository") }),
  vscode = null,
}) {
  const realRequire = createRequire(import.meta.url);
  const calls = { exec: [], git: [], openPath: [] };
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const settings = path.join(dir, "vscode-settings.json");
  if (vscode !== null) fs.writeFileSync(settings, vscode);
  else fs.rmSync(settings, { force: true });
  const childProcess = {
    execFile(file, args, options, callback) {
      if (path.basename(file) === "git") {
        calls.git.push(args);
        if (git === "real")
          return realRequire("node:child_process").execFile("git", args, { ...options, env: process.env }, callback);
      } else calls.exec.push({ file, args, options });
      Promise.resolve()
        .then(() => (path.basename(file) === "git" ? git(args) : gh(args)))
        .then(
          ({ error = null, stdout = "", stderr = "" } = {}) => callback(error, stdout, stderr),
          (error) => callback(error, "", ""),
        );
    },
  };
  const electron = { shell: { openPath: async (p) => (calls.openPath.push(p), "") } };
  const host = {
    process: {
      env: {
        PATH: bin,
        T3CODE_EXTRAS_GH_FOLDERS: "",
        T3CODE_EXTRAS_GIT_FOLDERS: "",
        T3CODE_EXTRAS_VSCODE_SETTINGS: settings,
      },
    },
    setTimeout,
    clearTimeout,
    Response,
  };
  const require = (name) =>
    name === "node:child_process" ? childProcess : name === "electron" ? electron : realRequire(name);
  return { host, require, calls, gh: path.join(bin, "gh") };
}

export const appRequest = (action, { method = "GET", body, headers = { "x-t3code-extras": "1" } } = {}) =>
  new Request(`${ORIGIN}${ROUTE}${action}`, {
    method,
    headers: body ? { ...headers, "content-type": "application/json" } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });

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

export async function selfTestReviewService(patchedSource) {
  const report = [];
  assert.match(patchedSource, new RegExp(`${SERVICE}\\.protocolHandler\\(`));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-reviews-selftest-"));
  try {
    const original = [];
    const t3Handler = (request) => {
      original.push(request.url);
      return Promise.resolve(new Response("index"));
    };
    const good = fakeProject(dir, "storefront", { worky: { reviewTimeHours: 8, reviewTimeLabels: { Hotfix: 2 } } });
    const broken = fakeProject(dir, "billing", { repo: "acme/billing", worky: '{ "reviewTimeHours": 8, }' });
    const plain = fakeProject(dir, "docs", { repo: "acme/docs", worky: null });
    // Checked out on an old branch whose worky.json has no review time; the team's base branch has.
    const legacy = fakeProject(dir, "legacy", { repo: "acme/legacy", worky: { name: "legacy" } });
    const baseGit = (args) => {
      const [, cwd, command, ...rest] = args;
      if (cwd !== legacy) return { error: new Error("fatal: no such ref") };
      if (command === "symbolic-ref") return { stdout: "origin/development\n" };
      if (command === "cat-file" && rest.join(" ") === "blob origin/development:worky.json")
        return { stdout: JSON.stringify({ reviewTimeHours: 4 }) };
      return { error: new Error("fatal: bad revision") };
    };
    const requestedAt = iso(Date.now() - 3600e3);
    const pr = fakePullRequest({ requestedAt, labels: ["hotfix"] });

    let fake = fakeMainProcess({
      dir,
      gh: () => ({ stdout: ghOutput(graphqlBody({ requests: [pr] })) }),
      git: baseGit,
    });
    let handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    // T3 Code's own requests are untouched; ours need the page's header and origin.
    assert.equal(await (await handler(new Request(`${ORIGIN}/assets/main.js`))).text(), "index");
    assert.deepEqual(original, [`${ORIGIN}/assets/main.js`]);
    assert.equal((await handler(appRequest("status", { headers: {} }))).status, 403, "needs the page's header");
    assert.equal(
      (await handler(appRequest("status", { headers: { "x-t3code-extras": "1", origin: "https://example.com" } })))
        .status,
      403,
      "other origins are refused",
    );
    assert.deepEqual(fake.calls.exec, [], "gh is not run for T3's own or refused requests");
    report.push("T3 Code's app protocol: ok");

    // One gh call for all projects; a broken worky.json is that project's error; projects without
    // review time are left out; one whose base branch has it uses that.
    const body = {
      projects: [good, broken, plain, legacy].map((root) => ({ key: root, root })),
      paths: [good],
      mine: true,
    };
    const answer = await (await handler(appRequest("check", { method: "POST", body }))).json();
    assert.equal(answer.t3codeExtrasReviews, 1);
    assert.equal(answer.status, "ok");
    assert.equal(answer.viewer, VIEWER);
    assert.equal(fake.calls.exec.length, 1, "one gh call");
    assert.equal(fake.calls.exec[0].file, fake.gh);
    assert.deepEqual(fake.calls.exec[0].args.slice(0, 3), ["api", "graphql", "-i"]);
    assert.equal(fake.calls.exec[0].options.env.GH_PROMPT_DISABLED, "1");
    assert.deepEqual(
      answer.projects.map((p) => [path.basename(p.root), p.repo, Boolean(p.error), p.source, p.intervalMinutes]),
      [
        ["storefront", REPO, false, "working tree", 5],
        ["billing", "acme/billing", true, null, 15],
        ["docs", "acme/docs", false, null, 15],
        ["legacy", "acme/legacy", false, "origin/development", 5],
      ],
      "projects without review time are included, on the 15-minute default",
    );
    assert.equal(answer.projects[3].config.reviewTimeHours, 4, "worky.json from origin/development");
    assert.equal(answer.projects[2].config, null);
    const asked = fake.calls.exec[0].args
      .filter((arg) => /^r\d+=/.test(arg))
      .map((arg) => arg.split(" ")[0].replace(/^r\d+=repo:/, ""))
      .sort();
    assert.deepEqual(asked, [REPO, "acme/docs", "acme/legacy"].sort(), "one query; the broken project isn't asked");
    assert.match(answer.projects[1].error.message, /worky\.json/);
    assert.equal(answer.projects[0].config.reviewTimeHours, 8);
    assert.deepEqual(
      answer.byRepo[REPO].requests.map((r) => [r.number, r.labels, r.requested[0].login]),
      [[412, ["hotfix"], VIEWER]],
    );
    assert.equal(answer.branches[good], "main");
    assert.equal(answer.hours.found, false, "no Worky settings: the default hours");
    // Asked again right away: the same answer, gh not run again.
    await handler(appRequest("check", { method: "POST", body }));
    assert.equal(fake.calls.exec.length, 1, "answers are shared for a while");
    report.push("check: ok");

    // "Open file" only opens worky.json of a project the check saw.
    assert.equal((await handler(appRequest("open-file", { method: "POST", body: { root: "/etc" } }))).status, 404);
    await handler(appRequest("open-file", { method: "POST", body: { root: broken } }));
    assert.deepEqual(fake.calls.openPath, [path.join(broken, "worky.json")]);
    // Not when it leads to something else by now: that could be an app.
    fs.rmSync(path.join(broken, "worky.json"));
    fs.mkdirSync(path.join(broken, "Tool.app"));
    fs.symlinkSync("Tool.app", path.join(broken, "worky.json"));
    assert.equal((await handler(appRequest("open-file", { method: "POST", body: { root: broken } }))).status, 409);
    assert.equal(fake.calls.openPath.length, 1, "a link is not opened");

    // CI counts the newest runs only: GitHub's rollup stays at FAILURE after a cancelled run was replaced.
    const checks = {
      PR_7: [[fakeCheckRun({ id: 1, conclusion: "CANCELLED" }), fakeCheckRun({ id: 2, run: 2 })]],
      PR_8: [[fakeCheckRun({ id: 3 }), fakeCheckRun({ id: 4, name: "lint", conclusion: "FAILURE" })]],
    };
    const failing = [7, 8].map((number) =>
      fakePullRequest({ number, requestedAt, requested: [], author: VIEWER, mine: { ci: "FAILURE" } }),
    );
    fake = fakeMainProcess({
      dir,
      gh: (args) => ({
        stdout: ghOutput(args.includes("p0=PR_7") ? checksBody(args, checks) : graphqlBody({ mine: failing })),
      }),
      git: baseGit,
    });
    handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    const ci = await (await handler(appRequest("check", { method: "POST", body }))).json();
    assert.deepEqual(
      ci.byRepo[REPO].mine.map((m) => m.ci),
      [
        { state: "SUCCESS", failed: 0, total: 1 },
        { state: "FAILURE", failed: 1, total: 2 },
      ],
    );
    assert.equal(fake.calls.exec.length, 2, "one more gh call for every failing pull request together");
    report.push("CI of the newest runs: ok");

    // Not signed in: a status, not a failure.
    fake = fakeMainProcess({
      dir,
      gh: () => ({
        error: Object.assign(new Error("exit 4"), { code: 4 }),
        stderr: "To get started with GitHub CLI, please run:  gh auth login",
      }),
      vscode:
        '{ // Worky\n "worky.reviews.workingHours": { "monday": "10:00-18:00" }, "worky.reviews.timeZone": "Europe/Vilnius", }',
    });
    handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    const auth = await (await handler(appRequest("check", { method: "POST", body }))).json();
    assert.equal(auth.status, "auth");
    assert.equal(auth.hours.found, true, "Worky's VS Code settings are read (JSONC)");
    assert.equal(auth.hours.timeZone, "Europe/Vilnius");
    report.push("signed out and Worky's hours: ok");

    // Rate limited: gh is not run again until the reset.
    const reset = Math.floor(Date.now() / 1000) + 600;
    fake = fakeMainProcess({
      dir,
      gh: () => ({
        stdout: ghOutput(
          { message: "API rate limit exceeded" },
          { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } },
        ),
        error: new Error("exit 1"),
      }),
    });
    handler = loadService(patchedSource, fake).protocolHandler(t3Handler);
    const limited = await (
      await handler(appRequest("check", { method: "POST", body: { ...body, force: true } }))
    ).json();
    assert.equal(limited.status, "limited");
    assert.ok(Math.abs(limited.pausedUntil - reset * 1000) < 5000, "waits for GitHub's reset time");
    await handler(appRequest("check", { method: "POST", body: { ...body, force: true } }));
    assert.equal(fake.calls.exec.length, 1, "not asked again while limited");
    report.push("rate limit: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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

// What T3 says about a model with a reasoning of three levels, kept in the option `id`; and its test for it.
export const madeUpReasoning = (id) => ({
  optionDescriptors: [
    { id: "speed", type: "select", options: ["slow", "fast"].map((level) => ({ id: level, label: level })) },
    {
      id,
      type: "select",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "max", label: "Max" },
        { id: "in-prompt", label: "In the prompt" },
      ],
      promptInjectedValues: ["in-prompt"],
    },
  ],
});
export const isMadeUpReasoning = ({ id }) => id === "effort" || id === "reasoningEffort";

// Stand-ins for T3's page bindings. `t3` records what the client asked T3 to do.
export function pageStubs(bindings, t3) {
  // One router, as T3 has: its "new thread" opens the draft through it.
  const router = {
    navigate: (to) => {
      t3.navigations.push(to);
      return Promise.resolve();
    },
    // What is open: t3.open, the params of T3's innermost route.
    state: {
      get matches() {
        return [{ params: {} }, { params: t3.open ?? {} }];
      },
    },
    subscribe: () => () => {},
  };
  const stubs = new Map([
    [bindings.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [bindings.React, fakeReact],
    [
      bindings.useNewThread,
      () => ({
        handleNewThread: async (ref, options) => {
          t3.newThreads.push({ ref, options });
          await router.navigate({ to: "/draft/$draftId", params: { draftId: "draft-1" } });
          return { draftId: "draft-1", threadId: "thread-new" };
        },
      }),
    ],
    [bindings.useRouter, () => router],
  ]);
  if (bindings.draftStore)
    stubs.set(bindings.draftStore, {
      getState: () => ({
        getComposerDraft: () => t3.composerDraft ?? { prompt: "" },
        setPrompt: (target, text) => t3.prompts.push({ target, text }),
        setDraftThreadContext: (draftId, context) => t3.contexts.push({ draftId, context }),
        setModelSelection: (draftId, selection, options) => (t3.models ??= []).push({ draftId, selection, options }),
        getDraftSession: (draftId) =>
          draftId === "draft-1" ? { environmentId: "local", threadId: "thread-new", promotedTo: null } : null,
      }),
    });
  // T3's provider instances of an environment: t3.providers.
  if (bindings.providers) {
    t3.providers = [
      {
        instanceId: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        models: [{ slug: "gpt-5", name: "GPT-5", capabilities: madeUpReasoning("reasoningEffort") }],
      },
      {
        instanceId: "claude-work",
        displayName: "Claude Work",
        enabled: true,
        installed: true,
        models: [{ slug: "opus", name: "Opus", capabilities: madeUpReasoning("effort") }],
      },
    ];
    stubs.set(bindings.providers, (environmentId) => (environmentId === "local" ? t3.providers : undefined));
    if (bindings.isReasoning) stubs.set(bindings.isReasoning, isMadeUpReasoning);
  }
  // T3's status of a thread: whatever the made-up thread says it is.
  if (bindings.threadStatus) stubs.set(bindings.threadStatus, (thread) => thread.madeUpStatus);
  if (bindings.toasts)
    stubs.set(bindings.toasts, {
      add: (options) => (t3.toasts.push(options), `toast-${t3.toasts.length}`),
      update: (id, options) => t3.toasts.push({ id, ...options }),
      close: () => {},
    });
  if (bindings.ProjectIcon) stubs.set(bindings.ProjectIcon, component("ProjectIcon"));
  if (bindings.ReactDOM)
    stubs.set(bindings.ReactDOM, { createPortal: (children) => ({ type: "Portal", props: { children } }) });
  if (bindings.checkout) {
    stubs.set(bindings.checkout.scheduler, "t3-scheduler");
    stubs.set(bindings.checkout.concurrency, "t3-concurrency");
    stubs.set(bindings.checkout.settled, (result, scope) => (t3.settled ??= []).push({ result, scope }));
  }
  if (bindings.setupWatch) {
    // T3's terminal metadata: t3.emitTerminals(list) is what T3's stream would bring.
    const subscribers = new Set();
    t3.terminalList = [];
    t3.emitTerminals = (list) => {
      t3.terminalList = list;
      for (const cb of [...subscribers]) cb({ _tag: "Success", value: list });
    };
    stubs.set(bindings.setupWatch.registry, {
      subscribe: (atom, cb, options) => {
        (t3.watched ??= []).push(atom);
        subscribers.add(cb);
        if (options?.immediate) cb({ _tag: "Success", value: t3.terminalList });
        return () => subscribers.delete(cb);
      },
    });
    stubs.set(bindings.setupWatch.terminals, { metadata: (key) => ({ metadataOf: key }) });
  }
  const m = bindings.mutation;
  if (m) {
    stubs.set(m.tags, { gitPreparePullRequestThread: "git.preparePullRequestThread" });
    stubs.set(m.registry, { registry: true });
    stubs.set(m.factory, (registry, options) => ({ registry, ...options }));
  }
  if (bindings.threadCommands) stubs.set(bindings.threadCommands, { updateMetadata: "thread.updateMetadata" });
  if (bindings.hook)
    stubs.set(bindings.hook, (mutation) => async (input) => {
      if (mutation === "thread.updateMetadata") {
        (t3.renames ??= []).push(input);
        return { _tag: "Success", value: {} };
      }
      t3.prepared.push({ mutation, input });
      return { _tag: "Success", value: { branch: "fix/checkout-rounding", worktreePath: "/work/storefront-412" } };
    });
  return stubs;
}

export function elements(node, out = []) {
  if (Array.isArray(node)) for (const child of node) elements(child, out);
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    for (const value of Object.values(node.props ?? {})) elements(value, out);
  }
  return out;
}
export const textOf = (node) =>
  elements(node)
    .flatMap((e) => [e.props.children].flat(Infinity))
    .filter((c) => typeof c === "string")
    .join(" ");

export async function withPage(fn) {
  const saved = {
    fetch: globalThis.fetch,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    lockStore: Object.getOwnPropertyDescriptor(globalThis, "__t3xSetupLockStore"),
  };
  // The setup lock store lives on globalThis: one of its own here, gone afterwards.
  delete globalThis.__t3xSetupLockStore;
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
  });
  try {
    return await fn(data);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.localStorage) Object.defineProperty(globalThis, "localStorage", saved.localStorage);
    else delete globalThis.localStorage;
    if (saved.lockStore) Object.defineProperty(globalThis, "__t3xSetupLockStore", saved.lockStore);
    else delete globalThis.__t3xSetupLockStore;
  }
}

const newT3 = () => ({ newThreads: [], navigations: [], prompts: [], contexts: [], toasts: [], prepared: [] });
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const draftOpened = (t3) => t3.navigations.some((n) => n?.to === "/draft/$draftId");

// A made-up sidebar: one T3 project with review time, one thread on another PR's branch.
export function fakeSidebar() {
  const project = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
  const thread = {
    id: "t1",
    environmentId: "local",
    projectId: "p1",
    title: "Search filters",
    branch: "feat/search-filters",
    worktreePath: null,
  };
  return { projects: [project], threads: [thread] };
}

export function fakeAnswer(now = Date.now()) {
  const hoursAgo = (h) => iso(now - h * 3600e3);
  const normal = (node) => ({
    number: node.number,
    title: node.title,
    url: node.url,
    repo: REPO,
    author: node.author.login,
    isDraft: false,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    headRefName: node.headRefName,
    labels: node.labels.nodes.map((l) => l.name),
    requested: node.reviewRequests.nodes
      .filter((r) => r.requestedReviewer.login)
      .map((r) => ({ login: r.requestedReviewer.login })),
    requestedTeams: node.reviewRequests.nodes
      .filter((r) => r.requestedReviewer.slug)
      .map((r) => r.requestedReviewer.slug),
    events: node.timelineItems.nodes.map((e) => ({
      type: "requested",
      at: e.createdAt,
      login: e.requestedReviewer.login,
    })),
  });
  return {
    t3codeExtrasReviews: 1,
    status: "ok",
    viewer: VIEWER,
    checkedAt: now,
    // All day, every day, so the countdowns don't depend on when the test runs.
    hours: {
      found: true,
      timeZone: "UTC",
      workingHours: Object.fromEntries(
        ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, "00:00-24:00"]),
      ),
    },
    branches: { "/work/storefront": "main" },
    projects: [
      {
        key: "local:p1",
        root: "/work/storefront",
        repo: REPO,
        config: { reviewTimeHours: 8, reviewTimeLabels: { hotfix: 2 } },
        error: null,
      },
    ],
    byRepo: {
      [REPO]: {
        requests: [
          normal(
            fakePullRequest({
              number: 412,
              title: "Fix checkout rounding",
              requestedAt: hoursAgo(1.25),
              labels: ["Hotfix"],
            }),
          ),
          normal(
            fakePullRequest({
              number: 418,
              title: "Search filters",
              head: "feat/search-filters",
              requestedAt: hoursAgo(10),
            }),
          ),
          normal(
            fakePullRequest({
              number: 420,
              title: "Team only",
              requested: [],
              teams: ["web"],
              requestedAt: hoursAgo(1),
            }),
          ),
        ],
        mine: [],
      },
    },
  };
}

export async function selfTestReviews(patchedSource, plan) {
  const report = [];
  const inserted = checkInsertedProps(patchedSource, CLIENT);
  assert.equal(inserted, 1, "one section in the sidebar");
  report.push(`emitted code: ${inserted} inserted section wired correctly`);
  await withPage(async (storage) => {
    const t3 = newT3();
    // Labs' "New thread provider": one of T3's provider instances.
    storage.set(
      "t3code-extras:reviews:settings:v1",
      JSON.stringify({ newThreadModel: { instanceId: "claude-work", model: "opus" } }),
    );
    const client = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings, t3));
    const { Reviews, setState } = client.internals;
    const sidebar = fakeSidebar();
    const now = Date.now();
    assert.equal(Reviews(sidebar), null, "nothing before the main process answered");

    // The section: one project, sorted by urgency (the overdue one first), the team request folded.
    setState({ answer: fakeAnswer(now) });
    const section = Reviews(sidebar);
    const text = textOf(section);
    assert.match(text, /Reviews/);
    assert.match(text, /acme\/storefront/);
    const rows = elements(section).filter((e) => e.props?.["data-t3x-review"]);
    assert.deepEqual(
      rows.map((r) => r.props["data-t3x-review"]),
      [`https://github.com/${REPO}/pull/418`, `https://github.com/${REPO}/pull/412`],
      "overdue first, team request folded",
    );
    assert.match(text, /hotfix/i, "the label that set the limit");
    assert.match(text, /1 team request/);
    assert.match(text, /thread/, "the PR with a thread on its branch");
    report.push("section: ok");

    // Click with a thread: opens it. Without: a new thread on a worktree of the head branch.
    rows[0].props.onClick({});
    assert.deepEqual(t3.navigations, [
      { to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "t1" } },
    ]);
    rows[1].props.onClick({});
    await tick();
    assert.equal(t3.newThreads.length, 1);
    assert.deepEqual(t3.newThreads[0].ref, { environmentId: "local", projectId: "p1" });
    if (plan.bindings.mutation) {
      assert.equal(t3.prepared.length, 1, "T3's pull request checkout");
      assert.deepEqual(t3.prepared[0].input.input, {
        cwd: "/work/storefront",
        reference: `https://github.com/${REPO}/pull/412`,
        mode: "worktree",
        threadId: "thread-new",
      });
      assert.equal(t3.contexts[0]?.context.worktreePath, "/work/storefront-412");
      // The new thread opens at once.
      assert.ok(draftOpened(t3), "opened at once");
      if (plan.bindings.setupWatch) {
        // The setup script runs in the thread's terminal: the thread is locked until it's done.
        const locks = client.internals.lockStore();
        assert.ok(locks, "the lock store");
        assert.deepEqual(t3.watched?.[0], { metadataOf: { environmentId: "local", input: null } });
        t3.emitTerminals([
          { threadId: "thread-new", terminalId: "setup-install", status: "running", hasRunningSubprocess: true },
        ]);
        await tick();
        assert.ok(locks.get("thread-new"), "locked while the setup script runs");
        assert.match(textOf(Reviews(sidebar)), /Running setup…/, "the row says so");
        const opened = t3.navigations.length;
        rows[1].props.onClick({});
        await tick();
        assert.equal(t3.newThreads.length, 1, "a second click meanwhile makes no second thread");
        assert.equal(t3.prepared.length, 1);
        assert.deepEqual(t3.navigations.slice(opened), [{ to: "/draft/$draftId", params: { draftId: "draft-1" } }]);
        t3.emitTerminals([
          { threadId: "thread-new", terminalId: "setup-install", status: "exited", hasRunningSubprocess: false },
        ]);
        await tick();
        assert.equal(locks.get("thread-new"), null, "unlocked once the setup script is done");
        assert.doesNotMatch(textOf(Reviews(sidebar)), /Running setup…/);
        report.push("setup: the new thread is locked until its setup script is done");
      } else await tick();
      if (plan.bindings.checkout) {
        // T3's own options: serialised per folder, the branch state refreshed when it's done.
        const made = t3.prepared[0].mutation;
        assert.equal(made.scheduler, "t3-scheduler");
        assert.equal(made.concurrency, "t3-concurrency");
        made.onSettled({ environmentId: "local", input: { cwd: "/work/storefront" } }, "done");
        assert.deepEqual(t3.settled, [{ result: "done", scope: { environmentId: "local", cwd: "/work/storefront" } }]);
        report.push("checkout: T3's scheduler, concurrency and onSettled");
      }
    } else assert.deepEqual(t3.newThreads[0].options, { branch: "fix/checkout-rounding", envMode: "worktree" });
    report.push("open and new thread: ok");

    // The new thread got the provider chosen in Labs, through T3's draft store; a choice that is
    // gone (or T3's list without it) leaves T3's default.
    if (plan.bindings.providers && plan.bindings.draftStore) {
      assert.deepEqual(t3.models, [
        {
          draftId: "draft-1",
          selection: { instanceId: "claude-work", model: "opus" },
          options: { explicit: true, replaceOptions: true },
        },
      ]);
      assert.deepEqual(
        client.providerChoices().map((p) => [p.instanceId, p.name, p.available, p.models.map((m) => m.name)]),
        [
          ["codex", "Codex", true, ["GPT-5"]],
          ["claude-work", "Claude Work", true, ["Opus"]],
        ],
      );
      const saved = t3.providers;
      t3.providers = saved.map((p) => (p.instanceId === "claude-work" ? { ...p, models: [{ slug: "sonnet" }] } : p));
      assert.equal(client.internals.chosenModel("local"), null, "the model is gone");
      t3.providers = saved.map((p) => (p.instanceId === "claude-work" ? { ...p, enabled: false } : p));
      assert.equal(client.internals.applyModel("local", "draft-1"), false, "the instance is off");
      t3.providers = [];
      assert.equal(client.internals.applyModel("local", "draft-1"), false, "the instance is gone");
      assert.equal(t3.models.length, 1, "T3's default stays");
      t3.providers = saved;
      // A reused draft where the user picked a model themselves: theirs stays.
      t3.composerDraft = { prompt: "my prompt", modelSelectionExplicit: true };
      assert.equal(client.internals.applyModel("local", "draft-1"), false, "the user's pick stays");
      assert.equal(t3.models.length, 1);
      t3.composerDraft = null;
      assert.equal(client.internals.applyModel("local", "draft-1"), true);
      t3.models.pop();
      // A repository's own choice beats the global one; gone, the global one; "t3", T3's default.
      const { settings, chosenModel } = client.internals;
      settings.setProject(REPO, { model: { instanceId: "codex", model: "gpt-5" } });
      assert.deepEqual(chosenModel("local", REPO), { instanceId: "codex", model: "gpt-5" }, "the repository's");
      assert.deepEqual(chosenModel("local", "acme/other"), { instanceId: "claude-work", model: "opus" });
      t3.providers = saved.filter((p) => p.instanceId !== "codex");
      assert.deepEqual(chosenModel("local", REPO), { instanceId: "claude-work", model: "opus" }, "gone: global");
      t3.providers = [];
      assert.equal(chosenModel("local", REPO), null, "both gone: T3's default");
      t3.providers = saved;
      settings.setProject(REPO, { model: "t3" });
      assert.equal(chosenModel("local", REPO), null, "T3's default chosen for the repository");
      assert.equal(client.internals.applyModel("local", "draft-1", REPO), false);
      settings.setProject(REPO, { model: undefined });
      assert.deepEqual(chosenModel("local", REPO), { instanceId: "claude-work", model: "opus" }, "Default: global");
      if (plan.bindings.isReasoning) {
        // A chosen level goes along as T3's own option, whatever T3 calls it for the provider.
        for (const [instanceId, model, id] of [
          ["claude-work", "opus", "effort"],
          ["codex", "gpt-5", "reasoningEffort"],
        ]) {
          const chosen = { instanceId, model, options: [{ id, value: "max" }] };
          settings.setProject(REPO, { model: chosen });
          assert.equal(client.internals.applyModel("local", "draft-1", REPO), true);
          assert.deepEqual(t3.models.pop().selection, chosen);
        }
        settings.setProject(REPO, { model: undefined });
        report.push("reasoning: a new thread gets the level chosen in Labs");
      }
      report.push("provider: a new thread gets the one chosen in Labs");
      report.push("provider: a repository's own, then the global one, then T3's default");
    }

    // The draft shows the pull request's title at once, in T3's sidebar row (useDraftTitle) and
    // its chat header (draftTitle); other drafts keep T3's label.
    if (plan.draftRow && plan.bindings.draftStore) {
      assert.equal(client.useDraftTitle("draft-1", "setup-setup"), "#412 Fix checkout rounding");
      assert.equal(client.useDraftTitle("draft-2", "setup-setup"), "setup-setup", "another draft");
      assert.equal(client.draftTitle("local", "thread-new"), "#412 Fix checkout rounding");
      assert.equal(client.draftTitle("local", "t1"), null);
      report.push("draft: shows the pull request's title");
    }

    // Once T3 has made the thread (named "pnpm" from its setup terminal, say), it gets the pull
    // request's title, through T3's "Rename thread"; and it still matches the pull request.
    if (plan.bindings.threadCommands) {
      const made = {
        id: "thread-new",
        environmentId: "local",
        projectId: "p1",
        title: "pnpm",
        // Without T3's checkout, T3 makes a branch of its own for the thread.
        branch: plan.bindings.mutation ? "fix/checkout-rounding" : "t3/made-up",
        worktreePath: "/work/storefront-412",
      };
      Reviews({ ...sidebar, threads: [...sidebar.threads, { ...made, titleRegeneration: { requestId: "r" } }] });
      await tick();
      assert.equal(t3.renames, undefined, "not while T3 names it itself");
      Reviews({ ...sidebar, threads: [...sidebar.threads, made] });
      await tick();
      assert.deepEqual(t3.renames, [
        { environmentId: "local", input: { threadId: "thread-new", title: "#412 Fix checkout rounding" } },
      ]);
      const renamed = { ...sidebar, threads: [...sidebar.threads, { ...made, title: "#412 Fix checkout rounding" }] };
      const row = elements(Reviews(renamed)).find((e) => e.props?.["data-t3x-review"]?.endsWith("/pull/412"));
      t3.navigations.length = 0;
      row.props.onClick({});
      assert.deepEqual(t3.navigations, [
        { to: "/$environmentId/$threadId", params: { environmentId: "local", threadId: "thread-new" } },
      ]);
      report.push("title: a new thread is named after the pull request");
    }

    // Pop-ups: the first answer only takes note; a new request afterwards pops up once.
    client.internals.notifyChanges();
    const before = t3.toasts.length;
    const answer = fakeAnswer(now);
    answer.byRepo[REPO].requests.push({
      ...answer.byRepo[REPO].requests[0],
      number: 430,
      url: `https://github.com/${REPO}/pull/430`,
    });
    setState({ answer });
    client.internals.notifyChanges();
    client.internals.notifyChanges();
    const popups = t3.toasts.slice(before);
    if (plan.bindings.toasts) {
      assert.ok(
        popups.some((t) => /New review request · #430/.test(t.title)),
        "a pop-up for the new request",
      );
      assert.equal(popups.filter((t) => /#430/.test(t.title) && /New review/.test(t.title)).length, 1, "once");
      report.push("pop-ups: ok");
    } else
      assert.ok(
        Object.keys(client.internals.getLocal().fired).some(
          (key) => key.startsWith(`https://github.com/${REPO}/pull/430@`) && key.endsWith(":requested"),
        ),
        "noted",
      );

    // Signed out of gh: says how to sign in.
    setState({ answer: { ...fakeAnswer(), status: "auth", byRepo: {} } });
    assert.match(textOf(Reviews(sidebar)), /gh auth login/);

    // A row says what its thread does by T3's own status, from the threads handed over last (`sync`),
    // whatever old list the section's element still has.
    if (plan.bindings.threadStatus) {
      const live = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings, newT3()));
      live.internals.setState({ answer: fakeAnswer() });
      const rowText = () =>
        textOf(elements(live.internals.Reviews(sidebar)).find((e) => e.props?.["data-t3x-review"]?.endsWith("/418")));
      const [thread] = sidebar.threads;
      const run = (status) => ({ latestRun: { status } });
      for (const [fields, text] of [
        [{ madeUpStatus: "working", ...run("running") }, /working/],
        [{ madeUpStatus: "ready", ...run("completed") }, /done/],
        [{ madeUpStatus: "input", ...run("running") }, /needs you/],
        [{ madeUpStatus: "failed", ...run("failed") }, /failed/],
        [{ madeUpStatus: "ready", ...run("interrupted") }, /thread$/],
        [{ madeUpStatus: "something new", ...run("completed") }, /thread$/],
      ]) {
        live.sync([{ ...thread, ...fields }]);
        assert.match(rowText(), text, JSON.stringify(fields));
      }
      // Asked for the review again since: the last turn's result is about old code, until a new turn.
      const answer = fakeAnswer(now);
      const pr = answer.byRepo[REPO].requests.find((p) => p.number === 418);
      const [first] = pr.events;
      const hours = (n) => iso(Date.parse(first.at) + n * 3600e3);
      pr.events = [first, { ...first, at: hours(2) }];
      live.internals.setState({ answer });
      for (const [status, startedAt, text] of [
        ["ready", hours(1), /requested again/],
        ["working", hours(3), /working/],
        ["ready", hours(3), /done/],
      ]) {
        const latestRun = { status: status === "ready" ? "completed" : "running", startedAt };
        live.sync([{ ...thread, madeUpStatus: status, latestRun }]);
        assert.match(rowText(), text, `requested again, ${status}`);
      }
      report.push(`thread state: T3's own status${plan.live ? ", live" : ""}`);
    }

    // The open thread's row is marked, and no other; nothing is on another page.
    const openT3 = newT3();
    const opened = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings, openT3));
    opened.internals.setState({ answer: fakeAnswer() });
    const allRows = () => elements(opened.internals.Reviews(sidebar)).filter((e) => e.props?.["data-t3x-review"]);
    const marked = () => allRows().flatMap((e) => (e.props["aria-current"] ? [e.props["data-t3x-review"]] : []));
    assert.deepEqual(marked(), [], "another page");
    openT3.open = { environmentId: "local", threadId: "t1" };
    assert.deepEqual(marked(), [`https://github.com/${REPO}/pull/418`]);
    openT3.open = { environmentId: "local", threadId: "t2" };
    assert.deepEqual(marked(), [], "another thread");
    report.push("open thread's row: marked");

    // A click on a row leaves T3's list where it is, for the thread it opens; T3 decides for every other.
    if (plan.inPlace) {
      assert.equal(patchedSource.split(`${CLIENT}.inPlace(`).length, 2, "one place asks");
      const { inPlace } = opened;
      assert.equal(inPlace("local:t2", false), false, "T3 scrolls to a thread it opens");
      assert.equal(inPlace("local:t3", true), true, "T3's own reason to stay");
      allRows()[0].props.onClick({});
      assert.equal(inPlace("local:t3", false), false, "still the thread from before");
      assert.equal(inPlace("local:t1", false), true, "the click's thread");
      assert.equal(inPlace("local:t2", false), false, "the next one");
      assert.equal(inPlace("local:t1", false), false, "the same thread, not from a row");
      report.push("scroll: T3's list stays where it is after a click on a row");
    }

    // Switched off: nothing.
    storage.set("t3code-extras:features:v1", JSON.stringify({ "review-reminders": false }));
    const off = evaluatePrelude(patchedSource, CLIENT, pageStubs(plan.bindings, newT3()));
    off.internals.setState({ answer: fakeAnswer() });
    assert.equal(off.internals.Reviews(sidebar), null, "switched off");
    report.push("states and switch: ok");
  });
  return report;
}
