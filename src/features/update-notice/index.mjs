// Features "update-service" and "update-notice": tell the user about a newer t3code-extras release
// in T3 Code's sidebar, and install it when they click Update. Two files, so two features:
//   update-service  T3 Code's desktop main process (main.cjs): checks GitHub and installs (service.js)
//   update-notice   the sidebar's update widget in the main web chunk: the indicator and its dialog
// Either one alone shows nothing (the notice gets no answer), and T3 Code works as before.
import { afterImports, applyEdits, parseModule } from "../../ast.mjs";
import { build } from "../../build-info.mjs";
import { createFeatureFlags } from "../../client/feature-flags.js";
import { REPOSITORY } from "../../repository.mjs";
import { findClientChunk } from "../assets.mjs";
import { createUpdateNoticeClient } from "./client.js";
import {
  CHECKED_EVENT,
  OPEN_EVENT,
  ROUTE,
  clientPrelude,
  planUpdateNotice,
  planUpdateService,
  servicePrelude,
} from "./locate.mjs";
import { createUpdateService } from "./service.js";
import { createToolConfig } from "../../tool-config.js";
import { selfTestNotice, selfTestService } from "./selftest.mjs";

// The main web chunk: the one with the sidebar's update widget.
const isSidebarChunk = (source) => source.includes("data-sidebar-update") && source.includes("alert-dialog-popup");

export async function buildUpdateNoticePatch(source) {
  const plan = planUpdateNotice(source);
  const prelude = clientPrelude(plan.bindings, {
    clientSource: createUpdateNoticeClient.toString(),
    featureFlagsSource: createFeatureFlags.toString(),
    config: { repository: REPOSITORY, openEvent: OPEN_EVENT, checkedEvent: CHECKED_EVENT },
  });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: prelude }]);
  parseModule(code); // throws on a syntax error
  const report = await selfTestNotice(code, plan);
  return { code, plan, report };
}

export async function buildUpdateServicePatch(source, { version = build.version } = {}) {
  if (!version) throw new Error("this build of t3code-extras does not know its version");
  const plan = planUpdateService(source);
  const prelude = servicePrelude({
    serviceSource: createUpdateService.toString(),
    toolConfigSource: createToolConfig.toString(),
    config: { repository: REPOSITORY, version, route: ROUTE },
  });
  const code = applyEdits(source, [...plan.edits, { start: plan.at, end: plan.at, text: prelude }]);
  parseModule(code);
  const report = await selfTestService(code, { version });
  return { code, plan, report };
}

// The desktop main process: the script package.json starts, or the one it loads, that registers
// the app protocol.
export function findMainProcessScript(archive) {
  const entry = JSON.parse(archive.readText("package.json")).main;
  if (typeof entry !== "string") throw new Error("package.json names no main script");
  const dir = entry.split("/").slice(0, -1).join("/");
  const hits = archive
    .list(dir)
    .filter((name) => /\.c?js$/.test(name))
    .map((name) => `${dir}/${name}`)
    .filter((relPath) => archive.readText(relPath).includes("protocol.handle("));
  if (hits.length !== 1)
    throw new Error(`the app protocol's handler found in ${hits.length} main-process files (need 1)`);
  return hits[0];
}

export const updateServiceFeature = {
  id: "update-service",
  title: "Update check and install for t3code-extras (main process)",
  findTarget: findMainProcessScript,
  build: (source) => buildUpdateServicePatch(source),
};

export const updateNoticeFeature = {
  id: "update-notice",
  title: "t3code-extras update notice in the sidebar",
  findTarget: (archive) => findClientChunk(archive, "the sidebar's update widget", isSidebarChunk),
  build: (source) => buildUpdateNoticePatch(source),
};
