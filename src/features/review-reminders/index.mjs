// Features "review-service" and "review-reminders": Worky-style review time in T3 Code's sidebar
// (see docs/features/review-reminders.md). Two files, so two features:
//   review-service    T3 Code's desktop main process (main.cjs): worky.json, branches, Worky's
//                     working hours and the GitHub CLI (service.js)
//   review-reminders  the main web chunk: "Reviews" and "My PRs" at the top of the sidebar, under
//                     Search (client.js), with pop-ups
// Either one alone shows nothing (the section gets no answer), and T3 Code works as before.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { createPlainFiles } from "../../plain-files.js";
import { findChunkByClues } from "../assets.mjs";
import { agree } from "../lookups.mjs";
import { createReviewRemindersClient } from "./client.js";
import {
  ROUTE,
  clientPrelude,
  planCheckoutOptions,
  planPrepareMutation,
  planReasoningTest,
  planReviewReminders,
  planReviewService,
  planSetupWatch,
  servicePrelude,
} from "./locate.mjs";
import { planDraftRowTitle } from "./draft-title.mjs";
import { createReviewRules } from "./rules.js";
import { createSetupLockStore } from "./setup-lock-store.js";
import { selfTestReviewService, selfTestReviews } from "./selftest.mjs";
import { createReviewService } from "./service.js";
import { createProviderChoices } from "../settings/provider-choices.js";
import { createReviewSettings } from "./settings-store.js";
import { createReviewViews } from "./views.js";

// The main web chunk: the one with the sidebar.
const sidebarClues = {
  "its search field": (source) => source.includes("searchInputRef"),
  "its fixed header": (source) => source.includes("fixedHeader:"),
  "its threads": (source) => source.includes("activeThreads:"),
};

// The desktop main process: the script package.json starts, or one next to it, that serves the app's pages.
function findAppProtocolScript(archive, notes) {
  const entry = JSON.parse(archive.readText("package.json")).main;
  if (typeof entry !== "string") throw new Error("package.json names no main script");
  const dir = entry.split("/").slice(0, -1).join("/");
  const scripts = archive
    .list(dir)
    .filter((name) => /\.c?js$/.test(name))
    .map((name) => ({ relPath: `${dir}/${name}`, source: archive.readText(`${dir}/${name}`) }));
  const having = (text) => scripts.filter(({ source }) => source.includes(text)).map(({ relPath }) => relPath);
  return agree(
    "the main-process file with the app protocol",
    {
      "protocol.handle": having("protocol.handle("),
      "protocol.unhandle": having("protocol.unhandle("),
      registerSchemesAsPrivileged: having("registerSchemesAsPrivileged("),
    },
    notes,
  );
}

export async function buildReviewRemindersPatch(source, context = {}) {
  const plan = planReviewReminders(source, { notes: context.notes });
  // What a user would notice missing: shown by `plan`, `apply` and `status` (see patcher.mjs).
  const warnings = [];
  // T3's pull request checkout: made in the main chunk by older builds, else in a chunk of its own.
  if (!plan.bindings.mutation)
    try {
      if (!plan.bindings.hook) throw new Error("locate: T3's mutation hook not found");
      if (!context.archive) throw new Error("locate: T3's other chunks weren't looked at");
      const prepare = planPrepareMutation(context.archive, source, context.notes);
      plan.edits.push(...prepare.edits);
      plan.bindings.mutation = prepare.mutation;
    } catch (error) {
      warnings.push(
        `T3's pull request checkout was not found (${error.message}): a click on a pull request without a thread makes a worktree on a new branch from its head branch, not on the branch itself`,
      );
    }
  if (!plan.bindings.threadCommands)
    warnings.push("T3's Rename thread was not found: a new thread doesn't get the pull request's title");
  // T3's own checkout options (serialised per folder, branch state refreshed after), when found.
  let checkoutNote = null;
  if (plan.bindings.mutation && context.archive)
    try {
      const options = planCheckoutOptions(context.archive, source);
      plan.edits.push(...options.edits);
      plan.bindings.checkout = options.checkout;
    } catch (error) {
      checkoutNote = `checkout: serialised here (${error.message})`;
    }
  // T3's terminal metadata, to unlock a new thread once its setup script is done.
  let setupNote = null;
  if (plan.bindings.mutation && context.archive)
    try {
      const watch = planSetupWatch(context.archive, source);
      plan.edits.push(...watch.edits);
      plan.bindings.setupWatch = watch.setupWatch;
    } catch (error) {
      setupNote = `setup: unlocked right after the checkout (${error.message})`;
    }
  // T3's reasoning levels, to choose one next to the provider.
  let reasoningNote = null;
  if (plan.bindings.providers)
    try {
      if (!context.archive) throw new Error("locate: T3's other chunks weren't looked at");
      const reasoning = planReasoningTest(context.archive, source, context.notes);
      plan.edits.push(...reasoning.edits);
      plan.bindings.isReasoning = reasoning.isReasoning;
    } catch (error) {
      reasoningNote = `reasoning: new threads get the level T3 Code picks (${error.message})`;
    }
  // T3's own thread status, for the rows, and the sidebar's threads as they change.
  const stateNote = !plan.bindings.threadStatus
    ? 'thread state: rows only say "thread" (T3\'s thread status not found)'
    : plan.live
      ? null
      : "thread state: follows T3's list only (the end of the sidebar's component not found)";
  const scrollNote = plan.inPlace
    ? null
    : `scroll: T3's list scrolls to a thread opened from a row (${plan.inPlaceNote})`;
  // T3's draft row: a draft made from a row shows the pull request's title (draft-title.mjs).
  let rowNote = null;
  try {
    plan.edits.push(...planDraftRowTitle(source).edits);
    plan.draftRow = true;
  } catch (error) {
    rowNote = `draft row: T3's own label until the thread exists (${error.message})`;
  }
  const prelude = clientPrelude(plan.bindings, {
    clientSource: createReviewRemindersClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
    settingsSource: createReviewSettings.toString(),
    rulesSource: createReviewRules.toString(),
    viewsSource: createReviewViews.toString(),
    lockStoreSource: createSetupLockStore.toString(),
    choicesSource: createProviderChoices.toString(),
    config: { route: ROUTE },
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTestReviews(code, plan);
  const missing = ["draftStore", "toasts", "mutation"].filter((key) => !plan.bindings[key]);
  if (missing.length) report.push(`without ${missing.join(", ")}: the closest fallback is used`);
  if (checkoutNote) report.push(checkoutNote);
  if (setupNote) report.push(setupNote);
  if (stateNote) report.push(stateNote);
  if (scrollNote) report.push(scrollNote);
  if (rowNote) report.push(rowNote);
  if (!plan.bindings.providers || !plan.bindings.draftStore)
    report.push("provider: new threads get T3's default (T3's provider list not found)");
  if (reasoningNote) report.push(reasoningNote);
  return { code, plan, report, warnings };
}

export async function buildReviewServicePatch(source, { notes } = {}) {
  const plan = planReviewService(source, { notes });
  const prelude = servicePrelude({
    serviceSource: createReviewService.toString(),
    rulesSource: createReviewRules.toString(),
    plainFilesSource: createPlainFiles.toString(),
    config: { route: ROUTE },
  });
  const code = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: prelude }]);
  parseModule(code);
  const report = await selfTestReviewService(code);
  return { code, plan, report };
}

export const reviewServiceFeature = {
  id: "review-service",
  title: "Review reminders: worky.json, working hours and GitHub (main process)",
  findTarget: findAppProtocolScript,
  build: (source, context) => buildReviewServicePatch(source, context),
};

export const reviewRemindersFeature = {
  id: "review-reminders",
  title: "Review reminders and My PRs in the sidebar",
  findTarget: (archive, notes) => findChunkByClues(archive, "the sidebar", sidebarClues, notes),
  build: (source, context) => buildReviewRemindersPatch(source, context),
};
