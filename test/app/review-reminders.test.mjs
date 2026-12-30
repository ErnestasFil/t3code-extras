// Review reminders against the real T3 Code Nightly sidebar chunk and desktop main process
// (skipped without the app). Only copies are read; nothing is written to an installed app.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReviewRemindersPatch,
  buildReviewServicePatch,
  reviewRemindersFeature,
  reviewServiceFeature,
} from "../../src/features/review-reminders/index.mjs";
import { buildUpdateNoticePatch, buildUpdateServicePatch } from "../../src/features/update-notice/index.mjs";
import { planReviewReminders } from "../../src/features/review-reminders/locate.mjs";
import { drawnElements, hasProps, propsOf } from "../../src/features/lookups.mjs";
import {
  getProperty,
  isIdentifier,
  isMember,
  jsxCall,
  parseModule,
  propertyKey,
  stringValue,
  topLevelDeclarations,
  walk,
} from "../../src/ast.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";
import { t3Functions } from "../helpers/t3-functions.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { pageStubs } from "../../src/features/review-reminders/selftest.mjs";
import { buildSetupLockPatch, reviewSetupLockFeature } from "../../src/features/review-reminders/setup-lock.mjs";
import { buildQuickActionsPatch, quickActionsFeature } from "../../src/features/quick-actions/index.mjs";
import {
  buildDraftHeaderTitlePatch,
  reviewDraftTitleFeature,
} from "../../src/features/review-reminders/draft-title.mjs";

const sidebar = archive ? archive.readText(reviewRemindersFeature.findTarget(archive)) : "";
const mainProcess = archive ? archive.readText(reviewServiceFeature.findTarget(archive)) : "";

test("the sidebar's anchors are found and the self-test passes", skipWithoutApp, async () => {
  const { plan, report, warnings } = await buildReviewRemindersPatch(sidebar, { archive });
  assert.deepEqual(warnings, []);
  for (const key of ["useNewThread", "useRouter", "draftStore", "toasts", "ProjectIcon", "ReactDOM"])
    assert.ok(plan.bindings[key], `${key} found`);
  assert.ok(plan.bindings.mutation, "T3's pull request checkout (preparePullRequestThread) can be made");
  for (const line of ["section: ok", "open and new thread: ok", "pop-ups: ok", "states and switch: ok"])
    assert.ok(report.includes(line), report.join("\n"));
  assert.ok(!report.some((line) => line.startsWith("without")), report.join("\n"));
});

// By what T3's scroll area draws, not by how its compiler writes it: since 0.1.18 build 6399 the header is
// kept in a variable, since 6800 it is inline again, with more props.
test("the section goes under Search, before the thread list", skipWithoutApp, async () => {
  const { code } = await buildReviewRemindersPatch(sidebar);
  const ast = parseModule(code);
  const sections = [];
  const areas = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (!jsxCall(node)) return;
    if (isMember(node.arguments[0], "Section") && isIdentifier(node.arguments[0].object, "__t3xReviews"))
      sections.push(node);
    if (hasProps(node, "fixedHeader", "children")) areas.push({ call: node, ancestors: [...ancestors] });
  });
  assert.equal(sections.length, 1, "one section");
  assert.equal(areas.length, 1, "one scroll area with a fixed header");
  const [{ call: area, ancestors }] = areas;
  const drawn = (key) => drawnElements(getProperty(propsOf(area), key).value, ancestors).map(({ call }) => call);
  const isSearch = (call) => hasProps(call, "searchInputRef", "onNewThread");
  const isThreadList = (call) => hasProps(call, "items", "settledOrder", "routeThreadKey");

  // The section is the first child of the scroll area, T3's own children come after it.
  const fragment = getProperty(propsOf(area), "children").value;
  assert.ok(isMember(fragment.arguments[0], "Fragment"));
  const { elements } = getProperty(propsOf(fragment), "children").value;
  assert.equal(elements.length, 2);
  assert.equal(elements[0], sections[0], "the section is the first child of the scroll area with the fixed header");
  const list = drawn("children");
  assert.equal(list.filter(isThreadList).length, 1, "T3's thread list is in the scroll area");
  assert.ok(list.indexOf(sections[0]) < list.findIndex(isThreadList), "the section is before the thread list");

  // The fixed header is T3's own, with the search field, which is nowhere in the scroll area.
  const header = drawn("fixedHeader");
  assert.equal(stringValue(getProperty(propsOf(header[0]), "className")?.value), "z-[1]", "T3's fixed header");
  assert.equal(header.filter(isSearch).length, 1, "the search field is in the fixed header");
  assert.ok(!list.some(isSearch) && !header.includes(sections[0]));

  // T3's scroll area draws the fixed header above the part that scrolls.
  const { node: component } = topLevelDeclarations(ast, code).get(area.arguments[0].name);
  let headerName;
  walk.full(component, (node) => {
    if (node.type !== "ObjectPattern") return;
    headerName ??= node.properties.find((p) => propertyKey(p) === "fixedHeader")?.value.name;
  });
  const last = component.body.body.at(-1);
  const parts = drawnElements(last.argument, [ast, component, component.body, last]).map(({ call }) => call);
  const headerAt = parts.findIndex((c) => isIdentifier(getProperty(propsOf(c), "children")?.value, headerName));
  const contentAt = parts.findIndex((c) => stringValue(getProperty(propsOf(c), "data-sidebar")?.value) === "content");
  assert.ok(headerName && headerAt >= 0 && headerAt < contentAt, "the fixed header is drawn above the scroll area");
});

test("the same chunk also takes the update notice, in either order", skipWithoutApp, async () => {
  const notice = await buildUpdateNoticePatch(sidebar);
  const both = await buildReviewRemindersPatch(notice.code);
  assert.ok(both.code.includes("__t3xUpdateNotice") && both.code.includes("__t3xReviews"));
});

test(
  "the main process's handler is wrapped, also over the update service; the self-test passes",
  skipWithoutApp,
  async () => {
    assert.equal(reviewServiceFeature.findTarget(archive), "apps/desktop/dist-electron/main.cjs");
    const { report } = await buildReviewServicePatch(mainProcess);
    for (const line of ["check: ok", "CI of the newest runs: ok", "rate limit: ok"])
      assert.ok(report.includes(line), report.join("\n"));
    const updated = await buildUpdateServicePatch(mainProcess, { version: "1.0.0" });
    const both = await buildReviewServicePatch(updated.code);
    assert.match(both.code, /__t3xReviewService\.protocolHandler\(__t3xUpdateService\.protocolHandler\(/);
  },
);

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const renamed = renameAll(sidebar);
  const { plan } = await buildReviewRemindersPatch(renamed, { archive });
  assert.notEqual(plan.bindings.useNewThread, planReviewReminders(sidebar).bindings.useNewThread);
  assert.ok(plan.bindings.mutation);
});

test(
  "T3's checkout options, terminal metadata and rename are found; the thread is locked during setup",
  skipWithoutApp,
  async () => {
    const { plan, report, code } = await buildReviewRemindersPatch(sidebar, { archive });
    assert.ok(plan.bindings.checkout, report.join("\n"));
    assert.ok(plan.bindings.setupWatch, report.join("\n"));
    assert.ok(plan.bindings.threadCommands, "T3's Rename thread (X.updateMetadata) found");
    for (const line of [
      "checkout: T3's scheduler, concurrency and onSettled",
      "setup: the new thread is locked until its setup script is done",
      "title: a new thread is named after the pull request",
    ])
      assert.ok(report.includes(line), report.join("\n"));
    assert.match(code, /[\w$]+ as __t3xRrRegistry[,}]/);
    assert.match(code, /[\w$]+ as __t3xRrTerminals[,}]/);
  },
);

test(
  "the composer's setup lock: T3's worktree-setup hook, the banners and the voice state, also after Quick actions",
  skipWithoutApp,
  async () => {
    const target = reviewSetupLockFeature.findTarget(archive);
    assert.equal(target, quickActionsFeature.findTarget(archive), "the chat chunk, which Quick actions patches too");
    const chat = archive.readText(target);
    for (const source of [chat, (await buildQuickActionsPatch(chat)).code, renameAll(chat)]) {
      const { plan, report, code } = await buildSetupLockPatch(source);
      assert.ok(plan.voice, report.join("\n"));
      assert.deepEqual(report, ["emitted code: 3 call sites wrapped", "lock: ok"]);
      assert.match(code, /bannerItems:__t3xSetupLock\.banners\(/);
    }
  },
);

test(
  "a draft made from a row shows the pull request's title (draft row, chat header) and gets the provider chosen in Labs",
  skipWithoutApp,
  async () => {
    for (const source of [sidebar, renameAll(sidebar)]) {
      const { plan, report, code } = await buildReviewRemindersPatch(source, { archive });
      assert.ok(plan.draftRow, report.join("\n"));
      assert.ok(report.includes("draft: shows the pull request's title"), report.join("\n"));
      assert.ok(plan.bindings.providers, "T3's provider instances (for the new thread's provider)");
      assert.ok(report.includes("provider: a new thread gets the one chosen in Labs"), report.join("\n"));
      assert.match(code, /=__t3xReviews\.useDraftTitle\([\p{ID_Continue}$]+,[\p{ID_Continue}$]+\)/u);
      assert.match(code, /globalThis\.__t3xReviewDraftTitle=__t3xReviews\.draftTitle;/);
    }
    const builder = archive.readText(reviewDraftTitleFeature.findTarget(archive));
    for (const source of [builder, renameAll(builder)]) {
      const { report, code } = await buildDraftHeaderTitlePatch(source);
      assert.deepEqual(report, ["header: a draft from a row shows the pull request's title"]);
      assert.match(
        code,
        /title:\(globalThis\.__t3xReviewDraftTitle\?\.\([\p{ID_Continue}$]+\.environmentId,[\p{ID_Continue}$]+\)\?\?/u,
      );
    }
  },
);

// ---- what a row says about its thread
const sidebarFile = archive ? reviewRemindersFeature.findTarget(archive).split("/").at(-1) : "";

test(
  "T3's thread status is found, and the threads are handed over on every sidebar render",
  skipWithoutApp,
  async () => {
    const { plan, report, code } = await buildReviewRemindersPatch(sidebar, { archive });
    assert.ok(plan.bindings.threadStatus, report.join("\n"));
    assert.ok(plan.live);
    assert.ok(report.includes("thread state: T3's own status, live"), report.join("\n"));
    // The section's element is kept by T3's compiler (`t[n]!==...?(...):...`); the hand-over is a
    // statement of its own, followed by the component's return.
    const sync = code.match(/;__t3xReviews\.sync\(([\w$]+)\);return [^{}]{0,80}\?/g);
    assert.equal(sync?.length, 1);
    assert.ok(sync[0].includes(`sync(${plan.props.threads})`));
  },
);

// T3's own code, copied out of its chunks: the function that makes the sidebar's thread from what the
// server sends, and the one its rows get their status from. The rows follow the second.
test("a row never says something else than T3's own sidebar row", skipWithoutApp, async () => {
  const { plan, code } = await buildReviewRemindersPatch(sidebar, { archive });
  const t3 = t3Functions(archive);
  const status = t3.valueOf(sidebarFile, plan.bindings.threadStatus);
  const shell = t3.find("latestRunId===null?null:{runId:");
  const toThread = t3.valueOf(shell.file, shell.name);
  const stubs = pageStubs(plan.bindings, {});
  stubs.set(plan.bindings.threadStatus, status);
  const { threadStateOf } = evaluatePrelude(code, "__t3xReviews", stubs).internals;

  // T3's dates, as its client decodes them.
  const time = (iso) => ({ epochMilliseconds: Date.parse(iso) });
  const at = time("2026-12-01T10:00:00.000Z");
  const sent = {
    id: "t1",
    projectId: "p1",
    title: "Made-up thread",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { relationshipToParent: null, parentThreadId: null, rootThreadId: "t1" },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: "r1",
    latestRunRequestedAt: at,
    latestRunStartedAt: at,
    latestRunCompletedAt: at,
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: at,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  };
  const task = (kind, more = {}) => ({ taskId: "task-1", kind, startedAt: at, ...more });
  const request = (kind) => ({ id: "q1", kind, createdAt: at });
  const thread = (fields) => toThread("local", { ...sent, ...fields });
  const never = { latestRunId: null, status: "idle", latestRunRequestedAt: null, latestRunCompletedAt: null };
  const running = { status: "running", activeRunId: "r1", latestRunCompletedAt: null };
  for (const [what, fields, expected, state] of [
    ["never run", never, "ready", null],
    ["queued", { ...running, status: "queued", activeRunId: null }, "working", "working"],
    ["starting", { ...running, status: "starting" }, "working", "working"],
    ["running", running, "working", "working"],
    ["finished", {}, "ready", "done"],
    ["stopped by the user", { status: "interrupted" }, "ready", null],
    ["cancelled", { status: "cancelled" }, "ready", null],
    ["an error", { status: "failed", lastError: "made up" }, "failed", "failed"],
    [
      "an error, visited since",
      { status: "failed", lastVisitedAt: time("2026-12-01T11:00:00.000Z") },
      "ready",
      "failed",
    ],
    ["a usage limit", { status: "failed", lastErrorClass: "usage_limit" }, "limited", "failed"],
    ["an approval", { ...running, pendingRuntimeRequest: request("command") }, "approval", "needs"],
    ["a question", { ...running, pendingRuntimeRequest: request("user_input") }, "input", "needs"],
    ["a subagent after the turn", { pendingBackgroundTasks: [task("subagent")] }, "waiting", "working"],
    ["background work after it", { pendingBackgroundTasks: [task("background_task")] }, "waiting", "working"],
    ["a command it waits for", { pendingBackgroundTasks: [task("command", { awaited: true })] }, "waiting", "working"],
    ["a dev server left running", { pendingBackgroundTasks: [task("command")] }, "ready", "done"],
    ["waits for another thread", { ...running, blockedOnThreadWait: true }, "waiting", "working"],
    ["a new turn after an error", { ...running, lastError: "made up" }, "working", "working"],
  ]) {
    const made = thread(fields);
    assert.equal(status(made), expected, `T3: ${what}`);
    assert.equal(threadStateOf(made).state, state, what);
  }
  // The review asked for again: compared with when T3 says the last turn started, not when it finished.
  const asked = [];
  const again = (since) => (asked.push(since), "again");
  assert.equal(threadStateOf(thread({ latestRunCompletedAt: time("2026-12-01T12:00:00.000Z") }), again).state, "again");
  assert.deepEqual(asked.map(Date.parse), [at.epochMilliseconds]);
  assert.equal(threadStateOf(thread(running), again).state, "working");
  assert.equal(threadStateOf(thread(never), again).state, null);

  // A thread T3 lost its connection to while it worked: T3 says so, the row says nothing.
  assert.equal(status({ ...thread(running), connectionPhase: "offline" }), "offline");
  assert.equal(threadStateOf({ ...thread(running), connectionPhase: "offline" }).state, null);

  // Every mix of them: "done" only when T3 has nothing to say and the last turn finished.
  const RUN = ["idle", "preparing", "queued", "starting", "running", "waiting", "completed", "interrupted", "failed"];
  let done = 0;
  for (const runStatus of [...RUN, "cancelled", "rolled_back"])
    for (const activityRunStatus of [null, "preparing", "starting", "running", "waiting"])
      for (const blockedOnThreadWait of [false, true])
        for (const tasks of [[], [task("command")], [task("monitor")], [task("subagent")]])
          for (const pendingRuntimeRequest of [null, request("command"), request("user_input")]) {
            const fields = { status: runStatus, activityRunStatus, blockedOnThreadWait, pendingRuntimeRequest };
            const made = thread({ ...fields, pendingBackgroundTasks: tasks });
            const t3Says = status(made);
            const { state } = threadStateOf(made);
            const what = JSON.stringify({ ...fields, tasks: tasks.map((x) => x.kind), t3Says, state });
            if (["working", "preparing", "waiting"].includes(t3Says)) assert.equal(state, "working", what);
            if (state === "working") assert.ok(["working", "preparing", "waiting"].includes(t3Says), what);
            if (state === "needs") assert.ok(["approval", "input", "action"].includes(t3Says), what);
            if (state !== "done") continue;
            done++;
            assert.equal(t3Says, "ready", what);
            assert.equal(made.latestRun.status, "completed", what);
          }
  assert.ok(done > 0);
});
