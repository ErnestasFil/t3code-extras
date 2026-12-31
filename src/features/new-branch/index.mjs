// Feature "new-branch": a third button in the sidebar's Search row that makes a branch with an exact name,
// its worktree and a thread on it (see docs/features/new-branch.md). Two files, so two features:
//   new-branch-service  T3 Code's desktop main process: fetches the base, looks for the branch, reads
//                       worky.json's baseBranch (service.js)
//   new-branch          the main web chunk: the button, its dialog and what follows (client.js)
// The button is only added with the service: without it nothing could be checked before a branch is made.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { createPlainFiles } from "../../plain-files.js";
import { createQuickActionsStore } from "../quick-actions/store.js";
import { reviewRemindersFeature, reviewServiceFeature } from "../review-reminders/index.mjs";
import { createSetupLockStore } from "../review-reminders/setup-lock-store.js";
import { createReviewSettings } from "../review-reminders/settings-store.js";
import { createPicker } from "../settings/picker.js";
import { createProviderChoices } from "../settings/provider-choices.js";
import { createNewBranchClient } from "./client.js";
import { ROUTE, clientPrelude, planNewBranch, planNewBranchService, servicePrelude } from "./locate.mjs";
import { createNewBranchRules } from "./rules.js";
import { selfTestNewBranch, selfTestNewBranchService } from "./selftest.mjs";
import { createNewBranchService } from "./service.js";

export async function buildNewBranchPatch(source, { archive, notes } = {}) {
  const plan = planNewBranch(source, { archive, notes });
  const prelude = clientPrelude(
    plan.bindings,
    {
      client: createNewBranchClient.toString(),
      flags: createFeatureFlags.toString(),
      rules: createNewBranchRules.toString(),
      actions: createQuickActionsStore.toString(),
      picker: createPicker.toString(),
      lockStore: createSetupLockStore.toString(),
      choices: createProviderChoices.toString(),
      reviewSettings: createReviewSettings.toString(),
    },
    { route: ROUTE },
  );
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTestNewBranch(code, plan);
  return { code, plan, report, warnings: plan.warnings };
}

export async function buildNewBranchServicePatch(source, { notes } = {}) {
  const plan = planNewBranchService(source, { notes });
  const prelude = servicePrelude({
    serviceSource: createNewBranchService.toString(),
    rulesSource: createNewBranchRules.toString(),
    plainFilesSource: createPlainFiles.toString(),
    config: { route: ROUTE },
  });
  const code = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: prelude }]);
  parseModule(code);
  const report = await selfTestNewBranchService(code);
  return { code, plan, report };
}

export const newBranchServiceFeature = {
  id: "new-branch-service",
  title: "New branch: git and worky.json (main process)",
  findTarget: reviewServiceFeature.findTarget,
  build: (source, context) => buildNewBranchServicePatch(source, context),
};

export const newBranchFeature = {
  id: "new-branch",
  title: "New branch button in the sidebar",
  findTarget: reviewRemindersFeature.findTarget,
  build: (source, context = {}) => {
    if (!context.built?.includes("new-branch-service"))
      throw new Error("locate: the main process part of New branch was not added");
    return buildNewBranchPatch(source, context);
  },
};
