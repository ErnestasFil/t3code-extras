// Finds where "New branch" goes, and T3 Code's own parts it uses (see src/ast.mjs for the approach).
//
// T3 Code's main web chunk, the one with the sidebar (planNewBranch):
//   button      the row with T3's search field: the component that takes hasProjects, projectScope,
//               onNewThread, ... (ROW_PROPS). Our button goes into its list of buttons, right before the
//               one whose click is `onNewThread` and after `projectScope` (T3's filter button)
//   IconButton  what T3 draws that button with: { label, tooltip, disabled, onClick, children }
//   lists       the sidebar's projects and threads, router, draft store, toasts and thread commands: as
//               Review reminders finds them (planReviewReminders)
//   defaults    T3's function that gives a new draft its model, and the project settings it reads there
//               (also with the runtime mode of new threads)
// Other chunks, imported into the main one under names of our own:
//   launch      the factory of T3's mutations, for `orchestration.launchThread`
//   vcs         T3's worktree actions: worktreeSetup (how far a thread's worktree is) and createWorktree
//   dialog      T3's dialog, its text field and its button
//
// How a worktree is made: by T3's server, not here. Its launchThread call takes the strategy
// { type: "worktree", baseRef, branch, startFromOrigin }; with `branch` T3 uses that exact name (its own
// new-thread button leaves it out, and T3 makes one up), picks the folder, links the thread and runs the
// project's setup script, whose result it reports. T3's client has no button that sends a `branch`, but
// its "send first message" uses the same call.
import {
  assignedValues,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  jsxCall,
  moduleBindings,
  moduleFunctions,
  parseModule,
  propertyKey,
  scopeNames,
  stringValue,
  walk,
} from "../../ast.mjs";
import { CLIENT_ASSETS } from "../assets.mjs";
import { agree, callsOf, hasMost, only, propsOf } from "../lookups.mjs";
import {
  CLIENT as REVIEWS,
  exportsOf,
  importEdits,
  importsOf,
  planPrepareMutation,
  planReasoningTest,
  planReviewReminders,
  planReviewService,
  planSetupWatch,
} from "../review-reminders/locate.mjs";

export const CLIENT = "__t3xNewBranch";
export const SERVICE = "__t3xNewBranchService";
export const ROUTE = "/__t3code-extras/new-branch/";
export const LAUNCH_TAG = "orchestration.launchThread";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// ---------------------------------------------------------------- the button's place
const ROW_PROPS = [
  "hasProjects",
  "projectScope",
  "onNewThread",
  "newThreadDisabled",
  "searchInputRef",
  "searchQuery",
  "onSearchQueryChange",
];

function planButton(ast, moduleNames, notes) {
  const rows = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ObjectPattern" || !hasMost(node, ROW_PROPS)) return;
    const fn = ancestors.findLast(isFunction);
    if (fn) rows.push({ fn, pattern: node, ancestors: ancestors.slice(0, ancestors.indexOf(fn) + 1) });
  });
  const row = rows.length === 1 ? rows[0] : fail(`the sidebar's search row found ${rows.length}x (need 1)`);
  const local = (key) => {
    const value = row.pattern.properties.find((p) => propertyKey(p) === key)?.value;
    return isIdentifier(value) ? value.name : null;
  };
  const [click, filter] = [local("onNewThread"), local("projectScope")];

  // The lists of drawn things (`children: [a, b]`), with what each entry draws.
  const beforeClick = [];
  const afterFilter = [];
  const buttons = new Map(); // entry -> T3's button element in it
  walk.fullAncestor(row.fn.body, (node, _state, inside) => {
    if (node.type !== "ArrayExpression") return;
    const around = [...row.ancestors, ...inside];
    const uses = (entry, name) => {
      if (!name) return false;
      const values = isIdentifier(entry) ? assignedValues(entry.name, around) : [entry];
      return values.some((value) => {
        let found = false;
        // Not through other elements: those are another list's business.
        walk.recursive(value, null, {
          CallExpression(call, state, visit) {
            if (!jsxCall(call)) for (const argument of call.arguments) visit(argument, state);
          },
          Identifier(id) {
            if (id.name === name) found = true;
          },
        });
        return found;
      });
    };
    node.elements.forEach((entry, i) => {
      if (!entry) return;
      const own = isIdentifier(entry) ? assignedValues(entry.name, around) : [entry];
      const button = own.find(
        (value) => jsxCall(value) && isIdentifier(getProperty(propsOf(value), "onClick")?.value, click),
      );
      if (button) {
        beforeClick.push(entry);
        buttons.set(entry, button);
      }
      if (uses(entry, filter) && node.elements[i + 1]) afterFilter.push(node.elements[i + 1]);
    });
  });
  const place = agree(
    "the place between T3's filter and new-thread buttons",
    { "the button whose click is onNewThread": beforeClick, "right after the project filter": afterFilter },
    notes,
  );
  const button = buttons.get(place) ?? fail("T3's new-thread button is not next to its filter");
  const [type] = button.arguments;
  if (!isIdentifier(type) || !moduleNames.has(type.name) || !getProperty(propsOf(button), "label"))
    fail("T3's new-thread button is not a component of its own");
  return { at: place.start, IconButton: type.name };
}

// ---------------------------------------------------------------- a new thread's defaults
// T3's function (draft, project) => void that sets a new draft's model. In it:
//   X(settings, project.projectId, ...).settings.defaultModelSelection
// `apply` is its name, `settings` that expression up to `.settings`, as a function of the project.
function planDefaults(source, found, moduleNames) {
  if (!found) fail("T3's default model for a new thread not found");
  const { fn } = found;
  const name = fn.id?.name;
  if (!name || !moduleNames.has(name) || fn.params.length !== 2 || !isIdentifier(fn.params[1]))
    fail("T3's default model for a new thread is set in another way");
  const reads = [];
  walk.simple(fn.body, {
    MemberExpression(node) {
      if (isMember(node, "defaultModelSelection") && isMember(node.object, "settings")) reads.push(node.object);
    },
  });
  const settings = only(reads, "the project settings of a new thread");
  // The locals it uses, in the order they are declared.
  const inits = new Map();
  walk.simple(fn.body, {
    VariableDeclarator(node) {
      if (isIdentifier(node.id) && node.init) inits.set(node.id.name, node.init);
    },
  });
  const needed = new Set();
  const visit = (node) =>
    walk.simple(node, {
      Identifier({ name: used }) {
        if (isIdentifier(fn.params[0], used)) fail("the project settings of a new thread depend on its draft");
        if (!inits.has(used) || needed.has(used)) return;
        visit(inits.get(used));
        needed.add(used);
      },
    });
  visit(settings);
  const text = (node) => source.slice(node.start, node.end);
  const lets = [...needed].map((used) => `let ${used}=${text(inits.get(used))};`).join("");
  const uses = new Set();
  for (const node of [settings, ...[...needed].map((used) => inits.get(used))])
    walk.simple(node, { Identifier: ({ name: used }) => void (moduleNames.has(used) && uses.add(used)) });
  return { apply: name, uses: [...uses], settings: `(${fn.params[1].name})=>{${lets}return ${text(settings)}}` };
}

// ---------------------------------------------------------------- T3's parts in other chunks
const exported = (names, local, from, what) =>
  names.has(local) ? { name: names.get(local), from } : fail(`${what} is not exported`);

// Components by the data-slot they draw: { "dialog-header": { name, from }, ... }.
function slotComponents(archive, slots, test) {
  const found = new Map(slots.map((slot) => [slot, []]));
  for (const relPath of archive.findScripts(CLIENT_ASSETS, test)) {
    const ast = parseModule(archive.readText(relPath));
    const names = exportsOf(ast);
    for (const { name, fn } of moduleFunctions(ast)) {
      const drawn = new Set();
      walk.simple(fn, {
        // "data-slot": `dialog-header`, or a variable with one of two of them
        Property(property) {
          if (propertyKey(property) !== "data-slot") return;
          const values = isIdentifier(property.value) ? assignedValues(property.value.name, [fn]) : [property.value];
          for (const value of values)
            walk.simple(value, {
              Literal: (node) => void drawn.add(stringValue(node)),
              TemplateLiteral: (node) => void drawn.add(stringValue(node)),
            });
        },
      });
      for (const slot of slots)
        if (drawn.has(slot) && names.has(name)) found.get(slot).push({ name: names.get(name), from: relPath });
    }
  }
  return Object.fromEntries(
    slots.map((slot) => {
      const all = found.get(slot);
      return all.length === 1 ? [slot, all[0]] : fail(`T3's ${slot} found ${all.length}x (need 1)`);
    }),
  );
}

const DIALOG_NAMES = {
  "dialog-popup": "__t3xNbPopup",
  "dialog-header": "__t3xNbHeader",
  "dialog-title": "__t3xNbTitle",
  "dialog-description": "__t3xNbDescription",
  "dialog-panel": "__t3xNbPanel",
  "dialog-footer": "__t3xNbFooter",
};
const CONTROL_NAMES = { "input-control": "__t3xNbInput", button: "__t3xNbButton" };

function planDialog(archive, ast, moduleNames) {
  const dialog = slotComponents(
    archive,
    Object.keys(DIALOG_NAMES),
    (source) => source.includes("`dialog-backdrop`") || source.includes('"dialog-backdrop"'),
  );
  const controls = slotComponents(archive, Object.keys(CONTROL_NAMES), (source) =>
    /data-slot["'`]?:\s*["'`]input-control["'`]/.test(source),
  );
  const edits = [...importEdits(ast, DIALOG_NAMES, dialog), ...importEdits(ast, CONTROL_NAMES, controls)];
  // The dialog itself: what T3's popup is the child of, in the main chunk.
  const popup = [...importsOf(ast)].filter(
    ([, { name, from }]) =>
      name === dialog["dialog-popup"].name && from.split("/").at(-1) === dialog["dialog-popup"].from.split("/").at(-1),
  );
  const roots = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (!jsxCall(node) || !isIdentifier(node.arguments[0]) || !getProperty(propsOf(node), "onOpenChange")) return;
    const [type] = node.arguments;
    if (!moduleNames.has(type.name)) return;
    let child = getProperty(propsOf(node), "children")?.value;
    if (isIdentifier(child)) child = assignedValues(child.name, ancestors).find(jsxCall);
    if (jsxCall(child) && popup.some(([local]) => isIdentifier(child.arguments[0], local))) roots.push(type.name);
  });
  const Dialog = only(roots, "T3's dialog around its popup");
  return { edits, bindings: { Dialog, ...slots(DIALOG_NAMES), ...slots(CONTROL_NAMES) } };
}
const KEYS = {
  "dialog-popup": "DialogPopup",
  "dialog-header": "DialogHeader",
  "dialog-title": "DialogTitle",
  "dialog-description": "DialogDescription",
  "dialog-panel": "DialogPanel",
  "dialog-footer": "DialogFooter",
  "input-control": "Input",
  button: "Button",
};
const slots = (names) => Object.fromEntries(Object.entries(names).map(([slot, name]) => [KEYS[slot], name]));

// T3's worktree actions: `X = make(R)`, make returning { ..., worktreeSetup, createWorktree, cancelWorktreeSetup },
// or the object T3 spreads that into. The one that is exported.
const VCS_NAMES = { vcs: "__t3xNbVcs" };
const VCS_KEYS = ["worktreeSetup", "createWorktree", "cancelWorktreeSetup"];
function planVcs(archive, ast) {
  const found = [];
  for (const relPath of archive.findScripts(CLIENT_ASSETS, (source) => /cancelWorktreeSetup:/.test(source))) {
    const chunk = parseModule(archive.readText(relPath));
    const names = exportsOf(chunk);
    const calls = [];
    walk.fullAncestor(chunk, (node, _state, ancestors) => {
      if (node.type !== "ObjectExpression" || !VCS_KEYS.every((key) => getProperty(node, key))) return;
      const at = ancestors.findLastIndex(isFunction);
      if (at >= 0) calls.push(...callsOf(ancestors[at], ancestors.slice(0, at + 1), chunk).map(({ call }) => call));
    });
    const locals = new Set();
    const inits = [];
    for (const node of chunk.body)
      if (node.type === "VariableDeclaration")
        for (const { id, init } of node.declarations) if (isIdentifier(id) && init) inits.push([id.name, init]);
    for (const [name, init] of inits) {
      if (calls.includes(init)) locals.add(name);
      // Y = { ...X, status: ... }
      if (
        init.type === "ObjectExpression" &&
        init.properties.some(
          (p) => p.type === "SpreadElement" && isIdentifier(p.argument) && locals.has(p.argument.name),
        )
      )
        locals.add(name);
    }
    // They hold the same actions, so any that is exported will do.
    const name = [...locals].find((local) => names.has(local));
    if (name) found.push({ name: names.get(name), from: relPath });
  }
  const vcs = found.length === 1 ? found[0] : fail(`T3's worktree actions found ${found.length}x (need 1)`);
  return { edits: importEdits(ast, VCS_NAMES, { vcs }), bindings: { ...VCS_NAMES } };
}

const LAUNCH_NAMES = { factory: "__t3xNbFactory", registry: "__t3xNbMutations", tags: "__t3xNbTags" };
const WATCH_NAMES = { registry: "__t3xNbRegistry", terminals: "__t3xNbTerminals" };

// ---------------------------------------------------------------- the whole plan
// Throws "locate: ..." when something it can't do without is missing. `warnings`: what is missing but
// only takes a part away.
export function planNewBranch(source, { archive, notes } = {}) {
  if (!archive) fail("T3's other chunks weren't looked at");
  const ast = parseModule(source);
  const moduleNames = moduleBindings(ast);
  const button = planButton(ast, moduleNames, notes);
  const sidebar = planReviewReminders(source); // its notes are Review reminders' own
  const { jsx, React, useRouter, draftStore, toasts, hook, threadCommands, ProjectIcon, providers } = sidebar.bindings;
  if (!hook) fail("T3's mutation hook not found");
  if (!draftStore) fail("T3's composer drafts not found");
  if (!toasts) fail("T3's toasts not found");
  const warnings = [];

  // Handed over on every render, before the sidebar returns.
  const sync = sidebar.edits.find(({ text }) => text.startsWith(`${REVIEWS}.sync(`));
  if (!sync) fail("the end of the sidebar's component not found");
  const { projects, threads } = sidebar.props;
  if (!declaredBefore(ast, sync.start, projects)) fail("the sidebar's projects are not known at its end");

  const defaults = planDefaults(source, sidebar.bindings.modelDefaults, moduleNames);
  const dialog = planDialog(archive, ast, moduleNames);
  const vcs = planVcs(archive, ast);
  const launch = planPrepareMutation(archive, source, [], LAUNCH_NAMES);
  const edits = [...dialog.edits, ...vcs.edits, ...launch.edits];
  let registry = null;
  try {
    const watch = planSetupWatch(archive, source, WATCH_NAMES);
    edits.push(...watch.edits);
    registry = watch.setupWatch.registry;
  } catch (error) {
    warnings.push(
      `T3's setup progress can't be followed (${error.message}): the thread isn't locked while its setup runs, and a quick action is offered instead of sent`,
    );
  }
  let isReasoning = null;
  if (!providers)
    warnings.push("T3's provider list was not found: threads get T3's default model, which the dialog shows");
  else
    try {
      const reasoning = planReasoningTest(archive, source, notes, "__t3xNbIsReasoning");
      edits.push(...reasoning.edits);
      isReasoning = reasoning.isReasoning;
    } catch (error) {
      warnings.push(`T3's reasoning levels can't be read (${error.message}): threads get the model's default`);
    }
  if (!threadCommands)
    warnings.push("T3's thread commands were not found: no quick action can be sent after the setup");
  return {
    edits: [
      ...edits,
      { start: button.at, end: button.at, text: `${jsx}.jsx(${CLIENT}.Button,{}),` },
      { start: sync.start, end: sync.start, text: `${CLIENT}.sync(${projects},${threads});` },
    ],
    warnings,
    bindings: {
      jsx,
      React,
      useRouter,
      draftStore,
      toasts,
      hook,
      threadCommands,
      ProjectIcon,
      providers,
      isReasoning,
      registry,
      IconButton: button.IconButton,
      defaults,
      launch: launch.mutation,
      ...vcs.bindings,
      ...dialog.bindings,
    },
    props: { projects, threads },
  };
}

// Whether `name` is a local of the function whose body has a statement at `at`.
function declaredBefore(ast, at, name) {
  let found = false;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.start !== at || node.type !== "ReturnStatement") return;
    const body = ancestors.at(-2);
    const fn = ancestors.at(-3);
    found ||= [body, fn].some((scope) => scope && scopeNames(scope).includes(name));
  });
  return found;
}

// ---------------------------------------------------------------- what is written into the chunk
export function clientPrelude(b, sources, config) {
  const getter = (key, expression) => `get ${key}(){return ${expression ?? "null"}}`;
  const same = ["React", "useRouter", "draftStore", "toasts", "threadCommands", "ProjectIcon", "IconButton", "vcs"];
  const parts = ["Dialog", ...Object.values(KEYS)];
  const page = [
    getter("jsx", `${b.jsx}.jsx`),
    getter("jsxs", `${b.jsx}.jsxs??${b.jsx}.jsx`),
    getter("Fragment", `${b.jsx}.Fragment`),
    ...[...same, ...parts].map((key) => getter(key, b[key])),
    getter("useMutation", b.hook),
    getter("atomRegistry", b.registry),
    // T3's provider instances of an environment, with their models.
    getter("providersOf", b.providers),
    getter("isReasoning", b.isReasoning),
    getter("applyDefaults", b.defaults.apply),
    getter("projectSettings", b.defaults.settings),
    getter(
      "makeLaunch",
      `()=>${b.launch.factory}(${b.launch.registry},{label:\`environment-data:orchestration:launch-thread:t3code-extras\`,tag:\`${LAUNCH_TAG}\`})`,
    ),
    // Review reminders, in the same chunk: how it waits for a setup script T3 doesn't report on.
    getter("reviews", `typeof ${REVIEWS}==="undefined"?null:${REVIEWS}`),
  ].join(",");
  const made = (source) => `(${source})()`;
  return (
    `\nvar ${CLIENT}=(${sources.client})(()=>({${page}}),{flags:${made(sources.flags)},rules:${made(sources.rules)},` +
    `actions:${made(sources.actions)},picker:${made(sources.picker)},choices:${made(sources.choices)},` +
    `reviewSettings:${made(sources.reviewSettings)},makeLockStore:(${sources.lockStore})},` +
    `${JSON.stringify(config)});\n`
  );
}

// The main process: T3's handler of its app protocol, wrapped once more (as Review reminders does).
export const planNewBranchService = (source, { notes } = {}) => planReviewService(source, { notes, service: SERVICE });

export function servicePrelude({ serviceSource, rulesSource, plainFilesSource, config }) {
  return (
    `\nvar ${SERVICE}=(()=>{try{return(${serviceSource})(require,${JSON.stringify(config)},globalThis,(${rulesSource}),(${plainFilesSource}))}` +
    `catch(error){console.warn("[t3code-extras new branch]",error);return{protocolHandler:(handler)=>handler}}})();\n`
  );
}
