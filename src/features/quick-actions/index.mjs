// Feature "quick-actions": buttons in a thread's details panel that send saved prompts.
// Two files, so two features (applied in this order):
//   quick-actions-section  T3 Code's list of thread panel sections: Quick actions becomes one of
//                          them, so it gets a grip, can be dragged and its place is saved
//   quick-actions          the chat chunk: the block itself, as the panel's section of that id
// Without "quick-actions-section" (T3 Code changed that list), "quick-actions" still shows the block
// after Automations, as before it could be moved.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { findClientChunk } from "../assets.mjs";
import { createQuickActionsClient } from "./client.js";
import { clientPrelude, planQuickActions, planSectionList } from "./locate.mjs";
import { selfTest, selfTestSectionList } from "./selftest.mjs";

export const SECTION_FEATURE = "quick-actions-section";

// The chat chunk with the thread details panel and the composer.
const isChatChunk = (source) =>
  source.includes("thread-details-automations-heading") && source.includes("data-chat-composer-form");
// The small chunk with the list of thread panel sections and the reader of their saved order.
const isSectionListChunk = (source) =>
  source.includes("threadDetailsOrder") && /\bid:\s*["'`]automations["'`]\s*,\s*group:/.test(source);

const findChatChunk = (archive) => findClientChunk(archive, "the thread details panel", isChatChunk);

// `ownSection`: the section list was patched too (feature "quick-actions-section").
export async function buildQuickActionsPatch(source, { ownSection = false } = {}) {
  const plan = planQuickActions(source, { ownSection });
  const prelude = clientPrelude(plan.bindings, {
    quickActionsClientSource: createQuickActionsClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTest(code, plan);
  return { code, plan, report };
}

// `chatSource`: the chat chunk. The section is only added when the chat chunk can give the block an
// entry of its own in T3's sortable list; otherwise T3 would list a section that never shows.
export async function buildSectionListPatch(source, { chatSource } = {}) {
  if (chatSource !== undefined && !planQuickActions(chatSource).sortable)
    throw new Error("locate: the thread panel's sections don't reach T3 Code's sortable list");
  const plan = planSectionList(source);
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  const report = selfTestSectionList(code, plan);
  return { code, plan, report };
}

export const quickActionsSectionFeature = {
  id: SECTION_FEATURE,
  title: "Quick actions: a movable section of the thread panel",
  findTarget: (archive) => findClientChunk(archive, "the thread panel's list of sections", isSectionListChunk),
  build: (source, { archive }) =>
    buildSectionListPatch(source, { chatSource: archive.readText(findChatChunk(archive)) }),
};

export const quickActionsFeature = {
  id: "quick-actions",
  title: "Quick actions",
  findTarget: findChatChunk,
  build: (source, { built = [] } = {}) =>
    buildQuickActionsPatch(source, { ownSection: built.includes(SECTION_FEATURE) }),
};
