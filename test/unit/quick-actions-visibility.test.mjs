// Quick actions as an item of T3 Code's "Show in thread details" menu (feature
// "quick-actions-visibility"): listed after Automations, shown by default, the same setting as the
// extras' Quick actions switch, and turned back on by Reset to default. A small stand-in for T3's
// chunk; the real one is covered by test/app/quick-actions.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SECTION_FEATURE,
  VISIBILITY_FEATURE,
  buildSectionListPatch,
  buildVisibilityPatch,
  quickActionsVisibilityFeature,
} from "../../src/features/quick-actions/index.mjs";
import { SECTION_ID, planVisibility } from "../../src/features/quick-actions/locate.mjs";
import { fakeStorage, loadItemsChunk, selfTestVisibility } from "../../src/features/quick-actions/selftest.mjs";
import { createQuickActionsVisibility } from "../../src/features/quick-actions/visibility-client.js";
import { features } from "../../src/features/index.mjs";

// T3 Code's threadDetailsItems chunk, shortened (same code as 0.1.17 and 0.1.18): the menu's items,
// their reader and setter, the list of sections and T3's defaults.
const itemsChunk = ({
  items = "",
} = {}) => `import{_s as e}from"./PierreEntryIcon.js";import{yV as t}from"./ownerWindow.js";
var n=[{id:\`environment\`,label:t(\`Environment\`),defaultVisible:!0},{id:\`workspace\`,label:t(\`Local checkout or worktree\`),defaultVisible:!0},{id:\`gitActions\`,label:t(\`Git actions\`),defaultVisible:!1},{id:\`repositories\`,label:t(\`Repositories\`),defaultVisible:!0},{id:\`automations\`,label:t(\`Automations\`),defaultVisible:!0}${items},{id:\`lineage\`,label:t({context:\`parent and child agents\`,$_hash:\`bc3e\`})\`Lineage\`,defaultVisible:!0},{id:\`tasks\`,label:t(\`Agent tasks\`),defaultVisible:!1},{id:\`usage\`,label:t(\`Usage limits\`),defaultVisible:!1}],
r={repositories:\`gitActions\`,workspace:\`environment\`};
function i(e,t){return e.id===\`usage\`?t.threadDetailsUsageEnabled:e.id===\`repositories\`||e.id===\`workspace\`?t.threadDetailsItems[r[e.id]]??!0:e.defaultVisible}
function a(e){return Object.fromEntries(n.map(t=>[t.id,e.threadDetailsItems[t.id]??i(t,e)]))}
function o(e,t,n){let{[t.id]:a,...o}=e.threadDetailsItems,s=n===i(t,e)?o:{...o,[t.id]:n},c=Object.entries(r).find(([,e])=>e===t.id)?.[0];return c!==void 0&&o[c]===void 0?{...s,[c]:e.threadDetailsItems[t.id]??!0}:s}
function s(e){return n.every(t=>e[t.id]===t.defaultVisible)}
var c=[{id:\`environment\`,group:\`workspace\`,label:t(\`Environment\`)},{id:\`servers\`,group:null,label:t(\`Servers\`)},{id:\`automations\`,group:null,label:t(\`Automations\`)},{id:\`tasks\`,group:null,label:t(\`Agent tasks\`)}],
l=c.map(e=>e.id);
function u(e){let t=[...new Set(e.threadDetailsOrder.filter(e=>l.includes(e)))];return l.forEach((e,n)=>{if(t.includes(e))return;let r=l[n-1];t.splice(r===void 0?0:t.indexOf(r)+1,0,e)}),t}
function d(t,n,r){let i=e([...t],t.indexOf(n),t.indexOf(r));return f(i)?[]:i}
function f(e){return e.join()===l.join()}
var p={threadDetailsItems:{},threadDetailsOrder:[],threadDetailsUsageEnabled:!1};
export{s as a,a as c,f as i,o as l,c as n,d as o,n as r,u as s,p as t};`;

const SWITCHES = "t3code-extras:features:v1";
const settings = (threadDetailsItems = {}) => ({
  threadDetailsItems,
  threadDetailsOrder: [],
  threadDetailsUsageEnabled: false,
});

// The chunk as the patcher leaves it (section, then menu item), loaded with its own localStorage.
async function patchedChunk(storage = fakeStorage()) {
  const { code: withSection } = await buildSectionListPatch(itemsChunk());
  const { code, plan, report } = await buildVisibilityPatch(withSection);
  const names = { items: plan.items, visible: plan.visible, set: plan.set, defaults: plan.defaults, isDefault: "s" };
  return { code, plan, report, storage, load: () => loadItemsChunk(code, names, { localStorage: storage }) };
}
const switchOf = (storage) => JSON.parse(storage.getItem(SWITCHES) ?? "{}")["quick-actions"] !== false;

test("Quick actions is an item of Show in thread details, after Automations, checked by default", async () => {
  const { load, report } = await patchedChunk();
  const chunk = load();
  assert.deepEqual(
    chunk.items.map((item) => item.id),
    ["environment", "workspace", "gitActions", "repositories", "automations", SECTION_ID, "lineage", "tasks", "usage"],
  );
  assert.deepEqual(chunk.items[5], { id: SECTION_ID, label: "Quick actions", defaultVisible: true });
  assert.equal(chunk.visible(settings())[SECTION_ID], true);
  assert.equal(chunk.isDefault(chunk.visible(settings())), true, "Reset to default stays disabled by default");
  assert.match(report.join("\n"), /item of Show in thread details/);
});

test("unchecking it in the menu hides the section: it turns the extras' switch off, and back on", async () => {
  const { load, storage } = await patchedChunk();
  const chunk = load();
  const item = chunk.items.find((i) => i.id === SECTION_ID);
  const off = chunk.set(settings({ automations: false }), item, false);
  assert.equal(switchOf(storage), false);
  assert.equal(off.automations, false, "T3's other saved items are kept");
  assert.equal(chunk.visible(settings(off))[SECTION_ID], false);
  assert.equal(chunk.isDefault(chunk.visible(settings({}))), false, "Reset to default is offered");
  const on = chunk.set(settings(off), item, true);
  assert.equal(switchOf(storage), true);
  assert.notDeepEqual(on, off, "T3's settings change, so its open menu shows the new check");
  assert.equal(chunk.visible(settings(on))[SECTION_ID], true);
});

test("the extras' switch turned off in Settings shows as unchecked in the menu", async () => {
  const storage = fakeStorage({ [SWITCHES]: JSON.stringify({ "quick-actions": false }) });
  const { load } = await patchedChunk(storage);
  const chunk = load();
  assert.equal(chunk.visible(settings())[SECTION_ID], false);
  // Checked from the menu, with whatever T3 saved before: the switch is on and T3's settings change.
  const item = chunk.items.find((i) => i.id === SECTION_ID);
  for (const saved of [{}, { [SECTION_ID]: true }, { [SECTION_ID]: false }]) {
    storage.setItem(SWITCHES, JSON.stringify({ "quick-actions": false }));
    const next = load().set(settings(saved), item, true);
    assert.equal(switchOf(storage), true);
    assert.notDeepEqual(next, saved);
  }
});

test("Reset to default (and Settings' Restore defaults) shows the section again", async () => {
  const storage = fakeStorage({ [SWITCHES]: JSON.stringify({ "quick-actions": false, usage: false }) });
  const { load } = await patchedChunk(storage);
  const { defaults } = load();
  // The menu saves the defaults object; Settings spreads it into what it saves.
  assert.deepEqual({ ...defaults }, settings());
  assert.equal(switchOf(storage), true);
  assert.equal(JSON.parse(storage.getItem(SWITCHES)).usage, false, "the other switches are left alone");
});

test("T3's own items are read and saved as before", async () => {
  const { load } = await patchedChunk();
  const chunk = load();
  const original = loadItemsChunk(itemsChunk(), { items: "n", visible: "a", set: "o" });
  for (const saved of [{}, { gitActions: false }, { automations: false, tasks: true }]) {
    const { [SECTION_ID]: _, ...rest } = chunk.visible(settings(saved));
    assert.deepEqual(rest, original.visible(settings(saved)));
  }
  const byId = (list, id) => list.items.find((i) => i.id === id);
  for (const [id, checked] of [
    ["gitActions", true],
    ["repositories", false],
    ["automations", false],
  ])
    assert.deepEqual(
      chunk.set(settings(), byId(chunk, id), checked),
      original.set(settings(), byId(original, id), checked),
    );
});

test("the client keeps T3's own value when the switches can't be read or saved", () => {
  const broken = {
    isEnabled: () => {
      throw new Error("x");
    },
    setEnabled: () => {
      throw new Error("x");
    },
  };
  const client = createQuickActionsVisibility(broken, SECTION_ID);
  assert.deepEqual(client.shown({ automations: true }), { automations: true });
  assert.deepEqual(client.set({ a: true }, false), { a: true, [SECTION_ID]: false });
  assert.deepEqual(client.reset(), {});
});

test("the menu item is refused when T3 changed its list, or it is there already", () => {
  const source = itemsChunk();
  assert.throws(
    () => planVisibility(itemsChunk({ items: `,{id:\`${SECTION_ID}\`,label:\`x\`,defaultVisible:!0}` })),
    /already has/,
  );
  assert.throws(() => planVisibility(source.replaceAll("defaultVisible", "shown")), /list of panel items found 0x/);
  assert.throws(
    () =>
      planVisibility(source.replace("function a(e){return Object.fromEntries", "function a(e){return Object.entries")),
    /reader of the shown items found 0x/,
  );
  assert.throws(
    () => planVisibility(source.replace("function o(e,t,n)", "function o(e,t)")),
    /setter of an item found 0x/,
  );
  assert.throws(
    () => planVisibility(source.replace("var p={threadDetailsItems:{}", "var p={threadDetailsItems:{a:1}")),
    /defaults of the panel items found 0x/,
  );
});

test("the self-test refuses a menu item that isn't the switch, or a reset that leaves it hidden", async () => {
  const { code: withSection } = await buildSectionListPatch(itemsChunk());
  const plan = planVisibility(withSection);
  const { code } = await buildVisibilityPatch(withSection);
  const ignoresSwitch = code.replace("flags.setEnabled(FEATURE, on);", "");
  assert.notEqual(ignoresSwitch, code);
  assert.throws(() => selfTestVisibility(ignoresSwitch, plan, withSection), /leave the Quick actions switch on/);
  const noReset = code.replace(/get threadDetailsItems\(\)\{return [\w$]+\.reset\(\)\}/, "threadDetailsItems:{}");
  assert.notEqual(noReset, code);
  assert.throws(
    () => selfTestVisibility(noReset, plan, withSection),
    /Reset to default would leave Quick actions hidden/,
  );
  const hidden = code.replace(`label:\`Quick actions\`,defaultVisible:!0`, "label:`Quick actions`,defaultVisible:!1");
  assert.throws(() => selfTestVisibility(hidden, plan, withSection), /hidden by default/);
});

test("the menu item comes right after the section, and only with it", async () => {
  const ids = features.map((f) => f.id);
  assert.equal(ids.indexOf(VISIBILITY_FEATURE), ids.indexOf(SECTION_FEATURE) + 1);
  assert.equal(quickActionsVisibilityFeature.id, VISIBILITY_FEATURE);
  assert.throws(
    () => quickActionsVisibilityFeature.build(itemsChunk(), { built: ["usage"] }),
    /locate: .*not a section/,
  );
  const { code: withSection } = await buildSectionListPatch(itemsChunk());
  const { report } = await quickActionsVisibilityFeature.build(withSection, { built: [SECTION_FEATURE] });
  assert.match(report.join("\n"), /the extras' switch: ok/);
});
