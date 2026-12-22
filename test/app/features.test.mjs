// Every feature against the real T3 Code Nightly (skipped without the app): each one is located and
// self-tested, none is skipped and none reports a warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { features } from "../../src/features/index.mjs";
import { buildFeatures } from "../../src/patcher.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";

test("every feature applies to the installed T3 Code, without warnings", skipWithoutApp, async () => {
  const { built, skipped } = await buildFeatures(archive.path, features);
  assert.deepEqual(
    skipped.map((s) => `${s.feature.id}: ${s.reason}`),
    [],
  );
  assert.deepEqual(
    built.map((b) => b.feature.id),
    features.map((f) => f.id),
  );
  const warnings = built.flatMap((b) =>
    [...b.warnings, ...b.report.filter((line) => /warning|skipped/.test(line))].map(
      (line) => `${b.feature.id}: ${line}`,
    ),
  );
  assert.deepEqual(warnings, []);
});
