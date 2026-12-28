// Dragging pinned threads in folder view, on T3 Code's real sidebar chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPinnedDragPatch, pinnedDragFeature } from "../../src/features/pinned-drag/index.mjs";
import { buildReviewRemindersPatch, reviewRemindersFeature } from "../../src/features/review-reminders/index.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const notes = [];
const relPath = archive ? pinnedDragFeature.findTarget(archive, notes) : "";
const sidebar = archive ? archive.readText(relPath) : "";

test("T3's drag is found by every clue, also with T3's move to another project", skipWithoutApp, () => {
  const { plan, report } = buildPinnedDragPatch(sidebar, { notes });
  assert.deepEqual(notes, []);
  assert.equal(plan.move, true);
  assert.deepEqual(report, ["drag: pinned threads sort in folder view"]);
});

test("the same places after every name changed", skipWithoutApp, () => {
  const { plan } = buildPinnedDragPatch(renameAll(sidebar));
  assert.equal(plan.edits.length, buildPinnedDragPatch(sidebar).plan.edits.length);
});

test("the same places in the chunk Review reminders patched", skipWithoutApp, async () => {
  assert.equal(relPath, reviewRemindersFeature.findTarget(archive));
  const { code } = await buildReviewRemindersPatch(sidebar, { archive });
  assert.deepEqual(buildPinnedDragPatch(code).plan.names, buildPinnedDragPatch(sidebar).plan.names);
});
