// Feature "review-setup-lock": a thread a Reviews or My PRs click just made is locked while its
// setup script runs (see setup-lock.js and setup-lock-store.js). It patches T3 Code's chat chunk,
// the one with the composer, found by structure (see src/ast.mjs):
//   chat view   the component destructuring { environmentId, threadId, routeKind } from its props
//   setup hook  in it, `{ ..., isPreparingWorktree, blocksSend, ... } = H({ ..., threadRef, ... })`,
//               T3's worktree-setup hook: wrapped with useSetup (required)
//   banners     in it, the composer's props `{ ..., sendDisabledReason, bannerItems: X, ... }`:
//               X wrapped with banners (required)
//   voice       in the composer (the function reading <props>.bannerItems), its voice input state
//               `S = H({ acceptsAudio, ... })` with S.freezesEditor read: wrapped with speech
//               (optional: without it the banner shows and sending is off, but typing isn't)
// Throws "locate: ..." when a required one isn't found; the feature is then skipped, and Review
// reminders works as without it (a new thread opens unlocked).
import {
  afterImports,
  applyEdits,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  isShadowed,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";
import assert from "node:assert/strict";
import vm from "node:vm";
import { findClientChunk } from "../assets.mjs";
import { createSetupLockClient } from "./setup-lock.js";
import { createSetupLockStore } from "./setup-lock-store.js";

export const LOCK = "__t3xSetupLock";
export const STORE = "__t3xSetupLockStore";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};
const keysOf = (pattern) =>
  pattern?.type === "ObjectPattern" ? pattern.properties.filter((p) => p.type === "Property").map(propertyKey) : [];
const objectKeys = (node) =>
  node?.type === "ObjectExpression" ? node.properties.filter((p) => p.type === "Property").map(propertyKey) : [];

export function planSetupLock(source) {
  const ast = parseModule(source);
  const views = [];
  const hooks = [];
  const bannerSites = [];
  const voices = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "VariableDeclarator") {
      const keys = keysOf(node.id);
      // { environmentId: o, threadId: s, routeKind: c } = e   (the chat view's props)
      if (keys.includes("environmentId") && keys.includes("threadId") && keys.includes("routeKind")) {
        const prop = (key) => node.id.properties.find((p) => p.type === "Property" && propertyKey(p) === key)?.value;
        const fn = ancestors.findLast(isFunction);
        if (fn && isIdentifier(prop("environmentId")) && isIdentifier(prop("threadId")))
          views.push({ fn, environmentId: prop("environmentId").name, threadId: prop("threadId").name });
      }
      if (
        keys.includes("blocksSend") &&
        keys.includes("isPreparingWorktree") &&
        node.init?.type === "CallExpression" &&
        node.init.arguments.length === 1 &&
        getProperty(node.init.arguments[0], "threadRef")
      )
        hooks.push({ init: node.init, ancestors: [...ancestors] });
      // S = H({ acceptsAudio, ... })
      if (
        isIdentifier(node.id) &&
        node.init?.type === "CallExpression" &&
        objectKeys(node.init.arguments[0]).includes("acceptsAudio")
      )
        voices.push({ name: node.id.name, init: node.init, ancestors: [...ancestors] });
      return;
    }
    if (node.type === "Property" && propertyKey(node) === "bannerItems") {
      const object = ancestors.at(-2);
      if (object?.type === "ObjectExpression" && objectKeys(object).includes("sendDisabledReason"))
        bannerSites.push({ value: node.value, ancestors: [...ancestors] });
    }
  });

  if (hooks.length !== 1)
    fail(`T3's worktree-setup hook ({ blocksSend } = H({ threadRef })) found ${hooks.length}x (need 1)`);
  const hook = hooks[0];
  const view = views.find((v) => hook.ancestors.includes(v.fn));
  if (!view) fail("the chat view's { environmentId, threadId } not found around T3's worktree-setup hook");
  const inScope = (ancestors) =>
    ancestors.includes(view.fn) &&
    // The view's own names, not others of the same name in between.
    ![view.environmentId, view.threadId].some((name) =>
      isShadowed(name, ancestors.slice(ancestors.indexOf(view.fn) + 1)),
    );
  if (!inScope(hook.ancestors)) fail("the chat view's names are shadowed at T3's worktree-setup hook");
  const banners = bannerSites.filter((b) => inScope(b.ancestors));
  if (banners.length !== 1)
    fail(`the composer's banners (bannerItems with sendDisabledReason) found ${banners.length}x (need 1)`);
  const args = `,${view.environmentId},${view.threadId})`;
  const edits = [
    { start: hook.init.start, end: hook.init.start, text: `${LOCK}.useSetup(` },
    { start: hook.init.end, end: hook.init.end, text: args },
    { start: banners[0].value.start, end: banners[0].value.start, text: `${LOCK}.banners(` },
    { start: banners[0].value.end, end: banners[0].value.end, text: args },
  ];

  // The composer: the function reading <its first parameter>.bannerItems, with the voice state.
  let voice = null;
  const found = [];
  for (const v of voices) {
    const fn = v.ancestors.findLast(isFunction);
    const param = fn?.params[0];
    if (!isIdentifier(param) || isShadowed(param.name, v.ancestors.slice(v.ancestors.indexOf(fn) + 1))) continue;
    let reads = 0;
    let frozen = 0;
    walk.full(fn.body, (n) => {
      if (isMember(n, "bannerItems") && isIdentifier(n.object, param.name)) reads++;
      if (isMember(n, "freezesEditor") && isIdentifier(n.object, v.name)) frozen++;
    });
    if (reads > 0 && frozen > 0) found.push({ ...v, param: param.name });
  }
  if (found.length === 1) {
    voice = found[0];
    edits.push(
      { start: voice.init.start, end: voice.init.start, text: `${LOCK}.speech(` },
      { start: voice.init.end, end: voice.init.end, text: `,${voice.param}.bannerItems)` },
    );
  }
  const bindings = { React: reactNamespace(ast), jsx: jsxNamespace(ast) };
  if (!bindings.React || !bindings.jsx) fail("React bindings not found");
  return { edits, bindings, voice: Boolean(voice), voiceCount: found.length };
}

// The module-level namespaces of React (x.useState) and of its JSX runtime ((0,x.jsx)(...)).
function reactNamespace(ast) {
  const counts = new Map();
  walk.simple(ast, {
    MemberExpression(node) {
      if (!node.computed && isIdentifier(node.object) && node.property.name === "useSyncExternalStore")
        counts.set(node.object.name, (counts.get(node.object.name) ?? 0) + 1);
    },
  });
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
function jsxNamespace(ast) {
  const counts = new Map();
  walk.simple(ast, {
    CallExpression(node) {
      const c = node.callee;
      if (
        c.type === "SequenceExpression" &&
        isMember(c.expressions.at(-1), "jsx") &&
        isIdentifier(c.expressions.at(-1).object)
      )
        counts.set(c.expressions.at(-1).object.name, (counts.get(c.expressions.at(-1).object.name) ?? 0) + 1);
    },
  });
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function setupLockPrelude(bindings) {
  return (
    `\nvar ${STORE}=(globalThis.${STORE}??=(${createSetupLockStore.toString()})());` +
    `var ${LOCK}=(${createSetupLockClient.toString()})(()=>({get React(){return ${bindings.React}},` +
    `get jsx(){return ${bindings.jsx}.jsx}}),${STORE});\n`
  );
}

// The patched chunk's own helpers, run with a stand-in React: locked, sending is off, the banner
// shows with "Use now", the editor is frozen; "Use now" unlocks and tells the sidebar.
export function selfTestSetupLock(code, plan) {
  const report = [];
  // The wrapped sites, as emitted.
  const name = "[\\p{ID_Continue}$]+"; // minified names, also non-ASCII ones
  assert.match(code, new RegExp(`${LOCK}\\.useSetup\\([\\s\\S]{1,2000}?,${name},${name}\\)`, "u"));
  assert.match(code, new RegExp(`bannerItems:${LOCK}\\.banners\\(`));
  if (plan.voice) assert.match(code, new RegExp(`${LOCK}\\.speech\\([\\s\\S]{1,4000}?,${name}\\.bannerItems\\)`, "u"));
  report.push(`emitted code: ${plan.voice ? 3 : 2} call sites wrapped`);

  const prelude = setupLockPrelude({ React: "R", jsx: "J" });
  let subscribed = 0;
  const sandbox = {
    globalThis: {},
    R: { useSyncExternalStore: (subscribe, get) => (subscribed++, get()) },
    J: { jsx: (type, props) => ({ type, props }) },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`${prelude};this.lock=${LOCK};this.store=${STORE};`, sandbox);
  const { lock, store } = sandbox;
  const result = { blocksSend: false, isPreparingWorktree: false };
  assert.equal(lock.useSetup(result, "local", "t1"), result, "unlocked: T3's own result");
  assert.equal(subscribed, 1, "subscribed every render");
  let released = 0;
  store.set({ threadId: "t1", environmentId: "local", text: "Running setup…", onRelease: () => released++ });
  assert.equal(lock.useSetup(result, "local", "t1").blocksSend, true, "sending is off");
  assert.equal(lock.useSetup(result, "local", "t2"), result, "other threads aren't");
  const items = lock.banners([], "local", "t1");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Running setup…");
  const speech = { freezesEditor: false, blocksSubmission: false };
  assert.equal(lock.speech(speech, items).freezesEditor, true, "the editor is frozen");
  assert.equal(lock.speech(speech, []), speech);
  items[0].actions.props.onClick({});
  assert.equal(released, 1, "Use now tells the sidebar");
  assert.equal(lock.banners([], "local", "t1").length, 0, "and unlocks");
  assert.equal(globalThis[STORE], undefined, "nothing left behind here");
  report.push(plan.voice ? "lock: ok" : "lock: banner and send only (the composer's voice state was not found)");
  return report;
}

// The chat chunk: the one with the composer (and the thread details panel).
const isChatChunk = (source) =>
  source.includes("data-chat-composer-form") && source.includes("bannerItems") && source.includes("blocksSend");

export async function buildSetupLockPatch(source) {
  const plan = planSetupLock(source);
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: setupLockPrelude(plan.bindings) }]);
  parseModule(code); // throws on a syntax error
  const report = selfTestSetupLock(code, plan);
  if (!plan.voice) report.push(`without the editor freeze (voice state found ${plan.voiceCount}x)`);
  return { code, plan, report };
}

export const reviewSetupLockFeature = {
  id: "review-setup-lock",
  title: "Review reminders: a new thread is locked while its setup script runs",
  findTarget: (archive) => findClientChunk(archive, "the composer", isChatChunk),
  build: (source) => buildSetupLockPatch(source),
};
