// Self-tests of the patched files. `apply` writes nothing unless they pass. All data is made up.
//
// selfTestNewBranchService runs the emitted main-process code with a stand-in for git. selfTestNewBranch
// runs the emitted sidebar client with stand-ins for T3's parts: Create asks T3 for a worktree with the
// exact name, waits for its setup and sends the quick action once. The unit tests use the same stand-ins.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluatePrelude } from "../emitted-code.mjs";
import {
  elements,
  fakeMainProcess,
  fakeReact,
  isMadeUpReasoning,
  madeUpReasoning,
  textOf,
  withPage,
} from "../review-reminders/selftest.mjs";
import { CLIENT, LAUNCH_TAG, ROUTE, SERVICE } from "./locate.mjs";

const ORIGIN = "t3code://app";
export const ROOT = "/work/shop";
export const PROJECT = {
  id: "p1",
  environmentId: "local",
  title: "Acme Shop",
  workspaceRoot: ROOT,
  repositoryIdentity: { canonicalKey: "github.com/acme/shop", displayName: "acme/shop" },
};
export const PROVIDERS = [
  {
    instanceId: "codex",
    displayName: "Codex",
    models: [{ slug: "gpt-5", name: "GPT-5", capabilities: madeUpReasoning("reasoningEffort") }],
  },
  {
    instanceId: "claude-work",
    displayName: "Claude Work",
    models: [{ slug: "opus", name: "Opus", capabilities: madeUpReasoning("effort") }],
  },
  { instanceId: "claude-home", displayName: "Claude Home", models: [{ slug: "opus", name: "Opus" }] },
];
export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- the main process
export const request = (action, body, headers = { "x-t3code-extras": "1" }) =>
  new Request(`${ORIGIN}${ROUTE}${action}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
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

export async function selfTestNewBranchService(patchedSource) {
  assert.match(patchedSource, new RegExp(`${SERVICE}\\.protocolHandler\\(`));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-new-branch-selftest-"));
  try {
    const refs = "refs/remotes/origin/main\n";
    const git = (args) => {
      const [command] = args.slice(2);
      if (command === "remote") return { stdout: "origin\n" };
      if (command === "for-each-ref") return { stdout: args.at(-1) === "refs/heads" ? "refs/heads/main\n" : refs };
      if (command === "fetch" && args.at(-1).includes("/SHOP-214:"))
        return { error: new Error("exit 128"), stderr: "fatal: couldn't find remote ref refs/heads/SHOP-214" };
      if (command === "rev-parse" && args.at(-1).includes("SHOP-214")) return { error: new Error("exit 1") };
      return {};
    };
    const fake = fakeMainProcess({ dir, git });
    const seen = [];
    const service = loadService(patchedSource, fake);
    const handler = service.protocolHandler((asked) => (seen.push(asked.url), new Response("T3")));
    const own = new Request(`${ORIGIN}/index.html`);
    assert.equal(await (await handler(own)).text(), "T3", "T3's own requests reach T3");
    assert.equal((await handler(request("prepare", {}, {}))).status, 403, "only the app's own pages");
    const prepare = async (body) => (await handler(request("prepare", { root: dir, base: "main", ...body }))).json();
    const made = await prepare({ branch: "SHOP-214" });
    assert.deepEqual([made.state, made.baseRef], ["new", "origin/main"], JSON.stringify(made));
    const fetched = fake.calls.git.filter((args) => args[2] === "fetch").map((args) => args.at(-1));
    assert.deepEqual(fetched, [
      "+refs/heads/SHOP-214:refs/remotes/origin/SHOP-214",
      "+refs/heads/main:refs/remotes/origin/main",
    ]);
    fake.calls.git.length = 0;
    assert.equal((await prepare({ branch: "--force" })).error?.code, "name", "names are checked here too");
    assert.ok(!fake.calls.git.some((args) => args.includes("--force")), "and never reach git");
    assert.equal(seen.length, 1);
    return ["requests: answered here, T3's own passed on", "git: the base is fetched, names are checked"];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the sidebar
const jsx = (type, props, key) => ({ type, props, key });
const component = (name) => Object.defineProperty(function () {}, "name", { value: name });

// Stand-ins for T3's bindings, by their names in the chunk (`b`: the plan's bindings). What the client asked
// for is in `t3`; `t3.setup(snapshot)` is what T3 reports about the setup.
export function fakeT3(b, { threads = [], projects = [PROJECT] } = {}) {
  const t3 = {
    launched: [],
    worktrees: [],
    turns: [],
    renames: [],
    navigations: [],
    toasts: new Map(), // id -> what it shows now
    projects,
    threads: [...threads],
    params: {},
    providers: PROVIDERS,
    // What T3 gives a new thread.
    model: { instanceId: "codex", model: "gpt-5", options: [{ id: "reasoning", value: "high" }] },
    answers: {}, // launch, createWorktree, startTurn: another answer than success
    drafts: { "project-draft": { prompt: "unsent" } },
  };
  const ok = (value) => ({ _tag: "Success", value });
  const calls = {
    [LAUNCH_TAG]: async ({ environmentId, input }) => {
      t3.launched.push(input);
      if (t3.answers.launch) return t3.answers.launch;
      const { threadId: id, projectId, title, workspaceStrategy: how } = input;
      const thread = {
        id,
        environmentId,
        projectId,
        title,
        branch: how.branch,
        worktreePath: how.worktreePath ?? null,
      };
      t3.threads.push({
        ...thread,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      });
      t3.sync?.();
      return ok({ threadId: id });
    },
    createWorktree: async ({ input }) => {
      t3.worktrees.push(input);
      return t3.answers.createWorktree ?? ok({ worktree: { path: "/worktrees/shop/made", refName: input.refName } });
    },
    startTurn: async ({ input }) => {
      t3.turns.push(input);
      return t3.answers.startTurn ?? ok({});
    },
    updateMetadata: async ({ input }) => (t3.renames.push(input), ok({})),
  };
  const router = {
    navigate: async (to) => void t3.navigations.push(to.params.threadId),
    state: {
      get matches() {
        return [{ params: t3.params }];
      },
    },
  };
  let state = {
    draftsByThreadKey: t3.drafts,
    getComposerDraft: ({ threadId }) => state.draftsByThreadKey[threadId],
    getDraftSession: (id) => t3.sessions?.[id] ?? null,
  };
  const listeners = new Set();
  let snapshot = null;
  t3.setup = (next) => {
    snapshot = next;
    for (const listener of [...listeners]) listener(ok(next));
  };
  t3.watchers = () => listeners.size;
  const settings = { defaultRuntimeMode: "full-access" };
  // T3's readers of its settings: whichever they are, each gives what the next one reads from it.
  const reader = () => ({ settings, serverConfig: { settings } });
  const stubs = new Map([
    ...(b.defaults.uses ?? []).map((name) => [name, reader]),
    [b.jsx, { jsx, jsxs: jsx, Fragment: "Fragment" }],
    [b.React, fakeReact],
    [b.useRouter, () => router],
    [
      b.draftStore,
      {
        getState: () => state,
        setState: (changes) => ((state = { ...state, ...changes }), (t3.drafts = state.draftsByThreadKey)),
      },
    ],
    [
      b.toasts,
      {
        add: (options) => {
          const id = `toast-${t3.toasts.size + 1}`;
          t3.toasts.set(id, options);
          return id;
        },
        update: (id, options) => t3.toasts.set(id, { ...t3.toasts.get(id), ...options }),
      },
    ],
    [b.hook, (mutation) => calls[mutation]],
    [b.threadCommands, { startTurn: "startTurn", updateMetadata: "updateMetadata" }],
    [
      b.registry,
      {
        subscribe: (_atom, listener) => (
          listeners.add(listener),
          listener(ok(snapshot)),
          () => listeners.delete(listener)
        ),
      },
    ],
    [b.vcs, { createWorktree: "createWorktree", worktreeSetup: (key) => key }],
    [
      b.defaults.apply,
      ({ threadId }) =>
        (state = {
          ...state,
          draftsByThreadKey: {
            ...state.draftsByThreadKey,
            [threadId]: t3.model && {
              activeProvider: t3.model.instanceId,
              modelSelectionByProvider: { [t3.model.instanceId]: t3.model },
            },
          },
        }),
    ],
    ...(b.providers ? [[b.providers, (id) => (id === "local" ? t3.providers : undefined)]] : []),
    ...(b.isReasoning ? [[b.isReasoning, isMadeUpReasoning]] : []),
    [b.launch.factory, (_registry, { tag }) => tag],
    [b.launch.registry, {}],
    [b.launch.tags, {}],
  ]);
  for (const key of [
    "IconButton",
    "ProjectIcon",
    "Dialog",
    "DialogPopup",
    "DialogHeader",
    "DialogTitle",
    "Input",
    "Button",
  ])
    stubs.set(b[key], component(key));
  for (const key of ["DialogDescription", "DialogPanel", "DialogFooter"]) stubs.set(b[key], component(key));
  return { t3, stubs };
}

// What the main process answers: { info, check, prepare, ... } over the usual ones.
export function answerWith(answers = {}, asked = []) {
  const usual = {
    roots: ({ roots }) => ({ roots: roots.map((root) => ({ root, here: true, worktree: false })) }),
    info: () => ({ remote: "origin", bases: ["main", "development"], base: "development" }),
    refresh: () => ({ refreshed: true }),
    check: ({ branch }) => ({ branch, state: "new", remote: "origin", worktree: null }),
    prepare: ({ branch, base }) => ({
      branch,
      state: "new",
      remote: "origin",
      worktree: null,
      baseRef: `origin/${base}`,
    }),
  };
  globalThis.fetch = async (url, { body }) => {
    const action = url.slice(ROUTE.length);
    const sent = JSON.parse(body);
    asked.push([action, sent]);
    return Response.json({ t3codeExtrasNewBranch: 1, ...(await (answers[action] ?? usual[action])(sent)) });
  };
  return asked;
}

// The client as a page has it: drawn once, with T3's lists handed over.
export function ready(client, t3) {
  Object.assign(client.internals.timing, { checkMs: 0, appearMs: 30, refreshMs: Infinity });
  t3.sync = () => client.sync(t3.projects, [...t3.threads]);
  t3.sync();
  client.internals.Control();
  return client.internals;
}

const STAGES = (status, detail) => [{ id: "setup-script", status, detail }];
export const setupRunning = { phase: "running", stages: STAGES("running"), setupScript: { name: "Install" } };
export const setupDone = { phase: "done", stages: STAGES("done") };
export const setupFailed = {
  phase: "failed",
  stages: STAGES("failed", "exited with 1"),
  error: "Setup script exited with 1.",
};

export async function selfTestNewBranch(code, plan) {
  assert.equal(code.split(`${CLIENT}.Button,{}`).length - 1, 1, "self-test: one button");
  assert.equal(code.split(`${CLIENT}.sync(`).length - 1, 1, "self-test: the sidebar hands its lists over once");
  const report = ["button: between T3's filter and new-thread buttons"];
  await withPage(async () => {
    const asked = answerWith();
    const { t3, stubs } = fakeT3(plan.bindings);
    const client = evaluatePrelude(code, CLIENT, stubs);
    const it = ready(client, t3);
    const drawn = elements(it.Control());
    const own = drawn.find((e) => e.props["data-t3code-extras-new-branch-button"] === "");
    assert.equal(own?.type.name, "IconButton", "self-test: T3's own button");
    assert.equal(own.props.label, "New thread on a new branch");
    own.props.onClick();
    await tick(5);
    assert.equal(it.getUi().open, true, "self-test: a click opens the dialog");
    it.setText("https://linear.app/acme/issue/SHOP-214/round-the-totals");
    it.setUi({ send: "implement" });
    await tick(5);
    const field = elements(it.Form()).find((e) => e.props?.label === "Provider");
    if (plan.bindings.providers) {
      assert.deepEqual(
        field.props.options.map((o) => o.group ?? o.label),
        ["T3 default (Codex · GPT-5)", "Codex", "Claude Work", "Claude Home"],
        "self-test: T3's default by its name, then T3's providers",
      );
      field.props.onChange(field.props.options[2].items[0].value);
      report.push("provider: the one the dialog shows, for the thread and for the quick action");
    } else {
      assert.equal(field.props.options.length, 1);
      report.push("provider: T3's default only (T3's provider list not found)");
    }
    const chosen = plan.bindings.providers ? { instanceId: "claude-work", model: "opus" } : t3.model;
    const reasoning = elements(it.Form()).find((e) => e.props?.label === "Reasoning");
    assert.equal(Boolean(reasoning), Boolean(plan.bindings.isReasoning), "self-test: a level can be chosen");
    if (reasoning) {
      reasoning.props.onChange("max");
      chosen.options = [{ id: "effort", value: "max" }];
      report.push("reasoning: the level the dialog shows");
    }
    const form = textOf(it.Form());
    for (const text of ["New branch", "Project", "Branch or issue", "From", "Provider", "When ready, send", "Create"])
      assert.ok(form.includes(text), `self-test: the dialog has "${text}"`);
    await Promise.all([it.create(), it.create()]);
    assert.equal(t3.launched.length, 1, `self-test: one thread (${it.getUi().error})`);
    const [launch] = t3.launched;
    assert.deepEqual(launch.workspaceStrategy, {
      type: "worktree",
      branch: "SHOP-214",
      baseRef: "origin/development",
      startFromOrigin: true,
    });
    assert.equal(launch.title, "SHOP-214");
    assert.deepEqual(launch.modelSelection, chosen, "self-test: the model that was shown");
    assert.equal(launch.runtimeMode, "full-access", "self-test: T3's default mode");
    assert.deepEqual(Object.keys(t3.drafts), ["project-draft"], "self-test: T3's drafts are as before");
    assert.ok(asked.some(([action]) => action === "prepare"));
    if (plan.bindings.registry) {
      const locked = () => globalThis.__t3xSetupLockStore.size();
      t3.setup(setupRunning);
      await tick(5);
      assert.deepEqual([locked(), t3.turns.length], [1, 0], "self-test: locked during the setup, nothing sent");
      t3.setup(setupDone);
      t3.setup(setupDone);
      await tick(5);
      assert.equal(locked(), 0, "self-test: unlocked");
      if (plan.bindings.threadCommands) {
        assert.equal(t3.turns.length, 1, "self-test: sent once");
        assert.deepEqual(t3.turns[0].modelSelection, chosen, "self-test: sent with the same model");
      }
      report.push("setup: locked, then the quick action is sent once");
    }
    assert.deepEqual(t3.navigations, [launch.threadId], "self-test: the thread is opened");
    report.push("create: T3 makes the worktree with the exact name");
  });
  return report;
}
