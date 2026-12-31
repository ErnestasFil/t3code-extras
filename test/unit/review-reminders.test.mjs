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
import { createSetupLockStore } from "../../src/features/review-reminders/setup-lock-store.js";
import { buildReviewRemindersPatch, buildReviewServicePatch } from "../../src/features/review-reminders/index.mjs";
import {
  planReasoningTest,
  planReviewReminders,
  planReviewService,
} from "../../src/features/review-reminders/locate.mjs";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";
import {
  REPO,
  VIEWER,
  appRequest,
  checksBody,
  fakeAnswer,
  fakeCheckRun,
  fakeMainProcess,
  fakeProject,
  fakeReact,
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
import { createProviderChoices } from "../../src/features/settings/provider-choices.js";
import { createPlainFiles } from "../../src/plain-files.js";

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "t3code-extras-reviews-test-"));
const service = (fake) =>
  createReviewService(
    fake.require,
    { route: "/__t3code-extras/reviews/" },
    fake.host,
    createReviewRules,
    createPlainFiles,
  );

// ---- a small chunk shaped like T3 Code's sidebar
const CHUNK = `import{j as Q,R as Z}from"./vendor.js";
import{T as ji,S as rd,H as Nt,M as Cd}from"./ownerWindow.js";
import{rn as Gu}from"./providers.js";
var Ji={updateMetadata:{}},td={getState(){return{}}},K={add(){},update(){},close(){}},M6={createPortal(){}};
function eu(){}function r2(){}function uue(){}function qle(){}function im(){}function XS(){}function ZS(){}function nle(){}
var hm=ji(Nt,{label:\`environment-data:git:status\`,tag:rd.gitStatus});
function ZR(e,t){let n=td.getState();let a=Gu(t.environmentId)??[],s={providers:a};n.setModelSelection(e,s,{replaceOptions:!0})}
var jue=function(e){let t=[],{draftId:n,onNavigate:o}=e,p=e.fallbackLabel??\`x\`;let m=p,h;h={title:m,statusLabel:{$_tree:\`Unsent draft\`}};return h};
function hue(){let{projects:o}=uue(),ge=r2(),{handleNewThread:G}=ge,h=eu(),Re=Z.useState(null),Vt=[];
qle({enabled:!0,threads:Vt,activeThreads:[]});let V;V={reportFailure:!1};let mm=Cd(hm.x,V);let rn=Cd(Ji.updateMetadata,V);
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
  assert.deepEqual(plan.bindings.mutation, { factory: "ji", registry: "Nt", tags: "rd" });
  assert.equal(plan.bindings.hook, "Cd");
  assert.equal(plan.bindings.threadCommands, "Ji");
  assert.equal(plan.bindings.providers, "Gu", "T3's provider instances, from its default model for a new draft");
});

test("a draft from a row: the PR's title in T3's draft row, the provider chosen in Labs", async () => {
  const { plan, report, code } = await buildReviewRemindersPatch(CHUNK);
  assert.equal(plan.draftRow, true);
  assert.match(code, /let m=__t3xReviews\.useDraftTitle\(n,p\),h;/);
  assert.match(code, /globalThis\.__t3xReviewProviders=__t3xReviews\.providerChoices;/);
  for (const line of ["draft: shows the pull request's title", "provider: a new thread gets the one chosen in Labs"])
    assert.ok(report.includes(line), report.join("\n"));
  // Not found: T3's own label and default, the rest still builds.
  const bare = CHUNK.replace("Unsent draft", "Draft").replace("Gu(t.environmentId)??[]", "[]");
  const built = await buildReviewRemindersPatch(bare);
  assert.equal(built.plan.bindings.providers, null);
  assert.ok(
    built.report.some((line) => /^draft row: T3's own label/.test(line)),
    built.report.join("\n"),
  );
  assert.ok(built.report.includes("open and new thread: ok"));
});

// T3's test for a reasoning option, in the chunk next to the sidebar's.
const TEST_CHUNK = `var ids=[\`effort\`,\`reasoningEffort\`];
function t1(e){return e.type===\`select\`&&e.role===\`reasoning\`||ids.includes(e.id)}
function t2(e){return e.type===\`select\`&&t1(e)}
function t3(e){return e.type===\`boolean\`&&ids.includes(e.id)}
function cycle(n){let r=n.selectDescriptors.find(t2);return r}
export{cycle as c,t2 as zb,t3 as x};`;
const archiveWith = (chunk) => ({
  readText: () => chunk,
  findScripts: (dir, test) => (test(chunk) ? [`${dir}/ownerWindow.js`] : []),
});

test("locate: T3's test for a reasoning option, by either clue; without it there is none to choose", async () => {
  for (const [chunk, missing] of [
    [TEST_CHUNK, null],
    [TEST_CHUNK.replace("role===", "kind==="), 'the role "reasoning"'],
    [TEST_CHUNK.replace("selectDescriptors", "choices"), "its shortcut for the reasoning"],
  ]) {
    const notes = [];
    const { edits, isReasoning } = planReasoningTest(archiveWith(chunk), CHUNK, notes);
    assert.deepEqual([edits.map((e) => e.text), isReasoning], [[",zb as __t3xRrIsReasoning"], "__t3xRrIsReasoning"]);
    assert.deepEqual(
      notes.map((note) => note.split("missing: ")[1]),
      missing ? [missing] : [],
    );
  }
  const { report, plan } = await buildReviewRemindersPatch(CHUNK, { archive: archiveWith(TEST_CHUNK) });
  assert.equal(plan.bindings.isReasoning, "__t3xRrIsReasoning");
  assert.ok(report.includes("reasoning: a new thread gets the level chosen in Labs"), report.join("\n"));
  for (const chunk of [
    TEST_CHUNK.replace("t2 as zb,", ""),
    TEST_CHUNK.replace("find(t2)", "find(t3)"),
    TEST_CHUNK.replace("role===", "kind===").replace("selectDescriptors", "choices"),
  ]) {
    const built = await buildReviewRemindersPatch(CHUNK, { archive: archiveWith(chunk) });
    assert.ok(
      built.report.some((line) => /^reasoning: new threads get the level T3 Code picks/.test(line)),
      built.report.join("\n"),
    );
    assert.ok(built.report.includes("provider: a new thread gets the one chosen in Labs"));
  }
});

test("a new review thread's reasoning, exactly as T3 gets it", () =>
  withPage(async () => {
    const t3 = newT3();
    const stubs = pageStubs({ ...planReviewReminders(CHUNK).bindings, isReasoning: "$test" }, t3);
    const client = makeClient(t3, { providersOf: stubs.get("Gu"), isReasoning: stubs.get("$test") });
    const { settings, applyModel } = client.internals;
    const claude = { instanceId: "claude-work", model: "opus" };
    const codex = { instanceId: "codex", model: "gpt-5" };
    const level = (choice, id, value) => ({ ...choice, options: [{ id, value }] });
    const sent = (repo = REPO) => {
      t3.models = [];
      assert.equal(applyModel("local", "draft-1", repo), true);
      return t3.models[0].selection;
    };
    settings.set({ newThreadModel: level(claude, "effort", "max") });
    assert.deepEqual(sent(), level(claude, "effort", "max"), "a follower gets the global one's");
    settings.setProject(REPO, { model: codex });
    assert.deepEqual(sent(), codex, "its own model, its own default: no options at all");
    settings.setProject(REPO, { model: level(codex, "reasoningEffort", "medium") });
    assert.deepEqual(sent(), level(codex, "reasoningEffort", "medium"));
    settings.setProject(REPO, { model: level(codex, "reasoningEffort", "gone") });
    assert.deepEqual(sent(), codex, "a level that is gone: the default, and the thread still opens");
    // T3 fills a new draft with what was used last: only its reasoning gives way.
    const inDraft = [
      { id: "effort", value: "medium" },
      { id: "fastMode", value: true },
    ];
    t3.composerDraft = { modelSelectionByProvider: { "claude-work": { ...claude, options: inDraft } } };
    settings.set({ newThreadModel: claude });
    assert.deepEqual(sent("acme/other"), level(claude, "fastMode", true));
    settings.set({ newThreadModel: level(claude, "effort", "max") });
    assert.deepEqual(sent("acme/other").options, [inDraft[1], { id: "effort", value: "max" }]);
  }));

test("settings: a reasoning level is kept as T3's option; anything else in it is dropped", () =>
  withPage(async () => {
    const settings = createReviewSettings();
    const model = { instanceId: "codex", model: "gpt-5" };
    const option = { id: "reasoningEffort", value: "high" };
    settings.set({ newThreadModel: { ...model, options: [{ ...option, more: 1 }] } });
    assert.deepEqual(settings.get().newThreadModel, { ...model, options: [option] });
    for (const options of [
      [],
      {},
      "high",
      [null],
      [{ id: "x" }],
      [{ id: "x", value: true }],
      [{ id: "", value: "x" }],
    ]) {
      settings.set({ newThreadModel: { ...model, options } });
      assert.deepEqual(settings.get().newThreadModel, model, JSON.stringify(options));
    }
  }));

test("settings: the new thread's provider is { instanceId, model } or T3's default", () => {
  const data = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    const settings = createReviewSettings();
    assert.equal(settings.get().newThreadModel, null, "T3 default");
    settings.set({ newThreadModel: { instanceId: "claude-work", model: "opus", extra: 1 } });
    assert.deepEqual(settings.get().newThreadModel, { instanceId: "claude-work", model: "opus" });
    for (const bad of [{ instanceId: "x" }, { instanceId: "", model: "m" }, "codex", 3]) {
      settings.set({ newThreadModel: bad });
      assert.equal(settings.get().newThreadModel, null, JSON.stringify(bad));
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
});

test("settings: a repository's own provider; saved settings from before keep everything", () => {
  const data = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) },
  });
  try {
    // Saved by the release before per-repository providers: read as it was, nothing lost.
    const before = {
      style: "pill",
      team: "rows",
      mine: false,
      mineWaiting: true,
      popups: false,
      popupsReviews: true,
      popupsMine: false,
      warnMinutes: 30,
      intervalMinutes: 7,
      otherIntervalMinutes: 20,
      others: false,
      projects: { "acme/storefront": { enabled: true, mine: false, intervalMinutes: 3, seenAt: 1000 } },
      hours: null,
      newThreadModel: { instanceId: "claude-work", model: "opus" },
    };
    data.set("t3code-extras:reviews:settings:v1", JSON.stringify(before));
    const settings = createReviewSettings();
    assert.deepEqual(settings.get(), before);
    assert.equal(settings.projectOf("ACME/Storefront").intervalMinutes, 3, "any case");
    assert.equal(settings.projectOf("acme/storefront").model, undefined, "follows the global choice");
    // Its own: an instance, or T3's default ("t3"); undefined goes back to the global one.
    settings.setProject("acme/storefront", { model: { instanceId: "codex", model: "gpt-5", x: 1 } });
    assert.deepEqual(settings.projectOf("acme/storefront").model, { instanceId: "codex", model: "gpt-5" });
    assert.equal(settings.projectOf("acme/storefront").intervalMinutes, 3, "the rest stays");
    settings.setProject("acme/storefront", { model: "t3" });
    assert.equal(settings.projectOf("acme/storefront").model, "t3");
    for (const bad of ["codex", { instanceId: "x" }, 3]) {
      settings.setProject("acme/storefront", { model: bad });
      assert.equal(settings.projectOf("acme/storefront").model, undefined, JSON.stringify(bad));
    }
    settings.setProject("acme/storefront", { model: "t3" });
    settings.setProject("acme/storefront", { model: undefined });
    assert.equal(settings.projectOf("acme/storefront").model, undefined);
    assert.deepEqual(settings.get().newThreadModel, before.newThreadModel, "the global choice stays");
    assert.equal(settings.projectOf("acme/other"), null);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else delete globalThis.localStorage;
  }
});

// The search header as T3's compiler writes it: every part in a variable of its own. Since build 6683
// "Show all projects" comes after the search field, while the sidebar shows only some projects.
const INLINE_HEADER =
  "fixedHeader:(0,Q.jsx)(ZS,{className:`z-[1]`,children:(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G})})";
const memoizedHeader = (group) =>
  CHUNK.replace(
    "return(0,Q.jsx)(XS",
    `let kept=[],Ns;kept[0]!==G?(Ns=(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G}),kept[0]=G,kept[1]=Ns):Ns=kept[1];
let Ps;kept[2]!==o?(Ps=o.length>0&&!Vt?(0,Q.jsx)(\`div\`,{children:(0,Q.jsx)(\`button\`,{children:\`Show all projects\`})}):null,kept[2]=o,kept[3]=Ps):Ps=kept[3];
let Is;kept[4]!==Ns?(Is=${group},kept[4]=Ns,kept[5]=Is):Is=kept[5];
return(0,Q.jsx)(XS`,
  ).replace(INLINE_HEADER, "fixedHeader:Is");

test("locate: the search field alone in the sidebar's header, or next to other parts", async () => {
  for (const [what, group] of [
    ["alone (up to build 6670)", "(0,Q.jsx)(ZS,{children:Ns})"],
    ["before the project filter (build 6683)", "(0,Q.jsxs)(ZS,{children:[Ns,Ps]})"],
    ["after another part", "(0,Q.jsxs)(ZS,{children:[Ps,Ns]})"],
    ["shown on a condition", "(0,Q.jsxs)(ZS,{children:[Ps,o?Ns:null,null]})"],
  ]) {
    const chunk = memoizedHeader(group);
    const { code } = await buildReviewRemindersPatch(chunk);
    // T3's header stays as it is; the section is the first thing under it, in the scroll area.
    assert.ok(code.includes(`Is=${group},`), what);
    assert.ok(
      code.includes(
        "fixedHeader:Is,children:(0,Q.jsxs)(Q.Fragment,{children:[(0,Q.jsx)(__t3xReviews.Section,{projects:o,threads:Vt}),ls]})",
      ),
      what,
    );
  }
});

// Since 0.1.18 build 6800 T3's compiler writes the whole scroll area where it is used: the header is no
// variable any more, and has a handler and the project filter besides the search field.
test("locate: T3's sidebar since build 6800, and with small changes to it", async () => {
  const SEARCH = "(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G})";
  const FILTER = "(0,Q.jsx)(`div`,{children:`Show all projects`})";
  const header = `(0,Q.jsxs)(ZS,{className:\`z-[1]\`,onBlur:d,children:[${SEARCH},${FILTER}]})`;
  const section = "(0,Q.jsx)(__t3xReviews.Section,{projects:o,threads:Vt})";
  const wrapped = header.replace(SEARCH, `(0,Q.jsx)(\`div\`,{children:(0,Q.jsx)(ZS,{children:${SEARCH}})})`);
  for (const [what, before, list, after = ""] of [
    ["6800", `fixedHeader:${header},`, "ls"],
    ["the props in another order", "", "ls", `,fixedHeader:${header}`],
    ["other props", `ref:d,fixedHeader:${header},footer:null,`, "ls"],
    ["wrappers around the search field", `fixedHeader:${wrapped},`, "ls"],
    ["the list on a condition", `fixedHeader:${header},`, "o?ls:null"],
  ]) {
    const chunk = CHUNK.replace(`${INLINE_HEADER},children:ls`, `${before}children:${list}${after}`);
    assert.notEqual(chunk, CHUNK, what);
    const { code } = await buildReviewRemindersPatch(chunk);
    // Everything of T3's stays; the section comes first in the scroll area.
    const ours = `(0,Q.jsxs)(Q.Fragment,{children:[${section},${list}]})`;
    assert.ok(code.includes(`(XS,{${before}children:${ours}${after}})`), what);
  }
});

test("locate: the router hook also by x.state.location; two different hooks are not guessed between", () => {
  const NAVIGATE = "const go=()=>h.navigate({to:`/projects/$projectKey`});";
  const hoisted = CHUNK.replace(NAVIGATE, "let go=Go(h),at=h.state.location.pathname;").replace(
    "export{hue}",
    "function Go(e){return()=>e.navigate({to:`/projects/$projectKey`})}export{hue}",
  );
  assert.equal(planReviewReminders(hoisted).bindings.useRouter, "eu");
  assert.throws(() => planReviewReminders(CHUNK.replace(NAVIGATE, "")), /locate: the router hook found 0x/);
  const two = CHUNK.replace(NAVIGATE, `${NAVIGATE}let k=im();k.navigate({to:\`/\`});`);
  assert.throws(() => planReviewReminders(two), /locate: the router hook found 2x/);
});

test("locate: two project lists, thread lists or new-thread hooks mean skip", () => {
  for (const [from, to, message] of [
    ["ge=r2(),", "ge=r2(),{projects:o2}=im(),", /project list found 2x/],
    ["activeThreads:[]});", "activeThreads:[]});let V2=[];qle({threads:V2,activeThreads:[]});", /threads found 2x/],
    ["ge=r2(),", "ge=r2(),{handleNewThread:G2}=im(),", /new-thread hook found 2x/],
  ])
    assert.throws(() => planReviewReminders(CHUNK.replace(from, to)), message);
  // The same hook used twice is still one, and a project list kept in a local first is found.
  const kept = CHUNK.replace(
    "let{projects:o}=uue(),ge=r2(),",
    "let pl=uue(),{projects:o}=pl,ge=r2(),{handleNewThread:G2}=ge,",
  );
  assert.notEqual(kept, CHUNK);
  assert.equal(planReviewReminders(kept).props.projects, "o");
  assert.equal(planReviewReminders(kept).bindings.useNewThread, "r2");
});

// The sidebar with every clue there is, each then changed on its own.
const FULL = CHUNK.replace("activeThreads:[]});", "activeThreads:[],scopedProjectKeys:null});")
  .replace("onNewThread:G})", "onNewThread:G,newThreadDisabled:nd,searchQuery:1,onSearchQueryChange:1,isSearching:1})")
  .replace("let V;V=", "let nd=o.length===0,at=h.state.location.pathname,lt=h.latestLocation;let V;V=")
  .replace("function XS(){}", 'function XS(e){return(0,Q.jsx)(`div`,{"data-sidebar":`content`,children:e.children})}');

test("locate: any one clue can go, the places stay and the report says so", () => {
  const planned = (source) => {
    const notes = [];
    const { props, bindings, edits } = planReviewReminders(source, { notes });
    return { notes, places: [props, bindings.useNewThread, bindings.useRouter, edits.map((e) => e.text)] };
  };
  const { notes, places } = planned(FULL);
  assert.deepEqual(notes, []);
  for (const [from, to, missing] of [
    ["fixedHeader:", "header:", /its fixedHeader/],
    ["searchInputRef:Re", "inputRef:Re", null],
    ['"data-sidebar":`content`', '"data-slot":`content`', /the sidebar's content area/],
    ["newThreadDisabled:", "disabled:", /no new thread without a project/],
    ["activeThreads:", "openThreads:", /passed with activeThreads/],
    ["scopedProjectKeys:", "projectKeys:", /passed with the projects shown/],
    ["h.navigate({to:", "h.go({to:", /navigate/],
    ["h.state.location", "h.location", /state\.location/],
    ["h.latestLocation", "h.last", /latestLocation/],
  ]) {
    assert.ok(FULL.includes(from), from);
    const changed = planned(FULL.replace(from, to));
    assert.deepEqual(changed.places, places, from);
    if (missing) assert.match(changed.notes.join("\n"), missing);
    else assert.deepEqual(changed.notes, [], "most of the search field's props are enough");
  }
  // The search field inside the list: "above the list" would be somewhere else.
  const inList = CHUNK.replace(INLINE_HEADER.slice(12), "null").replace(
    "children:ls})}",
    `children:[${INLINE_HEADER.slice(12)},ls]})}`,
  );
  assert.throws(() => planReviewReminders(inList), /locate: the sidebar's scroll area/);
});

test("locate: the app protocol's handler, by the call or by the scheme dropped later", () => {
  const main = "p.protocol.handle(S,H);p.protocol.unhandle(S);ipc.handle(`x`,f);";
  const wrapped = (source, notes) => planReviewService(source, { notes }).edits.map((e) => e.start);
  assert.deepEqual(wrapped(main), [main.indexOf("H)"), main.indexOf("H)") + 1]);
  const notes = [];
  assert.deepEqual(wrapped(main.replaceAll("p.protocol.", "p.scheme."), notes), [18, 19]);
  assert.match(notes.join(), /missing: protocol\.handle/);
  assert.throws(
    () => planReviewService(main.replace("ipc.handle(`x`,f)", "p.protocol.handle(T,f);p.protocol.unhandle(T)")),
    /found 2x/,
  );
});

test("locate: no sidebar header, or two with the search field, is not taken", () => {
  const none = memoizedHeader("(0,Q.jsxs)(ZS,{children:[Ps,Ps]})").replace("fixedHeader:Is", "header:Is");
  assert.throws(() => planReviewReminders(none), /locate: .*search field found 0x/);
  const two = memoizedHeader("(0,Q.jsxs)(ZS,{children:[Ns,Ps]})").replace(
    "let ls=",
    "let other=(0,Q.jsx)(XS,{fixedHeader:Is,children:null}),ls=",
  );
  assert.throws(() => planReviewReminders(two), /locate: .*search field found 2x/);
});

test("locate: a missing anchor aborts cleanly", () => {
  assert.throws(() => planReviewReminders(CHUNK.replace("{handleNewThread:G}=ge,", "")), /locate: .*new-thread/);
  assert.throws(() => planReviewService("module.exports={}"), /locate: .*protocol/);
});

test("locate: without the optional anchors, the feature still builds", async () => {
  const bare = CHUNK.replace("K.add({type:`error`,title:`x`});", "")
    .replace("let mm=Cd(hm.x,V);", "")
    .replace("let rn=Cd(Ji.updateMetadata,V);", "");
  const { plan, report, warnings } = await buildReviewRemindersPatch(bare);
  assert.equal(plan.bindings.toasts, null);
  assert.equal(plan.bindings.mutation, null);
  assert.ok(report.includes("open and new thread: ok"), report.join("\n"));
  assert.ok(report.some((line) => /without toasts, mutation/.test(line)));
  assert.match(warnings.join("\n"), /T3's pull request checkout was not found/);
  assert.match(warnings.join("\n"), /T3's Rename thread was not found/);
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
    assert.deepEqual(internals.repositoryOf(root), { repo: REPO, remote: "origin", worktree: false });
    // A linked worktree: .git is a file naming its folder, the remote is in the common folder.
    const worktree = path.join(dir, "storefront-412");
    const gitdir = path.join(root, ".git", "worktrees", "storefront-412");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.mkdirSync(worktree);
    fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${gitdir}\n`);
    fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/fix/checkout-rounding\n");
    fs.writeFileSync(path.join(gitdir, "commondir"), "../..\n");
    assert.equal(internals.branchAt(worktree), "fix/checkout-rounding");
    assert.deepEqual(internals.repositoryOf(worktree), { repo: REPO, remote: "origin", worktree: true });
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
    execFileSync(
      "git",
      ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
      // Not the user's git settings (signing, hooks, templates): a plain git.
      { stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } },
    );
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
        '{\n // comment\n "a": "x, }", "b": "// not a comment, ]",\n "worky.reviews.workingHours": { "monday": "09:00-17:00", }, /* x */ "worky.reviews.timeZone": "Europe/Vilnius",\n}',
    });
    const { internals } = service(fake);
    const hours = internals.workyHours();
    assert.equal(hours.found, true);
    assert.equal(hours.timeZone, "Europe/Vilnius");
    assert.deepEqual(hours.workingHours, { monday: "09:00-17:00" });
    assert.deepEqual(
      internals.parseJsonc('{"a": "x, }", "b": [1, 2, ], }'),
      { a: "x, }", b: [1, 2] },
      "commas in strings stay",
    );
    const { query, variables } = internals.buildQuery([
      { repo: REPO, mine: true },
      { repo: "acme/billing", mine: false },
    ]);
    assert.match(query, /r0:search\(query:\$r0/);
    assert.match(query, /m0:search/);
    assert.match(query, /r1:search/);
    assert.doesNotMatch(query, /m1:search/, "no My PRs where they're off");
    assert.doesNotMatch(query, /is:merged|merged mergedAt|g\d+:search/, "merged and closed PRs are never asked for");
    assert.equal(variables.m0, `repo:${REPO} is:pr is:open draft:false author:@me`);
    assert.doesNotMatch(query, /reviewThreads\(last:\d+\)\{nodes\{isResolved [a-z]/, "polling asks no thread comments");
    assert.equal(variables.r1, "repo:acme/billing is:pr is:open draft:false review-requested:@me");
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
      defaults: { mine: false },
    });
    assert.equal(answer.status, "ok");
    assert.equal(answer.byRepo[REPO].requests.length, 1);
    assert.match(answer.projects.find((p) => p.root === other).error.message, /GitHub: Could not resolve/);
    assert.equal(answer.projects.find((p) => p.root === good).error, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: no gh, or nothing switched on, never runs anything", async () => {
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
      defaults: { others: false },
    });
    assert.equal(none.status, "ok");
    assert.deepEqual(
      none.projects.map((p) => [p.repo, p.timed, p.enabled, p.intervalMinutes]),
      [[REPO, false, false, 15]],
      "listed for Labs, not checked",
    );
    const off = await service(fake2).internals.check({
      projects: [{ key: "a", root, settings: { enabled: false } }],
    });
    assert.equal(off.projects[0].enabled, false);
    assert.deepEqual([...fake.calls.exec, ...fake2.calls.exec], []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the client
function makeClient(t3, extra = {}) {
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
    ...extra,
  };
  return createReviewRemindersClient(
    () => page,
    createFeatureFlags(),
    createReviewSettings(),
    createReviewRules(),
    createReviewViews(),
    { route: "/__t3code-extras/reviews/" },
    createSetupLockStore,
    createProviderChoices(),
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
    assert.equal(client.internals.build(answer, projects, threads, PREFS, EMPTY, now), model, "cached for the minute");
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
    for (const lineage of [
      { relationshipToParent: "subagent" },
      { relationshipToParent: "sideChat" },
      { sideChat: true },
    ]) {
      const sub = threads.map((t) => ({ ...t, lineage }));
      assert.equal(client.internals.build(answer, projects, sub, PREFS, EMPTY, now).items[0].thread, null);
    }
    const fork = threads.map((t) => ({ ...t, lineage: { relationshipToParent: "fork" } }));
    assert.equal(
      client.internals.build(answer, projects, fork, PREFS, EMPTY, now).items[0].thread?.id,
      "t1",
      "forks count",
    );
  }));

test("service: a label's color is asked for and kept only as six hex digits, next to the names", () => {
  const dir = tempDir();
  try {
    const { internals } = service(fakeMainProcess({ dir }));
    assert.match(internals.buildQuery([{ repo: REPO, mine: true }]).query, /labels\(first:20\)\{nodes\{name color\}\}/);
    const node = fakePullRequest({ requestedAt: "2026-12-01T09:00:00Z" });
    const bad = ["#d1323f", "d1323", "d1323fff", "red", "d1323f\n", "d1323g", "0;top:0", null, undefined, 123456, {}];
    node.labels.nodes = [
      { name: "Hotfix", color: "D1323F" },
      { name: "", color: "ffffff" },
      ...bad.map((color, i) => ({ name: `bad ${i}`, color })),
    ];
    const pr = internals.normalize(node, false);
    assert.deepEqual(pr.labels, ["Hotfix", ...bad.map((_, i) => `bad ${i}`)]);
    assert.deepEqual(pr.labelColors, ["D1323F", ...bad.map(() => null)]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const nodesOf = (node, found = []) => {
  if (Array.isArray(node)) for (const child of node) nodesOf(child, found);
  else if (node && typeof node === "object") {
    found.push(node);
    nodesOf(node.props?.children, found);
  }
  return found;
};
const pillsOf = (node) => nodesOf(node).filter((n) => /\bt3x-rr-lab\b/.test(n.props?.className ?? ""));
const viewsJsx = (type, props, key) => ({ type, props, key });
const VIEWS_H = { jsx: viewsJsx, jsxs: viewsJsx };

test("views: the label is the same pill in its GitHub color in every row style, before the author", () => {
  const views = createReviewViews();
  const model = { ...views.SAMPLES[0], key: "k", label: "P1 Urgent", labelColor: "d97706" };
  for (const { id } of views.STYLES) {
    const row = views.row(VIEWS_H, model, id);
    const pills = pillsOf(row);
    assert.equal(pills.length, 1, id);
    assert.deepEqual(pills[0], views.label(VIEWS_H, "P1 Urgent", "d97706"), id);
    assert.equal(pills[0].props.style["--l"], "#d97706", id);
    assert.doesNotMatch(textOf(row), /P1 Urgent ?·/, `${id}: no dot after the pill`);
    assert.match(textOf(row), /alex-m/, id);
    assert.equal(pillsOf(views.row(VIEWS_H, { ...model, label: null }, id)).length, 0, `${id}: no label, no pill`);
    const neutral = pillsOf(views.row(VIEWS_H, { ...model, labelColor: undefined }, id));
    assert.equal(neutral[0].props.style, undefined, `${id}: neutral without a color`);
  }
});

test("views: only six hex digits reach the pill's style", () => {
  const { labelStyle } = createReviewViews();
  assert.equal(labelStyle("ABCDEF")["--l"], "#abcdef");
  for (const bad of [
    "#d1323f",
    "fff",
    "d1323fff",
    "d1323f\n",
    "red",
    "0;top:0",
    "",
    null,
    undefined,
    123456,
    ["d1323f"],
  ])
    assert.equal(labelStyle(bad), null, JSON.stringify(bad));
});

test("views: a label's text has 4.5:1 on its pill in light and dark, whatever its color", () => {
  const { labelStyle } = createReviewViews();
  const mix = (a, b, share) => a.map((v, i) => v * share + b[i] * (1 - share));
  const luminance = (rgb) =>
    rgb
      .map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  // T3's text colors, on its plain sidebar and hover card backgrounds and on a row's urgency tint.
  const themes = {
    l: { text: [24, 24, 27], rows: [[255, 255, 255], [250, 250, 250], [236, 236, 236]] }, // prettier-ignore
    d: { text: [241, 243, 247], rows: [[0, 0, 0], [17, 17, 17], [36, 36, 36]] }, // prettier-ignore
  };
  const steps = [0, 51, 102, 153, 204, 255];
  for (const r of steps)
    for (const g of steps)
      for (const b of steps) {
        const hex = [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
        const style = labelStyle(hex);
        for (const [theme, { text, rows }] of Object.entries(themes)) {
          const share = (name) => parseInt(style[`--${theme}${name}`], 10) / 100;
          for (const row of rows) {
            const pill = mix(mix([r, g, b], text, share("b")), row, 0.22);
            const ratio = contrast(mix([r, g, b], text, share("t")), pill);
            assert.ok(ratio >= 4.5, `${hex} ${theme} on ${row}: ${ratio.toFixed(2)}`);
          }
        }
      }
});

test("client: the limit's label is matched by name and drawn in its color; answers without colors still work", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const sidebar = fakeSidebar();
    const answer = fakeAnswer();
    const pr = answer.byRepo[REPO].requests[0];
    pr.labels = ["backend", "Hotfix"];
    pr.labelColors = ["0e8a16", "d1323f"];
    client.internals.setState({ answer });
    const pill = () =>
      pillsOf(client.internals.Reviews(sidebar)).map((p) => [p.props.children, p.props.style?.["--l"]]);
    assert.deepEqual(pill(), [["Hotfix", "#d1323f"]], "worky.json says hotfix; only the limit's label shows");
    // From before colors were asked for, or a list that doesn't fit.
    for (const labelColors of [undefined, null, [], ["0e8a16"], [null, "url(x)"]]) {
      const old = fakeAnswer();
      Object.assign(old.byRepo[REPO].requests[0], { labels: ["backend", "Hotfix"], labelColors });
      client.internals.setState({ answer: old });
      assert.deepEqual(pill(), [["Hotfix", undefined]], JSON.stringify(labelColors));
    }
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

test("client: My PRs lists only what needs you; an approved one stays hidden once looked at", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects, threads } = fakeSidebar();
    const now = Date.now();
    const answer = fakeAnswer(now);
    const iso = (h) => new Date(now - h * 3600e3).toISOString();
    const url = (n) => `https://github.com/${REPO}/pull/${n}`;
    const mine = (number, fields) => ({
      ...fakeAnswer(now).byRepo[REPO].requests[0],
      number,
      url: url(number),
      title: `PR ${number}`,
      author: VIEWER,
      updatedAt: iso(10 - number / 10),
      requested: [],
      events: [],
      comments: [],
      latestReviews: [],
      mergeable: "MERGEABLE",
      ci: { state: "SUCCESS", failed: 0, total: 1 },
      ...fields,
    });
    answer.byRepo[REPO].mineFetched = true;
    answer.byRepo[REPO].mine = [
      mine(1, { latestReviews: [{ author: "dev-kim", state: "CHANGES_REQUESTED", at: iso(3) }] }),
      mine(2, { comments: [{ author: "dev-kim", at: iso(0.5), body: "Why?" }] }),
      mine(3, { ci: { state: "FAILURE", failed: 2, total: 3 } }),
      mine(4, {
        reviewDecision: "APPROVED",
        latestReviews: [{ author: "dev-kim", state: "APPROVED", at: iso(1) }],
      }),
      mine(5, { mergeable: "CONFLICTING" }),
      mine(6, {}), // no reviewer asked
      mine(7, { requested: [], requestedTeams: ["web"] }), // waiting for a team
      mine(8, {
        requested: [{ login: "dev-kim" }],
        events: [{ type: "requested", login: "dev-kim", at: iso(1) }],
      }), // waiting on dev-kim's countdown
      mine(9, { merged: true }), // never listed, should one come
    ];
    const firstSeen = Object.fromEntries(answer.byRepo[REPO].mine.map((pr) => [pr.url, now - 2 * 3600e3]));
    const store = { ...EMPTY, firstSeen };
    const shown = (prefs, st = store) =>
      (client.internals.build(answer, projects, threads, prefs, st, now).mineGroups[0]?.mine ?? []).map((m) => [
        m.pr.number,
        m.status.status,
      ]);
    assert.deepEqual(
      shown(PREFS).sort((x, y) => x[0] - y[0]),
      [
        [1, "changes"],
        [2, "comments"],
        [3, "ci"],
        [4, "approved"],
        [5, "conflict"],
      ],
      "waiting ones are hidden",
    );
    const withWaiting = shown({ ...PREFS, mineWaiting: true })
      .map(([n]) => n)
      .sort((x, y) => x - y);
    assert.deepEqual(withWaiting, [1, 2, 3, 4, 5, 6, 7, 8], "'Also show PRs waiting for review'");
    // Opened or marked seen after the approval: hidden, until something new happens.
    for (const looked of [{ opened: { [url(4)]: now } }, { seen: { ...firstSeen, [url(4)]: now } }])
      assert.ok(!shown(PREFS, { ...store, ...looked }).some(([n]) => n === 4));
    const later = { ...store, opened: { [url(4)]: now - 1800e3 } };
    answer.byRepo[REPO].mine[3].latestReviews.push({ author: "dev-lee", state: "APPROVED", at: iso(0.1) });
    assert.ok(
      shown(PREFS, later).some(([n]) => n === 4),
      "a new approval brings it back",
    );
    // Nothing to do: no group, and the header says so.
    answer.byRepo[REPO].mine = [mine(6, {})];
    const calm = client.internals.build(answer, projects, threads, PREFS, store, now);
    assert.deepEqual(calm.mineGroups, [], "a project with no visible rows disappears");
    assert.equal(calm.mineCount, 0);
    assert.equal(calm.mineFetched, true);
    client.internals.setState({ answer });
    assert.match(textOf(client.internals.Reviews(fakeSidebar())), /My PRs[^]*nothing to do/);
    assert.equal(client.internals.build(answer, projects, threads, { ...PREFS, mine: false }, EMPTY, now).mineCount, 0);
  }));

test("client: review comments go into the composer as a draft, never sent", () =>
  withPage(async () => {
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
    await client.internals.sendComments({ pr, thread }, VIEWER);
    assert.equal(t3.prompts.length, 1);
    assert.match(t3.prompts[0].text, /- dev-kim on src\/a\.js:4: Rename this/);
    assert.doesNotMatch(t3.prompts[0].text, /- dev-sam/);
    assert.deepEqual(t3.prompts[0].target, { environmentId: "local", threadId: "t1" });
    assert.equal(t3.navigations.length, 1, "the thread is opened to show the draft");
  }));

// Right after a start T3's sidebar is drawn before its projects are loaded: the check made then finds
// no projects, and the section used to stay away until the next one (a minute, or 15 in the background).
test("client: projects that load after the first check are checked at once", () =>
  withPage(async () => {
    const effects = [];
    let at = 0;
    const React = {
      ...fakeReact,
      useEffect(run, deps) {
        const slot = (effects[at++] ??= {});
        if (slot.deps && slot.deps.every((dep, i) => Object.is(dep, deps[i]))) return;
        slot.cleanup?.();
        slot.deps = deps;
        slot.pending = run;
      },
    };
    const client = makeClient(newT3(), { React });
    const draw = (sidebar) => {
      at = 0;
      const drawn = client.internals.Reviews(sidebar);
      for (const slot of effects)
        if (slot.pending) {
          const run = slot.pending;
          slot.pending = null;
          slot.cleanup = run();
        }
      return drawn;
    };
    const asked = [];
    let release = null;
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (_url, { body }) => {
      const { projects } = JSON.parse(body);
      asked.push(projects.map((p) => p.root));
      if (release) await release;
      const answer = { ...fakeAnswer(Date.now()), ...(projects.length ? {} : { projects: [], byRepo: {} }) };
      return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
    };
    const settled = () => sleep(20);
    const loaded = fakeSidebar();
    const empty = { projects: [], threads: [] };
    try {
      draw(empty);
      await settled();
      assert.deepEqual(asked, [[]], "the first check, without projects");
      assert.equal(draw(empty), null, "nothing to show yet");
      draw(loaded);
      await settled();
      assert.deepEqual(asked.slice(1), [["/work/storefront"]], "asked again as soon as they are there");
      assert.match(textOf(draw(loaded)), /Reviews/);
      // The same projects in a new list, or fewer of them: nothing new to ask.
      draw({ ...loaded, projects: [...loaded.projects] });
      draw(empty);
      draw(loaded);
      await settled();
      assert.equal(asked.length, 2);
      // One more while a check is under way: asked right after it.
      let finish;
      release = new Promise((resolve) => (finish = resolve));
      const add = (id) => ({ ...loaded.projects[0], id, workspaceRoot: `/work/${id}` });
      draw({ ...loaded, projects: [...loaded.projects, add("p2")] });
      draw({ ...loaded, projects: [...loaded.projects, add("p2"), add("p3")] });
      await settled();
      assert.equal(asked.length, 3, "one check at a time");
      release = null;
      finish();
      await settled();
      assert.deepEqual(asked.slice(3), [["/work/storefront", "/work/p2", "/work/p3"]]);
    } finally {
      for (const slot of effects) slot.cleanup?.();
      globalThis.fetch = savedFetch;
    }
  }));

test("client: the request body and the rendered states", () =>
  withPage(async () => {
    const t3 = newT3();
    const client = makeClient(t3);
    const sidebar = fakeSidebar();
    sidebar.threads.push({ id: "t2", environmentId: "local", projectId: "p1", worktreePath: "/work/storefront-9" });
    client.internals.Reviews(sidebar);
    assert.deepEqual(client.internals.checkBody(), {
      projects: [{ key: "local:p1", root: "/work/storefront", title: "storefront", identity: null }],
      repoSettings: {},
      defaults: { timedMinutes: 5, otherMinutes: 15, others: true, mine: true },
      paths: ["/work/storefront", "/work/storefront-9"],
      reason: "tick",
    });
    client.internals.setState({ answer: { ...fakeAnswer(), projects: [] } });
    assert.equal(client.internals.Reviews(sidebar), null, "no project on GitHub: nothing");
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

// ---- how often GitHub is asked
// A fake clock and a gh that records which repositories each call asked for.
function cadence(dir, { body = () => graphqlBody({ repos: 25 }) } = {}) {
  const asked = [];
  const fake = fakeMainProcess({
    dir,
    gh: (args) => {
      const repos = args
        .filter((a) => /^r\d+=/.test(a))
        .map((a) => /repo:(\S+)/.exec(a)[1])
        .sort();
      asked.push(repos);
      return { stdout: ghOutput(body()) };
    },
  });
  const clock = { now: Date.parse("2026-12-17T09:00:00Z") };
  fake.host.now = () => clock.now;
  return { svc: service(fake), asked, clock, fake };
}

test("service: 3 projects every 5 min and 4 every 15 min, one focused hour: about 12 gh calls, one per check", async () => {
  const dir = tempDir();
  try {
    const timed = [0, 1, 2].map((i) => fakeProject(dir, `t${i}`, { repo: `acme/t${i}` }));
    const other = [0, 1, 2, 3].map((i) => fakeProject(dir, `o${i}`, { repo: `acme/o${i}`, worky: null }));
    const { svc, asked, clock } = cadence(dir);
    const body = (reason) => ({
      projects: [...timed, ...other].map((root) => ({ key: root, root })),
      defaults: { timedMinutes: 5, otherMinutes: 15, others: true, mine: false },
      reason,
    });
    const first = await svc.internals.check(body("focus"));
    assert.deepEqual(
      first.projects.map((p) => [p.repo, p.timed, p.intervalMinutes]),
      [
        ["acme/t0", true, 5],
        ["acme/t1", true, 5],
        ["acme/t2", true, 5],
        ["acme/o0", false, 15],
        ["acme/o1", false, 15],
        ["acme/o2", false, 15],
        ["acme/o3", false, 15],
      ],
    );
    for (let minute = 1; minute <= 60; minute++) {
      clock.now += 60e3;
      await svc.internals.check(body("tick"));
    }
    assert.equal(asked.length, 13, "the first check, then one every 5 minutes (not 52)");
    assert.equal(svc.internals.calls(), 13);
    const withOthers = asked.filter((repos) => repos.includes("acme/o0"));
    assert.equal(withOthers.length, 5, "the 15-minute ones ride along every third call");
    assert.ok(
      withOthers.every((repos) => repos.length === 7),
      "all due repositories in the same call",
    );
    assert.ok(asked.every((repos) => repos.includes("acme/t0")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: a project's own interval beats its group's; switched off is never asked; a new project gets the defaults", async () => {
  const dir = tempDir();
  try {
    const a = fakeProject(dir, "a", { repo: "acme/a" });
    const b = fakeProject(dir, "b", { repo: "acme/b", worky: null });
    const c = fakeProject(dir, "c", { repo: "acme/c" });
    const d = fakeProject(dir, "d", { repo: "acme/d", worky: null });
    const { svc, asked, clock } = cadence(dir);
    const projects = [
      { key: "a", root: a, settings: { enabled: false } },
      { key: "b", root: b, settings: { intervalMinutes: 2 } },
      { key: "c", root: c, settings: { intervalMinutes: 500 } }, // not 1-120: the default
    ];
    const body = (list, reason = "tick") => ({ projects: list, defaults: { mine: false }, reason });
    const answer = await svc.internals.check(body(projects, "focus"));
    assert.deepEqual(
      answer.projects.map((p) => [p.key, p.enabled, p.intervalMinutes, p.intervalCustom]),
      [
        ["a", false, 5, false],
        ["b", true, 2, true],
        ["c", true, 5, false],
      ],
    );
    for (let minute = 1; minute <= 10; minute++) {
      clock.now += 60e3;
      // d shows up in T3 at minute 4, with no settings of its own.
      await svc.internals.check(body(minute >= 4 ? [...projects, { key: "d", root: d }] : projects));
    }
    assert.ok(
      asked.every((repos) => !repos.includes("acme/a")),
      "switched off: never asked",
    );
    assert.equal(asked.filter((repos) => repos.includes("acme/b")).length, 6, "every 2 minutes");
    const dAsked = asked.findIndex((repos) => repos.includes("acme/d"));
    assert.ok(dAsked > 0, "the new project is asked on the next due call");
    const last = await svc.internals.check(body([...projects, { key: "d", root: d }]));
    assert.equal(last.projects.find((p) => p.key === "d").intervalMinutes, 15, "the other projects' default");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: never more than one call a minute; ⟳ waits for it; Retry passes a short pause", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    let signedIn = true;
    const asked = [];
    const fake = fakeMainProcess({
      dir,
      gh: () => {
        asked.push(1);
        return signedIn
          ? { stdout: ghOutput(graphqlBody()) }
          : {
              stdout: "",
              stderr: "To get started with GitHub CLI, please run:  gh auth login",
              error: new Error("exit 4"),
            };
      },
    });
    const clock = { now: Date.parse("2026-12-17T09:00:00Z") };
    fake.host.now = () => clock.now;
    const svc = service(fake);
    const body = (reason) => ({ projects: [{ key: "a", root }], reason });
    const first = await svc.internals.check(body("focus"));
    assert.equal(asked.length, 1);
    clock.now += 20e3;
    const early = await svc.internals.check(body("force"));
    assert.equal(asked.length, 1, "inside the minute: no call");
    assert.equal(early.nextCheckAt, first.nextCheckAt);
    assert.equal(early.nextCheckAt, Date.parse("2026-12-17T09:01:00Z"));
    clock.now += 40e3;
    signedIn = false;
    const out = await svc.internals.check(body("force"));
    assert.equal(asked.length, 2);
    assert.equal(out.status, "auth");
    assert.ok(out.byRepo[REPO], "what was known stays");
    clock.now += 60e3;
    const held = await svc.internals.check(body("tick"));
    assert.equal(asked.length, 2, "a short pause after signed out");
    assert.equal(held.status, "auth", "the reason stays visible while paused");
    signedIn = true;
    const retry = await svc.internals.check(body("force"));
    assert.equal(asked.length, 3, "Retry goes through after the minute");
    assert.equal(retry.status, "ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: close to the rate limit it waits for the reset, even on Retry", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    const low = () => {
      const b = graphqlBody();
      b.data.rateLimit = { limit: 5000, remaining: 900, cost: 3, resetAt: "2026-12-17T09:30:00Z" };
      return b;
    };
    const { svc, asked, clock } = cadence(dir, { body: low });
    const body = (reason) => ({ projects: [{ key: "a", root }], reason });
    const first = await svc.internals.check(body("focus"));
    assert.equal(first.status, "limited", "under a fifth left");
    assert.match(first.error, /Close to GitHub's rate limit/);
    assert.equal(first.pausedUntil, Date.parse("2026-12-17T09:30:00Z"));
    for (const reason of ["tick", "focus", "force"]) {
      clock.now += 5 * 60e3;
      await svc.internals.check(body(reason));
    }
    assert.equal(asked.length, 1, "nothing until the reset");
    clock.now = Date.parse("2026-12-17T09:31:00Z");
    await svc.internals.check(body("tick"));
    assert.equal(asked.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: the full comments of one pull request, only when asked, oldest first", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    const queries = [];
    const fake = fakeMainProcess({
      dir,
      gh: (args) => {
        queries.push(args.find((a) => a.startsWith("query=")));
        if (!args.some((a) => a.startsWith("owner="))) return { stdout: ghOutput(graphqlBody()) };
        const pullRequest = {
          comments: { nodes: [{ author: { login: "dev-kim" }, createdAt: "2026-12-17T10:30:00Z", body: "late" }] },
          reviews: {
            nodes: [
              {
                author: { login: "dev-lee" },
                state: "CHANGES_REQUESTED",
                submittedAt: "2026-12-17T10:10:00Z",
                body: "",
              },
            ],
          },
          reviewThreads: {
            nodes: [
              {
                isResolved: false,
                path: "src/a.js",
                line: 4,
                comments: {
                  nodes: [{ author: { login: "dev-kim" }, createdAt: "2026-12-17T10:00:00Z", body: "first" }],
                },
              },
              {
                isResolved: true,
                path: "src/b.js",
                line: 1,
                comments: {
                  nodes: [{ author: { login: "dev-kim" }, createdAt: "2026-12-17T09:00:00Z", body: "done" }],
                },
              },
            ],
          },
        };
        return { stdout: JSON.stringify({ data: { repository: { pullRequest } } }) };
      },
    });
    const svc = service(fake);
    await svc.internals.check({ projects: [{ key: "a", root }] });
    assert.doesNotMatch(queries[0], /reviewThreads\(last:\d+\)\{nodes\{isResolved path/, "polling: no thread comments");
    const unknown = await svc.handle(
      appRequest("comments", { method: "POST", body: { repo: "acme/other", number: 1 } }),
    );
    assert.equal(unknown.status, 404, "only the projects' repositories");
    const answer = await (
      await svc.handle(appRequest("comments", { method: "POST", body: { repo: REPO, number: 8 } }))
    ).json();
    assert.deepEqual(
      answer.comments.map((c) => [c.body, c.path ?? null, Boolean(c.summary)]),
      [
        ["first", "src/a.js", false],
        ["left review comments", null, true],
        ["late", null, false],
      ],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- CI from the newest runs
const runsOf = (...list) => list.map((run, i) => fakeCheckRun({ id: i + 1, ...run }));
const statusContext = (context, state) => ({ __typename: "StatusContext", context, state });

test("CI: of each workflow and event only the newest run counts, as on GitHub's page", () => {
  const dir = tempDir();
  try {
    const { ciOf } = service(fakeMainProcess({ dir })).internals;
    const passes = Array.from({ length: 16 }, (_, i) => ({ name: `job ${i}`, workflow: 100 + i }));
    const skipped = Array.from({ length: 4 }, (_, i) => ({ name: `skip ${i}`, workflow: 200, conclusion: "SKIPPED" }));
    const cancelled = { conclusion: "CANCELLED" };
    const queued = { conclusion: null };
    for (const [what, list, state, failed, total] of [
      [
        "two replaced cancelled runs, 23 checks",
        runsOf(cancelled, { ...cancelled, run: 2 }, { run: 3 }, ...passes, ...skipped),
        "SUCCESS",
        0,
        21,
      ],
      ["the newest first in the list", runsOf({ run: 2 }, cancelled), "SUCCESS", 0, 1],
      ["the newest failed", runsOf({}, { run: 2, conclusion: "FAILURE" }), "FAILURE", 1, 1],
      [
        "a replaced failure and a real one",
        runsOf({ conclusion: "FAILURE" }, { run: 2 }, { workflow: 8, conclusion: "TIMED_OUT" }),
        "FAILURE",
        1,
        2,
      ],
      ["the newest cancelled isn't passed", runsOf({}, { ...cancelled, run: 2 }), "FAILURE", 1, 1],
      ["replaced, the new one queued", runsOf({ ...queued, run: 2 }, cancelled), "PENDING", 0, 1],
      [
        "replaced, the new one running",
        runsOf(cancelled, { ...queued, status: "IN_PROGRESS", run: 2 }),
        "PENDING",
        0,
        1,
      ],
      ["a failure while others run", runsOf({ conclusion: "FAILURE" }, { ...queued, name: "lint" }), "FAILURE", 1, 2],
      [
        "skipped and neutral are fine",
        runsOf({ conclusion: "SKIPPED" }, { name: "x", conclusion: "NEUTRAL" }),
        "SUCCESS",
        0,
        2,
      ],
      [
        "two workflows with a job of the same name",
        runsOf({ conclusion: "FAILURE" }, { workflow: 8, run: 2 }),
        "FAILURE",
        1,
        2,
      ],
      [
        "one workflow for push and pull_request",
        runsOf({ event: "push", conclusion: "FAILURE" }, { run: 2 }),
        "FAILURE",
        1,
        2,
      ],
      [
        "a cancelled run's jobs the next one never has",
        runsOf(
          { ...cancelled, name: "test (${{ matrix.os }})" },
          { run: 2, name: "test (mac)" },
          { run: 2, name: "test (linux)" },
        ),
        "SUCCESS",
        0,
        2,
      ],
      [
        "one run with two jobs of the same name",
        runsOf({ conclusion: "SKIPPED" }, { conclusion: "SKIPPED" }),
        "SUCCESS",
        0,
        2,
      ],
      [
        "made in the same second: the run number, not the check's id",
        [fakeCheckRun({ id: 5, run: 9, conclusion: "CANCELLED" }), fakeCheckRun({ id: 6, run: 8 })],
        "FAILURE",
        1,
        1,
      ],
      [
        "another app's check: the newest suite's",
        runsOf(
          { workflow: null, app: 3, suite: 2, at: "2026-12-17T10:00:00Z" },
          { workflow: null, app: 3, suite: 1, conclusion: "FAILURE" },
          { workflow: null, app: 4, suite: 3, conclusion: "NEUTRAL" },
        ),
        "SUCCESS",
        0,
        2,
      ],
      [
        "another app's check twice in one suite, other names kept",
        runsOf(
          { workflow: null, app: 3, conclusion: "FAILURE" },
          { workflow: null, app: 3 },
          { workflow: null, app: 3, name: "coverage" },
        ),
        "SUCCESS",
        0,
        2,
      ],
      ["status contexts", [statusContext("deploy", "ERROR"), statusContext("docs", "SUCCESS")], "FAILURE", 1, 2],
      ["a status still to come", [...runsOf({}), statusContext("deploy", "EXPECTED")], "PENDING", 0, 2],
    ])
      assert.deepEqual(ciOf(list), { state, failed, total }, what);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// One check with the user's own pull requests ({ number: rollup state }); `checks` answers the calls
// for their checks: (args, call number) -> what the fake gh returns.
async function checkMine(states, checks) {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    const mine = Object.entries(states).map(([number, ci]) =>
      fakePullRequest({
        number: Number(number),
        requestedAt: "2026-12-17T09:00:00Z",
        requested: [],
        author: VIEWER,
        mine: { ci },
      }),
    );
    const asked = [];
    const fake = fakeMainProcess({
      dir,
      gh: (args) => {
        if (args.some((a) => a.startsWith("r0="))) return { stdout: ghOutput(graphqlBody({ mine })) };
        asked.push(args.filter((a) => /^[pc]\d+=/.test(a)));
        return checks(args, asked.length);
      },
    });
    const answer = await service(fake).internals.check({ projects: [{ key: "a", root }], reason: "force" });
    const ci = Object.fromEntries(answer.byRepo[REPO].mine.map((pr) => [pr.number, pr.ci]));
    return { answer, asked, ci };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const AS_BEFORE = { state: "FAILURE", failed: 0, total: 2 }; // the rollup's, as fakePullRequest has it

test("CI: the checks are asked for only when some look failing, all in one call; the row follows", async () => {
  const none = await checkMine({ 1: "SUCCESS", 2: "PENDING" }, () => assert.fail("not asked"));
  assert.deepEqual(none.asked, []);
  assert.deepEqual(none.ci[1], { state: "SUCCESS", failed: 0, total: 0 }, "no number of checks that may be too high");

  const pages = {
    PR_2: [runsOf({ conclusion: "CANCELLED" }, { run: 2 })],
    PR_3: [runsOf({ conclusion: "CANCELLED" }, { run: 2, conclusion: null })],
    PR_4: [runsOf({ conclusion: "FAILURE" }, { name: "lint" })],
  };
  const { answer, asked, ci } = await checkMine(
    { 1: "SUCCESS", 2: "FAILURE", 3: "ERROR", 4: "FAILURE", 5: "FAILURE" },
    (args) => ({ stdout: ghOutput(checksBody(args, pages)) }),
  );
  assert.deepEqual(asked, [["p0=PR_2", "p1=PR_3", "p2=PR_4", "p3=PR_5"]]);
  assert.deepEqual(ci[2], { state: "SUCCESS", failed: 0, total: 1 });
  assert.deepEqual(ci[3], { state: "PENDING", failed: 0, total: 1 });
  assert.deepEqual(ci[4], { state: "FAILURE", failed: 1, total: 2 });
  assert.deepEqual(ci[5], AS_BEFORE, "one GitHub can't read keeps the rollup's");
  const rules = createReviewRules();
  const shown = answer.byRepo[REPO].mine.map((pr) => rules.mine(pr, { viewer: VIEWER, now: Date.now() }));
  assert.deepEqual(
    shown.map((s) => [s.status, s.ciText]),
    [
      ["waiting", "CI passed"],
      ["waiting", "CI passed"],
      ["waiting", "CI running"],
      ["ci", "1 checks failed"],
      ["ci", "some checks failed"],
    ],
  );
});

test("CI: more than 100 checks are read page by page; too many, or a push in between, keep the rollup's", async () => {
  const jobs = (from, more = []) => [
    ...Array.from({ length: 100 }, (_, i) => fakeCheckRun({ id: from + i, name: `job ${from + i}`, run: 2 })),
    ...more,
  ];
  const pages = {
    PR_1: [jobs(100, [fakeCheckRun({ id: 1, conclusion: "CANCELLED" })]), jobs(200), jobs(300)],
    PR_2: [runsOf({ run: 2 })],
    PR_3: [jobs(100), jobs(200)],
    PR_4: Array.from({ length: 6 }, (_, i) => jobs(100 * (i + 1))),
  };
  const oid = (id, at) => (id === "PR_3" ? `commit ${at}` : "same");
  const { asked, ci } = await checkMine({ 1: "FAILURE", 2: "FAILURE", 3: "FAILURE", 4: "FAILURE" }, (args) => ({
    stdout: ghOutput(checksBody(args, pages, { oid })),
  }));
  assert.deepEqual(ci[1], { state: "SUCCESS", failed: 0, total: 300 });
  assert.deepEqual(ci[2], { state: "SUCCESS", failed: 0, total: 1 });
  assert.deepEqual(ci[3], AS_BEFORE);
  assert.deepEqual(ci[4], AS_BEFORE);
  assert.deepEqual(asked.slice(1), [
    ["p0=PR_1", "c0=1", "p1=PR_3", "c1=1", "p2=PR_4", "c2=1"],
    ["p0=PR_1", "c0=2", "p1=PR_4", "c1=2"],
    ["p0=PR_4", "c0=3"],
    ["p0=PR_4", "c0=4"],
  ]);
});

test("CI: when the extra call fails the list is as before; a rate limit there is waited for", async () => {
  for (const failure of [
    () => ({ error: new Error("exit 1"), stderr: "gh: connection reset" }),
    () => ({ stdout: ghOutput({ errors: [{ message: "Something went wrong" }] }) }),
    () => ({ stdout: "not json" }),
    () => {
      throw new Error("spawn failed");
    },
  ]) {
    const { answer, asked, ci } = await checkMine({ 1: "FAILURE" }, failure);
    assert.equal(asked.length, 1, "not tried again");
    assert.equal(answer.status, "ok");
    assert.equal(answer.error, null);
    assert.equal(answer.projects[0].error, null);
    assert.deepEqual(ci[1], AS_BEFORE);
  }
  const limited = await checkMine({ 1: "FAILURE" }, () => ({
    stdout: ghOutput({ message: "slow down" }, { status: 403, headers: { "retry-after": "120" } }),
    error: new Error("exit 1"),
  }));
  assert.deepEqual(limited.ci[1], AS_BEFORE, "the list is there");
  assert.equal(limited.answer.status, "limited");
  assert.ok(Math.abs(limited.answer.pausedUntil - Date.now() - 120e3) < 5000, "GitHub's own wait");
  const low = await checkMine({ 1: "FAILURE" }, (args) => ({
    stdout: ghOutput(checksBody(args, { PR_1: [runsOf({})] }, { rateLimit: { remaining: 900 } })),
  }));
  assert.equal(low.ci[1].state, "SUCCESS");
  assert.equal(low.answer.status, "limited", "what is left after the last call counts");
});

test("CI: asked again on every check, as a rerun that ends the same way can't be told from no change", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront");
    const mine = [fakePullRequest({ requestedAt: "2026-12-17T09:00:00Z", author: VIEWER, mine: { ci: "FAILURE" } })];
    let extra = 0;
    const fake = fakeMainProcess({
      dir,
      gh: (args) => {
        if (args.some((a) => a.startsWith("r0="))) return { stdout: ghOutput(graphqlBody({ mine })) };
        const conclusion = ++extra === 1 ? "FAILURE" : "SUCCESS";
        return { stdout: ghOutput(checksBody(args, { PR_412: [runsOf({ conclusion })] })) };
      },
    });
    const time = { now: Date.now() };
    fake.host.now = () => time.now;
    const svc = service(fake);
    const states = [];
    for (let i = 0; i < 2; i++, time.now += 5 * 60e3) {
      const answer = await svc.internals.check({ projects: [{ key: "a", root }] });
      states.push(answer.byRepo[REPO].mine[0].ci.state);
    }
    assert.deepEqual(states, ["FAILURE", "SUCCESS"]);
    assert.equal(fake.calls.exec.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- pop-ups, thread matching, rows without review time
const withRequest = (answer, number, repo = REPO, ago = 0.5) => {
  const base = answer.byRepo[repo].requests[0] ?? fakeAnswer().byRepo[REPO].requests[0];
  const at = new Date(answer.checkedAt - ago * 3600e3).toISOString();
  answer.byRepo[repo].requests.push({
    ...base,
    number,
    repo,
    url: `https://github.com/${repo}/pull/${number}`,
    events: [{ type: "requested", at, login: VIEWER }],
    createdAt: at,
  });
  return answer;
};
const requestPopups = (t3, number) => t3.toasts.filter((t) => t.title === `New review request · #${number}`);

test("client: one pop-up per event, across checks and after a reload; a new list only takes note", () =>
  withPage(() => {
    const now = Date.now();
    const t3 = newT3();
    const sidebar = fakeSidebar();
    sidebar.projects.push({ id: "p2", environmentId: "local", title: "billing", workspaceRoot: "/work/billing" });
    const answerWith = (numbers, billing = []) => {
      const answer = fakeAnswer(now);
      for (const n of numbers) withRequest(answer, n);
      if (billing !== null) {
        answer.projects.push({
          key: "local:p2",
          root: "/work/billing",
          repo: "acme/billing",
          config: null,
          error: null,
        });
        answer.byRepo["acme/billing"] = { requests: [], mine: [] };
        for (const n of billing) withRequest(answer, n, "acme/billing");
      }
      return answer;
    };
    const a = makeClient(t3);
    a.internals.Reviews(sidebar);
    a.internals.setState({ answer: answerWith([], null) });
    a.internals.notifyChanges(now);
    assert.equal(t3.toasts.length, 0, "the first answer only takes note");
    a.internals.setState({ answer: answerWith([430], null) });
    a.internals.notifyChanges(now);
    a.internals.notifyChanges(now + 60e3);
    assert.equal(requestPopups(t3, 430).length, 1, "once");
    // Another window, or after a reload: what fired is kept in localStorage.
    const b = makeClient(t3);
    b.internals.Reviews(sidebar);
    b.internals.setState({ answer: answerWith([430], null) });
    b.internals.notifyChanges(now + 120e3);
    assert.equal(requestPopups(t3, 430).length, 1, "not again after a reload");
    // A repository seen for the first time (a project added, or switched on): its requests are
    // noted, not popped up; the ones after that do pop up.
    b.internals.setState({ answer: answerWith([430], [77]) });
    b.internals.notifyChanges(now + 180e3);
    assert.equal(requestPopups(t3, 77).length, 0, "a new list stays quiet");
    b.internals.setState({ answer: answerWith([430], [77, 78]) });
    b.internals.notifyChanges(now + 240e3);
    assert.equal(requestPopups(t3, 78).length, 1);
    assert.deepEqual(Object.keys(b.internals.getLocal().baselines).sort(), ["reviews:acme/billing", `reviews:${REPO}`]);
    // A failed check changes nothing.
    b.internals.setState({ answer: { ...answerWith([430, 431], [77, 78]), status: "error" } });
    b.internals.notifyChanges(now + 300e3);
    assert.equal(requestPopups(t3, 431).length, 0);
  }));

test("client: fork pull requests match by their link only; the default branch never matches", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects } = fakeSidebar();
    const now = Date.now();
    const answer = fakeAnswer(now);
    answer.projects[0].defaultBranch = "main";
    const pr = answer.byRepo[REPO].requests.find((p) => p.number === 418); // head feat/search-filters
    const onBranch = {
      id: "t1",
      environmentId: "local",
      projectId: "p1",
      branch: "feat/search-filters",
      worktreePath: null,
    };
    const thread = (model) => model.items.find((e) => e.pr.number === 418).thread?.id ?? null;
    assert.equal(
      thread(client.internals.build(answer, projects, [onBranch], PREFS, EMPTY, now)),
      "t1",
      "same repo: by branch",
    );
    pr.crossRepository = true;
    assert.equal(
      thread(client.internals.build(answer, projects, [onBranch], PREFS, EMPTY, now)),
      null,
      "a fork's branch name means nothing here",
    );
    const linked = { ...onBranch, id: "t2", branch: null, linkedPullRequest: { url: pr.url } };
    assert.equal(thread(client.internals.build(answer, projects, [onBranch, linked], PREFS, EMPTY, now)), "t2");
    // A pull request from "main" (the repository's default branch): the project's own checkout
    // (also on main) is not its thread.
    pr.crossRepository = false;
    pr.headRefName = "main";
    const root = { id: "t3", environmentId: "local", projectId: "p1", branch: "main", worktreePath: null };
    assert.equal(thread(client.internals.build(answer, projects, [root], PREFS, EMPTY, now)), null);
  }));

test("client: a project without review time: grey, how long ago, after the timed ones, only 'review requested' pop-ups", () =>
  withPage(() => {
    const t3 = newT3();
    const client = makeClient(t3);
    const sidebar = fakeSidebar();
    sidebar.projects.push({ id: "p2", environmentId: "local", title: "billing", workspaceRoot: "/work/billing" });
    const now = Date.now();
    const answer = fakeAnswer(now);
    answer.projects.push({ key: "local:p2", root: "/work/billing", repo: "acme/billing", config: null, error: null });
    answer.byRepo["acme/billing"] = { requests: [], mine: [] };
    withRequest(answer, 90, "acme/billing", 30); // asked 30 hours ago
    const model = client.internals.build(answer, sidebar.projects, sidebar.threads, PREFS, EMPTY, now);
    assert.deepEqual(
      model.reviewGroups.map((g) => [g.repo, Boolean(g.config)]),
      [
        [REPO, true],
        ["acme/billing", false],
      ],
    );
    const untimed = model.items.find((e) => e.pr.number === 90);
    assert.equal(untimed.item.kind, "untimed");
    assert.equal(untimed.item.urgency, "none", "never amber or overdue, however old");
    assert.deepEqual(
      client.internals
        .events(model, now)
        .filter((e) => e.key.includes("/pull/90@"))
        .map((e) => e.key.split(":").at(-1)),
      ["requested"],
    );
    client.internals.setState({ answer });
    const text = textOf(client.internals.Reviews(sidebar));
    assert.match(text, /no review time/);
    assert.match(text, /yesterday/, "how long ago, no countdown");
    const views = createReviewViews();
    const h = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    const row = JSON.stringify(
      views.row(
        h,
        {
          key: "x",
          tone: "none",
          number: 90,
          title: "Docs",
          timer: { short: "1d ago", long: "", clock: "1d ago" },
          fraction: 0,
          author: "dev-kim",
        },
        "bar",
      ),
    );
    assert.match(row, /t3x-rr-none/, "the grey tone");
    assert.doesNotMatch(row, /t3x-rr-(warn|late)/);
  }));

test("client: comment pop-ups are the newest five, by time", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const { projects, threads } = fakeSidebar();
    const now = Date.now();
    const answer = fakeAnswer(now);
    const iso = (m) => new Date(now - m * 60e3).toISOString();
    const minutesAgo = [30, 5, 70, 1, 50, 10, 20]; // as GitHub may list them: not in order
    answer.byRepo[REPO].mineFetched = true;
    answer.byRepo[REPO].mine = [
      {
        ...answer.byRepo[REPO].requests[0],
        number: 8,
        url: `https://github.com/${REPO}/pull/8`,
        author: VIEWER,
        requested: [],
        latestReviews: [],
        ci: { state: "SUCCESS", failed: 0, total: 1 },
        comments: minutesAgo.map((m) => ({ author: "dev-kim", at: iso(m), body: `${m} min ago` })),
      },
    ];
    const store = { ...EMPTY, firstSeen: { [`https://github.com/${REPO}/pull/8`]: now - 2 * 3600e3 } };
    const model = client.internals.build(answer, projects, threads, PREFS, store, now);
    const comments = client.internals.events(model, now).filter((e) => e.key.includes(":comment:"));
    assert.deepEqual(
      comments.map((e) => /"(\d+) min ago"/.exec(e.description)[1]),
      ["30", "20", "10", "5", "1"],
    );
    assert.equal(model.mineGroups[0].mine[0].status.latestComment?.body, "1 min ago", "the latest is the newest");
  }));

// ---- the settings store: intervals and projects
test("settings: typed minutes are whole numbers from 1 to 120", () =>
  withPage(() => {
    const s = createReviewSettings();
    assert.equal(s.get().otherIntervalMinutes, 15);
    assert.equal(s.get().others, true);
    assert.deepEqual(s.parseMinutes("7"), { value: 7 });
    assert.deepEqual(s.parseMinutes(" 120 "), { value: 120 });
    assert.deepEqual(s.parseMinutes(""), { value: null });
    for (const bad of ["0", "121"]) assert.equal(s.parseMinutes(bad).error, "From 1 to 120 minutes", bad);
    for (const bad of ["-3", "2.5", "abc", "5m"]) assert.equal(s.parseMinutes(bad).error, "Whole minutes, like 5", bad);
    s.set({ intervalMinutes: 0, otherIntervalMinutes: 500 });
    assert.equal(s.get().intervalMinutes, 5, "not kept");
    assert.equal(s.get().otherIntervalMinutes, 15);
  }));

test("settings: per-repository entries; repositories gone for 30 days lose theirs", () =>
  withPage((storage) => {
    const s = createReviewSettings();
    const key = "acme/storefront";
    s.setProject(key, { intervalMinutes: 3, mine: false });
    assert.equal(s.get().projects[key].intervalMinutes, 3);
    s.setProject("Acme/Storefront", { mine: true });
    assert.deepEqual(Object.keys(s.get().projects), [key], "one entry, whatever the case");
    assert.equal(s.get().projects[key].mine, true);
    s.setProject("not a key", { enabled: false });
    assert.equal(s.get().projects["not a key"], undefined, "keyed by owner/name");
    s.setProject(key, { intervalMinutes: undefined, mine: undefined });
    assert.equal(s.get().projects[key], undefined, "nothing of its own: back to the defaults");
    const now = Date.now();
    s.setProject(key, { enabled: false });
    s.setProject("acme/docs", { enabled: false });
    s.touchProjects(["ACME/storefront"], now + 31 * 86400e3);
    assert.deepEqual(Object.keys(s.get().projects), [key], "the one T3 still has stays");
    // Saved per project before: they become the repository's, the newest wins.
    storage.set(
      "t3code-extras:reviews:settings:v1",
      JSON.stringify({
        projects: {
          "acme/billing|/work/billing": { enabled: false, seenAt: 1 },
          "acme/billing|/work/.t3/worktrees/billing/x": { intervalMinutes: 9, seenAt: 2 },
        },
      }),
    );
    assert.deepEqual(createReviewSettings().get().projects, { "acme/billing": { intervalMinutes: 9, seenAt: 2 } });
    assert.equal(createReviewSettings().get().mineWaiting, false, "waiting PRs: off by default");
  }));

// ---- round 4: T3's checkout options, duplicate projects, focus, attention
const CHECKOUT_CHUNK = `import{xi as ie,bi as C,gi as T,TD as _,sA as k,Ha as c}from"./ownerWindow.js";
var U={preparePullRequestThread:_(c,{label:\`environment-data:git:prepare-pull-request-thread\`,tag:k.gitPreparePullRequestThread,scheduler:ie,concurrency:C,onSettled:({environmentId:e,input:t},n)=>T(n,{environmentId:e,cwd:t.cwd})})};export{U};`;
const fakeArchive = (files) => ({
  readText: (rel) => files[rel],
  findScripts: (dir, test) => Object.keys(files).filter((rel) => rel.startsWith(`${dir}/`) && test(files[rel])),
});

test("locate: T3's own checkout options are imported from their shared chunk", async () => {
  const archive = fakeArchive({
    "apps/server/dist/client/assets/main.js": CHUNK,
    "apps/server/dist/client/assets/usePullRequestActions.js": CHECKOUT_CHUNK,
  });
  const built = await buildReviewRemindersPatch(CHUNK, { archive });
  assert.match(
    built.code,
    /import\{T as ji,S as rd,H as Nt,M as Cd,xi as __t3xRrScheduler,bi as __t3xRrConcurrency,gi as __t3xRrSettled\}from"\.\/ownerWindow\.js"/,
  );
  assert.match(
    built.code,
    /scheduler:__t3xRrScheduler,concurrency:__t3xRrConcurrency,onSettled:\(\{environmentId:e,input:t\},n\)=>__t3xRrSettled\(n,\{environmentId:e,cwd:t\.cwd\}\)/,
  );
  assert.ok(built.report.includes("checkout: T3's scheduler, concurrency and onSettled"));
  // Not found (another build): the client serialises checkouts itself, and says so.
  const without = await buildReviewRemindersPatch(CHUNK, { archive: fakeArchive({}) });
  assert.ok(without.report.some((line) => /^checkout: serialised here \(locate: /.test(line)));
  assert.doesNotMatch(without.code, /__t3xRrScheduler/);
});

test("client: one checkout at a time per folder", () =>
  withPage(async () => {
    const t3 = newT3();
    const client = makeClient(t3);
    const project = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const group = { repo: REPO, t3: project, roots: ["/work/storefront"] };
    let active = 0;
    let most = 0;
    const order = [];
    let made = 0;
    client.internals.actions.handleNewThread = async () => (made++, { draftId: `d${made}`, threadId: `t${made}` });
    client.internals.actions.prepare = async ({ input }) => {
      active++;
      most = Math.max(most, active);
      order.push(input.reference);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return { _tag: "Success", value: { branch: "b", worktreePath: "/work/w" } };
    };
    const pr = (n) => ({ number: n, title: "x", url: `https://github.com/${REPO}/pull/${n}`, headRefName: `b${n}` });
    await Promise.all([client.internals.newThread(group, pr(1)), client.internals.newThread(group, pr(2))]);
    assert.equal(most, 1, "never two at once in one folder");
    assert.equal(order.length, 2);
  }));

test("client: several T3 projects of one repository: one group, each PR once, the main checkout names it", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const now = Date.now();
    const main = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const wt = (id, branch) => ({
      id,
      environmentId: "local",
      title: `storefront · ${branch}`,
      workspaceRoot: `/work/.t3/worktrees/storefront/${branch}-a1`,
      repositoryIdentity: null,
    });
    const projects = [wt("p2", "fix-a"), main, wt("p3", "fix-b")];
    const answer = fakeAnswer(now);
    answer.projects = [
      { key: "local:p2", root: projects[0].workspaceRoot, repo: REPO, worktree: true, config: null, error: null },
      { ...answer.projects[0], worktree: false },
      {
        key: "local:p3",
        root: projects[2].workspaceRoot,
        repo: "Acme/Storefront",
        worktree: true,
        config: null,
        error: null,
      },
    ];
    const model = client.internals.build(answer, projects, [], PREFS, EMPTY, now);
    assert.equal(model.reviewGroups.length, 1);
    assert.equal(model.reviewGroups[0].t3.id, "p1", "named after the main checkout");
    assert.ok(model.reviewGroups[0].config, "with its review time");
    assert.equal(model.reviewGroups[0].roots.length, 3);
    const numbers = model.items.map((e) => e.pr.number);
    assert.equal(new Set(numbers).size, numbers.length, "no PR twice");
  }));

test("client: a thread in a worktree project T3 has no repository for still counts", () =>
  withPage(() => {
    const client = makeClient(newT3());
    const now = Date.now();
    // The reported layout: the PR's branch is checked out in a separate T3 project (a worktree
    // folder) whose repositoryIdentity is null; its thread has no worktreePath of its own.
    const main = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const root = "/work/.t3/worktrees/storefront/fix-checkout-rounding-a1ce";
    const side = {
      id: "p2",
      environmentId: "local",
      title: "storefront · fix",
      workspaceRoot: root,
      repositoryIdentity: null,
    };
    const answer = fakeAnswer(now);
    answer.projects.push({ key: "local:p2", root, repo: REPO, worktree: true, config: null, error: null });
    answer.branches = { "/work/storefront": "main", [root]: "fix/checkout-rounding" };
    const thread = (id, fields) => ({
      id,
      environmentId: "local",
      projectId: "p2",
      title: "fix/checkout-rounding: rounding",
      branch: null,
      worktreePath: null,
      status: "settled",
      updatedAt: "2026-12-17T10:00:00Z",
      ...fields,
    });
    const threads = [
      thread("old", { updatedAt: "2026-12-16T10:00:00Z" }),
      thread("new"),
      thread("gone", { archivedAt: "2026-12-17T11:00:00Z", updatedAt: "2026-12-17T12:00:00Z" }),
      thread("sub", { lineage: { relationshipToParent: "subagent" }, updatedAt: "2026-12-17T12:00:00Z" }),
    ];
    const model = client.internals.build(answer, [main, side], threads, PREFS, EMPTY, now);
    assert.equal(model.items.find((e) => e.pr.number === 412).thread?.id, "new", "settled counts; the newest wins");
    // Even when that worktree project has a worky.json error.
    answer.projects.at(-1).error = { message: "worky.json has an error on line 2" };
    const broken = client.internals.build(answer, [main, side], threads, { ...PREFS }, { ...EMPTY }, now + 60e3);
    assert.equal(broken.items.find((e) => e.pr.number === 412).thread?.id, "new");
    // Every T3 project goes to the service (identities included), not just the first 40.
    const many = Array.from({ length: 60 }, (_, i) => ({ ...side, id: `w${i}`, workspaceRoot: `${root}-${i}` }));
    client.internals.Reviews({ projects: [main, ...many], threads: [] });
    assert.equal(client.internals.checkBody().projects.length, 61);
  }));

test("service: T3's repository identity, worktree projects and per-repository settings", async () => {
  const dir = tempDir();
  try {
    const main = fakeProject(dir, "storefront");
    // A linked worktree of it, on a branch without worky.json.
    const wt = path.join(dir, "wt");
    const gitdir = path.join(main, ".git", "worktrees", "wt");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${gitdir}\n`);
    fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/fix/checkout-rounding\n");
    fs.writeFileSync(path.join(gitdir, "commondir"), "../..\n");
    const other = fakeProject(dir, "elsewhere", { repo: "acme/elsewhere", worky: null });
    const { svc, asked } = cadence(dir);
    const answer = await svc.internals.check({
      projects: [
        { key: "a", root: main, identity: "github.com/Acme/Storefront" },
        { key: "b", root: wt, identity: null },
        { key: "c", root: other },
      ],
      defaults: { others: false, mine: false },
      repoSettings: { "ACME/STOREFRONT": { intervalMinutes: 7 } },
      reason: "focus",
    });
    assert.deepEqual(
      answer.projects.map((p) => [p.key, p.repo, p.worktree, p.timed, p.repoTimed, p.enabled, p.intervalMinutes]),
      [
        ["a", "Acme/Storefront", false, true, true, true, 7],
        ["b", "Acme/Storefront", true, false, true, true, 7],
        ["c", "acme/elsewhere", false, false, false, false, 15],
      ],
      "one spelling per repository; the worktree follows its repository's review time and settings",
    );
    assert.deepEqual(asked, [["Acme/Storefront"]], "asked once");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service: a remote or base branch that looks like an option never reaches git", async () => {
  const dir = tempDir();
  try {
    const root = fakeProject(dir, "storefront", { worky: { baseBranch: "--output=/tmp/x" } });
    fs.writeFileSync(
      path.join(root, ".git", "config"),
      `[remote "-c core.pager=x"]\n\turl = git@github.com:acme/evil.git\n[remote "origin"]\n\turl = git@github.com:${REPO}.git\n`,
    );
    const fake = fakeMainProcess({ dir, git: () => ({ stdout: "" }) });
    const svc = service(fake);
    assert.deepEqual(svc.internals.repositoryOf(root), { repo: REPO, remote: "origin", worktree: false });
    await svc.internals.projectWorky(root);
    const args = fake.calls.git.flat();
    assert.ok(!args.some((a) => /output=|core\.pager/.test(a)), args.join(" "));
    assert.ok(
      fake.calls.git.some((call) => call.includes("--end-of-options")),
      "rev-parse ends its options",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("service + client: switching windows often doesn't ask GitHub more often", async () => {
  const dir = tempDir();
  try {
    const timed = [0, 1, 2].map((i) => fakeProject(dir, `t${i}`, { repo: `acme/t${i}` }));
    const other = [0, 1, 2, 3].map((i) => fakeProject(dir, `o${i}`, { repo: `acme/o${i}`, worky: null }));
    const body = (reason) => ({
      projects: [...timed, ...other].map((root) => ({ key: root, root })),
      defaults: { timedMinutes: 5, otherMinutes: 15, others: true, mine: false },
      reason,
    });
    const { focusReason } = await withPage(() => makeClient(newT3()).internals);
    const run = async (pattern) => {
      const { svc, asked, clock } = cadence(dir);
      let answer = await svc.internals.check(body("focus"));
      for (let minute = 1; minute <= 60; minute++) {
        clock.now += 60e3;
        answer = await svc.internals.check(body("tick"));
        // Away and back within the minute (or longer, as `pattern` says).
        const away = pattern(minute);
        if (away === null) continue;
        const left = clock.now + 5e3;
        clock.now = left + away;
        answer = await svc.internals.check(body(focusReason(clock.now, left, answer)));
        clock.now = left - 5e3; // the next minute's tick stays on the minute
      }
      return { calls: asked.length, slow: asked.filter((repos) => repos.includes("acme/o0")).length };
    };
    const still = await run(() => null);
    const often = await run(() => 30e3); // a 30 s look at another window every minute
    const raw = await (async () => {
      // The old client: "focus" on every switch, whatever the time away.
      const { svc, asked, clock } = cadence(dir);
      await svc.internals.check(body("focus"));
      for (let minute = 1; minute <= 60; minute++) {
        clock.now += 60e3;
        await svc.internals.check(body("focus"));
      }
      return { calls: asked.length, slow: asked.filter((repos) => repos.includes("acme/o0")).length };
    })();
    assert.deepEqual(still, { calls: 13, slow: 5 });
    assert.deepEqual(often, still, "the same calls as without switching");
    // Even a focus a minute (an old window) asks each repository at most every half interval.
    assert.ok(raw.calls <= 26 && raw.slow <= 8, JSON.stringify(raw)); // was 61 and 61
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("locate: T3's onSettled is copied only when it uses nothing but its parameters and the call", async () => {
  const withExtra = CHECKOUT_CHUNK.replace("cwd:t.cwd})", "cwd:t.cwd,scope:W})").replace("var U=", "var W=1;var U=");
  for (const chunk of [withExtra, CHECKOUT_CHUNK.replace("cwd:t.cwd})", "cwd:(() => t.cwd)()})")]) {
    const archive = fakeArchive({ "apps/server/dist/client/assets/usePullRequestActions.js": chunk });
    const built = await buildReviewRemindersPatch(CHUNK, { archive });
    assert.ok(
      built.report.some((line) =>
        /^checkout: serialised here \(locate: T3's pull request checkout options found 0x/.test(line),
      ),
      built.report.join("\n"),
    );
    assert.doesNotMatch(built.code, /__t3xRrSettled/);
  }
});

test("client: a checkout that never settles frees its folder after the limit", (t) =>
  withPage(async () => {
    const client = makeClient(newT3());
    const { serially } = client.internals;
    const order = [];
    // The lane's timer is unref'd (it must never keep T3 alive), so hold the loop open here.
    const keepAlive = setInterval(() => {}, 5);
    t.after(() => clearInterval(keepAlive));
    void serially("local|/work/storefront", () => new Promise(() => order.push("stuck")), 20);
    const second = serially("local|/work/storefront", async () => order.push("next"));
    const other = serially("local|/work/billing", async () => order.push("other folder"));
    await other;
    assert.deepEqual(order, ["stuck", "other folder"], "the folder waits; others don't");
    await second;
    assert.deepEqual(order, ["stuck", "other folder", "next"], "freed after the limit");
  }));

test("settings: old per-folder entries are merged per repository before the 200 cap", () =>
  withPage((storage) => {
    const projects = {};
    // 150 repositories, each saved for two folders: 300 keys, 150 repositories.
    for (let i = 0; i < 150; i++) {
      projects[`acme/r${i}|/work/r${i}`] = { enabled: false, seenAt: 1000 + i };
      projects[`acme/r${i}|/work/.t3/worktrees/r${i}/x`] = { intervalMinutes: 9, seenAt: 2000 + i };
    }
    // ...and the newest one written last.
    projects["acme/last|/work/last"] = { mine: false, seenAt: 9999 };
    storage.set("t3code-extras:reviews:settings:v1", JSON.stringify({ projects }));
    const kept = createReviewSettings().get().projects;
    assert.equal(Object.keys(kept).length, 151, "every repository kept");
    assert.deepEqual(kept["acme/r7"], { intervalMinutes: 9, seenAt: 2007 }, "the newest entry of a repository");
    assert.deepEqual(kept["acme/last"], { mine: false, seenAt: 9999 });
    // Past 200 repositories: the 200 seen last.
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`acme/m${i}`, { mine: false, seenAt: i }]));
    storage.set("t3code-extras:reviews:settings:v1", JSON.stringify({ projects: many }));
    const capped = createReviewSettings().get().projects;
    assert.equal(Object.keys(capped).length, 200);
    assert.ok(capped["acme/m249"] && !capped["acme/m49"]);
  }));

// ---- a new thread waits for the project's setup script
const DRAWER_CHUNK = `import{sE as me}from"./ownerWindow.js";import{Hs as xe}from"./vendor.js";
function Ln(D,o,d){let t=me.get(xe.metadata({environmentId:D,input:null}));return t.value.find(e=>e.threadId===o&&e.terminalId===d)}export{Ln};`;

test("locate: T3's terminal metadata is imported for the setup script's end", async () => {
  const archive = fakeArchive({
    "apps/server/dist/client/assets/usePullRequestActions.js": CHECKOUT_CHUNK,
    "apps/server/dist/client/assets/ThreadTerminalDrawer.js": DRAWER_CHUNK,
  });
  const built = await buildReviewRemindersPatch(CHUNK, { archive });
  assert.match(built.code, /import\{j as Q,R as Z,Hs as __t3xRrTerminals\}from"\.\/vendor\.js"/);
  assert.match(built.code, /gi as __t3xRrSettled,sE as __t3xRrRegistry\}from"\.\/ownerWindow\.js"/);
  assert.match(
    built.code,
    /get atomRegistry\(\)\{return __t3xRrRegistry\},get terminals\(\)\{return __t3xRrTerminals\}/,
  );
  assert.ok(
    built.report.includes("setup: the new thread is locked until its setup script is done"),
    built.report.join("\n"),
  );
  assert.ok(built.report.includes("title: a new thread is named after the pull request"), built.report.join("\n"));
  // Not found, or found twice with other names: the thread is unlocked right after the checkout.
  const twice = DRAWER_CHUNK.replace(
    "export{Ln}",
    "function Lm(D){return me.get(Ot.metadata({environmentId:D,input:null}))}export{Ln}",
  ).replace('import{Hs as xe}from"./vendor.js"', 'import{Hs as xe,Ht as Ot}from"./vendor.js"');
  for (const drawer of [null, twice, DRAWER_CHUNK.replace("input:null", "input:D")]) {
    const files = { "apps/server/dist/client/assets/usePullRequestActions.js": CHECKOUT_CHUNK };
    if (drawer) files["apps/server/dist/client/assets/ThreadTerminalDrawer.js"] = drawer;
    const without = await buildReviewRemindersPatch(CHUNK, { archive: fakeArchive(files) });
    assert.ok(
      without.report.some((line) => /^setup: unlocked right after the checkout \(locate: /.test(line)),
      without.report.join("\n"),
    );
    assert.doesNotMatch(without.code, /__t3xRrRegistry/);
  }
});

// A stand-in for T3's terminal metadata, as the client reads it through T3's atom registry.
function fakeTerminals() {
  const subscribers = new Set();
  let list = [];
  return {
    emit(next) {
      list = next;
      for (const cb of [...subscribers]) cb({ _tag: "Success", value: list });
    },
    get subscribed() {
      return subscribers.size;
    },
    page: {
      atomRegistry: {
        subscribe: (_atom, cb, options) => {
          subscribers.add(cb);
          if (options?.immediate) cb({ _tag: "Success", value: list });
          return () => subscribers.delete(cb);
        },
      },
      terminals: { metadata: (key) => ({ key }) },
    },
  };
}
const setupTerminal = (fields) => ({ threadId: "t", terminalId: "setup-install", status: "running", ...fields });
const watchOf = (terminals) => ({
  list: () => terminals.list ?? [],
  onChange: (cb) => ((terminals.cb = cb), () => (terminals.cb = null)),
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("client: when a setup script counts as done", () =>
  withPage(async () => {
    const { waitForSetup } = makeClient(newT3()).internals;
    const fast = { appearMs: 30, settleMs: 30, quietMs: 60, limitMs: 400 };
    const emit = (w, list) => ((w.list = list), w.cb?.());
    // No setup terminal: no setup script.
    assert.equal(await waitForSetup(watchOf({}), "t", fast), "none");
    assert.equal(await waitForSetup(null, "t", fast), "none", "without T3's terminal metadata");
    // Ran, then idle for the settle time.
    let w = {};
    let running = 0;
    let done = waitForSetup(watchOf(w), "t", { ...fast, onRunning: () => running++ });
    emit(w, [setupTerminal({ hasRunningSubprocess: true })]);
    await sleep(80);
    emit(w, [setupTerminal({ hasRunningSubprocess: false })]);
    emit(w, [setupTerminal({ hasRunningSubprocess: true })]); // the next command of the script
    await sleep(10);
    emit(w, [setupTerminal({ hasRunningSubprocess: false })]);
    assert.equal(await done, "done");
    assert.equal(running, 1, "said once that it runs");
    // Another thread's terminal, or not a setup terminal, doesn't count.
    w = {
      list: [setupTerminal({ threadId: "other", hasRunningSubprocess: true }), { threadId: "t", terminalId: "term-1" }],
    };
    assert.equal(await waitForSetup(watchOf(w), "t", fast), "none");
    // Exited or gone (a failed script ends its shell): done, so the thread shows the error.
    w = { list: [setupTerminal({ hasRunningSubprocess: true })] };
    done = waitForSetup(watchOf(w), "t", fast);
    emit(w, [setupTerminal({ status: "exited", hasRunningSubprocess: false })]);
    assert.equal(await done, "exited");
    w = { list: [setupTerminal({ hasRunningSubprocess: true })] };
    done = waitForSetup(watchOf(w), "t", fast);
    emit(w, []);
    assert.equal(await done, "exited");
    // Nothing ever seen running (quicker than T3's check): done after the quiet time.
    w = { list: [setupTerminal({ hasRunningSubprocess: false })] };
    const started = Date.now();
    assert.equal(await waitForSetup(watchOf(w), "t", fast), "done");
    assert.ok(Date.now() - started >= 60);
    // Still running at the limit: unlocked anyway.
    w = { list: [setupTerminal({ hasRunningSubprocess: true })] };
    assert.equal(await waitForSetup(watchOf(w), "t", { ...fast, limitMs: 50 }), "timeout");
    // "Use now": at once.
    w = { list: [setupTerminal({ hasRunningSubprocess: true })] };
    let use;
    done = waitForSetup(watchOf(w), "t", { ...fast, abort: new Promise((resolve) => (use = resolve)) });
    use();
    assert.equal(await done, "used");
  }));

test("client: a new thread opens at once, locked until its checkout and setup script are done", () =>
  withPage(async () => {
    delete globalThis.__t3xSetupLockStore;
    const t3 = newT3();
    const terminals = fakeTerminals();
    const router = { navigate: (to) => (t3.navigations.push(to), Promise.resolve()) };
    const client = makeClient(t3, { ...terminals.page, useRouter: () => router });
    const { actions } = client.internals;
    actions.navigate = router.navigate.bind(router);
    actions.handleNewThread = async () => {
      await router.navigate({ to: "/draft/$draftId", params: { draftId: "d1" } });
      return { draftId: "d1", threadId: "t1" };
    };
    let finishCheckout;
    actions.prepare = () =>
      new Promise(
        (resolve) => (finishCheckout = () => resolve({ _tag: "Success", value: { branch: "b", worktreePath: "/w" } })),
      );
    const project = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const group = { repo: REPO, t3: project, roots: ["/work/storefront"] };
    const pr = { number: 7, title: "x", url: `https://github.com/${REPO}/pull/7`, headRefName: "b" };
    const opened = () => t3.navigations.filter((n) => n.to === "/draft/$draftId");
    const locks = client.internals.lockStore();
    assert.equal(globalThis.__t3xSetupLockStore, locks, "shared with the chat chunk, on globalThis");
    const locked = () => locks.get("t1");

    const done = client.internals.newThread(group, pr);
    await sleep(0);
    assert.equal(opened().length, 1, "opened at once");
    assert.ok(locked(), "locked while checking out");
    assert.equal(locks.get(null, "d1"), locked(), "found by its draft too");
    assert.equal(locked().environmentId, "local");
    assert.match(locked().text, /Running setup… You can type once it's done\./);
    assert.ok(client.internals.isPending(pr));
    // A second click meanwhile: the same thread, no other.
    await client.internals.newThread(group, pr);
    assert.equal(opened().length, 2);
    assert.deepEqual(opened()[1], { to: "/draft/$draftId", params: { draftId: "d1" } });
    terminals.emit([{ threadId: "t1", terminalId: "setup-install", status: "running", hasRunningSubprocess: true }]);
    finishCheckout();
    await sleep(20);
    assert.ok(locked(), "locked while the setup script runs");
    terminals.emit([{ threadId: "t1", terminalId: "setup-install", status: "exited", hasRunningSubprocess: false }]);
    await done;
    assert.equal(locked(), null, "unlocked once it's done");
    assert.equal(opened().length, 2, "not opened again");
    assert.ok(!client.internals.isPending(pr));
    assert.equal(terminals.subscribed, 0, "stops watching");
    assert.ok(t3.toasts.some((t) => /Running the setup script for #7/.test(t.title ?? "")));

    // "Use now" in the thread: unlocked at once, and the wait stops.
    t3.toasts.length = 0;
    actions.prepare = async () => ({ _tag: "Success", value: { branch: "b", worktreePath: "/w" } });
    terminals.emit([{ threadId: "t1", terminalId: "setup-dev", status: "running", hasRunningSubprocess: true }]);
    const using = client.internals.newThread(group, pr);
    await sleep(20);
    assert.ok(locked());
    locks.release("t1");
    assert.equal(locked(), null);
    await using;
    assert.ok(!client.internals.isPending(pr));
    assert.ok(
      t3.toasts.some((t) => /may still be running/.test(t.description ?? "")),
      JSON.stringify(t3.toasts),
    );
    terminals.emit([]);

    // No setup script: unlocked right after the checkout. A failed checkout: unlocked at once.
    await client.internals.newThread(group, pr);
    assert.equal(locked(), null);
    let failCheckout;
    actions.prepare = () =>
      new Promise(
        (resolve) => (failCheckout = () => resolve({ _tag: "Failure", failure: { message: "no such branch" } })),
      );
    const failing = client.internals.newThread(group, pr);
    await sleep(0);
    assert.ok(locked());
    failCheckout();
    await failing;
    assert.equal(locked(), null, "the error can be acted on in the thread");
    assert.ok(t3.toasts.some((t) => /Could not check out #7/.test(t.title ?? "")));
    assert.equal(locks.size(), 0);
    delete globalThis.__t3xSetupLockStore;
  }));

test("client: a second PR in the same project's new-thread draft waits its turn; the limit covers the checkout", () =>
  withPage(async () => {
    delete globalThis.__t3xSetupLockStore;
    const t3 = newT3();
    const client = makeClient(t3);
    const { actions, timing } = client.internals;
    // T3 reuses the project's draft: both clicks get the same thread.
    actions.handleNewThread = async () => ({ draftId: "d1", threadId: "t1" });
    let finishCheckout;
    let checkouts = 0;
    actions.prepare = () =>
      new Promise((resolve) => {
        checkouts++;
        finishCheckout = () => resolve({ _tag: "Success", value: { branch: "b", worktreePath: "/w" } });
      });
    const project = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const group = { repo: REPO, t3: project, roots: ["/work/storefront"] };
    const pr = (n) => ({ number: n, title: "x", url: `https://github.com/${REPO}/pull/${n}`, headRefName: `b${n}` });
    const locks = client.internals.lockStore();

    const first = client.internals.newThread(group, pr(1));
    await sleep(0);
    const lock = locks.get("t1");
    assert.ok(lock);
    await client.internals.newThread(group, pr(2));
    assert.equal(checkouts, 1, "no second checkout into the same draft");
    assert.equal(locks.get("t1"), lock, "the first PR's lock is kept");
    assert.ok(!client.internals.isPending(pr(2)));
    assert.ok(
      t3.toasts.some((t) => /#2 not checked out yet/.test(t.title ?? "")),
      JSON.stringify(t3.toasts),
    );
    // Another click's token can't end it; only its own can.
    locks.delete("t1", {});
    assert.equal(locks.get("t1"), lock);
    finishCheckout();
    await first;
    assert.equal(locks.get("t1"), null);

    // A checkout slower than the limit: unlocked at the limit, though the checkout goes on.
    timing.setupMs = 40;
    t3.toasts.length = 0;
    const slow = client.internals.newThread(group, pr(3));
    await sleep(0);
    assert.ok(locks.get("t1"), "locked while checking out");
    await sleep(80);
    assert.equal(locks.get("t1"), null, "unlocked at the limit, mid-checkout");
    finishCheckout();
    await slow;
    assert.ok(
      t3.toasts.some((t) => /after 3 minutes/.test(t.description ?? "")),
      JSON.stringify(t3.toasts),
    );
    assert.equal(locks.size(), 0);
    delete globalThis.__t3xSetupLockStore;
  }));

// ---- a thread made from a row is named after the pull request
test("client: a new thread gets the pull request's title, through T3's rename, once T3 has named it", () =>
  withPage(async () => {
    const client = makeClient(newT3());
    const { applyTitles, threadTitleOf, actions, getLocal, setLocal } = client.internals;
    assert.equal(threadTitleOf({ number: 123, title: "  Fix the  login\nredirect " }), "#123 Fix the login redirect");
    const long = threadTitleOf({ number: 9, title: "x".repeat(300) });
    assert.equal([...long].length, 100, "T3's title limit");
    assert.ok(long.endsWith("…"));

    const renames = [];
    actions.rename = async (input) => (renames.push(input), { _tag: "Success" });
    const key = "local|t9";
    const want = (fields = {}) =>
      setLocal((s) => void (s.titles = { [key]: { title: "#9 Fix it", at: Date.now(), tracked: true, ...fields } }));
    const thread = (fields) => ({ id: "t9", environmentId: "local", title: "pnpm", ...fields });

    // Still a draft: nothing. T3 naming it: after that.
    want();
    await applyTitles([]);
    await applyTitles([thread({ titleRegeneration: { requestId: "r1" } })]);
    assert.equal(renames.length, 0);
    const now = Date.now();
    await applyTitles([thread({ titleRegeneration: null })], now);
    assert.deepEqual(renames, [{ environmentId: "local", input: { threadId: "t9", title: "#9 Fix it" } }]);
    assert.ok(getLocal().titles[key].renamedAt, "watched for a while");
    // The sidebar hasn't heard yet: no second rename, and not taken for the user's.
    await applyTitles([thread({})], now + 1000);
    assert.equal(renames.length, 1);
    assert.ok(getLocal().titles[key]);
    // T3's own first title lands afterwards: set again.
    await applyTitles([thread({ titleRegeneration: { requestId: "r1" } })], now + 2000);
    await applyTitles([thread({ title: "Render PDFs" })], now + 3000);
    assert.equal(renames.length, 2);
    // Then kept; after the watch it is forgotten.
    await applyTitles([thread({ title: "#9 Fix it" })], now + 4000);
    assert.equal(renames.length, 2);
    await applyTitles([thread({ title: "#9 Fix it" })], now + 11 * 60e3);
    assert.equal(getLocal().titles[key], undefined);

    // Renamed by the user afterwards (no T3 naming in between): left alone.
    want({ renamedAt: now, regenerated: false, tries: 1 });
    await applyTitles([thread({ title: "My own name" })], now + 20e3);
    assert.equal(renames.length, 2);
    assert.equal(getLocal().titles[key], undefined);
    // Without T3's rename (another build): nothing is renamed, nothing breaks.
    actions.rename = null;
    want();
    await applyTitles([thread({})]);
    assert.equal(renames.length, 2);
  }));

test("client: the new thread's title is asked for when it is made, from Reviews and My PRs alike", () =>
  withPage(async () => {
    const client = makeClient(newT3());
    const { actions, getLocal } = client.internals;
    actions.handleNewThread = async () => ({ draftId: "d", threadId: "t5" });
    actions.prepare = async () => ({ _tag: "Success", value: { branch: "b", worktreePath: "/w" } });
    const project = { id: "p1", environmentId: "local", title: "storefront", workspaceRoot: "/work/storefront" };
    const group = { repo: REPO, t3: project, roots: ["/work/storefront"] };
    await client.internals.newThread(group, {
      number: 5,
      title: "Render PDFs",
      url: `https://github.com/${REPO}/pull/5`,
    });
    assert.equal(getLocal().titles["local|t5"]?.title, "#5 Render PDFs");
    // Without T3's checkout too.
    actions.prepare = null;
    actions.handleNewThread = async () => ({ draftId: "d", threadId: "t6" });
    await client.internals.newThread(group, {
      number: 6,
      title: "Other",
      url: `https://github.com/${REPO}/pull/6`,
      headRefName: "b6",
    });
    assert.equal(getLocal().titles["local|t6"]?.title, "#6 Other");
  }));

// ---- T3 build 6574 on: the main chunk makes no such mutation itself
const CHUNK_6574 = CHUNK.replace(/var hm=ji\(.*\n/, "var hm={x:1};\n");
const CHECKOUT_6574 = `import{xi as ie,bi as C,gi as T,mk as _,Yi as v,Xj as g}from"./ownerWindow.js";
function _e(e){return{preparePullRequestThread:_(e,{label:\`environment-data:git:prepare-pull-request-thread\`,tag:g.gitPreparePullRequestThread,scheduler:ie,concurrency:C,onSettled:({environmentId:e,input:t},n)=>T(n,{environmentId:e,cwd:t.cwd})})}}var U=_e(v);export{U};`;
const ASSETS = "apps/server/dist/client/assets";

test("locate: T3's checkout made in another chunk is imported (T3 build 6574)", async () => {
  assert.equal(planReviewReminders(CHUNK_6574).bindings.mutation, null);
  const archive = fakeArchive({
    [`${ASSETS}/usePullRequestActions.js`]: CHECKOUT_6574,
    // Only names the tag: not a place that makes the mutation.
    [`${ASSETS}/ownerWindow.js`]: "var Q={gitPreparePullRequestThread:`git.prepare`},c={concurrency:1};",
  });
  const { code, report, warnings } = await buildReviewRemindersPatch(CHUNK_6574, { archive });
  assert.deepEqual(warnings, []);
  assert.match(code, /mk as __t3xRrFactory,Yi as __t3xRrMutations,Xj as __t3xRrTags/);
  assert.match(code, /__t3xRrTags\.gitPreparePullRequestThread\?__t3xRrFactory\(__t3xRrMutations,\{label:/);
  for (const line of [
    "checkout: T3's scheduler, concurrency and onSettled",
    "title: a new thread is named after the pull request",
  ])
    assert.ok(report.includes(line), report.join("\n"));
});

test("locate: a checkout that isn't found is a warning; threads are still named", async () => {
  const chunks = [
    null,
    CHECKOUT_6574.replace("_e(v)", "_e({})"), // the registry isn't an import
    CHECKOUT_6574.replace("var U=_e(v)", "var U=_e(v),W=_e(g)"), // which one?
    CHECKOUT_6574.replace("./ownerWindow.js", "./elsewhere.js"), // the main chunk doesn't have it
    CHECKOUT_6574.replace("gitPreparePullRequestThread", "gitCheckOut"),
  ];
  for (const chunk of chunks) {
    const archive = fakeArchive(chunk ? { [`${ASSETS}/usePullRequestActions.js`]: chunk } : {});
    const { code, report, warnings } = await buildReviewRemindersPatch(CHUNK_6574, { archive });
    assert.equal(warnings.length, 1, warnings.join("\n"));
    assert.match(warnings[0], /^T3's pull request checkout was not found \(locate: /);
    assert.doesNotMatch(code, /__t3xRrFactory/);
    assert.ok(report.includes("title: a new thread is named after the pull request"), report.join("\n"));
  }
});

// ---- the thread a click made is opened by the next click
// A T3 with a draft store: one reusable draft per project, as T3's "new thread" does it.
function fakeT3({ checkout = null } = {}) {
  const t3 = { ...newT3(), sessions: {}, threads: [], renames: [], listeners: new Set(), made: 0 };
  const change = (draftId, fields) => {
    t3.sessions[draftId] = { ...t3.sessions[draftId], ...fields };
    for (const listener of [...t3.listeners]) listener();
  };
  t3.change = change;
  t3.handleNewThread = async (ref, options) => {
    t3.newThreads.push({ ref, options });
    let draftId = Object.keys(t3.sessions).find((id) => t3.sessions[id].promotedTo === null);
    if (!draftId) {
      draftId = `draft-${++t3.made}`;
      t3.sessions[draftId] = { environmentId: "local", threadId: `thread-${t3.made}`, promotedTo: null };
    }
    change(draftId, {
      worktreePath: null,
      branch: options?.branch ?? null,
      envMode: options?.envMode ?? "local",
      checkoutPullRequest: null,
    });
    return { draftId, threadId: t3.sessions[draftId].threadId };
  };
  // The first message: T3 makes the thread, in a fallback's worktree on a branch of its own.
  t3.send = (draftId) => {
    const s = t3.sessions[draftId];
    const thread = { id: s.threadId, environmentId: "local", projectId: "p1", title: "Branch review" };
    thread.branch = s.worktreePath ? s.branch : "t3/branch-review";
    thread.worktreePath = s.worktreePath ?? "/work/wt/t3-1a2b";
    change(draftId, { promotedTo: { environmentId: "local", threadId: s.threadId } });
    t3.threads = [...t3.threads, thread];
    return thread;
  };
  // A new window (or T3 restarted): only localStorage and T3's own drafts and threads are left.
  t3.open = () => {
    const client = makeClient(t3, {
      draftStore: {
        subscribe: (listener) => (t3.listeners.add(listener), () => t3.listeners.delete(listener)),
        getState: () => ({
          getDraftSession: (id) => t3.sessions[id] ?? null,
          setDraftThreadContext: (id, context) => change(id, context),
        }),
      },
    });
    const { actions, build, getLocal, openOrCreate } = client.internals;
    Object.assign(actions, {
      handleNewThread: t3.handleNewThread,
      navigate: (to) => (t3.navigations.push(to), Promise.resolve()),
      prepare: checkout,
      rename: async (input) => (t3.renames.push(input), { _tag: "Success" }),
    });
    const { projects } = fakeSidebar();
    const row = () => {
      const now = Date.now();
      const model = build(fakeAnswer(now), projects, t3.threads, PREFS, getLocal(), now);
      return model.items.find((e) => e.pr.number === 412);
    };
    const click = async () => {
      openOrCreate(row());
      await sleep(5);
    };
    return { ...client.internals, row, click };
  };
  return t3;
}
const PR_URL = `https://github.com/${REPO}/pull/412`;
const threadPage = (threadId) => ({ to: "/$environmentId/$threadId", params: { environmentId: "local", threadId } });

test("client: without T3's checkout, a second click opens the first thread, on T3's own branch, after a restart too", () =>
  withPage(async () => {
    const t3 = fakeT3();
    let app = t3.open();
    await app.click();
    assert.deepEqual(t3.newThreads[0].options, { branch: "fix/checkout-rounding", envMode: "worktree" });
    assert.deepEqual(
      t3.sessions["draft-1"].checkoutPullRequest,
      { url: PR_URL, branch: "fix/checkout-rounding" },
      "T3 links the pull request once the first message is sent",
    );
    // Still a draft: the same one, also after a restart.
    await app.click();
    app = t3.open();
    await app.click();
    assert.equal(t3.newThreads.length, 1);
    assert.deepEqual(t3.navigations.at(-1), { to: "/draft/$draftId", params: { draftId: "draft-1" } });
    // Sent: the thread is on a branch T3 named, and isn't linked. It gets the pull request's title.
    const thread = t3.send("draft-1");
    assert.equal(thread.branch, "t3/branch-review");
    await app.applyTitles(t3.threads);
    assert.deepEqual(t3.renames, [
      { environmentId: "local", input: { threadId: "thread-1", title: "#412 Fix checkout rounding" } },
    ]);
    await app.click();
    assert.deepEqual(t3.navigations.at(-1), threadPage("thread-1"));
    app = t3.open();
    await app.click();
    assert.deepEqual(t3.navigations.at(-1), threadPage("thread-1"), "after a restart");
    assert.equal(t3.newThreads.length, 1);
    // Another environment's thread with that id isn't it.
    t3.threads = [{ ...thread, environmentId: "other" }];
    assert.equal(app.row().thread, null);
  }));

test("client: a remembered thread that is archived, deleted or gone isn't opened; a click makes a new one", () =>
  withPage(async () => {
    for (const change of [
      (thread) => [{ ...thread, archivedAt: "2026-12-01T00:00:00Z" }],
      (thread) => [{ ...thread, deletedAt: "2026-12-01T00:00:00Z" }],
      () => [],
    ]) {
      const t3 = fakeT3();
      const app = t3.open();
      await app.click();
      t3.threads = change(t3.send("draft-1"));
      assert.equal(app.row().thread, null);
      await app.click();
      assert.equal(t3.newThreads.length, 2);
      const second = t3.send("draft-2");
      assert.equal(app.row().thread?.id, second.id, "the new one from then on");
      globalThis.localStorage.removeItem("t3code-extras:reviews:state:v1");
    }
  }));

test("client: the thread of someone else's pull request is remembered as a review, for usage by project", () =>
  withPage(async () => {
    const marks = () => JSON.parse(globalThis.localStorage.getItem("t3code-extras:review-threads:v1") ?? "[]");
    for (const [viewer, expected] of [
      ["me", ["thread-1"]],
      [fakeAnswer(Date.now()).byRepo[REPO].requests.find((pr) => pr.number === 412).author, []],
    ]) {
      globalThis.localStorage.removeItem("t3code-extras:reviews:state:v1");
      globalThis.localStorage.removeItem("t3code-extras:review-threads:v1");
      const t3 = fakeT3();
      const app = t3.open();
      globalThis.fetch = async () => ({ headers: new Map(), json: async () => null });
      app.start();
      app.setState({ answer: { ...fakeAnswer(Date.now()), viewer } });
      await app.click();
      assert.deepEqual(marks(), expected, viewer);
      // T3's "New thread" takes the unsent draft: it is no review any more.
      await t3.handleNewThread({ environmentId: "local", projectId: "p1" });
      assert.deepEqual(marks(), []);
    }
  }));

test("client: an unsent draft taken for something else is no longer the pull request's", () =>
  withPage(async () => {
    const t3 = fakeT3();
    const app = t3.open();
    globalThis.fetch = async () => ({ headers: new Map(), json: async () => null });
    app.start();
    await app.click();
    assert.ok(app.getLocal().made[PR_URL]);
    // T3's "New thread" in the same project reuses the draft, without the branch.
    await t3.handleNewThread({ environmentId: "local", projectId: "p1" });
    assert.equal(app.getLocal().made[PR_URL], undefined);
    const thread = t3.send("draft-1");
    assert.equal(app.row().thread, null, "not the pull request's thread");
    await app.applyTitles([thread]);
    assert.deepEqual(t3.renames, [], "nor named after it");
    app.stop();
    assert.equal(t3.listeners.size, 0);
  }));

test("client: a first message that failed gives the draft a new thread id: followed, with its title", () =>
  withPage(async () => {
    const t3 = fakeT3();
    const app = t3.open();
    await app.click();
    t3.change("draft-1", { threadId: "thread-1b" });
    await app.click();
    assert.equal(t3.newThreads.length, 1);
    const thread = t3.send("draft-1");
    assert.equal(app.row().thread?.id, "thread-1b");
    await app.applyTitles([thread]);
    assert.deepEqual(t3.renames, [
      { environmentId: "local", input: { threadId: "thread-1b", title: "#412 Fix checkout rounding" } },
    ]);
  }));

test("client: a failed checkout is tried again on the unsent draft; its sent thread is opened", () =>
  withPage(async () => {
    let checkouts = 0;
    let works = false;
    const checkout = async () =>
      ++checkouts && works
        ? { _tag: "Success", value: { branch: "fix/checkout-rounding", worktreePath: "/work/wt/412" } }
        : { _tag: "Failure", failure: { message: "offline" } };
    const t3 = fakeT3({ checkout });
    const app = t3.open();
    await app.click();
    assert.equal(checkouts, 1);
    assert.equal(t3.sessions["draft-1"].checkoutPullRequest.url, PR_URL);
    works = true;
    await app.click();
    assert.equal(checkouts, 2, "tried again");
    assert.equal(t3.sessions["draft-1"].worktreePath, "/work/wt/412");
    await app.click();
    assert.equal(checkouts, 2, "checked out: the draft is opened");
    t3.change("draft-1", { branch: "fix/renamed-in-the-worktree" });
    await app.click();
    assert.equal(checkouts, 2, "still its worktree");
    // Fails, and is sent anyway: T3's own branch, still this pull request's thread.
    globalThis.localStorage.removeItem("t3code-extras:reviews:state:v1");
    works = false;
    const other = fakeT3({ checkout });
    const again = other.open();
    await again.click();
    other.send("draft-1");
    await again.click();
    assert.deepEqual(other.navigations.at(-1), threadPage("thread-1"));
    assert.equal(checkouts, 3);
  }));

test("client: a fork's draft without T3's checkout stays on the project folder, and is remembered", () =>
  withPage(async () => {
    const t3 = fakeT3();
    const app = t3.open();
    const entry = app.row();
    app.openOrCreate({ ...entry, pr: { ...entry.pr, crossRepository: true } });
    await sleep(5);
    assert.equal(t3.newThreads[0].options, undefined, "its branch isn't in this repository");
    const thread = t3.send("draft-1");
    assert.equal(app.row().thread?.id, thread.id);
  }));

test("client: a title left by a version that couldn't rename is dropped, not set over the thread's name", () =>
  withPage(async () => {
    const t3 = fakeT3();
    const app = t3.open();
    app.setLocal((s) => void (s.titles = { "local|t9": { title: "#9 Fix it", at: Date.now() } }));
    await app.applyTitles([]);
    assert.ok(app.getLocal().titles["local|t9"], "still a draft: it shows the title");
    await app.applyTitles([{ id: "t9", environmentId: "local", title: "My own name" }]);
    assert.deepEqual(t3.renames, []);
    assert.equal(app.getLocal().titles["local|t9"], undefined);
  }));

// ---- T3 build 6952 on: the function that makes it is written where it is called
const CHECKOUT_6952 = CHECKOUT_6574.replace("function _e(e){", "var U=(function(e){").replace(
  "}}var U=_e(v);",
  "}})(v);",
);
// Other actions made with the same factory, in another chunk.
const OTHER_ACTIONS = `import{mk as a,Yi as b,Xj as c,zz as d}from"./ownerWindow.js";
var A=(function(e){return{read:a(e,{label:\`environment-data:made-up:read\`,tag:c.madeUpRead})}})(b);export{A};`;
const buildWith = (checkout, other) =>
  buildReviewRemindersPatch(CHUNK_6574, {
    archive: fakeArchive({
      [`${ASSETS}/usePullRequestActions.js`]: checkout,
      ...(other && { [`${ASSETS}/madeUp.js`]: other }),
    }),
    notes: [],
  });

test("locate: the registry of a checkout written where it is called (T3 build 6952)", async () => {
  assert.match(CHECKOUT_6952, /var U=\(function\(e\)\{.*\}\}\)\(v\);/);
  for (const other of [null, OTHER_ACTIONS]) {
    const { code, warnings } = await buildWith(CHECKOUT_6952, other);
    assert.deepEqual(warnings, []);
    assert.match(code, /mk as __t3xRrFactory,Yi as __t3xRrMutations,Xj as __t3xRrTags/);
  }
});

test("locate: the registry of the checkout is also known by T3's other actions", async () => {
  // Not to be followed in the checkout's own chunk.
  const kept = CHECKOUT_6952.replace("})(v);", "})(pick(v));");
  assert.notEqual(kept, CHECKOUT_6952);
  const { code, warnings } = await buildWith(kept, OTHER_ACTIONS);
  assert.deepEqual(warnings, []);
  assert.match(code, /,Yi as __t3xRrMutations/);
  const missing =
    /^T3's pull request checkout was not found \(locate: the registry of T3's pull request checkout found/;
  // Two that say different things, and none that says anything.
  assert.match((await buildWith(CHECKOUT_6952, OTHER_ACTIONS.replace("})(b)", "})(d)"))).warnings[0], missing);
  assert.match((await buildWith(kept, null)).warnings[0], missing);
  assert.match((await buildWith(kept, OTHER_ACTIONS.replace("mk as a", "mq as a"))).warnings[0], missing);
});
