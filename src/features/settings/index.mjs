// Feature "settings": the "T3 Code Extras" settings: a header with the version and tabs (Overview with
// a switch per feature, Reviews, Quick actions, Usage, Updates). The switches are those of
// src/client/feature-flags.js, which every feature already honours.
//
// They have a page of their own, Settings > T3 Code Extras, right under Labs, when "settings-route"
// and "settings-nav" (sidebar.mjs) were applied: the Labs route's component (this chunk's export)
// draws the page on that route, and the Labs page gets a row leading there. Otherwise they sit on the
// Labs page below T3's own switches, as before.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { findChunkByClues } from "../assets.mjs";
import { createSettingsClient } from "./client.js";
import { createPicker } from "./picker.js";
import { createProviderChoices } from "./provider-choices.js";
import { aboutInfo } from "./about.mjs";
import { clientPrelude, planHeader, planLabsRoute, planSettings } from "./locate.mjs";
import { EXTRAS_PATH, LABS_PATH, settingsNavFeature, settingsRouteFeatureFor, settingsRoutes } from "./sidebar.mjs";
import { selfTest } from "./selftest.mjs";
import { CHECKED_EVENT, OPEN_EVENT, ROUTE } from "../update-notice/locate.mjs";
import { createT3Fit } from "../update-notice/t3-fit.js";
import { build } from "../../build-info.mjs";
import { ROUTE as REVIEWS_ROUTE } from "../review-reminders/locate.mjs";
import { createReviewSettings } from "../review-reminders/settings-store.js";
import { createReviewViews } from "../review-reminders/views.js";
import { createReviewRules } from "../review-reminders/rules.js";
import { createQuickActionsEditor } from "../quick-actions/editor.js";
import { planProjects } from "../quick-actions/projects.mjs";
import { createQuickActionsStore } from "../quick-actions/store.js";

// One switch per feature flag. `needs` are the patches (feature ids) it takes effect through: when
// one of them was skipped for this T3 Code build, the switch shows as unavailable. When T3 Code does it by
// itself (the patches missing are all not needed), the row says that and has no switch.
export const SWITCHES = [
  {
    id: "usage-accounts",
    title: "Usage per account",
    description: "A row, a chart line and a Breakdown tab for each provider account on the Usage page.",
    needs: ["usage"],
  },
  {
    id: "usage-ranges",
    title: "Custom time ranges",
    description: "All time and Custom… (dates and hours) next to T3 Code's own periods on the Usage page.",
    needs: ["usage"],
  },
  {
    id: "usage-projects",
    title: "Usage by project",
    description:
      "Where the usage goes on the Usage page: by project, by kind of work and by thread. Worked out on this device.",
    needs: ["usage", "usage-projects", "usage-projects-service"],
  },
  {
    id: "quick-actions",
    title: "Quick actions",
    description: "Saved prompts in the thread panel that one click sends to the current thread.",
    needs: ["quick-actions"],
  },
  {
    id: "update-notice",
    title: "Update notice",
    description: "A button in the sidebar when a new t3code-extras release is out. While off, no update check is made.",
    needs: ["update-notice", "update-service"],
  },
  {
    id: "review-reminders",
    title: "Review reminders",
    description:
      "Reviews and My PRs at the top of the sidebar, for projects whose repository has a worky.json with reviewTimeHours. Uses your gh login.",
    needs: ["review-reminders", "review-service"],
  },
  {
    id: "new-branch",
    title: "New branch button",
    description:
      "A button next to Search that makes a branch with the name you type, its worktree and a thread on it, and can send a quick action once the setup is done.",
    needs: ["new-branch", "new-branch-service"],
  },
  {
    id: "pinned-drag",
    title: "Drag pinned threads",
    description:
      "Change the order of pinned threads by dragging them while the sidebar is grouped into project folders.",
    needs: ["pinned-drag"],
  },
];

// The Labs page chunk: the route's chunk (it exports `component`) with the Beta section, `id: "beta"` or
// `subsection("beta")` (see isBeta in locate.mjs).
export const isLabsChunk = (source) =>
  /(?:\bid:\s*|\(\s*)[`"']beta[`"']/.test(source) && /\bas component\b/.test(source);

// `built`: ids of the features already built for this archive (this one is built last); `notNeeded`: of
// those T3 Code does by itself.
// `buildInfo`: the t3code-extras build making the patch; the header shows its version. `archive` and
// `relPath`: where the chunk comes from, to check T3's section takes a titleAction (see planHeader).
export async function buildSettingsPatch(
  source,
  { built = [], notNeeded = [], buildInfo = build, archive, relPath, notes } = {},
) {
  const plan = planSettings(source, { archive, notes });
  // A page of its own: the sidebar entry was added (it was only added when this chunk can draw it).
  const ownPage = built.includes("settings-nav");
  const route = ownPage ? planLabsRoute(source) : null;
  // T3's projects, for the list of quick actions; without them it shows the projects by the names
  // saved with the actions.
  let projectsNote = "quick actions: listed by T3's projects";
  try {
    const projects = planProjects(archive, source);
    plan.edits.push(...projects.edits);
    plan.bindings.useProjects = projects.useProjects;
  } catch (error) {
    projectsNote = `quick actions: listed without T3's projects (${error.message})`;
  }
  const header = planHeader(source, plan.bindings.Section, { archive, relPath });
  const about = aboutInfo(buildInfo);
  const switches = SWITCHES.map(({ needs, ...item }) => {
    const missing = needs.filter((id) => !built.includes(id));
    return {
      ...item,
      available: missing.length === 0,
      notNeeded: missing.length > 0 && missing.every((id) => notNeeded.includes(id)),
    };
  });
  const restartAvailable = built.includes("update-service");
  const reviewsAvailable = switches.some((item) => item.id === "review-reminders" && item.available);
  const updateAvailable = switches.some((item) => item.id === "update-notice" && item.available);
  const prelude = clientPrelude(plan.bindings, {
    clientSource: createSettingsClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
    // The restart setting is kept by the update service in T3's main process.
    config: {
      switches,
      restart: { route: ROUTE, available: restartAvailable },
      reviews: { route: REVIEWS_ROUTE, available: reviewsAvailable },
      about,
      update: { available: updateAvailable, openEvent: OPEN_EVENT, checkedEvent: CHECKED_EVENT },
      header: header.slot,
      page: ownPage ? { path: EXTRAS_PATH } : null,
    },
    extraSources: [
      createReviewSettings.toString(),
      createReviewViews.toString(),
      createReviewRules.toString(),
      createPicker.toString(),
      createQuickActionsStore.toString(),
      createQuickActionsEditor.toString(),
      `()=>${createT3Fit.toString()}`,
      createProviderChoices.toString(),
    ],
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [
    ...plan.edits,
    ...(route?.edits ?? []),
    { start: at, end: at, text: plan.declaration + prelude + (route?.declaration ?? "") },
  ]);
  parseModule(code); // throws on a syntax error
  const report = await selfTest(code, plan, switches, {
    restartAvailable,
    reviewsAvailable,
    about,
    updateAvailable,
    route,
  });
  report.push(projectsNote);
  report.push(
    header.slot === "titleAction"
      ? `header: ${about.label} after the title (T3's titleAction)`
      : `header: ${about.label} in the title (${header.reason})`,
  );
  report.push(
    ownPage
      ? `page: its own, Settings > T3 Code Extras (${EXTRAS_PATH}), and a row on the Labs page leading there`
      : "page: on the Labs page (the Settings sidebar entry wasn't added)",
  );
  return { code, plan: { ...plan, header, route }, report };
}

// Whether the Labs chunk can draw a page of its own: the whole patch is built and self-tested as it
// will be; throws when it can't. The route and the sidebar entry are only added when it can.
export async function checkLabsPage({ archive, built }) {
  const relPath = findLabsChunk(archive);
  const source = archive.readText(relPath);
  if (!planSettings(source, { archive }).bindings.PageWrapper)
    throw new Error("locate: T3's settings page container isn't a module binding");
  await buildSettingsPatch(source, { built: [...built, "settings-nav"], archive, relPath });
}

const findLabsChunk = (archive, notes) =>
  findChunkByClues(
    archive,
    "the Settings > Labs page",
    {
      'its section named "beta"': isLabsChunk,
      "the chunk its route loads": (source) => settingsRoutes(source).find((r) => r.path === LABS_PATH)?.file,
    },
    notes,
  );

export const settingsRouteFeature = settingsRouteFeatureFor(checkLabsPage, findLabsChunk);
export const settingsNavigationFeature = settingsNavFeature(checkLabsPage, findLabsChunk);

export const settingsFeature = {
  id: "settings",
  title: "T3 Code Extras settings (Settings > T3 Code Extras, or Settings > Labs)",
  findTarget: findLabsChunk,
  build: (source, { built, notNeeded, archive, relPath, notes }) =>
    buildSettingsPatch(source, { built, notNeeded, archive, relPath, notes }),
};
