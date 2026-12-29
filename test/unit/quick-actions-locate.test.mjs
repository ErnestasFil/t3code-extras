// Where the Quick actions block goes, on small stand-ins for the two shapes of T3 Code's thread
// panel (the real chunk is covered by test/app/quick-actions.test.mjs when the app is installed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { planQuickActions, CLIENT } from "../../src/features/quick-actions/locate.mjs";
import { buildQuickActionsPatch } from "../../src/features/quick-actions/index.mjs";
import { applyEdits } from "../../src/ast.mjs";

// The parts every chat chunk has: React, the panel's section component, the composer's draft store
// and React DOM. `panel` is the body of the panel component (`e` = props, `t` = layout).
const chunk = (panel) => `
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
function Panel(e) {
  const t = e.layout;
  ${panel}
}
`;

const element = `(0,$.jsx)(${CLIENT}.Block,{environmentId:e.environmentId,threadId:e.threadId,draftId:e.draftId})`;

test("up to 0.1.13 (panel children array): the block is the next element after Automations", () => {
  const source = chunk(
    `return (0, $.jsxs)("div", { children: [t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null] });`,
  );
  const patched = applyEdits(source, planQuickActions(source).edits);
  assert.ok(patched.includes(`: null,t === "full"?${element}:null]`), patched);
});

test("since 0.1.14 (panel sections in a user-chosen order): the automations entry shows both, also when compact", () => {
  const source = chunk(
    `return { servers: null, automations: t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null, relationships: null };`,
  );
  const patched = applyEdits(source, planQuickActions(source).edits);
  // Shown in the "full" and "compact" layouts; in "essential" the entry stays null, so T3 Code
  // adds no empty section there.
  const shown = "t!==`essential`";
  const entry = `automations: ${shown}?(0,$.jsxs)($.Fragment,{children:[t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null,${shown}?${element}:null]}):null, relationships: null`;
  assert.ok(patched.includes(entry), patched);
});

test("a quoted automations key is found too", () => {
  const source = chunk(
    `return { "automations": t === "full" ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null };`,
  );
  assert.equal(planQuickActions(source).edits.length, 2);
});

test("the section can do without its title line only where T3 itself uses it so", () => {
  const panel = `return { automations: t === "full" ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null };`;
  const compact = (props) =>
    planQuickActions(chunk(`(0, $.jsx)(BA, { headingId: "x", title: "Tasks", ${props} children: null }); ${panel}`))
      .bindings.compactSection;
  assert.equal(compact(`showHeading: !1, "data-thread-details-compact-rows": !0,`), true);
  assert.equal(compact(`showHeading: !1,`), false);
  assert.equal(compact(""), false);
});

test("a panel with both shapes is refused rather than patched twice", () => {
  const site = `t === "full" ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null`;
  const source = chunk(`return [{ automations: ${site} }, (0, $.jsxs)("div", { children: [${site}] })];`);
  assert.throws(() => planQuickActions(source), /Automations render site found 2x/);
});

test("an Automations render site under any other key is not used", () => {
  const source = chunk(
    `return { servers: t === "full" ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null };`,
  );
  assert.throws(() => planQuickActions(source), /Automations render site found 0x/);
});

// `apply --auto` runs as a background process, where macOS may hold timers back for a long time.
// A self-test racing real timers then failed at random and skipped the feature (seen on 0.1.17
// nightly 6373), so the sending checks run on a virtual clock and must not need a real timer at all.
test("the patched panel passes the self-test, even with every real timer stalled", async () => {
  const source = chunk(
    `return (0, $.jsxs)("div", { children: [t === "full" && !e.draftId ? (0, $.jsx)(CP, { environmentId: e.environmentId, threadId: e.threadId }) : null] });`,
  );
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => {
    throw new Error("a real timer was used");
  };
  try {
    const { report } = await buildQuickActionsPatch(source);
    assert.ok(report.includes("sending: ok"), report.join("\n"));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});
