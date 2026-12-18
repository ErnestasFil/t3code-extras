// A thread a Reviews or My PRs click makes is a T3 draft until its first message. T3's draft has no
// title of its own, so it shows the pull request's title ("#123 Title", client.js: draftTitle)
// through two small patches, both found by structure (see src/ast.mjs):
//
//   draft row     (main chunk, part of "review-reminders": planDraftRowTitle) T3's sidebar row of a
//                 draft: the component passing `{ title: m, statusLabel: <"Unsent draft">, ... }`,
//                 m its label (the composer's first line, else the label of a terminal of the
//                 thread, such as the setup script's "setup-setup"), declared `let m = p` in the
//                 component's body, the component destructuring `{ draftId: n, ... }` from its
//                 props. `let m = p` becomes `let m = __t3xReviews.useDraftTitle(n, p)`, a hook (it
//                 subscribes to the titles), so it must be in the body itself, before any return.
//                 Optional: without it the row shows T3's label until the thread exists.
//   chat header   (feature "review-draft-title") T3's builder of a draft's thread, as the chat view
//                 shows it: `F(t.environmentId, { id: e, projectId, title: <"New thread">, ... })`,
//                 e and t parameters of the builder. The title becomes
//                 `globalThis.__t3xReviewDraftTitle?.(t.environmentId, e) ?? <T3's title>`. The chat
//                 view builds it on every render.
// Throws "locate: ..." when one isn't found; that part is then skipped, and T3 shows its own title.
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  applyEdits,
  containsString,
  getProperty,
  isFunction,
  isIdentifier,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";
import { findClientChunk } from "../assets.mjs";
import { CLIENT, DRAFT_TITLE } from "./locate.mjs";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};
const keysOf = (node) =>
  node?.type === "ObjectExpression" || node?.type === "ObjectPattern"
    ? node.properties.filter((p) => p.type === "Property").map(propertyKey)
    : [];

// ---- the sidebar's draft row (main chunk)
export function planDraftRowTitle(source) {
  const ast = parseModule(source);
  const sites = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ObjectExpression") return;
    const title = getProperty(node, "title")?.value;
    const status = getProperty(node, "statusLabel")?.value;
    if (!isIdentifier(title) || !status || !containsString(status, "Unsent draft")) return;
    const fn = ancestors.findLast(isFunction);
    if (fn?.body?.type === "BlockStatement") sites.push({ fn, label: title.name });
  });
  const found = [];
  for (const { fn, label } of sites) {
    const param = fn.params[0];
    if (!isIdentifier(param)) continue;
    // Where the component may return (not in functions inside it): the hook goes before them all.
    let firstReturn = Infinity;
    walk.recursive(fn.body, null, {
      Function() {},
      ReturnStatement(node) {
        firstReturn = Math.min(firstReturn, node.start);
      },
    });
    let draftId = null;
    let declarator = null;
    for (const statement of fn.body.body) {
      const returned = statement.start > firstReturn || firstReturn < statement.end;
      if (statement.type !== "VariableDeclaration") continue;
      for (const d of statement.declarations) {
        // { draftId: n, ... } = e   (the row's props)
        if (d.id.type === "ObjectPattern" && isIdentifier(d.init, param.name)) {
          const value = d.id.properties.find((p) => p.type === "Property" && propertyKey(p) === "draftId")?.value;
          if (isIdentifier(value)) draftId = value.name;
        }
        // let m = p   (before any return, so the hook runs on every render)
        if (isIdentifier(d.id, label) && isIdentifier(d.init) && !returned && draftId) declarator = d;
      }
    }
    if (draftId && declarator) found.push({ draftId, init: declarator.init });
  }
  if (found.length !== 1)
    fail(
      `T3's draft row ({ title, statusLabel: "Unsent draft" } with { draftId } props) found ${found.length}x (need 1)`,
    );
  const { draftId, init } = found[0];
  return {
    edits: [
      { start: init.start, end: init.start, text: `${CLIENT}.useDraftTitle(${draftId},` },
      { start: init.end, end: init.end, text: ")" },
    ],
    draftId,
  };
}

// ---- the chat header's draft thread (its builder's chunk)
export function headerTitle(environmentId, id, original) {
  return `(globalThis.${DRAFT_TITLE}?.(${environmentId},${id})??${original})`;
}

export function planDraftHeaderTitle(source) {
  const ast = parseModule(source);
  const found = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ObjectExpression") return;
    const keys = keysOf(node);
    if (!["id", "projectId", "title", "modelSelection", "runtimeMode"].every((k) => keys.includes(k))) return;
    const title = getProperty(node, "title").value;
    if (!containsString(title, "New thread")) return;
    const id = getProperty(node, "id").value;
    const call = ancestors.at(-2);
    if (call?.type !== "CallExpression" || call.arguments.length !== 2 || call.arguments[1] !== node) return;
    const env = call.arguments[0];
    if (env.type !== "MemberExpression" || env.computed || env.property.name !== "environmentId") return;
    if (!isIdentifier(env.object) || !isIdentifier(id)) return;
    const fn = ancestors.findLast(isFunction);
    const params = (fn?.params ?? []).map((p) => (p.type === "AssignmentPattern" ? p.left : p));
    const isParam = (name) => params.some((p) => isIdentifier(p, name));
    if (!isParam(id.name) || !isParam(env.object.name)) return;
    found.push({ title, environmentId: `${env.object.name}.environmentId`, id: id.name });
  });
  if (found.length !== 1)
    fail(
      `T3's draft thread builder (F(t.environmentId, { id, title: "New thread", ... })) found ${found.length}x (need 1)`,
    );
  const { title, environmentId, id } = found[0];
  return {
    edits: [
      {
        start: title.start,
        end: title.end,
        text: headerTitle(environmentId, id, source.slice(title.start, title.end)),
      },
    ],
    environmentId,
    id,
  };
}

// The emitted title: the pull request's when the Reviews client has one for this draft's thread,
// T3's otherwise (also without the Reviews client, or when it throws nothing but returns null).
export function selfTestDraftHeaderTitle(code, plan) {
  const name = DRAFT_TITLE.replace(/\$/g, "\\$");
  assert.equal(code.split(`globalThis.${DRAFT_TITLE}?.(`).length - 1, 1, "one title wrapped");
  assert.match(code, new RegExp(`title:\\(globalThis\\.${name}\\?\\.\\(${plan.environmentId.replace(".", "\\.")},`));
  const expression = headerTitle("t.environmentId", "e", "`New thread`");
  const run = (host) => {
    const sandbox = { t: { environmentId: "local" }, e: "thread-new", ...host };
    sandbox.globalThis = sandbox;
    return vm.runInNewContext(expression, sandbox);
  };
  assert.equal(run({}), "New thread", "without the Reviews client: T3's title");
  const asked = [];
  const titled = {
    [DRAFT_TITLE]: (env, id) => (asked.push([env, id]), id === "thread-new" ? "#412 Fix checkout rounding" : null),
  };
  assert.equal(run(titled), "#412 Fix checkout rounding");
  assert.deepEqual(asked, [["local", "thread-new"]]);
  assert.equal(run({ [DRAFT_TITLE]: () => null }), "New thread", "another draft: T3's title");
  return ["header: a draft from a row shows the pull request's title"];
}

// The chunk with T3's builder of a draft's thread (its "New thread" title).
const isDraftThreadChunk = (source) =>
  source.includes("`New thread`") && source.includes("activeProviderThreadId:") && source.includes("projectId:");

export async function buildDraftHeaderTitlePatch(source) {
  const plan = planDraftHeaderTitle(source);
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  const report = selfTestDraftHeaderTitle(code, plan);
  return { code, plan, report };
}

export const reviewDraftTitleFeature = {
  id: "review-draft-title",
  title: "Review reminders: a new thread's draft shows the pull request's title",
  findTarget: (archive) => findClientChunk(archive, "the draft thread builder", isDraftThreadChunk),
  build: (source) => buildDraftHeaderTitlePatch(source),
};
