// Feature "quick-actions": buttons in a thread's details panel that send saved prompts.
// Two files, three features (applied in this order):
//   quick-actions-section  T3 Code's list of thread panel sections: Quick actions becomes one of
//                          them, so it gets a grip, can be dragged and its place is saved
//   quick-actions-visibility  the same chunk: a Quick actions item in T3's "Show in thread details"
//                          menu, which is the extras' Quick actions switch (see planVisibility)
//   quick-actions          the chat chunk: the block itself, as the panel's section of that id
// Without "quick-actions-section" (T3 Code changed that list), "quick-actions" still shows the block
// after Automations, as before it could be moved.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { findClientChunk } from "../assets.mjs";
import { createQuickActionsClient } from "./client.js";
import { createQuickActionsEditor } from "./editor.js";
import { planProjects } from "./projects.mjs";
import { createQuickActionsStore } from "./store.js";
import { buildSettingsPatch, settingsFeature } from "../settings/index.mjs";
import { createPicker } from "../settings/picker.js";
import { createQuickActionsVisibility } from "./visibility-client.js";
import {
  SECTION_ID,
  VISIBILITY_CLIENT,
  clientPrelude,
  planQuickActions,
  planSectionList,
  planVisibility,
} from "./locate.mjs";
import { selfTest, selfTestSectionList, selfTestVisibility } from "./selftest.mjs";

export const SECTION_FEATURE = "quick-actions-section";
export const VISIBILITY_FEATURE = "quick-actions-visibility";

// The chat chunk with the thread details panel and the composer.
const isChatChunk = (source) =>
  source.includes("thread-details-automations-heading") && source.includes("data-chat-composer-form");
// The small chunk with the list of thread panel sections and the reader of their saved order.
const isSectionListChunk = (source) =>
  source.includes("threadDetailsOrder") && /\bid:\s*["'`]automations["'`]\s*,\s*group:/.test(source);

const findChatChunk = (archive) => findClientChunk(archive, "the thread details panel", isChatChunk);

// What is hidden in the panel is shown again in the settings, which are built last. Can they be added to this
// T3 Code build? Returns why not, or null.
async function noSettings(archive) {
  try {
    const relPath = settingsFeature.findTarget(archive);
    await buildSettingsPatch(archive.readText(relPath), { built: ["quick-actions"], archive, relPath });
    return null;
  } catch (error) {
    return error.message.split("\n")[0];
  }
}

// `ownSection`: the section list was patched too (feature "quick-actions-section"). `canShowAgain`: the
// settings, with the way back for a hidden action, can be added.
export async function buildQuickActionsPatch(source, { ownSection = false, archive = null, canShowAgain = true } = {}) {
  const plan = planQuickActions(source, { ownSection });
  // T3's projects, for the actions of single projects.
  let projectsNote = "projects: found, actions can be limited to some of them";
  try {
    if (!plan.hasProject) throw new Error("the panel doesn't have the thread's project");
    const projects = planProjects(archive, source);
    plan.edits.push(...projects.edits);
    plan.bindings.useProjects = projects.useProjects;
  } catch (error) {
    projectsNote = `projects: only actions for all projects (${error.message})`;
  }
  plan.bindings.canShowAgain = canShowAgain;
  const prelude = clientPrelude(plan.bindings, {
    quickActionsClientSource: createQuickActionsClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
    storeSource: createQuickActionsStore.toString(),
    editorSource: createQuickActionsEditor.toString(),
    pickerSource: createPicker.toString(),
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTest(code, plan);
  report.push(projectsNote);
  return { code, plan, report };
}

// `chatSource`: the chat chunk. The section is only added when the Quick actions patch, with the
// block as that section, builds and passes its self-test on it: the same build "quick-actions"
// makes next, so both apply or neither does (a section alone would be listed but never show).
export async function buildSectionListPatch(source, { chatSource, archive } = {}) {
  if (chatSource !== undefined) await buildQuickActionsPatch(chatSource, { ownSection: true, archive });
  const plan = planSectionList(source);
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  const report = selfTestSectionList(code, plan, source);
  return { code, plan, report };
}

// `source`: the chunk with Quick actions in its list of sections (feature "quick-actions-section").
// The menu item only makes sense with that section: without it there is no section to show or hide.
export async function buildVisibilityPatch(source) {
  const plan = planVisibility(source);
  const prelude = `\nvar ${VISIBILITY_CLIENT}=(${createQuickActionsVisibility.toString()})((${createFeatureFlags.toString()})(),\`${SECTION_ID}\`);\n`;
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = selfTestVisibility(code, plan, source);
  return { code, plan, report };
}

export const quickActionsSectionFeature = {
  id: SECTION_FEATURE,
  title: "Quick actions: a movable section of the thread panel",
  findTarget: (archive) => findClientChunk(archive, "the thread panel's list of sections", isSectionListChunk),
  build: (source, { archive }) =>
    buildSectionListPatch(source, { chatSource: archive.readText(findChatChunk(archive)), archive }),
};

export const quickActionsVisibilityFeature = {
  id: VISIBILITY_FEATURE,
  title: "Quick actions: an item of the thread panel's Show in thread details menu",
  findTarget: (archive) => findClientChunk(archive, "the thread panel's list of sections", isSectionListChunk),
  build: (source, { built = [] } = {}) => {
    if (!built.includes(SECTION_FEATURE)) throw new Error("locate: Quick actions is not a section of the thread panel");
    return buildVisibilityPatch(source);
  },
};

export const quickActionsFeature = {
  id: "quick-actions",
  title: "Quick actions",
  findTarget: findChatChunk,
  build: async (source, { built = [], archive } = {}) => {
    const reason = await noSettings(archive);
    const ownSection = built.includes(SECTION_FEATURE);
    const result = await buildQuickActionsPatch(source, { ownSection, archive, canShowAgain: !reason });
    if (reason) result.report.push(`hiding: not offered, there are no settings to show an action again (${reason})`);
    return result;
  },
};
