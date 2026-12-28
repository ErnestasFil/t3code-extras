// Features "usage-projects-service" and "usage-projects": usage by project, by kind of work and by thread
// on the Usage page (see docs/features/usage-by-project.md). Two files, so two features:
//   usage-projects-service  T3 Code's server: splits its usage count by thread when our page asks (service.js)
//   usage-projects          the Usage page, after "usage": the project menu, the list, the chart and the
//                           page of one project (client.js)
// The page alone says that the usage can't be split; T3 Code works as before without either.
import { applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { createPicker } from "../settings/picker.js";
import { usageFeature } from "../usage/index.mjs";
import { createUsageProjectsClient } from "./client.js";
import { createKinds } from "./kinds.js";
import { planUsageProjects, projectsPrelude } from "./locate.mjs";
import { MARKER, SERVICE, VERSION, findUsageServer, planUsageServer, serverPrelude } from "./locate-service.mjs";
import { selfTestClient, selfTestService } from "./selftest.mjs";
import { createUsageShares } from "./service.js";
import { createUsageSplit } from "./split.js";

export async function buildUsageServicePatch(source, { notes = [] } = {}) {
  const plan = planUsageServer(source, { notes });
  const prelude = serverPrelude(createUsageShares.toString());
  const code = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTestService(code, SERVICE);
  const warnings =
    plan.kept === 2 ? [] : ["T3 Code's kept usage summaries were not all found: it may count usage again more often"];
  return { code, plan, report, warnings };
}

export const usageProjectsServiceFeature = {
  id: "usage-projects-service",
  title: "Usage by project (server)",
  findTarget: findUsageServer,
  build: buildUsageServicePatch,
};

export function buildUsageProjectsPatch(source, { notes = [] } = {}) {
  const plan = planUsageProjects(source, { notes });
  const prelude = projectsPrelude(plan.bindings, {
    clientSource: createUsageProjectsClient.toString(),
    flagsSource: createFeatureFlags.toString(),
    splitCall: `(${createUsageSplit.toString()})(${JSON.stringify({ marker: MARKER, version: VERSION })})`,
    kindsSource: createKinds.toString(),
    pickerSource: createPicker.toString(),
  });
  const code = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  return { code, plan, report: selfTestClient(code, plan), warnings: plan.warnings };
}

export const usageProjectsFeature = {
  id: "usage-projects",
  title: "Usage by project",
  findTarget: usageFeature.findTarget,
  build: (source, { built, notes }) => {
    if (built && !built.includes("usage")) throw new Error("needs the feature usage, which was skipped");
    return buildUsageProjectsPatch(source, { notes });
  },
};
