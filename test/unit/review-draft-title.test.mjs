// A draft made from a Reviews or My PRs row shows the pull request's title: T3's sidebar draft row
// (main chunk) and the chat header's draft thread (its builder's chunk). See draft-title.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDraftHeaderTitlePatch,
  planDraftHeaderTitle,
  planDraftRowTitle,
  reviewDraftTitleFeature,
} from "../../src/features/review-reminders/draft-title.mjs";
import { applyEdits } from "../../src/ast.mjs";

// T3's draft row, as built 6399 has it (6373 reads e.terminalLabel instead of e.fallbackLabel).
const ROW = (label = "fallbackLabel") =>
  [
    `import{c as $,m as Z}from"./vendor.js";`,
    `var jue=(0,Z.memo)(function(e){let t=(0,$.c)(85),{draftId:n,onContextMenu:r,onNavigate:o}=e,s=e.composer,c=Dr(),u;`,
    `u=s.prompt.trim();let d=u,p;p=d.length>0?d:e.${label}!==null?e.${label}:c({$_tree:\`1 attachment\`});`,
    `let m=p,h;h=Wp({title:m,statusLabel:c({$_hash:\`edb38fdc9f7c97fa\`,$_tree:\`Unsent draft\`}),isActive:e.isActive});`,
    `let[C,w]=(0,Z.useState)(!1);return h.label});`,
    `function Wp(e){return{label:e.title}}export{jue};`,
  ].join("");

test("draft row: its label goes through useDraftTitle, on both builds' shapes", () => {
  for (const label of ["fallbackLabel", "terminalLabel"]) {
    const plan = planDraftRowTitle(ROW(label));
    assert.equal(plan.draftId, "n");
    const code = applyEdits(ROW(label), plan.edits);
    assert.match(code, /let m=__t3xReviews\.useDraftTitle\(n,p\),h;/);
  }
});

test("draft row: not found, found twice or after a return: skipped", () => {
  const broken = [
    ROW().replace("Unsent draft", "Draft"),
    ROW().replace("{draftId:n,", "{id:n,"),
    ROW().replace("title:m,", "title:m.text,"),
    // A return before the label: a hook there wouldn't run on every render.
    ROW().replace("let m=p,h;", "if(!n)return null;let m=p,h;"),
    ROW().replace(
      "export{jue};",
      `var kue=${ROW().slice(ROW().indexOf("(0,Z.memo)"), ROW().indexOf("function Wp"))}export{jue};`,
    ),
  ];
  for (const source of broken) assert.throws(() => planDraftRowTitle(source), /^Error: locate: /);
});

// T3's builder of a draft's thread, as the chat view shows it.
const HEADER = [
  `import{a as W,b as G,c as Sl,d as Za}from"./i18n.js";`,
  `function D_e(e,t,n,r=W){let i=Za(t.createdAt);return Sl(t.environmentId,{id:e,projectId:t.projectId,`,
  `title:r(G(\`New thread\`)),providerInstanceId:n.instanceId,modelSelection:n,runtimeMode:t.runtimeMode,`,
  `interactionMode:t.interactionMode,activeProviderThreadId:null,lineage:null,latestRunId:null})}export{D_e as jt};`,
].join("");

test("chat header: the draft thread's title asks the Reviews client first", async () => {
  const { code, report } = await buildDraftHeaderTitlePatch(HEADER);
  assert.match(
    code,
    /title:\(globalThis\.__t3xReviewDraftTitle\?\.\(t\.environmentId,e\)\?\?r\(G\(`New thread`\)\)\),/,
  );
  assert.deepEqual(report, ["header: a draft from a row shows the pull request's title"]);
  assert.equal(globalThis.__t3xReviewDraftTitle, undefined, "the self-test left nothing on this globalThis");
  const host = { __t3xReviewDraftTitle: (env, id) => (env === "local" && id === "th" ? "#1 Fix" : null) };
  const run = (globals) => {
    const draft = new Function(
      "globalThis",
      "W",
      "G",
      "Sl",
      "Za",
      `${code.replace(/^import[^;]*;/, "").replace(/export\{[^}]*\};?$/, "")};return D_e;`,
    )(
      globals,
      (x) => x,
      (x) => x,
      (_env, thread) => thread,
      (x) => x,
    );
    return draft("th", { environmentId: "local", projectId: "p" }, { instanceId: "codex" }).title;
  };
  assert.equal(run(host), "#1 Fix");
  assert.equal(run({}), "New thread");
});

test("chat header: the builder is found by its title or by its fields", () => {
  for (const [from, to, missing] of [
    ["New thread", "Untitled", /its title/],
    ["runtimeMode:t.runtimeMode,interactionMode:t.interactionMode,", "", /the fields of a whole thread/],
  ]) {
    const notes = [];
    const { id, environmentId } = planDraftHeaderTitle(HEADER.replace(from, to), { notes });
    assert.deepEqual([id, environmentId], ["e", "t.environmentId"]);
    assert.match(notes.join(), missing);
  }
  // T3 names the environment in the thread itself.
  const inside = HEADER.replace("Sl(t.environmentId,{", "Sl({environmentId:t.environmentId,");
  assert.equal(planDraftHeaderTitle(inside).environmentId, "t.environmentId");
});

test("chat header: not found, without its environment or found twice: skipped", () => {
  const builder = HEADER.slice(HEADER.indexOf("function"), HEADER.indexOf("export{"));
  const broken = [
    HEADER.replace("New thread", "Untitled").replaceAll("Mode:", "State:").replace("modelSelection:", "model:"),
    HEADER.replace("Sl(t.environmentId,", "Sl(1,"),
    HEADER.replace("{id:e,", "{id:z(),"),
    HEADER.replace("export{", `${builder.replace("D_e", "F")}export{`),
  ];
  for (const source of broken) assert.throws(() => planDraftHeaderTitle(source), /^Error: locate: /);
});

test("feature: its target is the chunk with T3's draft thread builder", () => {
  assert.equal(reviewDraftTitleFeature.id, "review-draft-title");
  assert.equal(typeof reviewDraftTitleFeature.findTarget, "function");
});
