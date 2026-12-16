// The Quick actions feature against the real T3 Code Nightly chat chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildQuickActionsPatch, quickActionsFeature } from "../../src/features/quick-actions/index.mjs";
import { planQuickActions } from "../../src/features/quick-actions/locate.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const source = archive ? archive.readText(quickActionsFeature.findTarget(archive)) : "";

test(
  "the block's place, the section, the draft store and React DOM are found; the self-test passes",
  skipWithoutApp,
  async () => {
    const { plan, report } = await buildQuickActionsPatch(source);
    assert.ok(plan.bindings.Section && plan.bindings.store && plan.bindings.ReactDOM, JSON.stringify(plan.bindings));
    assert.ok(report.includes("sending: ok"));
  },
);

test(
  "the block goes right after Automations, in the full and compact panel layouts, with the thread's draft id",
  skipWithoutApp,
  async () => {
    const { code } = await buildQuickActionsPatch(source);
    assert.match(
      code,
      /:null,[\w$]+!==`essential`\?\(0,[\w$]+\.jsx\)\(__t3xQuickActions\.Block,\{environmentId:[\w$]+\.environmentId,threadId:[\w$]+\.threadId,draftId:[\w$]+\.draftId\}\):null/,
    );
  },
);

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const renamed = renameAll(source);
  const { plan } = await buildQuickActionsPatch(renamed);
  assert.notEqual(plan.automations, planQuickActions(source).automations);
});

test("without the Automations section the feature is refused", skipWithoutApp, () => {
  assert.throws(() => planQuickActions(source.replaceAll("thread-details-automations-heading", "x")), /locate:/);
});

test(
  "without the panel's full-layout check at the render site, the block is refused (it would show in every layout)",
  skipWithoutApp,
  () => {
    const site = /[\w$]+===`full`(&&![\w$]+\.draftId&&[\w$]+\.automations\?)/;
    assert.match(source, site);
    assert.throws(() => planQuickActions(source.replace(site, "true$1")), /full-layout check/);
  },
);
