// T3 Code's list of projects (planProjects), on small stand-ins for its chunks, and the Quick
// actions tab of the settings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits } from "../../src/ast.mjs";
import { planProjects } from "../../src/features/quick-actions/projects.mjs";
import { planQuickActions } from "../../src/features/quick-actions/locate.mjs";

const ASSETS = "apps/server/dist/client/assets";
const archiveOf = (files) => ({
  findScripts: (_dir, matches) =>
    Object.keys(files)
      .filter((name) => matches(files[name]))
      .map((name) => `${ASSETS}/${name}`),
  readText: (relPath) => files[relPath.split("/").at(-1)],
});
const shared = `
function all() { return J(X.projectsAtom); }
function one(e) { return J(e === null ? empty : X.projectAtom(e)); }
export { all as Ev, one as wv };`;
const source = 'import{wv as b}from"./shared-abc.js";b(null);';

test("T3's hook with every project is imported next to what the chunk already takes from there", () => {
  const { edits, useProjects } = planProjects(archiveOf({ "shared-abc.js": shared }), source);
  assert.equal(applyEdits(source, edits), `import{wv as b,Ev as ${useProjects}}from"./shared-abc.js";b(null);`);
});

test("T3's list of projects is refused when it is missing, not unique, or not from a chunk used here", () => {
  assert.throws(() => planProjects(null, source), /locate:/);
  assert.throws(() => planProjects(archiveOf({ "shared-abc.js": "export {};" }), source), /found 0x/);
  assert.throws(() => planProjects(archiveOf({ "a.js": shared, "b.js": shared }), source), /found 2x/);
  assert.throws(() => planProjects(archiveOf({ "other.js": shared }), source), /doesn't import other\.js/);
});

test("the thread's project is passed to the block only when the panel has it", () => {
  const chunk = (props) => `
import { j as $, R as Z } from "./react.js";
import { s as S } from "./store.js";
function A(e) { Z.useState(0); return (0, $.jsx)("p", { id: "thread-details-automations-heading" }); }
function D(e) { const s = S.getState(); s.getComposerDraft(e); s.setPrompt(e, ""); }
function Panel(e) {
  const t = e.layout;
  return [${props}t === "full" ? (0, $.jsx)(A, { environmentId: e.environmentId, threadId: e.threadId }) : null];
}`;
  const text = (props) =>
    planQuickActions(chunk(props))
      .edits.map((e) => e.text)
      .join("");
  assert.match(text("e.projectId, "), /draftId:e\.draftId,projectId:e\.projectId\}/);
  assert.doesNotMatch(text(""), /projectId/);
});
