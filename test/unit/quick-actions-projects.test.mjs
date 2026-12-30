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

// T3's Labs chunk since 0.1.19-nightly.20261230.7032.
test("T3's hook is imported on its own when the chunk only loads its file through others", () => {
  const labs = 'import{q as b}from"./main.js";b(null);';
  const files = {
    "shared-abc.js": shared,
    "main.js": 'import"./side.js";export{q};',
    "side.js": 'import{q}from"./main.js";import{wv as c}from"./shared-abc.js";c(null);',
  };
  const { edits, useProjects } = planProjects(archiveOf(files), labs);
  const [before, after] = applyEdits(labs, edits).split(`\nimport{Ev as ${useProjects}}from"./shared-abc.js";\n`);
  assert.equal(before + after, labs);
  assert.ok(before.endsWith('from"./main.js";'), "after the chunk's own imports, so nothing runs earlier than before");
  // Only loaded on demand: importing it would load it with the chunk.
  const later = { ...files, "side.js": 'import{q}from"./main.js";import("./shared-abc.js");' };
  assert.throws(() => planProjects(archiveOf(later), labs), /doesn't load shared-abc\.js/);
});

test("T3's list of projects is refused when it is missing, not unique, or not from a chunk used here", () => {
  assert.throws(() => planProjects(null, source), /locate:/);
  assert.throws(() => planProjects(archiveOf({ "shared-abc.js": "export {};" }), source), /found 0x/);
  assert.throws(() => planProjects(archiveOf({ "a.js": shared, "b.js": shared }), source), /found 2x/);
  assert.throws(() => planProjects(archiveOf({ "other.js": shared }), source), /doesn't load other\.js/);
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
