// Finds where "Review reminders" goes (see src/ast.mjs for the approach). Two files are patched.
//
// T3 Code's main web chunk, the one with the sidebar (planReviewReminders):
// (what is not optional is looked up by several clues, see `agree` in ../lookups.mjs)
//   site        the sidebar's scroll area: the element with the search field (T3's component with
//               searchInputRef, onNewThread, searchQuery, ...) in one of its props, at any depth and next to
//               anything else (see drawnElements in ../lookups.mjs); the element with a `fixedHeader`; the
//               element of the component that draws data-sidebar="content". Its `children` (the thread
//               list) become a fragment of our section and them, so the section sits under Search and above
//               the threads, and scrolls with them.
//   projects    the sidebar component's project list: `{ projects: x } = useSidebarProjects(...)`, and the
//               list that turns "new thread" off in the search field when it is empty
//   threads     the sidebar's threads: the `threads` value passed with `activeThreads`, and the one
//               passed with `scopedProjectKeys` or `serverConfigs`
//   useNewThread  the hook whose result has `handleNewThread` (T3's "new thread" for a project,
//               which takes { branch, worktreePath, envMode } and opens a draft thread), in the
//               sidebar and in the rest of the chunk
//   useRouter   the hook whose result is used as x.navigate({ to: "/..." }), as x.state.location (T3's
//               compiler moves many of the former into functions that get x passed), and as
//               x.latestLocation or x.buildLocation(...)
//   draftStore  (optional) the composer draft store: X.getState().getComposerDraft(...)
//   toasts      (optional) T3's toast manager: X.add({ type, title, ... }) / X.add(f({ ... }))
//   mutation    (optional) T3's environment mutations: the factory F, its registry R and its tags T
//               of `F(R | param, { label: "environment-data:...", tag: T.name })`, and the hook H of
//               `H(mutation, { reportFailure: false })`. With them the client makes T3's own
//               "prepare pull request thread" (T.gitPreparePullRequestThread), as T3's pull request
//               checkout does; without them, a new thread asks T3 for a worktree of the branch.
//               Since build 6574 the main chunk has no such mutation: F, R and T are then read from
//               the chunk that makes T3's own one (planPrepareMutation) and imported.
//   threadCommands (optional) T3's thread commands X of its "Rename thread", H(X.updateMetadata, ...):
//               a thread made from a row is renamed to the pull request through it (with the hook H).
//   checkout    (optional) the scheduler, concurrency and onSettled T3's own pull request actions
//               pass to that mutation (planCheckoutOptions): read from the chunk that defines it,
//               they are exports of a shared chunk, so they are imported into the main chunk too.
//               With them checkouts are serialised per folder and refresh T3's branch state as T3's
//               own do; without them the client serialises them itself.
//   setupWatch  (optional) T3's atom registry and terminal atoms, as its terminal drawer reads them
//               (planSetupWatch), imported into the main chunk too. With them a new thread opens once
//               the project's setup script has finished in the thread's setup-* terminal; without
//               them, right after the checkout.
//   providers   (optional) T3's provider instances of an environment, G of `a = G(t.environmentId) ?? []`
//               in T3's function that gives a new draft its default model (the one calling
//               X.getState().setModelSelection(e, c, { replaceOptions: true }) with `{ providers: a }`).
//               With it a new thread from a row can get the provider chosen in Labs.
//   isReasoning (optional) T3's test of a model's option for being its reasoning (planReasoningTest). With it a
//               reasoning level can be chosen next to that provider; it knows the option's id per provider.
//   live        (optional) the component's own return at the end of its body: the threads are handed to
//               the client right before it, on every render of the sidebar. The section's element is
//               inside parts T3's compiler keeps, so its props alone would show a thread's old state.
//   inPlace     (optional) whether T3 leaves its list where it is when another thread opens: the value
//               `routeKeyInPlace` the component passes along with `routeKey` (what is open). Without it
//               T3 scrolls to the opened thread after a click on a row too.
//   threadStatus (optional) T3's status of a thread ("working", "input", "failed", "ready", ...), S of
//               `s = S({ ...thread, lastVisitedAt })` in the function that answers a sidebar row's
//               { status: s, topStatus, isWoke, isUnread }. Without it a row only says "thread".
//   ProjectIcon (optional) the component rendered with JSX props project + fallbackProjects
//   ReactDOM    (optional) for the hover card's portal (createPortal)
//
// T3 Code's desktop main process, main.cjs (planReviewService): the handler passed to
// `protocol.handle(scheme, handler)` (or the update service's wrapper of it) is wrapped once more,
// so the sidebar's requests reach the review service (service.js). It is also the `handle` whose scheme
// is given to `unhandle` later.
//
// Every binding must be a module-level name: the client is created at module level.
// Throws "locate: ..." when something can't be found; the feature is then skipped.
import {
  Tally,
  assignedValues,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  isModuleBinding,
  isShadowed,
  jsxCall,
  moduleBindings,
  moduleFunctions,
  parseModule,
  propertyKey,
  returnedValue,
  stringValue,
  walk,
} from "../../ast.mjs";
import { agree, draws, hasMost, hasProps, importedValue, only, propsOf } from "../lookups.mjs";

export const CLIENT = "__t3xReviews";
export const SERVICE = "__t3xReviewService";
export const DRAFT_TITLE = "__t3xReviewDraftTitle";
export const PROVIDERS = "__t3xReviewProviders";
export const ROUTE = "/__t3code-extras/reviews/";
export const PREPARE_TAG = "gitPreparePullRequestThread";
const CLIENT_ASSETS = "apps/server/dist/client/assets";
const CHECKOUT_NAMES = { scheduler: "__t3xRrScheduler", concurrency: "__t3xRrConcurrency", settled: "__t3xRrSettled" };

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// `{ key: name } = <init>` in `fn` (not in nested functions): [{ name, init }].
function destructured(fn, key) {
  const out = [];
  walk.recursive(fn.body, null, {
    Function() {},
    VariableDeclarator(node, state, visit) {
      if (node.id.type === "ObjectPattern")
        for (const p of node.id.properties)
          if (p.type === "Property" && propertyKey(p) === key && isIdentifier(p.value))
            out.push({ name: p.value.name, init: node.init });
      if (node.init) visit(node.init, state);
    },
  });
  return out;
}

// The declarator `name = <init>` in `fn` (not in nested functions).
function initOf(fn, name) {
  let init = null;
  walk.recursive(fn.body, null, {
    Function() {},
    VariableDeclarator(node, state, visit) {
      if (isIdentifier(node.id, name)) init = node.init;
      if (node.init) visit(node.init, state);
    },
  });
  return init;
}

// `{ key: name } = Hook(...)` in `fn`, directly or through a local (`x = Hook(...)`, `{ key: name } = x`):
// [{ name, call }].
const fromCalls = (fn, key) =>
  destructured(fn, key)
    .map(({ name, init }) => ({ name, call: isIdentifier(init) ? initOf(fn, init.name) : init }))
    .filter(({ call }) => call?.type === "CallExpression");

// T3's search field at the top of the sidebar, whichever of its props T3 renamed.
const SEARCH_PROPS = [
  "searchInputRef",
  "onNewThread",
  "searchQuery",
  "onSearchQueryChange",
  "onClearSearch",
  "isSearching",
];
const isSearchField = (call) => hasProps(call, "searchInputRef", "onNewThread") || hasMost(propsOf(call), SEARCH_PROPS);

// `notes`: see `agree` in ../lookups.mjs.
export function planReviewReminders(source, { notes } = {}) {
  const ast = parseModule(source);
  const moduleNames = moduleBindings(ast);
  const moduleLevel = (node, ancestors) => isIdentifier(node) && isModuleBinding(node.name, ancestors, moduleNames);

  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const domNamespaces = new Tally();
  const draftStores = new Tally();
  const toastAdds = new Tally();
  const toastOthers = new Set();
  const icons = new Tally();
  const tags = new Tally();
  const factories = new Tally();
  const registries = new Tally();
  const hooks = new Tally();
  const threadCommands = new Tally();
  const statuses = new Set();
  const modelDefaults = [];
  // The places by clue (see `agree`): the router hook, the new-thread hook, the sidebar's scroll area.
  const routersBy = { navigate: new Set(), location: new Set(), methods: new Set() };
  const threadHooks = new Set();
  const searchFields = [];
  const withFixedHeader = [];
  // Components drawing <div data-sidebar="content">, by name.
  const contentComponents = new Set();

  // Y of `x = Y()` for a local x, or of `Y()` itself: a hook without arguments.
  const addHook = (hooksFound, x, ancestors) => {
    for (const init of isIdentifier(x) ? assignedValues(x.name, ancestors) : [x])
      if (init?.type === "CallExpression" && init.arguments.length === 0 && moduleLevel(init.callee, ancestors))
        hooksFound.add(init.callee.name);
  };

  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    if (node.type === "MemberExpression" && !node.computed && isIdentifier(node.object)) {
      const name = node.property.name;
      if (["useState", "useEffect", "useSyncExternalStore"].includes(name) && atModuleLevel(node.object.name))
        reactNamespaces.add(node.object.name);
      if (name === "createPortal" && atModuleLevel(node.object.name)) domNamespaces.add(node.object.name);
      // x.state.location with x = Y()
      if (name === "state" && isMember(ancestors.at(-2), "location"))
        addHook(routersBy.location, node.object, ancestors);
      // x.latestLocation, x.buildLocation(...): only a router has them
      if (name === "latestLocation" || name === "buildLocation") addHook(routersBy.methods, node.object, ancestors);
      if (name === "handleNewThread") addHook(threadHooks, node.object, ancestors);
      if ((name === "update" || name === "close") && atModuleLevel(node.object.name)) toastOthers.add(node.object.name);
      return;
    }
    // { handleNewThread: G } = r2(), or = ge with ge = r2()
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "ObjectPattern" &&
      node.id.properties.some((p) => propertyKey(p) === "handleNewThread")
    )
      addHook(threadHooks, node.init, ancestors);
    if (node.type === "ObjectExpression") {
      // { label: "environment-data:...", tag: T.name, ... } passed to a mutation/query factory.
      const label = stringValue(getProperty(node, "label")?.value);
      const tag = getProperty(node, "tag")?.value;
      const call = ancestors.at(-2);
      if (
        label?.startsWith("environment-data:") &&
        isMember(tag, tag?.property?.name) &&
        moduleLevel(tag.object, ancestors) &&
        call?.type === "CallExpression" &&
        call.arguments[1] === node
      ) {
        tags.add(tag.object.name);
        const plain =
          !getProperty(node, "staleTimeMs") && !getProperty(node, "idleTtlMs") && !/^subscribe/.test(tag.property.name);
        if (plain && moduleLevel(call.callee, ancestors)) factories.add(call.callee.name);
        if (moduleLevel(call.arguments[0], ancestors)) registries.add(call.arguments[0].name);
      }
      // { status: s, topStatus, isWoke, isUnread } with s = S({ ...thread, lastVisitedAt })
      const status = getProperty(node, "status")?.value;
      if (isIdentifier(status) && ["topStatus", "isWoke", "isUnread"].every((key) => getProperty(node, key)))
        for (const made of assignedValues(status.name, ancestors)) {
          const [thread, ...rest] = made.type === "CallExpression" ? made.arguments : [];
          if (
            rest.length === 0 &&
            getProperty(thread, "lastVisitedAt") &&
            thread.properties.some((p) => p.type === "SpreadElement") &&
            moduleLevel(made.callee, ancestors)
          )
            statuses.add(made.callee.name);
        }
      return;
    }
    if (node.type !== "CallExpression") return;
    const callee = node.callee;
    // X.getState().getComposerDraft(...)
    if (
      isMember(callee, "getComposerDraft") &&
      callee.object.type === "CallExpression" &&
      isMember(callee.object.callee, "getState")
    ) {
      const store = callee.object.callee.object;
      if (moduleLevel(store, ancestors)) draftStores.add(store.name);
    }
    // x.navigate({ to: "/..." }) with x = Y()
    if (
      isMember(callee, "navigate") &&
      isIdentifier(callee.object) &&
      stringValue(getProperty(node.arguments[0], "to")?.value)?.startsWith("/")
    )
      addHook(routersBy.navigate, callee.object, ancestors);
    // X.add({ type, title }) or X.add(f({ type, title }))
    if (isMember(callee, "add") && moduleLevel(callee.object, ancestors)) {
      let arg = node.arguments[0];
      if (arg?.type === "CallExpression") arg = arg.arguments[0];
      if (getProperty(arg, "title") && getProperty(arg, "type")) toastAdds.add(callee.object.name);
    }
    // T3's default model for a new draft: X.getState().setModelSelection(e, c, { replaceOptions: true }),
    // without the `explicit` of a pick (the one of our own client, when this chunk has it already).
    if (
      isMember(callee, "setModelSelection") &&
      node.arguments.length === 3 &&
      getProperty(node.arguments[2], "replaceOptions") &&
      !getProperty(node.arguments[2], "explicit")
    ) {
      const fn = ancestors.findLast(isFunction);
      if (fn) modelDefaults.push({ fn, ancestors: [...ancestors] });
    }
    // T3's "Rename thread": H(X.updateMetadata, options), X its thread commands.
    const first = node.arguments[0];
    if (
      node.arguments.length === 2 &&
      isMember(first, "updateMetadata") &&
      moduleLevel(first.object, ancestors) &&
      isIdentifier(node.callee)
    )
      threadCommands.add(first.object.name);
    // H(mutation, { reportFailure: false }) or H(mutation, v) with v = { reportFailure: false }
    if (
      moduleLevel(callee, ancestors) &&
      node.arguments.length === 2 &&
      node.arguments[0].type === "MemberExpression"
    ) {
      let options = node.arguments[1];
      if (isIdentifier(options))
        options = assignedValues(options.name, ancestors).find((v) => v.type === "ObjectExpression") ?? null;
      if (getProperty(options, "reportFailure")) hooks.add(callee.name);
    }
    const jsx = jsxCall(node);
    if (!jsx || !atModuleLevel(jsx.ns)) return;
    if (jsx.fn === "jsx") jsxNamespaces.add(jsx.ns);
    const [type, props] = node.arguments;
    if (hasProps(node, "project", "fallbackProjects") && moduleLevel(type, ancestors)) icons.add(type.name);
    const element = { call: node, ancestors: [...ancestors] };
    if (hasProps(node, "fixedHeader", "children")) withFixedHeader.push(element);
    if (isSearchField(node)) searchFields.push(element);
    if (stringValue(getProperty(props, "data-sidebar")?.value) === "content") {
      const at = ancestors.findIndex(isFunction);
      const name = ancestors[at]?.id?.name ?? ancestors.slice(0, Math.max(at, 0)).findLast((n) => n.id)?.id.name;
      if (name) contentComponents.add(name);
    }
  });

  const bindings = { jsx: jsxNamespaces.top(), React: reactNamespaces.top() };
  if (!bindings.jsx || !bindings.React) fail("React bindings not found");
  // The scroll area's `children` are the thread list; the search field is in another of its props.
  const holdsSearch = (key) => (element) =>
    draws(getProperty(propsOf(element.call), key)?.value, element.ancestors, isSearchField);
  const withSearchAbove = [];
  const contentAreas = [];
  // Only the components with a search field are looked through: this is T3's largest chunk.
  const around = new Set(searchFields.map(({ ancestors }) => ancestors.findLast(isFunction)).filter(Boolean));
  const within = searchFields.flatMap(({ ancestors }) => {
    const fn = ancestors.findLast(isFunction);
    if (!around.delete(fn)) return [];
    const outside = ancestors.slice(0, ancestors.indexOf(fn));
    const elements = [];
    walk.fullAncestor(fn, (node, _state, inside) => {
      if (jsxCall(node) && hasProps(node, "children"))
        elements.push({ call: node, ancestors: [...outside, ...inside] });
    });
    return elements;
  });
  for (const element of within) {
    if (holdsSearch("children")(element)) continue;
    const [type, props] = element.call.arguments;
    const slots = (props.properties ?? []).map(propertyKey).filter((key) => key && !/^(children$|on[A-Z])/.test(key));
    if (slots.some((key) => holdsSearch(key)(element))) withSearchAbove.push(element);
    if (moduleLevel(type, element.ancestors) && contentComponents.has(type.name)) contentAreas.push(element);
  }
  const elements = [...within, ...withFixedHeader];
  const callsOf = (list) => list.map(({ call }) => call);
  const siteCall = agree(
    "the sidebar's scroll area under its search field",
    {
      "the search field in one of its props": callsOf(withSearchAbove),
      "its fixedHeader": callsOf(withFixedHeader.filter((element) => !holdsSearch("children")(element))),
      "the sidebar's content area": callsOf(contentAreas),
    },
    notes,
  );
  const site = elements.find(({ call }) => call === siteCall);
  site.children = getProperty(propsOf(siteCall), "children");
  const component = site.ancestors.findLast(isFunction);
  if (!component) fail("the sidebar is not inside a component");
  // Names used where the section is inserted must be locals in scope there (not module-level names).
  const local = (name) => Boolean(name) && isShadowed(name, [...site.ancestors, site.call]);

  // x of `x.length === 0`, directly or through a local
  const emptyList = (node) =>
    node?.type === "BinaryExpression" &&
    node.operator.startsWith("==") &&
    isMember(node.left, "length") &&
    isIdentifier(node.left.object) &&
    node.right.value === 0
      ? [node.left.object.name]
      : [];
  const projects = agree(
    "the sidebar's project list",
    {
      "{ projects } from a hook": fromCalls(component, "projects")
        .map(({ name }) => name)
        .filter(local),
      "no new thread without a project": searchFields
        .filter(({ ancestors }) => ancestors.includes(component))
        .flatMap(({ call, ancestors }) => {
          const value = getProperty(propsOf(call), "newThreadDisabled")?.value;
          return (isIdentifier(value) ? assignedValues(value.name, ancestors) : [value]).flatMap(emptyList);
        })
        .filter(local),
    },
    notes,
  );

  const threadLists = { active: new Set(), scoped: new Set() };
  walk.recursive(component.body, null, {
    Function() {},
    ObjectExpression(node, state, visit) {
      const value = getProperty(node, "threads")?.value;
      if (isIdentifier(value) && local(value.name)) {
        if (getProperty(node, "activeThreads")) threadLists.active.add(value.name);
        if (getProperty(node, "scopedProjectKeys") || getProperty(node, "serverConfigs"))
          threadLists.scoped.add(value.name);
      }
      for (const p of node.properties) if (p.type === "Property") visit(p.value, state);
    },
  });
  const threads = agree(
    "the sidebar's threads",
    { "passed with activeThreads": threadLists.active, "passed with the projects shown": threadLists.scoped },
    notes,
  );

  // { handleNewThread: G } = ge, ge = r2()   or   { handleNewThread: G } = r2()
  bindings.useNewThread = agree(
    "the sidebar's new-thread hook",
    {
      "handleNewThread in the sidebar": fromCalls(component, "handleNewThread")
        .filter(
          ({ call }) => call.arguments.length === 0 && isIdentifier(call.callee) && moduleNames.has(call.callee.name),
        )
        .map(({ call }) => call.callee.name),
      "handleNewThread anywhere": threadHooks,
    },
    notes,
  );
  bindings.useRouter = agree(
    "the router hook",
    {
      "navigate({ to })": routersBy.navigate,
      "state.location": routersBy.location,
      "latestLocation or buildLocation": routersBy.methods,
    },
    notes,
  );

  bindings.draftStore = draftStores.top();
  const toastName = toastAdds.top();
  bindings.toasts = toastName && toastOthers.has(toastName) ? toastName : null;
  bindings.ProjectIcon = icons.top();
  bindings.ReactDOM = domNamespaces.top();
  bindings.hook = hooks.top();
  const mutation = { factory: factories.top(), registry: registries.top(), tags: tags.top() };
  bindings.mutation = bindings.hook && Object.values(mutation).every(Boolean) ? mutation : null;
  // Not tied to `mutation`: a thread is named after its pull request without the checkout too.
  bindings.threadCommands = bindings.hook ? threadCommands.top() : null;
  bindings.providers = providersGetter(modelDefaults, moduleNames);
  bindings.modelDefaults = modelDefaults.length === 1 ? modelDefaults[0] : null; // New branch reads it
  bindings.threadStatus = statuses.size === 1 ? [...statuses][0] : null;

  const ns = bindings.jsx;
  const value = site.children.value;
  const element = `(0,${ns}.jsx)(${CLIENT}.Section,{projects:${projects},threads:${threads}})`;
  const edits = [
    { start: value.start, end: value.start, text: `(0,${ns}.jsxs)(${ns}.Fragment,{children:[${element},` },
    { start: value.end, end: value.end, text: `]})` },
  ];
  // On every render, whatever T3's compiler kept: before the last statement of the component's own
  // body, its return, where a `threads` declared in that body is in scope.
  const body = component.body.type === "BlockStatement" ? component.body.body : [];
  const last = body.at(-1);
  const declared = body.some(
    (node) => node.type === "VariableDeclaration" && node.declarations.some((d) => isIdentifier(d.id, threads)),
  );
  const live = declared && last?.type === "ReturnStatement";
  if (live) edits.unshift({ start: last.start, end: last.start, text: `${CLIENT}.sync(${threads});` });
  // T3's reveal of the open thread: { routeKey: k, routeKeyInPlace: v } -> v goes through the client.
  let inPlaceNote = null;
  try {
    const { key, value: stays } = only(
      inPlaceSites(component),
      "where T3 scrolls to the open thread (routeKeyInPlace)",
    );
    edits.push(
      { start: stays.start, end: stays.start, text: `${CLIENT}.inPlace(${key.name},` },
      { start: stays.end, end: stays.end, text: ")" },
    );
  } catch (error) {
    inPlaceNote = error.message;
  }
  return {
    edits,
    bindings,
    live,
    inPlace: inPlaceNote === null,
    inPlaceNote,
    props: { projects, threads },
    component: component.id?.name ?? null,
  };
}

// The { routeKey, routeKeyInPlace } the sidebar's component passes on, as [{ key, value }].
function inPlaceSites(component) {
  const found = [];
  walk.simple(component.body, {
    ObjectExpression(node) {
      const key = getProperty(node, "routeKey")?.value;
      const stays = getProperty(node, "routeKeyInPlace");
      if (isIdentifier(key) && stays && !stays.shorthand) found.push({ key, value: stays.value });
    },
  });
  return found;
}

// G of `a = G(t.environmentId) ?? []`, `a` passed as `{ providers: a }`, in T3's function giving a
// new draft its default model; G a module-level name. Null unless exactly one is found.
function providersGetter(modelDefaults, moduleNames) {
  const found = new Set();
  for (const { fn, ancestors } of modelDefaults) {
    const passed = new Set();
    const inits = new Map();
    walk.simple(fn.body, {
      ObjectExpression(node) {
        const value = getProperty(node, "providers")?.value;
        if (isIdentifier(value)) passed.add(value.name);
      },
      VariableDeclarator(node) {
        if (isIdentifier(node.id)) inits.set(node.id.name, node.init);
      },
    });
    for (const name of passed) {
      const init = inits.get(name);
      if (init?.type !== "LogicalExpression" || init.operator !== "??") continue;
      const call = init.left;
      if (call?.type !== "CallExpression" || !isIdentifier(call.callee) || call.arguments.length !== 1) continue;
      if (!isMember(call.arguments[0], "environmentId") || !moduleNames.has(call.callee.name)) continue;
      if (isShadowed(call.callee.name, [...ancestors.slice(0, ancestors.indexOf(fn) + 1), fn.body, call])) continue;
      found.add(call.callee.name);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(
  bindings,
  {
    clientSource,
    featureFlagsSource,
    settingsSource,
    rulesSource,
    viewsSource,
    lockStoreSource,
    choicesSource,
    config,
  },
) {
  const getter = (key, expression) => `get ${key}(){return ${expression ?? "null"}}`;
  const m = bindings.mutation;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsx}.jsxs??${bindings.jsx}.jsx`),
    getter("Fragment", `${bindings.jsx}.Fragment`),
    getter("React", bindings.React),
    getter("useNewThread", bindings.useNewThread),
    getter("useRouter", bindings.useRouter),
    getter("draftStore", bindings.draftStore),
    getter("toasts", bindings.toasts),
    getter("ProjectIcon", bindings.ProjectIcon),
    getter("ReactDOM", bindings.ReactDOM),
    getter("useMutation", bindings.hook),
    // T3's thread commands: their updateMetadata is T3's "Rename thread".
    getter("threadCommands", bindings.threadCommands),
    // T3's provider instances of an environment (with their models): Labs' "New thread provider".
    getter("providersOf", bindings.providers),
    getter("isReasoning", bindings.isReasoning),
    // T3's status of a thread, as its sidebar rows show it.
    getter("threadStatus", bindings.threadStatus),
    // T3's atom registry and terminal atoms: when a new thread's setup script is done.
    getter("atomRegistry", bindings.setupWatch?.registry),
    getter("terminals", bindings.setupWatch?.terminals),
    // T3's preparePullRequestThread, made the way its own pull request actions make it.
    getter(
      "makePrepareMutation",
      m
        ? `()=>${m.tags}.${PREPARE_TAG}?${m.factory}(${m.registry},{label:\`environment-data:git:prepare-pull-request-thread:t3code-extras\`,tag:${m.tags}.${PREPARE_TAG}${
            bindings.checkout
              ? `,scheduler:${bindings.checkout.scheduler},concurrency:${bindings.checkout.concurrency},onSettled:${bindings.checkout.onSettled}`
              : ""
          }}):null`
        : null,
    ),
  ].join(",");
  return (
    `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),(${settingsSource})(),` +
    `(${rulesSource})(),(${viewsSource})(),${JSON.stringify(config)},(${lockStoreSource}),(${choicesSource})());` +
    // The draft's chat header asks for its title from another chunk (draft-title.mjs).
    `globalThis.${DRAFT_TITLE}=${CLIENT}.draftTitle;` +
    // Labs lists T3's provider instances for "New thread provider" (settings/client.js).
    `globalThis.${PROVIDERS}=${CLIENT}.providerChoices;\n`
  );
}

// ---- the main process
// The handler T3 serves its pages with, as it is written there: a function, or a wrapper around it (the
// update service's, or T3's own). It is only wrapped once more.
// `service`: the wrapper's name (New branch wraps it once more, under its own).
export function planReviewService(source, { notes, service = SERVICE } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const calls = [];
  const dropped = new Set();
  walk.simple(ast, {
    CallExpression(node) {
      if (isMember(node.callee, "handle") && node.arguments.length === 2) calls.push(node);
      if (isMember(node.callee, "unhandle") && node.arguments.length === 1) dropped.add(text(node.arguments[0]));
    },
  });
  const [, handler] = agree(
    "the app protocol's handler",
    {
      "protocol.handle": calls.filter(
        ({ callee: { object } }) => isMember(object, "protocol") || isIdentifier(object, "protocol"),
      ),
      "the scheme it is dropped for later": calls.filter((call) => dropped.has(text(call.arguments[0]))),
    },
    notes,
  ).arguments;
  const directives = ast.body.filter((node) => node.directive !== undefined);
  const at = directives.length ? directives.at(-1).end : 0;
  return {
    at,
    edits: [
      { start: handler.start, end: handler.start, text: `${service}.protocolHandler(` },
      { start: handler.end, end: handler.end, text: `)` },
    ],
  };
}

// The service, created first thing in main.cjs. If creating it fails, the handler is used as it is.
export function servicePrelude({ serviceSource, rulesSource, plainFilesSource, config }) {
  return (
    `\nvar ${SERVICE}=(()=>{try{return(${serviceSource})(require,${JSON.stringify(config)},globalThis,(${rulesSource}),(${plainFilesSource}))}` +
    `catch(error){console.warn("[t3code-extras review service]",error);return{protocolHandler:(handler)=>handler}}})();\n`
  );
}

// The names an expression-bodied arrow function uses from outside: every identifier read in its
// body that isn't one of its parameters. Null when it declares anything (a nested function, a
// variable) or has a block body: too much to tell apart, so it's not copied.
function freeNames(arrow) {
  if (arrow.body.type === "BlockStatement") return null;
  const params = new Set();
  const bind = (pattern) => {
    if (!pattern) return;
    if (pattern.type === "Identifier") params.add(pattern.name);
    else if (pattern.type === "ObjectPattern")
      for (const p of pattern.properties) bind(p.type === "RestElement" ? p.argument : p.value);
    else if (pattern.type === "ArrayPattern") pattern.elements.forEach(bind);
    else if (pattern.type === "AssignmentPattern") bind(pattern.left);
    else if (pattern.type === "RestElement") bind(pattern.argument);
  };
  arrow.params.forEach(bind);
  const used = new Set();
  let declares = false;
  walk.fullAncestor(arrow.body, (node, _state, ancestors) => {
    if (isFunction(node) || node.type === "VariableDeclaration" || node.type === "ClassExpression") declares = true;
    if (node.type !== "Identifier") return;
    const parent = ancestors.at(-2);
    // Not a read: a property name (o.x, { x: ... }).
    if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) return;
    if (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return;
    if (!params.has(node.name)) used.add(node.name);
  });
  return declares ? null : used;
}

// The chunks that make T3's "prepare pull request thread" mutation (not those only naming its tag,
// which are T3's largest).
const PREPARE_USE = new RegExp(`tag:[^,{}]{1,60}\\.${PREPARE_TAG}\\b`);
const ACTION_LABEL = "label:`environment-data:";
const checkoutChunks = (archive) =>
  archive.findScripts(CLIENT_ASSETS, (source) => PREPARE_USE.test(source)).map((relPath) => archive.readText(relPath));

// What T3's "prepare pull request thread" mutation is made of, in the chunk that makes it:
//   function f(e){ return { ..., preparePullRequestThread: F(e, { label, tag: T.gitPreparePullRequestThread, ... }) } }
//   U = f(R)      (or `(function(e){...})(R)` since build 6952, or F(R, { ... }) directly)
// F, R and T must be imports there, from chunks the main chunk imports too; they are imported into
// `mainSource` under names of our own. R is also what T3's other chunks give F.
// Returns { edits, mutation: { factory, registry, tags } }. Throws "locate: ..." otherwise.
const MUTATION_NAMES = { factory: "__t3xRrFactory", registry: "__t3xRrMutations", tags: "__t3xRrTags" };
export function planPrepareMutation(archive, mainSource, notes, names = MUTATION_NAMES) {
  const found = [];
  for (const source of checkoutChunks(archive)) {
    const ast = parseModule(source);
    const imports = importsOf(ast);
    walk.fullAncestor(ast, (node, _state, ancestors) => {
      if (node.type !== "CallExpression") return;
      const tag = getProperty(node.arguments[1], "tag")?.value;
      if (!isMember(tag, PREPARE_TAG)) return;
      const imported = (value) => importedValue(value, ancestors, ast, imports);
      found.push({
        factory: imported(node.callee),
        registry: imported(node.arguments[0]),
        tags: imported(tag.object),
      });
    });
  }
  if (found.length !== 1) fail(`T3's pull request checkout (${PREPARE_TAG}) found ${found.length}x (need 1)`);
  const [specs] = found;
  for (const what of ["factory", "tags"])
    if (!specs[what]) fail(`the ${what} of T3's pull request checkout is not an import`);
  const registries = new Map(); // "name from" -> import
  const keyOf = (spec) => {
    const key = `${spec.name} from ${spec.from}`;
    registries.set(key, spec);
    return key;
  };
  specs.registry = registries.get(
    agree(
      "the registry of T3's pull request checkout",
      {
        "what the checkout is given": specs.registry ? [keyOf(specs.registry)] : [],
        "what T3's other actions are given": otherRegistries(archive, specs.factory).map(keyOf),
      },
      notes,
    ),
  );
  const ast = parseModule(mainSource);
  const edits = importEdits(ast, names, specs);
  return { edits, mutation: { ...names } };
}

// The imports that the chunks without the checkout give the same factory: `F(R, { label, tag, ... })`.
function otherRegistries(archive, factory) {
  const file = factory.from.split("/").at(-1);
  const chunks = archive.findScripts(
    CLIENT_ASSETS,
    (source) => source.includes(ACTION_LABEL) && source.includes(file) && !PREPARE_USE.test(source),
  );
  const found = [];
  for (const relPath of chunks) {
    const ast = parseModule(archive.readText(relPath));
    const imports = importsOf(ast);
    walk.fullAncestor(ast, (node, _state, ancestors) => {
      if (node.type !== "CallExpression" || !isIdentifier(node.callee)) return;
      const made = imports.get(node.callee.name);
      if (made?.name !== factory.name || made.from !== factory.from || isShadowed(node.callee.name, ancestors)) return;
      if (!getProperty(node.arguments[1], "label") || !getProperty(node.arguments[1], "tag")) return;
      const registry = importedValue(node.arguments[0], ancestors, ast, imports);
      if (registry) found.push(registry);
    });
  }
  return found;
}

// Edits importing `specs` ({ key: { name, from } }) into the main chunk as `names` ({ key: local }).
export function importEdits(ast, names, specs) {
  const used = moduleBindings(ast);
  if (Object.values(names).some((name) => used.has(name))) fail("our import names are taken");
  return Object.entries(names).map(([key, local]) => {
    const target = importOf(ast, specs[key].from);
    if (!target) fail(`the main chunk doesn't import ${specs[key].from.split("/").at(-1)}`);
    const at = target.specifiers.at(-1).end;
    return { start: at, end: at, text: `,${specs[key].name} as ${local}` };
  });
}

// T3's own options for its "prepare pull request thread" mutation, in the chunk that makes it:
//   F(R, { label, tag: T.gitPreparePullRequestThread, scheduler: S, concurrency: C,
//          onSettled: ({ environmentId, input }, result) => O(result, { environmentId, cwd: input.cwd }) })
// S, C and O must be imports there. They are imported into `mainSource` too, from the same chunk,
// under names of our own. Returns { edits, checkout: { scheduler, concurrency, onSettled, exports } }
// (onSettled: T3's function as written, calling our name for O). Throws "locate: ..." otherwise.
export function planCheckoutOptions(archive, mainSource) {
  const found = [];
  for (const source of checkoutChunks(archive)) {
    const ast = parseModule(source);
    const imports = new Map();
    for (const node of ast.body)
      if (node.type === "ImportDeclaration")
        for (const spec of node.specifiers)
          if (spec.type === "ImportSpecifier" && spec.imported.type === "Identifier")
            imports.set(spec.local.name, { name: spec.imported.name, from: node.source.value });
    walk.simple(ast, {
      ObjectExpression(node) {
        const tag = getProperty(node, "tag")?.value;
        if (!isMember(tag, PREPARE_TAG)) return;
        const scheduler = getProperty(node, "scheduler")?.value;
        const concurrency = getProperty(node, "concurrency")?.value;
        const settled = getProperty(node, "onSettled")?.value;
        const body = settled?.type === "ArrowFunctionExpression" ? settled.body : null;
        if (!isIdentifier(scheduler) || !isIdentifier(concurrency) || body?.type !== "CallExpression") return;
        if (!isIdentifier(body.callee)) return;
        // It is copied into another chunk: it may use nothing but its parameters and the callee.
        const free = freeNames(settled);
        if (free === null || free.size !== 1 || !free.has(body.callee.name)) return;
        const names = [scheduler.name, concurrency.name, body.callee.name].map((n) => imports.get(n));
        if (names.some((n) => !n) || new Set(names.map((n) => n.from)).size !== 1) return;
        const onSettled =
          source.slice(settled.start, body.callee.start) +
          CHECKOUT_NAMES.settled +
          source.slice(body.callee.end, settled.end);
        found.push({ from: names[0].from, exports: names.map((n) => n.name), onSettled });
      },
    });
  }
  if (found.length !== 1) fail(`T3's pull request checkout options found ${found.length}x (need 1)`);
  const { from, exports, onSettled } = found[0];
  const file = from.split("/").at(-1);
  const ast = parseModule(mainSource);
  const target = ast.body.find(
    (node) =>
      node.type === "ImportDeclaration" &&
      String(node.source.value).split("/").at(-1) === file &&
      node.specifiers.length > 0 &&
      node.specifiers.every((spec) => spec.type === "ImportSpecifier"),
  );
  if (!target) fail(`the main chunk doesn't import ${file}`);
  const used = moduleBindings(ast);
  if (Object.values(CHECKOUT_NAMES).some((name) => used.has(name))) fail("our import names are taken");
  const last = target.specifiers.at(-1);
  const text = [CHECKOUT_NAMES.scheduler, CHECKOUT_NAMES.concurrency, CHECKOUT_NAMES.settled]
    .map((local, i) => `,${exports[i]} as ${local}`)
    .join("");
  return {
    edits: [{ start: last.end, end: last.end, text }],
    checkout: {
      scheduler: CHECKOUT_NAMES.scheduler,
      concurrency: CHECKOUT_NAMES.concurrency,
      onSettled,
      exports,
      settled: CHECKOUT_NAMES.settled,
    },
  };
}

// Where a new thread's setup script runs: T3's terminal metadata (every terminal of an environment,
// with whether it runs a command now), read from T3's atom registry. T3's terminal drawer reads it so:
//   R.get(T.metadata({ environmentId: e, input: null }))
// R (the registry) and T (the terminal atoms) must be imports there, from chunks the main chunk
// imports too; they are imported into `mainSource` under names of our own. Returns
// { edits, setupWatch: { registry, terminals } }. Throws "locate: ..." otherwise.
const SETUP_NAMES = { registry: "__t3xRrRegistry", terminals: "__t3xRrTerminals" };
export function planSetupWatch(archive, mainSource, names = SETUP_NAMES) {
  const hits = archive
    .findScripts(CLIENT_ASSETS, (source) => source.includes(".metadata({environmentId:"))
    .map((relPath) => archive.readText(relPath));
  const found = new Map();
  for (const source of hits) {
    const ast = parseModule(source);
    const imports = importsOf(ast);
    walk.simple(ast, {
      CallExpression(node) {
        if (!isMember(node.callee, "get") || !isIdentifier(node.callee.object) || node.arguments.length !== 1) return;
        const inner = node.arguments[0];
        if (inner?.type !== "CallExpression" || !isMember(inner.callee, "metadata")) return;
        if (!isIdentifier(inner.callee.object) || inner.arguments.length !== 1) return;
        const arg = inner.arguments[0];
        if (!getProperty(arg, "environmentId") || getProperty(arg, "input")?.value?.type !== "Literal") return;
        if (getProperty(arg, "input").value.value !== null) return;
        const registry = imports.get(node.callee.object.name);
        const terminals = imports.get(inner.callee.object.name);
        if (!registry || !terminals) return;
        const key = JSON.stringify([registry, terminals]);
        found.set(key, { registry, terminals });
      },
    });
  }
  if (found.size !== 1) fail(`T3's terminal metadata (R.get(T.metadata(...))) found ${found.size}x (need 1)`);
  const [specs] = found.values();
  const edits = importEdits(parseModule(mainSource), names, specs);
  return { edits, setupWatch: { ...names } };
}

// T3's test of a model's option for being its reasoning, F of
//   function F(option) { return option.type === "select" && G(option) }
// where G takes the options with the role "reasoning" and the ones T3 knows by id. T3's shortcut for the
// reasoning finds a model's option with it: `x.selectDescriptors.find(F)`. Imported into `mainSource`.
// Returns { edits, isReasoning }. Throws "locate: ..." otherwise.
export function planReasoningTest(archive, mainSource, notes, name = "__t3xRrIsReasoning") {
  const byRole = [];
  const byUse = [];
  const exports = new Map(); // "name from" -> export
  const chunks = archive.findScripts(CLIENT_ASSETS, (source) =>
    /role===[`"]reasoning[`"]|\.selectDescriptors\.find\(/.test(source),
  );
  for (const from of chunks) {
    const ast = parseModule(archive.readText(from));
    const names = exportsOf(ast);
    const keyOf = (local) => {
      const key = `${local} from ${from}`;
      if (names.has(local)) exports.set(key, { name: names.get(local), from });
      return key;
    };
    const functions = moduleFunctions(ast).map(({ name: local, fn }) => ({ local, returned: returnedValue(fn) }));
    const tests = functions.filter(({ returned }) => {
      let found = false;
      if (returned?.type === "LogicalExpression" && returned.operator === "||")
        walk.simple(returned.left, {
          BinaryExpression({ left, right }) {
            found ||= isMember(left, "role") && stringValue(right) === "reasoning";
          },
        });
      return found;
    });
    for (const { local, returned } of functions)
      if (
        returned?.type === "LogicalExpression" &&
        returned.operator === "&&" &&
        returned.right.type === "CallExpression" &&
        tests.some((test) => isIdentifier(returned.right.callee, test.local))
      )
        byRole.push(keyOf(local));
    walk.simple(ast, {
      CallExpression({ callee, arguments: [test] }) {
        if (!isMember(callee, "find") || !isMember(callee.object, "selectDescriptors")) return;
        if (functions.some(({ local }) => isIdentifier(test, local))) byUse.push(keyOf(test.name));
      },
    });
  }
  const what = "T3's test for a reasoning option";
  const found = agree(what, { 'the role "reasoning"': byRole, "its shortcut for the reasoning": byUse }, notes);
  if (!exports.has(found)) fail(`${what} is not exported`);
  const edits = importEdits(parseModule(mainSource), { test: name }, { test: exports.get(found) });
  return { edits, isReasoning: name };
}

// What a module exports: local name -> exported name.
export function exportsOf(ast) {
  const names = new Map();
  for (const node of ast.body)
    if (node.type === "ExportNamedDeclaration" && !node.source)
      for (const spec of node.specifiers) names.set(spec.local.name, spec.exported.name ?? spec.exported.value);
  return names;
}

// A module's named imports: local name -> { name, from }.
export function importsOf(ast) {
  const imports = new Map();
  for (const node of ast.body)
    if (node.type === "ImportDeclaration")
      for (const spec of node.specifiers)
        if (spec.type === "ImportSpecifier" && spec.imported.type === "Identifier")
          imports.set(spec.local.name, { name: spec.imported.name, from: node.source.value });
  return imports;
}

// The main chunk's import of the chunk file `from` names (named specifiers only), or null.
function importOf(ast, from) {
  const file = String(from).split("/").at(-1);
  return (
    ast.body.find(
      (node) =>
        node.type === "ImportDeclaration" &&
        String(node.source.value).split("/").at(-1) === file &&
        node.specifiers.length > 0 &&
        node.specifiers.every((spec) => spec.type === "ImportSpecifier"),
    ) ?? null
  );
}
