// Every feature against the real T3 Code Nightly (skipped without the app): each one is located and
// self-tested, none is skipped and none reports a warning. One that T3 does by itself now is not needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { features } from "../../src/features/index.mjs";
import { buildFeatures } from "../../src/patcher.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";

test("every feature applies to the installed T3 Code, without warnings", skipWithoutApp, async () => {
  const { built, skipped, notNeeded, files } = await buildFeatures(archive.path, features);
  assert.deepEqual(
    skipped.map((s) => `${s.feature.id}: ${s.reason}`),
    [],
  );
  assert.deepEqual(
    features.map((f) => f.id).filter((id) => !notNeeded.some((n) => n.feature.id === id)),
    built.map((b) => b.feature.id),
  );
  for (const { feature } of notNeeded)
    assert.ok(!files.some((file) => file.features.includes(feature.id)), `${feature.id} patches nothing`);
  if (notNeeded.some((n) => n.feature.id === "pinned-drag"))
    assert.ok(!files.some((file) => file.code.includes("__t3xPinnedDrag")), "nothing of ours in T3's own drag");
  const warnings = built.flatMap((b) =>
    [...b.warnings, ...b.report.filter((line) => /warning|skipped/.test(line))].map(
      (line) => `${b.feature.id}: ${line}`,
    ),
  );
  assert.deepEqual(warnings, []);
});
