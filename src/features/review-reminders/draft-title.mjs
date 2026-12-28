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
//                 known by that title and by the fields of a whole thread (BUILT). The title becomes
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
  isMember,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";
import { findChunkByClues } from "../assets.mjs";
import { agree, hasMost } from "../lookups.mjs";
import { CLIENT, DRAFT_TITLE } from "./locate.mjs";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};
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

const BUILT = [
  "projectId",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "activeProviderThreadId",
  "lineage",
  "forkedFrom",
  "createdBy",
  "creationSource",
  "latestRunId",
];
export function planDraftHeaderTitle(source, { notes } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const untitled = [];
  const whole = [];
  const environments = new Map();
  // `t` or `t.environmentId`: reading it again changes nothing.
  const plain = (node) => isIdentifier(node) || (isMember(node, node?.property?.name) && plain(node.object));
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ObjectExpression") return;
    const title = getProperty(node, "title")?.value;
    if (!title || !plain(getProperty(node, "id")?.value)) return;
    // Its environment: F(t.environmentId, { ... }), or named in the object itself.
    const call = ancestors.at(-2);
    const first = call?.type === "CallExpression" && call.arguments[1] === node ? call.arguments[0] : null;
    const environment = isMember(first, "environmentId") ? first : getProperty(node, "environmentId")?.value;
    if (!plain(environment)) return;
    environments.set(node, environment);
    if (containsString(title, "New thread") && getProperty(node, "projectId")) untitled.push(node);
    if (hasMost(node, BUILT)) whole.push(node);
  });
  const thread = agree(
    "T3's draft thread builder",
    { 'its title "New thread"': untitled, "the fields of a whole thread": whole },
    notes,
  );
  const title = getProperty(thread, "title").value;
  const environmentId = text(environments.get(thread));
  const id = text(getProperty(thread, "id").value);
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
  assert.match(
    code,
    new RegExp(`title:\\(globalThis\\.${name}\\?\\.\\(${plan.environmentId.replace(/[.$]/g, "\\$&")},`),
  );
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

// The chunk with T3's builder of a draft's thread.
const draftThreadClues = {
  'its title "New thread"': (source) => /title:[^,{}]{0,40}[`"']New thread[`"']/.test(source),
  "a whole thread without a provider's": (source) => /activeProviderThreadId:null,lineage:/.test(source),
  "its model from the project": (source) =>
    /providerInstanceId:([\w$]+)\.instanceId,modelSelection:/.test(source) ||
    /\([\w$]+\.environmentId,\{id:[\w$]+,projectId:/.test(source),
};

export async function buildDraftHeaderTitlePatch(source, { notes } = {}) {
  const plan = planDraftHeaderTitle(source, { notes });
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  const report = selfTestDraftHeaderTitle(code, plan);
  return { code, plan, report };
}

export const reviewDraftTitleFeature = {
  id: "review-draft-title",
  title: "Review reminders: a new thread's draft shows the pull request's title",
  findTarget: (archive, notes) => findChunkByClues(archive, "the draft thread builder", draftThreadClues, notes),
  build: (source, context) => buildDraftHeaderTitlePatch(source, context),
};
