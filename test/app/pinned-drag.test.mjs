// Dragging pinned threads in folder view, on T3 Code's real sidebar chunk (skipped without the app).
// T3 does it by itself since build 6978: from then on the feature is not needed, and leaves T3's drag alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPinnedDragPatch, pinnedDragFeature } from "../../src/features/pinned-drag/index.mjs";
import { buildReviewRemindersPatch, reviewRemindersFeature } from "../../src/features/review-reminders/index.mjs";
import { appVersion } from "../../src/patcher.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const notes = [];
const relPath = archive ? pinnedDragFeature.findTarget(archive, notes) : "";
const sidebar = archive ? archive.readText(relPath) : "";
const notNeeded = archive ? pinnedDragFeature.build(sidebar, {}).notNeeded : undefined;
const skipUnlessPatched = notNeeded ? { skip: `not needed: ${notNeeded}` } : skipWithoutApp;
const skipUnlessTheirs = notNeeded ? {} : { skip: "this T3 Code doesn't do it by itself" };

test("only a T3 that has the drag makes it not needed", skipWithoutApp, () => {
  const build = Number(appVersion(archive).split(".").at(-1));
  if (build < 6978) assert.equal(notNeeded, undefined);
  else assert.ok([undefined, "T3 Code does it itself"].includes(notNeeded));
});

test("where T3 does it by itself, every clue says so, also after every name changed", skipUnlessTheirs, () => {
  const notes = [];
  assert.deepEqual(buildPinnedDragPatch(renameAll(sidebar), { notes }), { notNeeded });
  assert.deepEqual(notes, []);
});

test("T3's drag is found by every clue, also with T3's move to another project", skipUnlessPatched, () => {
  const { plan, report } = buildPinnedDragPatch(sidebar, { notes });
  assert.deepEqual(notes, []);
  assert.equal(plan.move, true);
  assert.deepEqual(report, ["drag: pinned threads sort in folder view"]);
});

test("the same places after every name changed", skipUnlessPatched, () => {
  const { plan } = buildPinnedDragPatch(renameAll(sidebar));
  assert.equal(plan.edits.length, buildPinnedDragPatch(sidebar).plan.edits.length);
});

test("the same places in the chunk Review reminders patched", skipUnlessPatched, async () => {
  assert.equal(relPath, reviewRemindersFeature.findTarget(archive));
  const { code } = await buildReviewRemindersPatch(sidebar, { archive });
  assert.deepEqual(buildPinnedDragPatch(code).plan.names, buildPinnedDragPatch(sidebar).plan.names);
});
