// Feature "usage": per-account numbers and custom time ranges on the Usage page.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { SERVER_DIST, findClientChunk } from "../assets.mjs";
import { createUsageClient } from "./client.js";
import { clientPrelude, planUsagePatch } from "./locate.mjs";
import { selfTest } from "./selftest.mjs";

// The Usage page chunk: it holds the merge function ("serverBehind", contractMismatches) and the
// chart's "... by provider" label.
const isUsageChunk = (source) =>
  source.includes("serverBehind") && source.includes("contractMismatches") && source.includes(" by provider");

// T3 Code's server bundle, which contains the usage aggregator used for the real-data self-test.
export function serverSourceOf(archive) {
  for (const name of archive.list(SERVER_DIST).filter((n) => /\.m?js$/.test(n))) {
    const source = archive.readText(`${SERVER_DIST}/${name}`);
    if (source.includes("// src/usage/usagePricing.ts")) return source;
  }
  return null;
}

export function buildUsagePatch(source, { serverSource: server = null } = {}) {
  const plan = planUsagePatch(source);
  const prelude = clientPrelude(plan.bindings, {
    usageClientSource: createUsageClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const { report, realData, rangesWithData } = selfTest(code, plan, { serverSource: server });
  const located = Object.keys(plan.parts).filter((part) => plan.parts[part]);
  const skipped = Object.entries(plan.skipped).map(([part, reason]) => `${part} skipped (${reason})`);
  return {
    code,
    plan,
    realData,
    rangesWithData,
    report: [`parts: ${located.join(", ")}`, ...skipped, ...plan.warnings.map((w) => `warning: ${w}`), ...report],
  };
}

export const usageFeature = {
  id: "usage",
  title: "Per-account usage and time ranges",
  findTarget: (archive) => findClientChunk(archive, "the Usage page", isUsageChunk),
  build: (source, { archive }) => buildUsagePatch(source, { serverSource: serverSourceOf(archive) }),
};
