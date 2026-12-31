// New branch's dialog and what follows Create, with stand-ins for T3 (see selftest.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { createNewBranchClient } from "../../src/features/new-branch/client.js";
import { clientPrelude, CLIENT, ROUTE } from "../../src/features/new-branch/locate.mjs";
import { createNewBranchRules } from "../../src/features/new-branch/rules.js";
import {
  PROJECT,
  PROVIDERS,
  ROOT,
  answerWith,
  fakeT3,
  ready,
  setupDone,
  setupFailed,
  setupRunning,
  tick,
} from "../../src/features/new-branch/selftest.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { createQuickActionsStore } from "../../src/features/quick-actions/store.js";
import { elements, textOf, withPage } from "../../src/features/review-reminders/selftest.mjs";
import { createSetupLockStore } from "../../src/features/review-reminders/setup-lock-store.js";
import { createReviewSettings } from "../../src/features/review-reminders/settings-store.js";
import { createPicker } from "../../src/features/settings/picker.js";
import { createProviderChoices } from "../../src/features/settings/provider-choices.js";

const STATE_KEY = "t3code-extras:new-branch:v1";
const NAMES = Object.fromEntries(
  [
    "jsx",
    "React",
    "useRouter",
    "draftStore",
    "toasts",
    "hook",
    "threadCommands",
    "ProjectIcon",
    "providers",
    "isReasoning",
    "registry",
    "IconButton",
    "vcs",
    "Dialog",
    "DialogPopup",
    "DialogHeader",
    "DialogTitle",
    "DialogDescription",
    "DialogPanel",
    "DialogFooter",
    "Input",
    "Button",
  ].map((key) => [key, `$${key}`]),
);
const bindings = {
  ...NAMES,
  defaults: { apply: "$apply", uses: ["$settings"], settings: "(e)=>$settings(e).settings" },
  launch: { factory: "$factory", registry: "$mutations", tags: "$tags" },
};
const code = clientPrelude(
  bindings,
  {
    client: createNewBranchClient.toString(),
    flags: createFeatureFlags.toString(),
    rules: createNewBranchRules.toString(),
    actions: createQuickActionsStore.toString(),
    picker: createPicker.toString(),
    lockStore: createSetupLockStore.toString(),
    choices: createProviderChoices.toString(),
    reviewSettings: createReviewSettings.toString(),
  },
  { route: ROUTE },
);

// fn({ it, t3, asked, state }): the client on a page of its own. `reviews`: Review reminders' client.
const on = (options, fn) => () =>
  withPage(async (data) => {
    if (options.features) data.set("t3code-extras:features:v1", JSON.stringify(options.features));
    if (options.state) data.set(STATE_KEY, JSON.stringify(options.state));
    if (options.settings) data.set("t3code-extras:reviews:settings:v1", JSON.stringify(options.settings));
    const asked = answerWith(options.answers);
    const { t3, stubs } = fakeT3({ ...bindings, ...options.bindings }, options);
    if (!stubs.has("$isReasoning")) stubs.set("$isReasoning", null); // as clientPrelude writes it
    if (options.reviews) stubs.set("__t3xReviews", { internals: options.reviews });
    options.before?.(t3);
    const client = evaluatePrelude(code, CLIENT, stubs);
    const it = ready(client, t3);
    const state = () => JSON.parse(data.get(STATE_KEY) ?? "{}");
    const toast = () => [...t3.toasts.values()].at(-1);
    const open = async (text, send) => {
      await it.openDialog();
      await tick(2);
      if (text !== undefined) it.setText(text);
      if (send) it.setUi({ send });
      await tick(3);
    };
    const locked = () => globalThis.__t3xSetupLockStore?.size() ?? 0;
    await fn({ client, it, t3, asked, state, data, toast, open, locked });
  });
const local = (branch, more) => ({ branch, state: "local", remote: "origin", worktree: null, ...more });
const both = (found) => ({ check: () => found, prepare: () => found });

test(
  "the defaults: the open thread's project, its base, nothing to send",
  on(
    {
      projects: [
        PROJECT,
        { ...PROJECT, id: "p2", title: "Docs", workspaceRoot: "/work/docs", repositoryIdentity: null },
      ],
      threads: [{ id: "t1", environmentId: "local", projectId: "p2", branch: "main" }],
      before: (t3) => (t3.params = { threadId: "t1" }),
    },
    async ({ it, open }) => {
      await open();
      assert.deepEqual(
        [it.getUi().key, it.getUi().info.base, it.getUi().send],
        ["project:local:p2", "development", ""],
      );
    },
  ),
);

test(
  "the project used last comes before the open one, with its own quick action",
  on(
    {
      projects: [
        PROJECT,
        { ...PROJECT, id: "p2", title: "Docs", workspaceRoot: "/work/docs", repositoryIdentity: null },
      ],
      threads: [{ id: "t1", environmentId: "local", projectId: "p2", branch: "main" }],
      state: {
        project: "repo:github.com/acme/shop",
        send: { "repo:github.com/acme/shop": "review", "project:local:p2": "gone" },
      },
      before: (t3) => (t3.params = { threadId: "t1" }),
    },
    async ({ it, open }) => {
      await open();
      assert.deepEqual([it.getUi().key, it.getUi().send], ["repo:github.com/acme/shop", "review"]);
      it.chooseProject("project:local:p2");
      assert.equal(it.getUi().send, "", "an action that is gone is not chosen");
    },
  ),
);

test(
  "one entry per repository, on its main checkout",
  on(
    {
      projects: [{ ...PROJECT, id: "w", title: "SHOP-1", workspaceRoot: "/worktrees/shop/1" }, PROJECT],
      answers: {
        roots: ({ roots }) => ({ roots: roots.map((root) => ({ root, here: true, worktree: root !== ROOT })) }),
      },
    },
    async ({ it, open }) => {
      await open();
      assert.deepEqual(
        it.entries().map((e) => [e.title, e.project.id]),
        [["Acme Shop", "p1"]],
      );
    },
  ),
);

test(
  "only the quick actions of the project are offered",
  on({}, async ({ it, open, data }) => {
    const action = (id, projects) => ({ id, label: id, prompt: "x", ...(projects ? { projects } : {}) });
    data.set(
      "t3code-extras:quick-actions:v1",
      JSON.stringify({
        actions: [
          action("all"),
          action("shop", [{ key: "repo:github.com/acme/shop", name: "x" }]),
          action("other", [{ key: "repo:x", name: "x" }]),
        ],
      }),
    );
    await open();
    assert.deepEqual(
      it.actionsFor(it.entries()[0]).map((a) => a.id),
      ["all", "shop"],
    );
  }),
);

test(
  "an action hidden in the project isn't offered, and the remembered one is Nothing",
  on(
    {
      state: { project: null, send: { "repo:github.com/acme/shop": "review" } },
    },
    async ({ it, open, data }) => {
      const save = (except) =>
        data.set(
          "t3code-extras:quick-actions:v1",
          JSON.stringify({ actions: [{ id: "review", label: "Review", prompt: "x", ...(except ? { except } : {}) }] }),
        );
      const picker = () => elements(it.Form()).find((e) => e.props.label === "When ready, send").props;
      save([{ key: "repo:github.com/acme/shop", name: "acme/shop" }]);
      await open();
      assert.equal(it.getUi().send, "");
      assert.deepEqual(picker().options, [{ value: "", label: "Nothing" }]);
      // Hidden while it is chosen.
      it.setUi({ send: "review" });
      assert.equal(picker().value, "");
    },
  ),
);

test(
  "a wrong name says so and makes nothing",
  on({}, async ({ it, t3, open, asked }) => {
    await open("two words");
    assert.deepEqual(it.nameNote(), { text: "No spaces in a branch name", error: true });
    const field = elements(it.Form()).find((e) => e.type?.name === "Input");
    assert.equal(field.props["aria-invalid"], true);
    await it.create();
    assert.equal(t3.launched.length, 0);
    assert.ok(!asked.some(([action]) => action === "prepare"));
  }),
);

test(
  "Create: the exact name from the chosen base, sent once however often it's pressed",
  on({}, async (page) => {
    const { it, t3, open, asked, state, toast, locked } = page;
    await open("fix/Rounding_v2", "implement");
    it.setUi({ base: "main" });
    await Promise.all([it.create(), it.create(), it.create()]);
    assert.equal(t3.launched.length, 1);
    assert.deepEqual(
      asked.filter(([a]) => a === "prepare").map(([, body]) => body),
      [{ root: ROOT, branch: "fix/Rounding_v2", base: "main" }],
    );
    assert.deepEqual(t3.launched[0].workspaceStrategy, {
      type: "worktree",
      branch: "fix/Rounding_v2",
      baseRef: "origin/main",
      startFromOrigin: true,
    });
    assert.ok(!("initialMessage" in t3.launched[0]));
    assert.deepEqual([it.getUi().open, it.getUi().text], [false, ""]);
    t3.setup(setupRunning);
    await tick(3);
    assert.equal(locked(), 1);
    assert.match(toast().title, /^Running the setup script/);
    assert.equal(Object.keys(state().jobs).length, 1, "kept while it waits");
    for (let i = 0; i < 3; i++) t3.setup(setupDone);
    await tick(5);
    assert.equal(t3.turns.length, 1);
    assert.match(t3.turns[0].message.text, /^Read the task/);
    assert.equal(t3.turns[0].threadId, t3.launched[0].threadId);
    assert.deepEqual(t3.renames, [{ threadId: t3.launched[0].threadId, title: "fix/Rounding_v2" }]);
    assert.deepEqual(
      [locked(), state().jobs, state().send, t3.watchers()],
      [0, {}, { "repo:github.com/acme/shop": "implement" }, 0],
    );
    assert.equal(toast().description, 'Sent "Implement".');
    await open();
    assert.equal(it.getUi().send, "implement", "remembered for the project");
  }),
);

test(
  "nothing to send: the thread is opened and unlocked",
  on({}, async ({ it, t3, open, toast, locked, state }) => {
    await open("SHOP-1");
    await it.create();
    t3.setup(setupDone);
    await tick(3);
    assert.deepEqual([t3.turns.length, locked(), toast().title], [0, 0, "SHOP-1 is ready"]);
    assert.deepEqual(state().jobs, {});
  }),
);

for (const [name, act, title, why] of [
  [
    "the setup script fails",
    ({ t3 }) => t3.setup(setupFailed),
    /was not set up/,
    /setup script failed \(exited with 1\)/,
  ],
  ["it is cancelled in T3", ({ t3 }) => t3.setup({ phase: "cancelled", stages: [] }), /was cancelled/, /./],
  [
    "Use now",
    ({ t3 }) => globalThis.__t3xSetupLockStore.release(t3.launched[0].threadId),
    /is unlocked/,
    /may still be running/,
  ],
])
  test(
    `${name}: nothing is sent by itself, one click sends it once`,
    on({}, async (page) => {
      const { it, t3, open, toast, locked } = page;
      await open("SHOP-2", "implement");
      await it.create();
      t3.setup(setupRunning);
      await tick(3);
      act(page);
      await tick(3);
      t3.setup(setupDone); // whatever comes later
      await tick(3);
      assert.deepEqual([t3.turns.length, locked()], [0, 0]);
      assert.match(toast().title, title);
      assert.match(toast().description, why);
      assert.match(toast().description, /"Implement" was not sent\.$/);
      const { children, onClick } = toast().actionProps;
      assert.equal(children, "Send now");
      onClick();
      onClick();
      await tick(3);
      assert.equal(t3.turns.length, 1);
    }),
  );

test(
  "the worktree can't be made: T3's reason, nothing sent, and the dialog has what was typed",
  on({}, async ({ it, t3, open, toast, locked, state }) => {
    await open("SHOP-2", "implement");
    it.setUi({ base: "main" });
    await it.create();
    t3.setup({
      phase: "failed",
      stages: [],
      error: "Workspace preparation failed during provision worktree: the folder is taken",
    });
    await tick(3);
    assert.deepEqual([t3.turns.length, locked(), state().jobs], [0, 0, {}]);
    assert.equal(toast().title, "The worktree for SHOP-2 was not made");
    assert.equal(toast().description, 'the folder is taken. "Implement" was not sent.');
    assert.equal(it.getUi().open, false);
    toast().actionProps.onClick();
    await tick(3);
    const { open: shown, text, base, send } = it.getUi();
    assert.deepEqual([shown, text, base, send], [true, "SHOP-2", "main", "implement"]);
  }),
);

test(
  "the remote's branches are read again when the dialog opens; offline it says so and goes on",
  on({ answers: { refresh: () => ({ refreshed: false, problem: "GitHub can't be reached" }) } }, async (page) => {
    page.it.timing.refreshMs = 1000;
    await page.open("SHOP-2");
    assert.equal(page.asked.filter(([action]) => action === "refresh").length, 1);
    assert.match(textOf(page.it.Form()), /GitHub can't be reached\. The branches may be out of date/);
    await page.it.create();
    assert.equal(page.t3.launched.length, 1);
  }),
);

test(
  "the project has its own settings for reaching the remote: the dialog says so quietly, and Create works",
  on({ answers: { refresh: () => ({ refreshed: false, skipped: true }) } }, async (page) => {
    page.it.timing.refreshMs = 1000;
    await page.open("SHOP-2");
    const form = page.it.Form();
    const text =
      "Branches weren't refreshed: this project has its own git settings for reaching the remote. Create still fetches.";
    assert.ok(textOf(form).includes(text));
    assert.ok(!textOf(form).includes("out of date"));
    await page.it.create();
    assert.equal(page.t3.launched.length, 1);
  }),
);

test(
  "a script that runs next to the agent and fails is a failure too",
  on({}, async ({ it, t3, open }) => {
    await open("SHOP-2", "implement");
    await it.create();
    t3.setup({ ...setupDone, stages: [{ id: "setup-script", status: "failed" }] });
    await tick(3);
    assert.equal(t3.turns.length, 0);
  }),
);

test(
  "a script still running after the agent's part is done, then failed: nothing is sent",
  on({}, async ({ it, t3, open, locked, toast }) => {
    await open("SHOP-2", "implement");
    await it.create();
    const stages = (script) => [
      { id: "agent", status: "done" },
      { id: "setup-script", status: script },
    ];
    t3.setup({ ...setupRunning, stages: stages("running") });
    await tick(5);
    assert.deepEqual([t3.turns.length, locked()], [0, 1], "still waiting");
    t3.setup({ ...setupDone, stages: stages("failed") });
    await tick(5);
    assert.deepEqual([t3.turns.length, locked()], [0, 0]);
    assert.match(toast().title, /was not set up/);
  }),
);

test(
  "sending fails: tried again with the same ids",
  on({}, async ({ it, t3, open, toast }) => {
    t3.answers.startTurn = { _tag: "Failure", failure: { message: "Not connected" } };
    await open("SHOP-3", "implement");
    await it.create();
    t3.setup(setupDone);
    await tick(3);
    assert.match(toast().title, /was not sent/);
    assert.equal(toast().description, "Not connected.");
    delete t3.answers.startTurn;
    toast().actionProps.onClick();
    await tick(3);
    assert.equal(t3.turns.length, 2);
    assert.equal(t3.turns[0].commandId, t3.turns[1].commandId, "T3 takes a command once");
    assert.equal(t3.turns[0].message.messageId, t3.turns[1].message.messageId);
  }),
);

const job = (aliveAt) => ({
  environmentId: "local",
  threadId: "t9",
  branch: "SHOP-9",
  label: "Implement",
  text: "Do it",
  at: Date.now(),
  aliveAt,
});
test(
  "after a restart in the middle nothing is sent by itself, and it is offered once",
  on(
    {
      state: { jobs: { a: job(Date.now() - 60_000), b: job(Date.now()), c: { at: Date.now() } } },
    },
    async ({ it, t3, toast, state }) => {
      it.offerLost();
      it.offerLost();
      assert.equal(t3.turns.length, 0);
      assert.equal(t3.toasts.size, 1);
      assert.deepEqual(Object.keys(state().jobs), ["b"], "another window still waits for that one");
      toast().actionProps.onClick();
      await tick(3);
      assert.deepEqual([t3.turns.length, t3.turns[0].commandId], [1, "t3code-extras:new-branch:a:send"]);
    },
  ),
);

test(
  "failures in the dialog keep what was typed",
  on(
    {
      answers: {
        prepare: () => ({
          error: { code: "network", message: "origin can't be reached. Check your internet connection" },
        }),
      },
    },
    async ({ it, t3, open }) => {
      await open("SHOP-4", "implement");
      await it.create();
      const { open: isOpen, text, send, busy, error } = it.getUi();
      assert.deepEqual([isOpen, text, send, busy], [true, "SHOP-4", "implement", false]);
      assert.match(error, /can't be reached/);
      assert.ok(textOf(it.Form()).includes(error));
      assert.equal(t3.launched.length, 0);
      it.closeDialog();
      await open();
      assert.equal(it.getUi().text, "SHOP-4", "also after it was closed");
    },
  ),
);

test(
  "T3 refuses: its reason is in the dialog, nothing waits",
  on({}, async ({ it, t3, open, state, locked }) => {
    t3.answers.launch = {
      _tag: "Failure",
      failure: { message: 'Branch "SHOP-4" already exists in project "Acme Shop".' },
    };
    await open("SHOP-4", "implement");
    await it.create();
    assert.match(it.getUi().error, /already exists/);
    assert.deepEqual(
      [it.getUi().open, it.getUi().text, locked(), t3.watchers(), state().jobs, t3.toasts.size],
      [true, "SHOP-4", 0, 0, {}, 0],
    );
  }),
);

test(
  "a branch that turns out to exist is said before it is used",
  on(
    {
      answers: { prepare: ({ branch }) => local(branch) },
    },
    async ({ it, t3, open }) => {
      await open("SHOP-5");
      await it.create();
      assert.match(it.getUi().error, /exists already/);
      assert.equal(t3.launched.length + t3.worktrees.length, 0);
      assert.match(it.nameNote().text, /^Uses the existing branch/);
      await it.create();
      assert.deepEqual([t3.worktrees.length, t3.launched.length], [1, 1]);
    },
  ),
);

const reviews = (how) => ({ watchTerminals: () => ({ close() {} }), waitForSetup: async () => how });
test(
  "an existing branch: a worktree on it, without a new branch or a base",
  on(
    {
      answers: both(local("SHOP-6")),
      reviews: reviews("none"),
    },
    async ({ it, t3, open }) => {
      await open("SHOP-6", "implement");
      assert.equal(it.nameNote().text, "Uses the existing branch");
      await it.create();
      await tick(40);
      assert.deepEqual(t3.worktrees, [{ cwd: ROOT, path: null, refName: "SHOP-6" }]);
      assert.deepEqual(t3.launched[0].workspaceStrategy, {
        type: "existing_worktree",
        worktreePath: "/worktrees/shop/made",
        branch: "SHOP-6",
      });
      assert.equal(t3.turns.length, 1, "no setup script: sent");
    },
  ),
);

test(
  "a branch on the remote only gets a local one that follows it",
  on(
    {
      answers: both(local("SHOP-6", { state: "remote" })),
    },
    async ({ it, t3, open }) => {
      await open("SHOP-6");
      assert.equal(it.nameNote().text, "Uses the existing branch on origin");
      await it.create();
      assert.deepEqual(t3.worktrees, [{ cwd: ROOT, path: null, refName: "origin/SHOP-6", newRefName: "SHOP-6" }]);
    },
  ),
);

test(
  "its worktree is used; a script T3 doesn't report on is not taken as a success",
  on(
    {
      answers: both(local("SHOP-7", { worktree: "/worktrees/shop/7" })),
      reviews: reviews("done"),
    },
    async ({ it, t3, open, toast }) => {
      await open("SHOP-7", "implement");
      assert.equal(it.nameNote().text, "Uses the existing branch and its worktree");
      await it.create();
      await tick(40);
      assert.equal(t3.worktrees.length, 0);
      assert.equal(t3.launched[0].workspaceStrategy.worktreePath, "/worktrees/shop/7");
      assert.equal(t3.turns.length, 0);
      assert.match(toast().description, /doesn't say if the setup worked/);
      assert.equal(toast().actionProps.children, "Send now");
    },
  ),
);

test(
  "a listed worktree that isn't this project's: the dialog names it, and no thread is made",
  on(
    {
      answers: {
        ...both(local("SHOP-7", { foreign: "/code/notes" })),
        prepare: () => ({ error: { code: "worktree", message: "Not part of this project" } }),
      },
    },
    async ({ it, t3, open }) => {
      await open("SHOP-7", "implement");
      assert.deepEqual(it.nameNote(), {
        text: "The worktree listed for it isn't part of this project: /code/notes",
        error: true,
      });
      await it.create();
      assert.deepEqual([t3.launched.length, t3.worktrees.length], [0, 0]);
      assert.equal(it.getUi().error, "Not part of this project");
    },
  ),
);

test(
  "a branch open in the project's folder: a thread there",
  on(
    {
      answers: both(local("SHOP-7", { worktree: ROOT, isMain: true, isProject: true })),
    },
    async ({ it, t3, open }) => {
      await open("SHOP-7", "implement");
      assert.deepEqual(it.nameNote(), { text: "Uses the existing branch, open in the project's folder" });
      await it.create();
      await tick(40);
      assert.deepEqual(t3.launched[0].workspaceStrategy, { type: "root", branch: "SHOP-7" });
      assert.equal(t3.turns.length, 1);
    },
  ),
);

const thread = (id, more) => ({
  id,
  environmentId: "local",
  projectId: "p1",
  branch: "SHOP-8",
  updatedAt: "2026-01-01T00:00:00Z",
  ...more,
});

test(
  "a project that is a linked worktree, and its own branch: a thread in its folder",
  on(
    {
      answers: both(local("SHOP-7", { worktree: ROOT, isMain: false, isProject: true })),
    },
    async ({ it, t3, open }) => {
      await open("SHOP-7");
      assert.equal(it.nameNote().text, "Uses the existing branch, open in the project's folder");
      await it.create();
      assert.deepEqual(t3.launched[0].workspaceStrategy, { type: "root", branch: "SHOP-7" });
    },
  ),
);

// Open in the main checkout, and the project is a linked worktree of it.
const elsewhere = {
  check: () => local("SHOP-8", { isMain: true, isProject: false, elsewhere: "/code/shop" }),
  prepare: () => ({ error: { code: "elsewhere", message: "Open in another folder" } }),
};
const submit = (it) => elements(it.Form()).find((e) => e.props?.type === "submit").props;
const ELSEWHERE = { text: "The branch is open in /code/shop, which isn't this project's folder", error: true };
test(
  "a branch open in a folder that isn't the project's: the dialog names it, and no thread is made",
  on({ answers: elsewhere }, async ({ it, t3, open }) => {
    await open("SHOP-8");
    assert.deepEqual(it.nameNote(), ELSEWHERE);
    assert.equal(submit(it).disabled, true);
    await it.create();
    assert.deepEqual([t3.launched.length, t3.worktrees.length, it.getUi().open], [0, 0, true]);
  }),
);

test(
  "Enter before the check is back: the same, and Create goes off",
  on({ answers: elsewhere }, async ({ it, t3, open }) => {
    await open("SHOP-8");
    it.setUi({ found: null });
    assert.equal(submit(it).disabled, false);
    await it.create();
    assert.deepEqual([it.nameNote(), it.getUi().error, it.getUi().busy], [ELSEWHERE, null, false]);
    assert.equal(submit(it).disabled, true);
    assert.equal(t3.launched.length, 0);
  }),
);

test(
  "a branch open in a folder that isn't the project's, with a thread: it is opened",
  on({ answers: elsewhere, threads: [thread("there")] }, async ({ it, t3, open }) => {
    await open("SHOP-8");
    it.setUi({ found: null }); // Enter before the check is back: first the dialog says what will happen
    await it.create();
    assert.deepEqual([it.nameNote(), t3.navigations], [{ text: "Uses the existing branch: opens its thread" }, []]);
    assert.equal(submit(it).disabled, false);
    await it.create();
    assert.deepEqual([t3.navigations, t3.launched.length, it.getUi().open], [["there"], 0, false]);
  }),
);
test(
  "its thread is opened, and nothing is sent",
  on(
    {
      answers: both(local("SHOP-8", { worktree: "/worktrees/shop/8" })),
      threads: [
        thread("old"),
        thread("newest", { updatedAt: "2026-01-03T00:00:00Z", branch: "renamed", worktreePath: "/worktrees/shop/8" }),
        thread("archived", { updatedAt: "2026-01-04T00:00:00Z", archivedAt: "2026-01-05T00:00:00Z" }),
        thread("helper", { updatedAt: "2026-01-04T00:00:00Z", lineage: { relationshipToParent: "subagent" } }),
        thread("elsewhere", { updatedAt: "2026-01-04T00:00:00Z", projectId: "p9" }),
      ],
    },
    async ({ it, t3, open }) => {
      await open("SHOP-8", "implement");
      assert.equal(it.nameNote().text, "Uses the existing branch: opens its thread");
      await it.create();
      await tick(3);
      assert.deepEqual(
        [t3.navigations, t3.launched.length, t3.worktrees.length, t3.turns.length],
        [["newest"], 0, 0, 0],
      );
      assert.equal(it.getUi().open, false);
    },
  ),
);

test(
  "a thread on a branch that is gone is not taken for a new branch's",
  on({ threads: [thread("old")] }, async ({ it, t3, open }) => {
    await open("SHOP-8");
    await it.create();
    assert.equal(t3.launched.length, 1);
  }),
);

test(
  "without T3's setup progress nothing is sent by itself",
  on({ bindings: { registry: undefined } }, async ({ t3, it, open }) => {
    await open("SHOP-1");
    assert.ok(it.getUi().open && t3.launched.length === 0);
  }),
);

test(
  "switched off: no button, no dialog",
  on({ features: { "new-branch": false } }, async ({ it }) => {
    assert.equal(it.Control(), null);
  }),
);

// ---------------------------------------------------------------- the provider
const KEY = "repo:github.com/acme/shop";
const WORK = { instanceId: "claude-work", model: "opus" };
const HOME = { instanceId: "claude-home", model: "opus" };
const CODEX = { instanceId: "codex", model: "gpt-5" };
const field = (it, label = "Provider") => elements(it.Form()).find((e) => e.props?.label === label).props;
const without = (id) => PROVIDERS.filter((p) => p.instanceId !== id);
const off = (id) => PROVIDERS.map((p) => (p.instanceId === id ? { ...p, enabled: false } : p));
const T3_NAME = "T3 default (Codex · GPT-5)";
const all = {
  state: { models: { [KEY]: HOME } },
  settings: { newThreadModel: CODEX, projects: { "Acme/Shop": { model: WORK, seenAt: Date.now() } } },
};

for (const [name, options, title] of [
  ["nothing saved: T3's default, by its name", {}, T3_NAME],
  ["what was used here last comes first", all, "Claude Home · Opus"],
  ["else the repository's New thread provider", { settings: all.settings }, "Claude Work · Opus"],
  ["else the global one", { settings: { newThreadModel: WORK } }, "Claude Work · Opus"],
  [
    "T3's default set for the repository",
    { settings: { newThreadModel: WORK, projects: { "acme/shop": { model: "t3", seenAt: Date.now() } } } },
    T3_NAME,
  ],
  ["T3's default used here last", { ...all, state: { models: { [KEY]: "t3" } } }, T3_NAME],
  ["the last one is off: the repository's", { ...all, providers: off("claude-home") }, "Claude Work · Opus"],
  ["the repository's is gone too: the global one", { ...all, providers: [PROVIDERS[0]] }, "Codex · GPT-5"],
  ["the model is gone", { settings: { newThreadModel: { ...WORK, model: "older" } } }, T3_NAME],
  ["unreadable: passed over", { state: { models: { [KEY]: 7 } } }, T3_NAME],
  [
    "Review reminders switched off: its settings still count",
    { settings: all.settings, features: { "review-reminders": false } },
    "Claude Work · Opus",
  ],
  [
    "T3's provider list isn't in this build: T3's default",
    { ...all, bindings: { providers: null } },
    "T3 default (codex · gpt-5)",
  ],
])
  test(
    `the provider: ${name}`,
    on({ ...options, before: (t3) => (t3.providers = options.providers ?? PROVIDERS) }, async ({ it, t3, open }) => {
      await open("SHOP-1");
      assert.equal(field(it).title, title);
      assert.equal(field(it).invalid, false);
      const shown = it.providerState(it.entries()[0]).saved ?? t3.model;
      await it.create();
      assert.deepEqual(t3.launched[0].modelSelection, shown);
    }),
  );

test(
  "the thread and the message get the provider that was shown, whatever changes in between",
  on({}, async ({ it, t3, open, state, data }) => {
    await open("SHOP-1", "implement");
    field(it).onChange(field(it).options[2].items[0].value);
    assert.equal(state().models?.[KEY], undefined, "not remembered before Create");
    await it.create();
    assert.deepEqual(t3.launched[0].modelSelection, WORK);
    assert.deepEqual(state().models, { [KEY]: WORK });
    t3.setup(setupRunning);
    // T3's default, the setting and the thread's own model are changed while it waits.
    t3.model = HOME;
    data.set("t3code-extras:reviews:settings:v1", JSON.stringify({ newThreadModel: HOME }));
    t3.threads = t3.threads.map((thread) => ({ ...thread, modelSelection: HOME }));
    t3.sync();
    t3.setup(setupDone);
    await tick(5);
    assert.deepEqual(
      t3.turns.map((turn) => turn.modelSelection),
      [WORK],
    );
  }),
);

test(
  "T3's default goes with its own options, and stays T3's default next time",
  on({}, async ({ it, t3, open, state }) => {
    await open("SHOP-1", "implement");
    await it.create();
    t3.setup(setupDone);
    await tick(5);
    assert.deepEqual([t3.launched[0].modelSelection, t3.turns[0].modelSelection], [t3.model, t3.model]);
    assert.ok(t3.model.options);
    assert.deepEqual(state().models, { [KEY]: "t3" });
  }),
);

// ---- its reasoning
const at = (choice, id, value) => ({ ...choice, options: [{ id, value }] });
for (const [name, options, sent] of [
  ["the model's default sends none", { settings: { newThreadModel: WORK } }, WORK],
  ["the settings' level", { settings: { newThreadModel: at(WORK, "effort", "max") } }, at(WORK, "effort", "max")],
  ["a model without reasoning", { ...all, state: { models: { [KEY]: at(HOME, "effort", "max") } } }, HOME],
  [
    "the level used here last, as Codex' own option",
    { state: { models: { [KEY]: at(CODEX, "reasoningEffort", "medium") } } },
    at(CODEX, "reasoningEffort", "medium"),
  ],
  ["a level that is gone: the default", { settings: { newThreadModel: at(WORK, "effort", "old") } }, WORK],
  [
    "the repository's own model has its own, not the global one's",
    {
      settings: {
        newThreadModel: at(CODEX, "reasoningEffort", "max"),
        projects: { "acme/shop": { model: WORK, seenAt: Date.now() } },
      },
    },
    WORK,
  ],
  [
    "T3's levels aren't in this build: none",
    { settings: { newThreadModel: at(WORK, "effort", "max") }, bindings: { isReasoning: null } },
    WORK,
  ],
])
  test(
    `the reasoning: ${name}`,
    on(options, async ({ it, t3, open }) => {
      await open("SHOP-1", "implement");
      await it.create();
      t3.setup(setupDone);
      await tick(5);
      assert.deepEqual([t3.launched[0].modelSelection, t3.turns[0].modelSelection], [sent, sent]);
    }),
  );

test(
  "the Reasoning field: only for a chosen model that has it; another model keeps the level if it can",
  on({}, async ({ it, t3, open, state }) => {
    const names = () =>
      elements(it.Form())
        .filter((e) => e.props?.options && e.props.label)
        .map((e) => e.props.label);
    await open("SHOP-1");
    assert.deepEqual(names(), ["Project", "From", "Provider", "When ready, send"], "not for T3's default");
    const pick = (group) => field(it).onChange(field(it).options.find((o) => o.group === group).items[0].value);
    pick("Claude Home"); // has no reasoning
    assert.equal(names().includes("Reasoning"), false);
    pick("Claude Work");
    assert.deepEqual(
      field(it, "Reasoning").options.map((o) => o.label),
      ["Default (High)", "Medium", "High", "Max"],
      "T3's names, without what it only writes into the prompt",
    );
    field(it, "Reasoning").onChange("max");
    pick("Codex");
    assert.deepEqual(it.getUi().model, at(CODEX, "reasoningEffort", "max"));
    // Gone while the dialog is open: shown as such, and Create goes on with the default.
    t3.providers = PROVIDERS.map((p) => ({
      ...p,
      models: p.models.map((m) => ({
        ...m,
        capabilities: {
          optionDescriptors: m.capabilities?.optionDescriptors.map((d) => ({
            ...d,
            options: d.options.filter(({ id }) => id !== "max"),
          })),
        },
      })),
    }));
    const { value, invalid, title } = field(it, "Reasoning");
    assert.deepEqual([value, invalid, title], ["max", true, "Unavailable: Default (High) is used"]);
    await it.create();
    assert.deepEqual(t3.launched[0].modelSelection, CODEX);
    assert.deepEqual(state().models, { [KEY]: at(CODEX, "reasoningEffort", "max") });
  }),
);

test(
  "the shown provider is off or gone at Create: it says so and makes nothing",
  on({ settings: { newThreadModel: WORK } }, async ({ it, t3, open, state }) => {
    await open("SHOP-1", "implement");
    for (const [providers, name] of [
      [off("claude-work"), "Claude Work · Opus"],
      [without("claude-work"), "claude-work · opus"],
    ]) {
      t3.providers = providers;
      await it.create();
      assert.equal(it.getUi().error, `${name} can't be used now. Choose another provider`);
      assert.deepEqual([field(it).invalid, field(it).title], [true, name], "still shown, not replaced");
    }
    assert.deepEqual([t3.launched.length, t3.worktrees.length, state().models ?? {}], [0, 0, {}]);
    assert.deepEqual([it.getUi().open, it.getUi().text], [true, "SHOP-1"]);
  }),
);

test(
  "T3's default changed since it was shown: said first, used after another Create",
  on({}, async ({ it, t3, open }) => {
    await open("SHOP-1");
    t3.model = WORK;
    await it.create();
    assert.equal(t3.launched.length, 0);
    assert.equal(it.getUi().error, "T3's default is Claude Work · Opus now. Press Create again to use it");
    assert.equal(field(it).title, "T3 default (Claude Work · Opus)");
    await it.create();
    assert.deepEqual(t3.launched[0].modelSelection, WORK);
  }),
);

test(
  "T3 has no default: said, and another provider can be chosen",
  on({ before: (t3) => (t3.model = null) }, async ({ it, t3, open }) => {
    await open("SHOP-1");
    assert.deepEqual([field(it).title, field(it).invalid], ["T3 default (no model)", true]);
    await it.create();
    assert.match(it.getUi().error, /no default model for a new thread\. Choose a provider/);
    assert.equal(t3.launched.length, 0);
    it.setUi({ model: HOME });
    await it.create();
    assert.deepEqual(t3.launched[0].modelSelection, HOME);
  }),
);

test(
  "a thread that exists keeps its own provider",
  on(
    {
      answers: both(local("SHOP-8", { worktree: "/worktrees/shop/8" })),
      threads: [thread("old", { modelSelection: HOME })],
    },
    async ({ it, t3, open, state }) => {
      await open("SHOP-8", "implement");
      const { value, disabled, emptyText } = field(it);
      assert.deepEqual([value, disabled, emptyText], ["", true, "The thread's own"]);
      t3.providers = []; // not even looked at
      await it.create();
      assert.deepEqual([t3.navigations, t3.launched.length, t3.turns.length], [["old"], 0, 0]);
      assert.deepEqual([t3.threads[0].modelSelection, state().models], [HOME, {}]);
    },
  ),
);

test(
  "T3 refuses the thread: the provider isn't remembered",
  on({}, async ({ it, t3, open, state }) => {
    t3.answers.launch = { _tag: "Failure", failure: { message: "Provider instance is disabled" } };
    await open("SHOP-4");
    it.setUi({ model: WORK });
    await it.create();
    assert.deepEqual([it.getUi().error, it.getUi().model, state().models], ["Provider instance is disabled", WORK, {}]);
  }),
);
