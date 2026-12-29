// Feature "pinned-drag": pinned threads can be dragged into another order while the sidebar is grouped into
// project folders. T3 Code's own drag does it, as in its flat view: this only lifts its lock in folder view
// (locate.mjs) and keeps the drag to the pinned threads (client.js). Not needed since T3 does it there too.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { findChunkByClues } from "../assets.mjs";
import { createPinnedDrag } from "./client.js";
import { clientPrelude, planPinnedDrag } from "./locate.mjs";
import { selfTestPinnedDrag } from "./selftest.mjs";

// The main web chunk: the one with the sidebar.
const sidebarClues = {
  "its project folders": (source) => source.includes("projectFolders:") && source.includes("collisionDetection:"),
  "its drag into the chat": (source) => /\?\.contextDrag===/.test(source),
  "its pinned section": (source) => source.includes("sidebar-pinned-divider"),
};

export function buildPinnedDragPatch(source, { notes } = {}) {
  const plan = planPinnedDrag(source, { notes });
  if (plan.notNeeded) return plan;
  const prelude = clientPrelude({
    clientSource: createPinnedDrag.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = selfTestPinnedDrag(code, plan);
  return { code, plan, report };
}

export const pinnedDragFeature = {
  id: "pinned-drag",
  title: "Drag pinned threads in folder view",
  findTarget: (archive, notes) => findChunkByClues(archive, "the sidebar's drag", sidebarClues, notes),
  build: (source, context) => buildPinnedDragPatch(source, context),
};
