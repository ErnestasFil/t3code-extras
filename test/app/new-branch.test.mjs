// The New branch button on T3 Code's real chunks, and its dialog in T3's own components in headless Chrome
// with a real git repository (skipped without the app or Chrome). Only copies are read.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildNewBranchPatch,
  buildNewBranchServicePatch,
  newBranchFeature,
  newBranchServiceFeature,
} from "../../src/features/new-branch/index.mjs";
import { planNewBranch } from "../../src/features/new-branch/locate.mjs";
import { setupDone, setupFailed, setupRunning } from "../../src/features/new-branch/selftest.mjs";
import { buildReviewRemindersPatch, buildReviewServicePatch } from "../../src/features/review-reminders/index.mjs";
import { git, env, makeRepository } from "../helpers/made-up-repository.mjs";
import { openNewBranchPage, patchedPage } from "../helpers/new-branch-page.mjs";
import { renameAll } from "../helpers/rename.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { hasChrome } from "../helpers/t3-page.mjs";

const sidebar = archive ? archive.readText(newBranchFeature.findTarget(archive)) : "";
const mainProcess = archive ? archive.readText(newBranchServiceFeature.findTarget(archive)) : "";

test("every clue agrees and nothing is missing", skipWithoutApp, async () => {
  const notes = [];
  const { warnings, report } = await buildNewBranchPatch(sidebar, { archive, notes });
  assert.deepEqual([notes, warnings], [[], []]);
  assert.ok(report.includes("setup: locked, then the quick action is sent once"), report.join("\n"));
});

test("the same places after every name changed", skipWithoutApp, () => {
  const places = (source) => planNewBranch(source, { archive }).edits.length;
  assert.equal(places(renameAll(sidebar)), places(sidebar));
});

test("the same places in the chunk Review reminders patched", skipWithoutApp, async () => {
  const { code } = await buildReviewRemindersPatch(sidebar, { archive });
  const notes = [];
  const plan = planNewBranch(code, { archive, notes });
  assert.deepEqual([notes, plan.warnings], [[], []]);
  assert.equal(plan.bindings.IconButton, planNewBranch(sidebar, { archive }).bindings.IconButton);
});

test("the main process: alone and around Review reminders' own part", skipWithoutApp, async () => {
  const notes = [];
  await buildNewBranchServicePatch(mainProcess, { notes });
  const { code } = await buildReviewServicePatch(mainProcess);
  await buildNewBranchServicePatch(code, { notes });
  assert.deepEqual(notes, []);
});

test("not added without its main-process part", skipWithoutApp, () => {
  assert.throws(() => newBranchFeature.build(sidebar, { archive, built: [] }), /^Error: locate: the main process part/);
});

const skip = archive ? (hasChrome() ? {} : { skip: "no Chrome (set CHROME)" }) : skipWithoutApp;
const BUTTON = `document.querySelector("[data-t3code-extras-new-branch-button]")`;
const FORM = `document.querySelector("[data-t3code-extras-new-branch]")`;
const NAME = `document.getElementById("t3code-extras-new-branch-name")`;
const picker = (label) => `document.querySelector('[data-t3code-extras-new-branch] [aria-label="${label}"]')`;
const toast = (text) =>
  `[...document.querySelectorAll('[data-slot="toast-viewport"]')].some((e) => e.innerText.includes(${JSON.stringify(text)}))`;
const stored = {
  "t3code-extras:quick-actions:v1": JSON.stringify({
    actions: [{ id: "implement", label: "Implement issue", prompt: "Implement this issue." }],
  }),
};

describe("in T3's own page", { ...skip, concurrency: 3 }, () => {
  let page;
  let dir;
  let count = 0;
  before(async () => {
    if (skip.skip) return;
    page = await patchedPage(archive);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3x-new-branch-page-")));
  });
  after(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

  const on = (options, fn) => async () => {
    const at = path.join(dir, `r${++count}`);
    const { root, other } = makeRepository(at, { worky: '{"baseBranch":"development"}' });
    const workspaceRoot = options.project?.(root, at) ?? root;
    const repositoryIdentity = { canonicalKey: "github.com/acme/shop", displayName: "acme/shop" };
    const projects = [{ id: "p1", environmentId: "local", title: "Acme Shop", workspaceRoot, repositoryIdentity }];
    const it = await openNewBranchPage(archive, { page, root, env, projects, stored, ...options });
    try {
      const open = async () => {
        await it.click(BUTTON);
        await it.until(`document.activeElement === ${NAME}`, "the focus in the name");
        await it.until(`${picker("From")}?.innerText.includes("development")`, "the base from worky.json");
      };
      const log = (what) => it.evaluate(`__madeUp.log.filter(([w]) => w === "${what}").map(([, input]) => input)`);
      const branches = () => git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
      const worktrees = () => git(root, "worktree", "list", "--porcelain").match(/^worktree /gm).length;
      await fn({ ...it, root, other, open, log, branches, worktrees });
      assert.deepEqual(it.errors, []);
    } finally {
      await it.close();
    }
  };

  // The three buttons of the Search row, as they are drawn.
  const ROW = `(() => {
    const own = ${BUTTON};
    const all = [...own.parentElement.querySelectorAll("button")];
    const look = (b) => {
      const { width, height, top } = b.getBoundingClientRect();
      const { color, borderRadius, backgroundColor } = getComputedStyle(b);
      const svg = b.querySelector("svg").getBoundingClientRect();
      return JSON.stringify({ width, height, top, color, borderRadius, backgroundColor, svg: [svg.width, svg.height] });
    };
    const search = document.querySelector('input[type="search"]').getBoundingClientRect();
    return {
      labels: all.map((b) => b.getAttribute("aria-label")),
      looks: new Set(all.map(look)).size,
      search: search.width,
      right: all.at(-1).getBoundingClientRect().right,
      overlap: search.right > all[0].getBoundingClientRect().left,
    };
  })()`;
  for (const width of [256, 190])
    test(
      `three alike buttons in a ${width} px sidebar, and Search gives the space`,
      on({ sidebar: width }, async ({ evaluate }) => {
        const row = await evaluate(ROW);
        assert.equal(row.labels.length, 3);
        assert.equal(row.labels[1], "New thread on a new branch");
        assert.equal(row.labels[2], "New thread");
        assert.equal(row.looks, 1, "same size, colour and corners");
        assert.ok(row.right <= width && !row.overlap, JSON.stringify(row));
        assert.ok(row.search > 30, `Search has ${row.search} px`);
      }),
    );

  test(
    "a project with its own settings for reaching the remote: a quiet line, and Create works",
    on({}, async ({ root, open, type, press, until, evaluate, log }) => {
      git(root, "config", "remote.origin.uploadpack", "git-upload-pack ");
      await open();
      const line = `[...document.querySelectorAll("[data-t3code-extras-new-branch] p")]
        .find((p) => p.innerText.includes("settings for reaching the remote. Create still fetches."))`;
      await until(line, "the line");
      assert.ok(await evaluate(`${line}.className.includes("text-muted-foreground") && ${line}.role === "status"`));
      await type("SHOP-215");
      await press("Enter");
      await until(`__madeUp.log.some(([w]) => w === "launch")`, "the thread");
      assert.equal((await log("launch"))[0].workspaceStrategy.branch, "SHOP-215");
    }),
  );

  test(
    "Enter twice: one branch with the exact name from the newest base, sent once after the setup",
    on({}, async ({ root, other, open, type, press, click, until, evaluate, log, branches, worktrees, call }) => {
      git(other, "switch", "-q", "development");
      git(other, "commit", "-q", "--allow-empty", "-m", "Newer");
      git(other, "push", "-q", "origin", "development");
      const newest = git(other, "rev-parse", "HEAD");
      await open();
      await type("https://linear.app/acme/issue/SHOP-214/round-the-totals");
      assert.equal(await evaluate(`${NAME}.value`), "SHOP-214");
      await click(picker("When ready, send"));
      await until(`document.querySelector('[role="option"]')`);
      await click(`[...document.querySelectorAll('[role="option"]')].find((o) => o.innerText === "Implement issue")`);
      await evaluate(`${NAME}.focus()`);
      await press("Enter");
      await press("Enter");
      await until(`!${FORM}`, "the dialog closes");
      const [thread, ...more] = await log("launch");
      assert.deepEqual([thread.title, more], ["SHOP-214", []]);
      assert.deepEqual([branches(), worktrees()], [["SHOP-214", "main"], 2]);
      assert.equal(git(root, "rev-parse", "SHOP-214"), newest);
      assert.notEqual(await evaluate(`document.activeElement === ${BUTTON}`), true, "the focus is left to the thread");
      await call("setup", setupRunning);
      await until(toast("Running the setup script for SHOP-214"));
      assert.deepEqual(await log("startTurn"), []);
      await call("setup", setupDone);
      await until(toast(`Sent "Implement issue"`));
      const [turn, ...others] = await log("startTurn");
      assert.deepEqual([turn.threadId, turn.message.text, others], [thread.threadId, "Implement this issue.", []]);
      assert.deepEqual(
        (await log("open")).map(({ params }) => params.threadId),
        [thread.threadId],
      );
    }),
  );

  const REPOSITORY = "repo:github.com/acme/shop";
  const hiddenHere = {
    "t3code-extras:quick-actions:v1": JSON.stringify({
      actions: [
        { id: "implement", label: "Implement", prompt: "x", except: [{ key: REPOSITORY, name: "acme/shop" }] },
        { id: "review", label: "Review", prompt: "x", except: [{ key: "repo:github.com/acme/web", name: "acme/web" }] },
      ],
    }),
    "t3code-extras:new-branch:v1": JSON.stringify({ project: REPOSITORY, send: { [REPOSITORY]: "implement" } }),
  };
  test(
    "a quick action hidden in the project isn't offered, and Nothing is chosen in its place",
    on({ stored: hiddenHere }, async ({ open, click, until, evaluate }) => {
      await open();
      assert.equal(await evaluate(`${picker("When ready, send")}.innerText.trim()`), "Nothing");
      await click(picker("When ready, send"));
      await until(`document.querySelector('[role="option"]')`);
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('[role="option"]')].map((o) => o.innerText)`), [
        "Nothing",
        "Review",
      ]);
    }),
  );

  const option = (group, name) =>
    `[...document.querySelectorAll('[role="group"]')].find((g) => g.innerText.startsWith("${group}"))?.querySelector('[role="option"][data-t3code-extras-picker-value$="${name}"]')`;
  test(
    "Provider: next to From, T3's default by its name; the one picked makes the thread and sends",
    on({}, async ({ open, type, press, click, until, evaluate, log, call }) => {
      await open();
      const boxes =
        await evaluate(`Object.fromEntries(["Project", "From", "Provider", "When ready, send"].map((label) => {
        const { left, right, top } = document.querySelector('[data-t3code-extras-new-branch] [aria-label="' + label + '"]').getBoundingClientRect();
        return [label, { left, right, top }];
      }))`);
      const { Project, From, Provider } = boxes;
      const send = boxes["When ready, send"];
      assert.equal(From.top, Provider.top);
      assert.ok(From.right < Provider.left && send.top > From.top, JSON.stringify(boxes));
      assert.deepEqual([send.left, send.right], [Project.left, Project.right], "in full width");
      assert.equal(await evaluate(`${picker("Provider")}.title`), "T3 default (Codex · GPT-6)");
      await type("SHOP-217");
      await click(picker("Provider"));
      await until(option("Claude Home", "opus"));
      assert.equal(
        await evaluate(`${option("Claude Home", "opus")}.getAttribute("aria-disabled")`),
        "true",
        "it is off",
      );
      await type("work sonnet");
      await until(`document.querySelectorAll('[role="option"]').length === 1`, "the search");
      await press("Enter");
      await until(`${picker("Provider")}.textContent === "Claude Work · Sonnet 5"`);
      assert.ok(await evaluate(`Boolean(${FORM})`), "Enter in the list only picks");
      await click(picker("When ready, send"));
      await until(`document.querySelector('[role="option"]')`);
      await click(`[...document.querySelectorAll('[role="option"]')].at(-1)`);
      // Gone before Create: said, and nothing is made.
      const providers = await evaluate("__madeUp.providersOf()");
      await call("setProviders", providers.slice(0, 1));
      await click(NAME);
      await press("Enter");
      await until(`${FORM}.innerText.includes("can't be used now. Choose another provider")`);
      assert.deepEqual(await log("launch"), []);
      await call("setProviders", providers);
      await press("Enter");
      await until(`!${FORM}`);
      await call("setup", setupDone);
      await until(toast(`Sent "Implement issue"`));
      const model = { instanceId: "claude-work", model: "sonnet" };
      const used = [...(await log("launch")), ...(await log("startTurn"))].map((input) => input.modelSelection);
      assert.deepEqual(used, [model, model]);
      await open();
      await until(`${picker("Provider")}.textContent === "Claude Work · Sonnet 5"`, "remembered");
    }),
  );

  test(
    "Reasoning: under the provider it belongs to, with T3's levels for the model; the thread and the message get it",
    on({}, async ({ open, type, press, click, until, evaluate, log, call }) => {
      const level = picker("Reasoning");
      const rows = `[...document.querySelectorAll('[role="option"]')].map((o) => o.innerText)`;
      await open();
      assert.equal(await evaluate(level), null, "none of T3's default");
      await type("SHOP-218");
      await click(picker("Provider"));
      await until(option("Claude Work", "opus"));
      await click(option("Claude Work", "opus"));
      await until(`${level}?.innerText === "Default (High)"`);
      const box = (label) =>
        evaluate(`(({ left, right, top }) => ({ left, right, top }))(${picker(label)}.getBoundingClientRect())`);
      const [provider, reasoning, send, from] = [
        await box("Provider"),
        await box("Reasoning"),
        await box("When ready, send"),
        await box("From"),
      ];
      assert.deepEqual([reasoning.left, reasoning.right], [provider.left, provider.right]);
      assert.deepEqual([send.left, send.right, send.top], [from.left, from.right, reasoning.top]);
      // With the keyboard alone: Tab from the provider, down to the last level.
      await press("Tab");
      assert.ok(await evaluate(`document.activeElement === ${level}`), "the next field");
      await press("Enter");
      await until(`document.activeElement?.getAttribute("role") === "listbox"`);
      assert.deepEqual(await evaluate(rows), ["Default (High)", "Low", "Medium", "High", "Extra High"]);
      await press("End");
      await press("Enter");
      await until(`${level}.innerText === "Extra High"`);
      await click(picker("When ready, send"));
      await until(`document.querySelector('[role="option"]')`);
      await click(`[...document.querySelectorAll('[role="option"]')].at(-1)`);
      await click(NAME);
      await press("Enter");
      await until(`!${FORM}`);
      await call("setup", setupDone);
      await until(toast(`Sent "Implement issue"`));
      const used = [...(await log("launch")), ...(await log("startTurn"))].map((input) => input.modelSelection);
      const model = { instanceId: "claude-work", model: "opus", options: [{ id: "effort", value: "xhigh" }] };
      assert.deepEqual(used, [model, model]);
      await open();
      await until(`${level}?.innerText === "Extra High"`, "remembered");
      await click(picker("Provider"));
      await until(option("Claude Work", "haiku"));
      await click(option("Claude Work", "haiku"));
      await until(`!${level}`, "a model without reasoning");
    }),
  );

  test(
    "the setup fails: a toast says so, and nothing is sent until Send now",
    on({}, async ({ open, type, press, click, until, log, call }) => {
      await open();
      await type("SHOP-215");
      await click(picker("When ready, send"));
      await until(`document.querySelector('[role="option"]')`);
      await click(`[...document.querySelectorAll('[role="option"]')].at(-1)`);
      await click(NAME);
      await press("Enter");
      await until(`!${FORM}`);
      await call("setup", setupFailed);
      await until(toast(`"Implement issue" was not sent.`));
      assert.deepEqual(await log("startTurn"), []);
      const now = `[...document.querySelectorAll("button")].find((b) => b.innerText === "Send now")`;
      await until(`document.getAnimations().length === 0`, "the toast stands still");
      await click(now);
      await until(toast(`Sent "Implement issue"`));
      assert.equal((await log("startTurn")).length, 1);
    }),
  );

  test(
    "a wrong name, an existing branch, Escape in a picker and in the dialog",
    on({}, async ({ root, open, type, press, click, until, evaluate, branches, log }) => {
      git(root, "branch", "SHOP-198", "origin/main");
      const sha = git(root, "rev-parse", "SHOP-198");
      await open();
      await type("a..b");
      await until(`document.querySelector('[role="alert"]')?.innerText.includes("No ..")`);
      await press("Enter");
      await click(picker("From"));
      await until(`document.querySelector('[role="option"]')`);
      await press("Escape");
      await until(`!document.querySelector('[role="option"]')`);
      assert.ok(await evaluate(`Boolean(${FORM})`), "only the picker closed");
      await press("Escape");
      await until(`!${FORM}`);
      await until(`document.activeElement === ${BUTTON}`, "the focus is back on the button");
      await open();
      assert.equal(await evaluate(`${NAME}.value`), "a..b", "what was typed is kept");
      await evaluate(`${NAME}.select()`);
      await type("SHOP-198");
      await until(`${FORM}.innerText.includes("Uses the existing branch")`);
      assert.deepEqual(await log("launch"), []);
      await press("Enter");
      await until(`!${FORM}`);
      const [{ workspaceStrategy }] = await log("launch");
      assert.equal(workspaceStrategy.type, "existing_worktree");
      assert.equal(git(root, "rev-parse", "SHOP-198"), sha);
      assert.deepEqual(branches(), ["SHOP-198", "main"]);
    }),
  );

  test(
    "a project that is a linked worktree: no thread on the main checkout's branch, one in its folder on its own",
    on(
      { project: (root, at) => (git(root, "worktree", "add", "-q", "-b", "SHOP-301", `${at}/tree`), `${at}/tree`) },
      async ({ root, open, type, press, until, evaluate, log, worktrees }) => {
        const create = `[...${FORM}.querySelectorAll("button")].find((b) => b.type === "submit")`;
        await open();
        await type("main");
        await until(
          `document.querySelector('[role="alert"]')?.innerText === ${JSON.stringify(`The branch is open in ${root}, which isn't this project's folder`)}`,
        );
        assert.equal(await evaluate(`${create}.disabled`), true);
        await press("Enter");
        assert.deepEqual([await log("launch"), worktrees()], [[], 2]);
        await evaluate(`${NAME}.select()`);
        await type("SHOP-301");
        await until(`${FORM}.innerText.includes("Uses the existing branch, open in the project's folder")`);
        await press("Enter");
        await until(`!${FORM}`);
        assert.deepEqual(
          (await log("launch")).map((input) => input.workspaceStrategy),
          [{ type: "root", branch: "SHOP-301" }],
        );
      },
    ),
  );

  test(
    "the base is gone from the remote: said in the dialog, which stays as it is",
    on({}, async ({ other, open, type, press, until, evaluate, branches, log }) => {
      await open();
      git(other, "push", "-q", "origin", "--delete", "development");
      await type("SHOP-216");
      await press("Enter");
      await until(`${FORM}.innerText.includes("development is not on origin any more")`);
      assert.equal(await evaluate(`${NAME}.value`), "SHOP-216");
      assert.deepEqual([branches(), await log("launch")], [["main"], []]);
    }),
  );
});
