// Review reminders: the main-process service with a fake gh, the sidebar client's lists and
// actions, the locator on a small made-up chunk, and the settings store. All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { createReviewRemindersClient } from "../../src/features/review-reminders/client.js";
import { buildReviewRemindersPatch, buildReviewServicePatch } from "../../src/features/review-reminders/index.mjs";
import { planReviewReminders, planReviewService } from "../../src/features/review-reminders/locate.mjs";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";
import {
  REPO,
  VIEWER,
  fakeAnswer,
  fakeMainProcess,
  fakeProject,
  fakePullRequest,
  fakeSidebar,
  ghOutput,
  graphqlBody,
  pageStubs,
  textOf,
  withPage,
} from "../../src/features/review-reminders/selftest.mjs";
import { createReviewService } from "../../src/features/review-reminders/service.js";
import { createReviewSettings } from "../../src/features/review-reminders/settings-store.js";
import { createReviewViews } from "../../src/features/review-reminders/views.js";

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-reviews-test-"));
const service = (fake) =>
  createReviewService(fake.require, { route: "/__t3code-extras/reviews/" }, fake.host, createReviewRules);

// ---- a small chunk shaped like T3 Code's sidebar
const CHUNK = `import{j as Q,R as Z}from"./vendor.js";
import{T as ji,S as rd,H as Nt,M as Cd}from"./ownerWindow.js";
var td={getState(){return{}}},K={add(){},update(){},close(){}},M6={createPortal(){}};
function eu(){}function r2(){}function uue(){}function qle(){}function im(){}function XS(){}function ZS(){}function nle(){}
var hm=ji(Nt,{label:\`environment-data:git:status\`,tag:rd.gitStatus});
function hue(){let{projects:o}=uue(),ge=r2(),{handleNewThread:G}=ge,h=eu(),Re=Z.useState(null),Vt=[];
qle({enabled:!0,threads:Vt,activeThreads:[]});let V;V={reportFailure:!1};let mm=Cd(hm.x,V);
const go=()=>h.navigate({to:\`/projects/$projectKey\`});const d=()=>td.getState().getComposerDraft(1);
const t=()=>{K.add({type:\`error\`,title:\`x\`});K.update(1,{});K.close(1)};Z.useEffect(()=>{},[]);
let ls=(0,Q.jsx)(\`div\`,{children:(0,Q.jsx)(im,{project:o[0],fallbackProjects:o})});
return(0,Q.jsx)(XS,{fixedHeader:(0,Q.jsx)(ZS,{className:\`z-[1]\`,children:(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G})}),children:ls})}
export{hue};`;

test("locate: the sidebar's anchors in a made-up chunk", () => {
  const plan = planReviewReminders(CHUNK);
  assert.deepEqual(plan.props, { projects: "o", threads: "Vt" });
  assert.equal(plan.bindings.useNewThread, "r2");
  assert.equal(plan.bindings.useRouter, "eu");
  assert.equal(plan.bindings.draftStore, "td");
  assert.equal(plan.bindings.toasts, "K");
  assert.equal(plan.bindings.ProjectIcon, "im");
  assert.deepEqual(plan.bindings.mutation, { factory: "ji", registry: "Nt", tags: "rd", hook: "Cd" });
});

test("locate: a missing anchor aborts cleanly", () => {
  assert.throws(() => planReviewReminders(CHUNK.replace("searchInputRef", "inputRef")), /^Error: locate: /);
  assert.throws(() => planReviewReminders(CHUNK.replace("{handleNewThread:G}=ge,", "")), /locate: .*new-thread/);
  assert.throws(() => planReviewService("module.exports={}"), /locate: .*protocol/);
});

test("locate: without the optional anchors, the feature still builds", async () => {
  const bare = CHUNK.replace("K.add({type:`error`,title:`x`});", "").replace("let mm=Cd(hm.x,V);", "");
  const { plan, report } = await buildReviewRemindersPatch(bare);
  assert.equal(plan.bindings.toasts, null);
  assert.equal(plan.bindings.mutation, null);
  assert.ok(report.includes("open and new thread: ok"), report.join("\n"));
  assert.ok(report.some((line) => /without toasts, mutation/.test(line)));
});

test("locate: the service wraps T3's handler, or the update service's wrapper of it", async () => {
  const main = `"use strict";const e=require("electron");e.protocol.handle("t3code",async(r)=>new Response("x"));`;
  const { code } = await buildReviewServicePatch(main);
  assert.match(code, /__t3xReviewService\.protocolHandler\(async\(r\)=>/);
  const wrapped = main.replace(
    'async(r)=>new Response("x")',
    '__t3xUpdateService.protocolHandler(async(r)=>new Response("x"))',
  );
  assert.match(
    (await buildReviewServicePatch(wrapped)).code,
    /__t3xReviewService\.protocolHandler\(__t3xUpdateService/,
  );
});

// ---- the service
test("service: worky.json, remotes, worktrees and branches", () => {
  const dir = tempDir();
  try {
    const fake = fakeMainProcess({ dir });
    const { internals } = service(fake);
    const root = fakeProject(dir, "storefront", { branch: "feat/search" });
    assert.deepEqual(internals.readWorky(root).config, { reviewTimeHours: 8, reviewTimeLabels: {} });
    assert.equal(internals.readWorky(path.join(dir, "nowhere")), null);
    fs.writeFileSync(path.join(root, "worky.json"), '{\n  "reviewTimeHours": 8,\n}\n');
    assert.match(internals.readWorky(root).error.message, /worky\.json has an error on line 3|not valid JSON/);
    fs.writeFileSync(path.join(root, "worky.json"), '{ "name": "storefront" }');
    assert.equal(internals.readWorky(root).config, null);
    assert.equal(internals.branchAt(root), "feat/search");
    assert.deepEqual(internals.repositoryOf(root), { repo: REPO, remote: "origin" });
    // A linked worktree: .git is a file naming its folder, the remote is in the common folder.
    const worktree = path.join(dir, "storefront-412");
    const gitdir = path.join(root, ".git", "worktrees", "storefront-412");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${gitdir}\n`);
    fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/fix/checkout-rounding\n");
    fs.writeFileSync(path.join(gitdir, "commondir"), "../..\n");
    assert.equal(internals.branchAt(worktree), "fix/checkout-rounding");
    assert.deepEqual(internals.repositoryOf(worktree), { repo: REPO, remote: "origin" });
    for (const [url, repo] of [
      ["https://github.com/acme/storefront.git", REPO],
      ["ssh://git@github.com/acme/storefront", REPO],
      ["git@gitlab.com:acme/storefront.git", null],
    ])
      assert.equal(internals.githubRepo(url), repo);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A real git repository (made up): worky.json `base` committed and pushed as origin/<branch>
// (a local ref, nothing is fetched), then the working tree's worky.json set to `local`.
function gitProject(parent, name, { branch = "development", base, local, remote = true, originHead = true } = {}) {
  const root = path.join(parent, name);
  const run = (...args) =>
    execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      stdio: "pipe",
    });
  fs.mkdirSync(root, { recursive: true });
  run("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(root, "worky.json"), JSON.stringify(base ?? {}));
  run("add", "worky.json");
  run("commit", "-q", "-m", "worky");
  if (remote) {
    run("remote", "add", "origin", `git@github.com:acme/${name}.git`);
    run("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    if (originHead) run("symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`);
  }
  if (local === null) fs.rmSync(path.join(root, "worky.json"));
  else fs.writeFileSync(path.join(root, "worky.json"), JSON.stringify(local));
  return root;
}

test("service: worky.json falls back to the remote's base branch", async () => {
  const dir = tempDir();
  try {
    const fake = fakeMainProcess({ dir, git: "real" });
    const { projectWorky } = service(fake).internals;
    const team = { reviewTimeHours: 8, reviewTimeLabels: { Hotfix: 2 } };
    // The working tree's worky.json has no review time: origin/HEAD's (origin/development) counts.
    const old = gitProject(dir, "old", { base: team, local: { name: "old" } });
    assert.deepEqual(await projectWorky(old), {
      config: { reviewTimeHours: 8, reviewTimeLabels: { Hotfix: 2 } },
      source: "origin/development",
    });
    // No worky.json in the working tree at all: the same.
    const none = gitProject(dir, "none", { base: team, local: null });
    assert.equal((await projectWorky(none)).source, "origin/development");
    // The working tree's own review time wins.
    const own = gitProject(dir, "own", { base: team, local: { reviewTimeHours: 3 } });
    assert.deepEqual(await projectWorky(own), {
      config: { reviewTimeHours: 3, reviewTimeLabels: {} },
      source: "working tree",
    });
    // baseBranch in the working tree's worky.json names the branch (here origin/HEAD is missing).
    const named = gitProject(dir, "named", {
      branch: "release",
      base: team,
      local: { baseBranch: "release" },
      originHead: false,
    });
    assert.equal((await projectWorky(named)).source, "origin/release");
    // A baseBranch that doesn't exist, no origin/HEAD, no remote, no git: no review time, no error.
    const missing = gitProject(dir, "missing", { base: team, local: { baseBranch: "nope" } });
    assert.equal(await projectWorky(missing), null);
    const headless = gitProject(dir, "headless", { base: team, local: {}, originHead: false });
    assert.equal(await projectWorky(headless), null);
    const lonely = gitProject(dir, "lonely", { base: team, local: {}, remote: false });
    assert.equal(await projectWorky(lonely), null);
    const noGit = fakeMainProcess({ dir: path.join(dir, "nogit") });
    assert.equal(await service(noGit).internals.projectWorky(old), null, "git failing is no review time");
    // A broken worky.json on the base branch is that project's error, without "Open file".
    const brokenBase = gitProject(dir, "brokenbase", { base: { reviewTimeHours: "8" }, local: {} });
    const error = (await projectWorky(brokenBase)).error;
    assert.match(error.message, /worky\.json on origin\/development: reviewTimeHours/);
    assert.equal(error.file, null);
    // check() reports where each project's settings come from.
    const answer = await service(fakeMainProcess({ dir: path.join(dir, "gh"), git: "real" })).internals.check({
      projects: [old, own].map((root) => ({ key: root, root })),
    });
    assert.deepEqual(
      answer.projects.map((p) => [p.repo, p.source]),
      [
        ["acme/old", "origin/development"],
        ["acme/own", "working tree"],
      ],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: VS Code's settings are JSONC; one query covers every repository", () => {
  const dir = tempDir();
  try {
    const fake = fakeMainProcess({
      dir,
      vscode:
        '{\n // comment\n "worky.reviews.workingHours": { "monday": "09:00-17:00", }, /* x */ "worky.reviews.timeZone": "Europe/Vilnius",\n}',
    });
    const { internals } = service(fake);
    const hours = internals.workyHours();
    assert.equal(hours.found, true);
    assert.equal(hours.timeZone, "Europe/Vilnius");
    assert.deepEqual(hours.workingHours, { monday: "09:00-17:00" });
    const { query, variables } = internals.buildQuery([REPO, "acme/billing"], true, Date.parse("2026-12-17T12:00:00Z"));
    assert.match(query, /r0:search\(query:\$r0/);
    assert.match(query, /g1:search/);
    assert.equal(variables.r1, "repo:acme/billing is:pr is:open draft:false review-requested:@me");
    assert.equal(variables.g0, `repo:${REPO} is:pr is:merged author:@me merged:>=2026-12-16`);
    assert.deepEqual(internals.parseResponse(ghOutput({ a: 1 }, { headers: { "x-ratelimit-reset": "9" } })), {
      status: 200,
      headers: { "x-ratelimit-reset": "9" },
      body: '{"a":1}',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: one repository gh can't see is that project's error; the rest work", async () => {
  const dir = tempDir();
  try {
    const good = fakeProject(dir, "storefront");
    const other = fakeProject(dir, "secret", { repo: "acme/secret" });
    const body = graphqlBody({ requests: [fakePullRequest({ requestedAt: new Date().toISOString() })], repos: 2 });
    body.data.r1 = null;
    body.errors = [{ type: "NOT_FOUND", path: ["r1"], message: "Could not resolve to a Repository" }];
    const fake = fakeMainProcess({ dir, gh: () => ({ stdout: ghOutput(body), error: new Error("exit 1") }) });
    const answer = await service(fake).internals.check({
      projects: [good, other].map((root) => ({ key: root, root })),
      mine: false,
    });
    assert.equal(answer.status, "ok");
    assert.equal(answer.byRepo[REPO].requests.length, 1);
    assert.match(answer.projects.find((p) => p.root === other).error.message, /GitHub: Could not resolve/);
    assert.equal(answer.projects.find((p) => p.root === good).error, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: no gh, or no project with review time, never runs anything", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    const fake = fakeMainProcess({ dir });
    fake.host.process.env.PATH = "";
    const missing = await service(fake).internals.check({ projects: [{ key: "a", root }] });
    assert.equal(missing.status, "missing");
    const plain = fakeProject(dir, "docs", { worky: null });
    const fake2 = fakeMainProcess({ dir });
    const none = await service(fake2).internals.check({
      projects: [
        { key: "a", root: plain },
        { key: "b", root: "relative/path" },
      ],
    });
    assert.equal(none.status, "ok");
    assert.deepEqual(none.projects, []);
    assert.deepEqual([...fake.calls.exec, ...fake2.calls.exec], []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the client
function makeClient(t3) {
  const plan = planReviewReminders(CHUNK);
  const stubs = pageStubs(plan.bindings, t3);
  const page = {
    ...stubs.get(plan.bindings.jsx),
    React: stubs.get(plan.bindings.React),
    useNewThread: stubs.get(plan.bindings.useNewThread),
    useRouter: stubs.get(plan.bindings.useRouter),
    draftStore: stubs.get(plan.bindings.draftStore),
    toasts: stubs.get(plan.bindings.toasts),
    ProjectIcon: null,
    ReactDOM: null,
    useMutation: null,
    makePrepareMutation: null,
  };
  return createReviewRemindersClient(
    () => page,
    createFeatureFlags(),
    createReviewSettings(),
    createReviewRules(),
    createReviewViews(),
    { route: "/__t3code-extras/reviews/" },
  );
}
const newT3 = () => ({ newThreads: [], navigations: [], prompts: [], contexts: [], toasts: [], prepared: [] });
const PREFS = {
  style: "stripe",
  team: "folded",
  mine: true,
  popups: true,
  popupsReviews: true,
  popupsMine: true,
  warnMinutes: 60,
  intervalMinutes: 5,
};
const EMPTY = {
  seen: {},
  firstSeen: {},
  opened: {},
  hidden: {},
  snoozed: {},
  fired: {},
  collapsed: {},
  baselineAt: null,
};

test("client: groups, urgency order, threads, hidden and snoozed PRs", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects, threads } = fakeSidebar();
    const now = Date.now();
    const answer = fakeAnswer(now);
    const model = client.internals.build(answer, projects, threads, PREFS, EMPTY, now);
    assert.equal(model.reviewGroups.length, 1);
    assert.deepEqual(
      model.items.map((e) => [e.pr.number, e.item.urgency, e.item.limit.label, Boolean(e.thread)]),
      [
        [418, "late", null, true],
        [412, "warn", "Hotfix", false],
      ],
    );
    assert.equal(model.teamCount, 1);
    const url = `https://github.com/${REPO}/pull/412`;
    const hidden = client.internals.build(answer, projects, threads, PREFS, { ...EMPTY, hidden: { [url]: now } }, now);
    assert.deepEqual(
      hidden.items.map((e) => e.pr.number),
      [418],
    );
    const snoozed = client.internals.build(
      answer,
      projects,
      threads,
      PREFS,
      { ...EMPTY, snoozed: { [url]: now + 1000 } },
      now,
    );
    assert.deepEqual(
      snoozed.items.map((e) => e.pr.number),
      [418],
    );
    // Requested again after hiding: back.
    const again = client.internals.build(
      answer,
      projects,
      threads,
      PREFS,
      { ...EMPTY, hidden: { [url]: now - 7200e3 } },
      now,
    );
    assert.equal(again.items.length, 2);
    // Archived and subagent threads don't count.
    const archived = threads.map((t) => ({ ...t, archivedAt: "2026-12-01T00:00:00Z" }));
    assert.equal(client.internals.build(answer, projects, archived, PREFS, EMPTY, now).items[0].thread, null);
    const sub = threads.map((t) => ({ ...t, delegatedFrom: { threadId: "x" } }));
    assert.equal(client.internals.build(answer, projects, sub, PREFS, EMPTY, now).items[0].thread, null);
  }));

test("client: a thread on the PR's worktree counts, by the worktree's branch", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects } = fakeSidebar();
    const now = Date.now();
    const answer = { ...fakeAnswer(now), branches: { "/work/storefront-412": "fix/checkout-rounding" } };
    const threads = [
      {
        id: "t9",
        environmentId: "local",
        projectId: "p1",
        title: "Review 412",
        branch: null,
        worktreePath: "/work/storefront-412",
      },
    ];
    const model = client.internals.build(answer, projects, threads, PREFS, EMPTY, now);
    assert.equal(model.items.find((e) => e.pr.number === 412).thread?.id, "t9");
  }));

test("client: My PRs, newest activity first; approved ones drop off once opened", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects, threads } = fakeSidebar();
    const now = Date.now();
    const answer = fakeAnswer(now);
    const iso = (h) => new Date(now - h * 3600e3).toISOString();
    answer.byRepo[REPO].mine = [
      {
        ...fakeAnswer(now).byRepo[REPO].requests[0],
        number: 7,
        url: `https://github.com/${REPO}/pull/7`,
        author: VIEWER,
        updatedAt: iso(5),
        requested: [],
        comments: [],
        latestReviews: [{ author: "dev-kim", state: "APPROVED", at: iso(1) }],
        reviewDecision: "APPROVED",
        mergeable: "MERGEABLE",
        ci: { state: "SUCCESS", failed: 0, total: 1 },
      },
      {
        ...fakeAnswer(now).byRepo[REPO].requests[0],
        number: 8,
        url: `https://github.com/${REPO}/pull/8`,
        author: VIEWER,
        updatedAt: iso(0.5),
        requested: [],
        latestReviews: [],
        comments: [{ author: "dev-kim", at: iso(0.5), body: "Why?" }],
        ci: { state: "SUCCESS", failed: 0, total: 1 },
      },
    ];
    const model = client.internals.build(
      answer,
      projects,
      threads,
      PREFS,
      { ...EMPTY, seen: { [`https://github.com/${REPO}/pull/8`]: now - 3600e3 } },
      now,
    );
    assert.deepEqual(
      model.mineGroups[0].mine.map((m) => [m.pr.number, m.status.status]),
      [
        [8, "comments"],
        [7, "approved"],
      ],
    );
    const opened = client.internals.build(
      answer,
      projects,
      threads,
      PREFS,
      { ...EMPTY, opened: { [`https://github.com/${REPO}/pull/7`]: now } },
      now,
    );
    assert.deepEqual(
      opened.mineGroups[0].mine.map((m) => m.pr.number),
      [8],
    );
    assert.equal(client.internals.build(answer, projects, threads, { ...PREFS, mine: false }, EMPTY, now).mineCount, 0);
  }));

test("client: review comments go into the composer as a draft, never sent", () =>
  withPage(() => {
    const t3 = newT3();
    const client = makeClient(t3);
    const thread = { id: "t1", environmentId: "local", title: "x" };
    const pr = {
      number: 8,
      title: "Search",
      url: `https://github.com/${REPO}/pull/8`,
      comments: [
        { author: "dev-kim", at: "2026-12-17T10:00:00Z", body: "Rename this", path: "src/a.js", line: 4 },
        { author: VIEWER, at: "2026-12-17T10:05:00Z", body: "ok" },
      ],
    };
    client.internals.actions.navigate = (to) => t3.navigations.push(to);
    client.internals.sendComments({ pr, thread }, VIEWER);
    assert.equal(t3.prompts.length, 1);
    assert.match(t3.prompts[0].text, /- dev-kim on src\/a\.js:4: Rename this/);
    assert.doesNotMatch(t3.prompts[0].text, /- dev-sam/);
    assert.deepEqual(t3.prompts[0].target, { environmentId: "local", threadId: "t1" });
    assert.equal(t3.navigations.length, 1, "the thread is opened to show the draft");
  }));

test("client: the request body and the rendered states", () =>
  withPage(async () => {
    const t3 = newT3();
    const client = makeClient(t3);
    const sidebar = fakeSidebar();
    sidebar.threads.push({ id: "t2", environmentId: "local", projectId: "p1", worktreePath: "/work/storefront-9" });
    client.internals.Reviews(sidebar);
    assert.deepEqual(client.internals.checkBody(), {
      projects: [{ key: "local:p1", root: "/work/storefront" }],
      paths: ["/work/storefront", "/work/storefront-9"],
      mine: true,
    });
    client.internals.setState({ answer: { ...fakeAnswer(), projects: [] } });
    assert.equal(client.internals.Reviews(sidebar), null, "no project with review time: nothing");
    const broken = fakeAnswer();
    broken.projects.push({
      key: "x",
      root: "/work/billing",
      repo: null,
      config: null,
      error: { message: "worky.json has an error on line 3", file: "/work/billing/worky.json" },
    });
    client.internals.setState({ answer: broken });
    const text = textOf(client.internals.Reviews(sidebar));
    assert.match(text, /billing: worky\.json has an error on line 3\. Other projects still work\./);
    assert.match(text, /Open file/);
    assert.match(text, /Fix checkout rounding/, "the other project still shows");
    client.internals.setState({ answer: null, checking: true });
    assert.match(textOf(client.internals.Reviews(sidebar)), /Looking for review requests/);
    client.internals.setState({ answer: { ...fakeAnswer(), status: "limited", pausedUntil: Date.now() + 60e3 } });
    assert.match(textOf(client.internals.Reviews(sidebar)), /rate limit/);
  }));

// ---- the settings store
test("settings: defaults (GitHub every 5 minutes), cleaned values, shared between copies", () =>
  withPage((storage) => {
    const a = createReviewSettings();
    assert.equal(a.get().intervalMinutes, 5);
    assert.equal(a.get().style, "stripe");
    assert.equal(a.get().team, "folded");
    assert.equal(a.get().warnMinutes, 60);
    a.set({ intervalMinutes: 2, style: "bar", team: "nope", extra: 1 });
    assert.deepEqual(JSON.parse(storage.get("t3code-extras:reviews:settings:v1")), {
      ...a.DEFAULTS,
      intervalMinutes: 2,
      style: "bar",
    });
    assert.equal(createReviewSettings().get().style, "bar", "another chunk reads the same");
    storage.set("t3code-extras:reviews:settings:v1", "{broken");
    assert.deepEqual(createReviewSettings().get(), a.DEFAULTS);
  }));

test("working hours: Labs > Worky's VS Code settings > the default, in the sidebar's countdowns", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects, threads } = fakeSidebar();
    const now = Date.now();
    const vscode = fakeAnswer(now); // Worky's settings: all day, every day, UTC
    assert.equal(client.internals.build(vscode, projects, threads, PREFS, EMPTY, now).schedule.source, "vscode");
    const plain = { ...vscode, hours: { found: false } };
    assert.equal(client.internals.build(plain, projects, threads, PREFS, EMPTY, now).schedule.source, "default");
    const labsHours = {
      timeZone: "Asia/Tokyo",
      workingHours: {
        monday: "10:00-11:00",
        tuesday: "",
        wednesday: "",
        thursday: "",
        friday: "",
        saturday: "",
        sunday: "",
      },
    };
    const labs = client.internals.build(vscode, projects, threads, { ...PREFS, hours: labsHours }, EMPTY, now);
    assert.equal(labs.schedule.source, "labs");
    assert.equal(labs.schedule.text, "Mon 10:00–11:00 · Asia/Tokyo");
  }));

test("settings: Labs working hours are stored complete or not at all", () =>
  withPage((storage) => {
    const s = createReviewSettings();
    assert.equal(s.get().hours, null);
    const week = {
      monday: "09:00-17:00",
      tuesday: "",
      wednesday: "",
      thursday: "",
      friday: "",
      saturday: "",
      sunday: "",
    };
    s.set({ hours: { timeZone: "Europe/Vilnius", workingHours: { ...week, extra: "x" } } });
    assert.deepEqual(s.get().hours, { timeZone: "Europe/Vilnius", workingHours: week });
    s.set({ hours: { timeZone: "Europe/Vilnius", workingHours: { monday: "09:00-17:00" } } });
    assert.equal(s.get().hours, null, "a day missing: not kept");
    storage.set("t3code-extras:reviews:settings:v1", JSON.stringify({ hours: "09-17" }));
    assert.equal(createReviewSettings().get().hours, null);
  }));
