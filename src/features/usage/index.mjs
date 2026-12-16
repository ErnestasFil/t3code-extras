// Feature "usage": per-account numbers and custom time ranges on the Usage page.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { CLIENT_ASSETS, SERVER_DIST, findClientChunk } from "../assets.mjs";
import { createUsageClient } from "./client.js";
import { clientPrelude, planUsagePatch } from "./locate.mjs";
import { selfTest } from "./selftest.mjs";

// The Usage page chunk: its status line mentions "serverBehind" and its chart has the
// "... by provider" label. (Since 0.1.14 the merge function itself is in a shared chunk.)
const isUsageChunk = (source) => source.includes("serverBehind") && source.includes(" by provider");

// Reads a chunk the Usage chunk imports ("./name-hash.js"), or null when it isn't a client asset.
export const importReader = (archive) => (specifier) => {
  const name = specifier.match(/^\.\/([\w.-]+\.js)$/)?.[1];
  if (!name) return null;
  try {
    return archive.readText(`${CLIENT_ASSETS}/${name}`);
  } catch {
    return null;
  }
};

// T3 Code's server bundle, which contains the usage aggregator used for the real-data self-test.
export function serverSourceOf(archive) {
  for (const name of archive.list(SERVER_DIST).filter((n) => /\.m?js$/.test(n))) {
    const source = archive.readText(`${SERVER_DIST}/${name}`);
    if (source.includes("// src/usage/usagePricing.ts")) return source;
  }
  return null;
}

export function buildUsagePatch(source, { serverSource: server = null, readImport } = {}) {
  const plan = planUsagePatch(source, { readImport });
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
  build: (source, { archive }) =>
    buildUsagePatch(source, { serverSource: serverSourceOf(archive), readImport: importReader(archive) }),
};
