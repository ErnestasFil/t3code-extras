// The "T3 Code Extras" section against the real T3 Code Nightly Labs chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSettingsPatch, settingsFeature } from "../../src/features/settings/index.mjs";
import { planSettings } from "../../src/features/settings/locate.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const labs = archive ? archive.readText(settingsFeature.findTarget(archive)) : "";
const ALL = ["usage", "quick-actions", "update-service", "update-notice", "review-service", "review-reminders"];

test("T3's settings section, row and plain switch are found; the self-test passes", skipWithoutApp, async () => {
  const { plan, report } = await buildSettingsPatch(labs, { built: ALL });
  assert.equal(plan.bindings.scopedSwitch, false, "T3's plain switch, not its scoped one");
  assert.ok(report.includes("switching: ok"), report.join("\n"));
});

test("the section follows T3's own Beta section on the Labs page", skipWithoutApp, async () => {
  const { code } = await buildSettingsPatch(labs, { built: ALL });
  assert.match(
    code,
    /\(0,[\w$]+\.jsxs\)\([\w$]+\.Fragment,\{children:\[\(0,[\w$]+\.jsxs\)\([\w$]+,\{id:`beta`,[^\]]+\]\}\),\(0,[\w$]+\.jsx\)\(__t3xSettings\.Section,\{\}\)\]\}\)/,
  );
});

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const { plan } = await buildSettingsPatch(renameAll(labs), { built: ALL });
  assert.notEqual(plan.bindings.Row, planSettings(labs).bindings.Row);
});
