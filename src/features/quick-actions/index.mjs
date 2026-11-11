// Feature "quick-actions": buttons in a thread's details panel that send saved prompts.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { findClientChunk } from "../assets.mjs";
import { createQuickActionsClient } from "./client.js";
import { clientPrelude, planQuickActions } from "./locate.mjs";
import { selfTest } from "./selftest.mjs";

// The chat chunk with the thread details panel and the composer.
const isChatChunk = (source) =>
  source.includes("thread-details-automations-heading") && source.includes("data-chat-composer-form");

export async function buildQuickActionsPatch(source) {
  const plan = planQuickActions(source);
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

export const quickActionsFeature = {
  id: "quick-actions",
  title: "Quick actions",
  findTarget: (archive) => findClientChunk(archive, "the thread details panel", isChatChunk),
  build: (source) => buildQuickActionsPatch(source),
};
