// Quick actions as a section of its own in T3 Code's thread panel (since 0.1.14): one entry in T3's
// list of sections (its grip, its saved place) and one in the panel's sections object (the block).
// Small stand-ins for both chunks; the real ones are covered by test/app/quick-actions.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits } from "../../src/ast.mjs";
import { createQuickActionsClient } from "../../src/features/quick-actions/client.js";
import {
  SECTION_FEATURE,
  buildQuickActionsPatch,
  buildSectionListPatch,
  quickActionsFeature,
  quickActionsSectionFeature,
} from "../../src/features/quick-actions/index.mjs";
import { CLIENT, SECTION_ID, planQuickActions, planSectionList } from "../../src/features/quick-actions/locate.mjs";
import { loadSectionList, selfTest, selfTestSectionList } from "../../src/features/quick-actions/selftest.mjs";
import { features } from "../../src/features/index.mjs";

// T3 Code's threadDetailsItems chunk, shortened: the visibility list, the list of sections, the
// reader of the saved order and the move after a drag (same code as 0.1.17).
const sectionList = (entries = "") => `import{_s as e}from"./PierreEntryIcon.js";import{yV as t}from"./ownerWindow.js";
var n=[{id:\`servers\`,label:t(\`Servers\`),defaultVisible:!0},{id:\`automations\`,label:t(\`Automations\`),defaultVisible:!0}],
c=[{id:\`environment\`,group:\`workspace\`,label:t(\`Environment\`)},{id:\`branch\`,group:\`versionControl\`,label:t(\`Branch and pull request\`)},{id:\`servers\`,group:null,label:t({context:\`running dev servers\`,$_hash:\`89b4\`})\`Servers\`},{id:\`automations\`,group:null,label:t(\`Automations\`)}${entries},{id:\`tasks\`,group:null,label:t(\`Agent tasks\`)}],
l=c.map(e=>e.id);
function u(e){let t=[...new Set(e.threadDetailsOrder.filter(e=>l.includes(e)))];return l.forEach((e,n)=>{if(t.includes(e))return;let r=l[n-1];t.splice(r===void 0?0:t.indexOf(r)+1,0,e)}),t}
function d(t,n,r){let i=e([...t],t.indexOf(n),t.indexOf(r));return f(i)?[]:i}
function f(e){return e.join()===l.join()}
var p={threadDetailsItems:{},threadDetailsOrder:[],threadDetailsUsageEnabled:!1};
export{c as n,d as o,n as r,u as s,p as t};`;

// The chat chunk: React, the section component, the draft store, React DOM, and the panel whose
// sections object goes to T3's sortable list (`sortable`) or somewhere else. `list`: the call that
// gets the sections object; `entries`: more entries in it.
const chat = ({ sortable = true, list, entries = "" } = {}) => `
import { j as $, R as Z, D as aS } from "./react.js";
import { s as Un } from "./store.js";
function BA(e) { const [o] = Z.useState(!1); return (0, $.jsx)("section", { children: e.children }); }
function CP(e) {
  return (0, $.jsx)(BA, { headingId: "thread-details-automations-heading", title: "Automations", children: e.threadId });
}
function Draft(e) {
  const s = Un.getState();
  s.getComposerDraft(e);
  s.setPrompt(e, "");
  Z.useEffect(() => {}, []);
  return aS.createPortal(null, document.body);
}
function SortableList(e) { return e.order.map((id) => e.blocks[id]); }
function Panel(e) {
  const t = e.layout, r = e.order;
  let d = {
    servers: null,
    automations: t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null,
    tasks: null,${entries}
  };
  return ${list ?? (sortable ? "(0, $.jsx)(SortableList, { order: r, blocks: d, density: t })" : '(0, $.jsx)("div", { children: Object.values(d) })')};
}
`;

const settings = (threadDetailsOrder) => ({
  threadDetailsItems: {},
  threadDetailsOrder,
  threadDetailsUsageEnabled: false,
});

test("Quick actions joins T3's list of panel sections right after Automations, as a section of its own", async () => {
  const source = sectionList();
  const { code, report } = await buildSectionListPatch(source, { chatSource: chat() });
  assert.ok(code.includes(`label:t(\`Automations\`)},{id:\`${SECTION_ID}\`,group:null,label:\`Quick actions\`}`), code);
  assert.match(report.join("\n"), /movable section/);
  const { sections, normalize } = loadSectionList(code, planSectionList(source));
  assert.deepEqual(
    sections.map((s) => s.id),
    ["environment", "branch", "servers", "automations", SECTION_ID, "tasks"],
  );
  assert.deepEqual(
    normalize(settings([])),
    sections.map((s) => s.id),
    "by default where it always was",
  );
});

test("dragged, its place is saved in threadDetailsOrder like the others and read back after a restart", async () => {
  const source = sectionList();
  const { code } = await buildSectionListPatch(source);
  const { normalize, move } = loadSectionList(code, planSectionList(source));
  const shown = normalize(settings([]));
  const saved = move(shown, SECTION_ID, "servers");
  assert.deepEqual(saved, ["environment", "branch", SECTION_ID, "servers", "automations", "tasks"]);
  assert.deepEqual(normalize(settings(saved)), saved, "the saved order is shown as it was saved");
  assert.deepEqual(move(saved, SECTION_ID, "automations"), [], "back in the default order: nothing to save");
});

test("an order saved before (or by T3 without t3code-extras) keeps every other section where it was", async () => {
  const source = sectionList();
  const { code } = await buildSectionListPatch(source);
  const { normalize } = loadSectionList(code, planSectionList(source));
  const before = ["tasks", "automations", "environment", "branch", "servers"];
  assert.deepEqual(normalize(settings(before)), [
    "tasks",
    "automations",
    SECTION_ID,
    "environment",
    "branch",
    "servers",
  ]);
  // T3 Code without the patch reads an order with Quick actions in it: unknown ids are dropped.
  const original = loadSectionList(source, planSectionList(source));
  assert.deepEqual(original.normalize(settings([SECTION_ID, ...before])), before);
});

test("the section list is not patched twice, nor when T3 changed it", () => {
  assert.throws(() => planSectionList(sectionList(`,{id:\`${SECTION_ID}\`,group:null,label:\`x\`}`)), /already has/);
  assert.throws(
    () => planSectionList(sectionList().replace("{id:`automations`,group:null", "{id:`automations`,group:`more`")),
    /not a section of its own/,
  );
  assert.throws(
    () => planSectionList(sectionList().replaceAll("automations", "auto")),
    /list of panel sections found 0x/,
  );
  assert.throws(
    () => planSectionList(sectionList().replace("threadDetailsOrder.filter", "order.filter")),
    /saved order's reader found 0x/,
  );
  assert.throws(
    () => planSectionList(sectionList().replace("function d(t,n,r)", "function d(t,n)")),
    /move after a drag found 0x/,
  );
});

test("without T3's sortable list in the chat chunk, the section list is left alone", async () => {
  await assert.rejects(
    buildSectionListPatch(sectionList(), { chatSource: chat({ sortable: false }) }),
    /sortable list/,
  );
});

test("the self-test refuses a section list where Quick actions could not be moved", () => {
  const source = sectionList();
  const plan = planSectionList(source);
  const patched = applyEdits(source, plan.edits).replace("let i=e([...t],t.indexOf(n),t.indexOf(r))", "let i=t");
  assert.throws(() => selfTestSectionList(patched, plan, source), /dragging Quick actions would not move it/);
  const grouped = applyEdits(source, plan.edits).replace(
    `${SECTION_ID}\`,group:null`,
    `${SECTION_ID}\`,group:\`workspace\``,
  );
  assert.throws(() => selfTestSectionList(grouped, plan, source), /no grip of its own/);
});

test("with the section list patched, the block is the panel's section of that id, next to Automations", async () => {
  const source = chat();
  const { code, plan, report } = await buildQuickActionsPatch(source, { ownSection: true });
  const element = `(0,$.jsx)(${CLIENT}.Block,{environmentId:e.environmentId,threadId:e.threadId,draftId:e.draftId})`;
  assert.ok(code.includes(`: null,${SECTION_ID}:t!==\`essential\`?${element}:null,\n    tasks: null`), code);
  assert.ok(
    code.includes(
      'automations: t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null,',
    ),
    "Automations' entry is unchanged",
  );
  assert.equal(plan.ownSection, true);
  assert.ok(
    report.some((line) => /own entry in the panel's sortable sections: ok/.test(line)),
    report.join("\n"),
  );
});

test("without it, the block stays in Automations' entry (it moves with Automations' grip)", async () => {
  const { code, plan } = await buildQuickActionsPatch(chat());
  assert.equal(plan.sortable, true);
  assert.ok(!code.includes(`${SECTION_ID}:`));
  assert.ok(code.includes("automations: t!==`essential`?(0,$.jsxs)($.Fragment"), code);
  assert.throws(() => planQuickActions(chat({ sortable: false }), { ownSection: true }), /sortable list/);
});

test("switched off in Labs, the section is empty (T3 hides it and its grip) and the saved order is kept", async () => {
  const flags = { isEnabled: () => false, subscribe: () => () => {} };
  const off = createQuickActionsClient(() => ({ React: { useSyncExternalStore: (_s, get) => get() } }), flags);
  assert.equal(off.Block({ environmentId: "e", threadId: "t" }), null);
  // Nothing about the order depends on the switch: the sections and their saved places stay.
  const source = sectionList();
  const { code } = await buildSectionListPatch(source);
  const { normalize } = loadSectionList(code, planSectionList(source));
  const saved = [SECTION_ID, "tasks", "automations", "environment", "branch", "servers"];
  assert.deepEqual(normalize(settings(saved)), saved);
});

test("the section feature is applied before Quick actions, which then uses it", async () => {
  const ids = features.map((f) => f.id);
  assert.ok(ids.indexOf(SECTION_FEATURE) < ids.indexOf("quick-actions"));
  assert.equal(quickActionsSectionFeature.id, SECTION_FEATURE);
  const withSection = await quickActionsFeature.build(chat(), { built: ["usage", SECTION_FEATURE] });
  assert.equal(withSection.plan.ownSection, true);
  const without = await quickActionsFeature.build(chat(), { built: ["usage"] });
  assert.equal(without.plan.ownSection, false);
});

test("a chat chunk that already has a Quick actions entry gets neither patch", async () => {
  const source = chat({ entries: `\n    ${SECTION_ID}: null,` });
  assert.throws(() => planQuickActions(source, { ownSection: true }), /already has a t3codeExtrasQuickActions entry/);
  // The section list checks the whole Quick actions build, not just where the block would go.
  await assert.rejects(buildSectionListPatch(sectionList(), { chatSource: source }), /already has/);
});

test("the sections object handed to a call without `order` is not T3's sortable list", () => {
  const source = chat({ list: "(0, $.jsx)(SortableList, { blocks: d, density: t })" });
  assert.equal(planQuickActions(source).sortable, false);
  assert.throws(() => planQuickActions(source, { ownSection: true }), /sortable list/);
});

test("a three-argument function with a single indexOf is not taken for the move after a drag", () => {
  const source = sectionList().replace("function f(e)", "function z(a,b,c){return a.indexOf(b)+c}function f(e)");
  assert.equal(planSectionList(source).move, "d");
});

test("the self-test refuses a patched panel whose Quick actions entry shows nothing", async () => {
  const { code, plan } = await buildQuickActionsPatch(chat(), { ownSection: true });
  const empty = code.replace(new RegExp(`${SECTION_ID}:t!==\`essential\`\\?.*?:null,`), `${SECTION_ID}:null,`);
  assert.notEqual(empty, code);
  await assert.rejects(selfTest(empty, plan), /would not show the block/);
});

test("the self-test refuses a move of another section that shifts Quick actions", () => {
  const source = sectionList();
  const plan = planSectionList(source);
  // Moving any other section moves the first one (Quick actions, once dragged to the top) instead.
  const patched = applyEdits(source, plan.edits).replace(
    "let i=e([...t],t.indexOf(n),t.indexOf(r))",
    `let i=n===\`${SECTION_ID}\`?e([...t],t.indexOf(n),t.indexOf(r)):e([...t],0,t.indexOf(r))`,
  );
  assert.throws(() => selfTestSectionList(patched, plan, source), /moving another section would move Quick actions/);
});

test("the self-test refuses an order T3 without t3code-extras would read differently", () => {
  const source = sectionList();
  const plan = planSectionList(source);
  const patched = applyEdits(source, plan.edits);
  // As if the original reader kept unknown ids: a saved Quick actions would stay in T3's order.
  const keepsUnknown = source.replace("e.threadDetailsOrder.filter(e=>l.includes(e))", "e.threadDetailsOrder");
  assert.throws(() => selfTestSectionList(patched, plan, keepsUnknown), /without t3code-extras/);
});
