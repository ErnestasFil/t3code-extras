// The Quick actions feature against the real T3 Code Nightly chat chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildQuickActionsPatch,
  buildSectionListPatch,
  buildVisibilityPatch,
  quickActionsFeature,
  quickActionsSectionFeature,
  quickActionsVisibilityFeature,
} from "../../src/features/quick-actions/index.mjs";
import {
  SECTION_ID,
  planQuickActions,
  planSectionList,
  planVisibility,
} from "../../src/features/quick-actions/locate.mjs";
import { fakeStorage, loadItemsChunk, loadSectionList } from "../../src/features/quick-actions/selftest.mjs";
import { settingsFeature } from "../../src/features/settings/index.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const source = archive ? archive.readText(quickActionsFeature.findTarget(archive)) : "";
const sectionList = archive ? archive.readText(quickActionsSectionFeature.findTarget(archive)) : "";

test(
  "the block's place, the section, the draft store and React DOM are found; the self-test passes",
  skipWithoutApp,
  async () => {
    const { plan, report } = await buildQuickActionsPatch(source, { archive });
    assert.ok(plan.bindings.useProjects, report.join("\n"));
    assert.ok(
      report.includes(
        "projects: a thread shows its own project's actions and the all-projects ones not hidden there: ok",
      ),
    );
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
      /:null,[\w$]+!==`essential`\?\(0,[\w$]+\.jsx\)\(__t3xQuickActions\.Block,\{environmentId:[\w$]+\.environmentId,threadId:[\w$]+\.threadId,draftId:[\w$]+\.draftId,projectId:[\w$]+\.projectId\}\):null/,
    );
  },
);

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const renamed = renameAll(source);
  const { plan } = await buildQuickActionsPatch(renamed);
  assert.notEqual(plan.automations, planQuickActions(source).automations);
});

test("hiding is only offered where the extras settings can be added too", skipWithoutApp, async () => {
  const built = await quickActionsFeature.build(source, { archive });
  assert.equal(built.plan.bindings.canShowAgain, true);
  assert.equal(built.plan.bindings.compactSection, true, "T3's sections can leave out their title line");
  const labs = settingsFeature.findTarget(archive);
  const withoutLabs = { ...archive, readText: (file) => (file === labs ? "export {};" : archive.readText(file)) };
  const { plan, report } = await quickActionsFeature.build(source, { archive: withoutLabs });
  assert.equal(plan.bindings.canShowAgain, false);
  assert.ok(
    report.some((line) => line.startsWith("hiding: not offered")),
    report.join("\n"),
  );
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

test(
  "Quick actions becomes one of T3's thread panel sections, after Automations; the self-test passes",
  skipWithoutApp,
  async () => {
    const { code, plan, report } = await buildSectionListPatch(sectionList, { chatSource: source });
    assert.ok(
      report.some((line) => /movable section/.test(line)),
      report.join("\n"),
    );
    const ids = loadSectionList(code, plan).sections.map((s) => s.id);
    assert.equal(ids[ids.indexOf("automations") + 1], SECTION_ID);
    const original = loadSectionList(sectionList, plan).sections.map((s) => s.id);
    assert.deepEqual(
      ids.filter((id) => id !== SECTION_ID),
      original,
      "every other section is kept, in its order",
    );
  },
);

test("with that section, the block is the panel's own entry handed to T3's sortable list", skipWithoutApp, async () => {
  const { code, plan, report } = await buildQuickActionsPatch(source, { ownSection: true });
  assert.equal(plan.sortable, true);
  assert.match(
    code,
    new RegExp(
      `:null,${SECTION_ID}:[\\w$]+!==\`essential\`\\?\\(0,[\\w$]+\\.jsx\\)\\(__t3xQuickActions\\.Block,\\{environmentId:[\\w$]+\\.environmentId,threadId:[\\w$]+\\.threadId,draftId:[\\w$]+\\.draftId,projectId:[\\w$]+\\.projectId\\}\\):null`,
    ),
  );
  assert.ok(
    report.some((line) => /own entry in the panel's sortable sections: ok/.test(line)),
    report.join("\n"),
  );
});

test("a future build with every identifier renamed still gets the section", skipWithoutApp, async () => {
  const renamed = renameAll(sectionList);
  const { plan } = await buildSectionListPatch(renamed);
  assert.notEqual(plan.normalize, planSectionList(sectionList).normalize);
});

test(
  "Quick actions is an item of Show in thread details after Automations, the extras' switch; the self-test passes",
  skipWithoutApp,
  async () => {
    assert.equal(quickActionsVisibilityFeature.findTarget(archive), quickActionsSectionFeature.findTarget(archive));
    const { code: withSection } = await buildSectionListPatch(sectionList, { chatSource: source });
    const { code, plan, report } = await buildVisibilityPatch(withSection);
    assert.ok(
      report.some((line) => /item of Show in thread details/.test(line)),
      report.join("\n"),
    );
    const storage = fakeStorage();
    const names = { items: plan.items, visible: plan.visible, set: plan.set, defaults: plan.defaults };
    const chunk = loadItemsChunk(code, names, { localStorage: storage });
    const ids = chunk.items.map((item) => item.id);
    assert.equal(ids[ids.indexOf("automations") + 1], SECTION_ID);
    const original = loadItemsChunk(sectionList, names).items.map((item) => item.id);
    assert.deepEqual(
      ids.filter((id) => id !== SECTION_ID),
      original,
      "every other item is kept, in its order",
    );
    const settings = { threadDetailsItems: {}, threadDetailsOrder: [], threadDetailsUsageEnabled: false };
    const item = chunk.items.find((i) => i.id === SECTION_ID);
    const off = chunk.set(settings, item, false);
    assert.equal(chunk.visible({ ...settings, threadDetailsItems: off })[SECTION_ID], false);
    assert.equal(JSON.parse(storage.getItem("t3code-extras:features:v1"))["quick-actions"], false);
    assert.deepEqual({ ...chunk.defaults }, settings, "Reset to default saves T3's own defaults");
    assert.equal(JSON.parse(storage.getItem("t3code-extras:features:v1"))["quick-actions"], true);
  },
);

test("a future build with every identifier renamed still gets the menu item", skipWithoutApp, async () => {
  const { code: withSection } = await buildSectionListPatch(sectionList);
  const renamed = renameAll(withSection);
  const { plan } = await buildVisibilityPatch(renamed);
  assert.notEqual(plan.visible, planVisibility(withSection).visible);
});
