// Finds where "Review reminders" goes (see src/ast.mjs for the approach). Two files are patched.
//
// T3 Code's main web chunk, the one with the sidebar (planReviewReminders):
//   site        the sidebar's scroll area: the element with a `fixedHeader` prop whose header holds
//               the search field (the element with JSX props searchInputRef + onNewThread). Its
//               `children` (the thread list) become a fragment of our section and them, so the
//               section sits under Search and above the threads, and scrolls with them.
//   projects    the sidebar component's project list: `{ projects: x } = useSidebarProjects()`
//   threads     the sidebar's threads: the `threads` value passed with `activeThreads`
//   useNewThread  the hook whose result has `handleNewThread` (T3's "new thread" for a project,
//               which takes { branch, worktreePath, envMode } and opens a draft thread)
//   useRouter   the hook whose result is used as x.navigate({ to: "/..." })
//   draftStore  (optional) the composer draft store: X.getState().getComposerDraft(...)
//   toasts      (optional) T3's toast manager: X.add({ type, title, ... }) / X.add(f({ ... }))
//   mutation    (optional) T3's environment mutations: the factory F, its registry R and its tags T
//               of `F(R | param, { label: "environment-data:...", tag: T.name })`, and the hook H of
//               `H(mutation, { reportFailure: false })`. With them the client makes T3's own
//               "prepare pull request thread" (T.gitPreparePullRequestThread), as T3's pull request
//               checkout does; without them, a new thread asks T3 for a worktree of the branch.
//   ProjectIcon (optional) the component rendered with JSX props project + fallbackProjects
//   ReactDOM    (optional) for the hover card's portal (createPortal)
//
// T3 Code's desktop main process, main.cjs (planReviewService): the handler passed to
// `protocol.handle(scheme, handler)` (or the update service's wrapper of it) is wrapped once more,
// so the sidebar's requests reach the review service (service.js).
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
  jsxValues,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";

export const CLIENT = "__t3xReviews";
export const SERVICE = "__t3xReviewService";
export const ROUTE = "/__t3code-extras/reviews/";
export const PREPARE_TAG = "gitPreparePullRequestThread";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

const propsOf = (call) => call.arguments[1];
const hasProps = (call, ...keys) => keys.every((key) => getProperty(propsOf(call), key));

// Does the subtree hold a JSX call with all these props (directly, or through locals it renders)?
function rendersWithProps(node, ancestors, keys) {
  let found = false;
  walk.full(node, (n) => {
    if (found || !jsxCall(n)) return;
    if (hasProps(n, ...keys)) found = true;
  });
  if (found) return true;
  // fixedHeader: (0,Q.jsx)(Z,{children:(0,Q.jsx)(Header,{...})}): look one level through children.
  for (const call of jsxValues(node, ancestors)) {
    const children = getProperty(propsOf(call), "children")?.value;
    for (const child of jsxValues(children, ancestors)) if (hasProps(child, ...keys)) return true;
  }
  return false;
}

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

export function planReviewReminders(source) {
  const ast = parseModule(source);
  const moduleNames = moduleBindings(ast);
  const moduleLevel = (node, ancestors) => isIdentifier(node) && isModuleBinding(node.name, ancestors, moduleNames);

  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const domNamespaces = new Tally();
  const routers = new Tally();
  const draftStores = new Tally();
  const toastAdds = new Tally();
  const toastOthers = new Set();
  const icons = new Tally();
  const tags = new Tally();
  const factories = new Tally();
  const registries = new Tally();
  const hooks = new Tally();
  const sites = [];

  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    if (node.type === "MemberExpression" && !node.computed && isIdentifier(node.object)) {
      const name = node.property.name;
      if (["useState", "useEffect", "useSyncExternalStore"].includes(name) && atModuleLevel(node.object.name))
        reactNamespaces.add(node.object.name);
      if (name === "createPortal" && atModuleLevel(node.object.name)) domNamespaces.add(node.object.name);
      if ((name === "update" || name === "close") && atModuleLevel(node.object.name)) toastOthers.add(node.object.name);
      return;
    }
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
    if (isMember(callee, "navigate") && isIdentifier(callee.object)) {
      const to = stringValue(getProperty(node.arguments[0], "to")?.value);
      const init = to?.startsWith("/") ? assignedValues(callee.object.name, ancestors)[0] : null;
      if (init?.type === "CallExpression" && init.arguments.length === 0 && moduleLevel(init.callee, ancestors))
        routers.add(init.callee.name);
    }
    // X.add({ type, title }) or X.add(f({ type, title }))
    if (isMember(callee, "add") && moduleLevel(callee.object, ancestors)) {
      let arg = node.arguments[0];
      if (arg?.type === "CallExpression") arg = arg.arguments[0];
      if (getProperty(arg, "title") && getProperty(arg, "type")) toastAdds.add(callee.object.name);
    }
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
    const fixedHeader = getProperty(props, "fixedHeader")?.value;
    const children = getProperty(props, "children");
    if (fixedHeader && children && rendersWithProps(fixedHeader, ancestors, ["searchInputRef", "onNewThread"]))
      sites.push({ call: node, children, ancestors: [...ancestors] });
  });

  const bindings = { jsx: jsxNamespaces.top(), React: reactNamespaces.top() };
  if (!bindings.jsx || !bindings.React) fail("React bindings not found");
  if (sites.length !== 1) fail(`the sidebar's scroll area under its search field found ${sites.length}x (need 1)`);
  const site = sites[0];
  const component = site.ancestors.findLast(isFunction);
  if (!component) fail("the sidebar is not inside a component");
  // Names used where the section is inserted must be locals in scope there (not module-level names).
  const local = (name) => Boolean(name) && isShadowed(name, [...site.ancestors, site.call]);

  const projects = destructured(component, "projects").find((d) => d.init?.type === "CallExpression")?.name;
  if (!local(projects)) fail("the sidebar's project list ({ projects } = ...) not found");

  let threads = null;
  walk.recursive(component.body, null, {
    Function() {},
    ObjectExpression(node, state, visit) {
      const value = getProperty(node, "threads")?.value;
      if (!threads && isIdentifier(value) && getProperty(node, "activeThreads") && local(value.name))
        threads = value.name;
      for (const p of node.properties) if (p.type === "Property") visit(p.value, state);
    },
  });
  if (!threads) fail("the sidebar's threads (threads, passed with activeThreads) not found");

  // { handleNewThread: G } = ge, ge = r2()   or   { handleNewThread: G } = r2()
  for (const { init } of destructured(component, "handleNewThread")) {
    const call = isIdentifier(init) ? initOf(component, init.name) : init;
    if (
      call?.type === "CallExpression" &&
      call.arguments.length === 0 &&
      isIdentifier(call.callee) &&
      moduleNames.has(call.callee.name)
    )
      bindings.useNewThread = call.callee.name;
  }
  if (!bindings.useNewThread) fail("the sidebar's new-thread hook (its result has handleNewThread) not found");
  bindings.useRouter = routers.top();
  if (!bindings.useRouter) fail("the router hook (x = useRouter(); x.navigate({ to })) not found");

  bindings.draftStore = draftStores.top();
  const toastName = toastAdds.top();
  bindings.toasts = toastName && toastOthers.has(toastName) ? toastName : null;
  bindings.ProjectIcon = icons.top();
  bindings.ReactDOM = domNamespaces.top();
  const mutation = { factory: factories.top(), registry: registries.top(), tags: tags.top(), hook: hooks.top() };
  bindings.mutation = Object.values(mutation).every(Boolean) ? mutation : null;

  const ns = bindings.jsx;
  const value = site.children.value;
  const element = `(0,${ns}.jsx)(${CLIENT}.Section,{projects:${projects},threads:${threads}})`;
  const edits = [
    { start: value.start, end: value.start, text: `(0,${ns}.jsxs)(${ns}.Fragment,{children:[${element},` },
    { start: value.end, end: value.end, text: `]})` },
  ];
  return { edits, bindings, props: { projects, threads }, component: component.id?.name ?? null };
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(
  bindings,
  { clientSource, featureFlagsSource, settingsSource, rulesSource, viewsSource, config },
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
    getter("useMutation", m ? m.hook : null),
    // T3's preparePullRequestThread, made the way its own pull request actions make it.
    getter(
      "makePrepareMutation",
      m
        ? `()=>${m.tags}.${PREPARE_TAG}?${m.factory}(${m.registry},{label:\`environment-data:git:prepare-pull-request-thread:t3code-extras\`,tag:${m.tags}.${PREPARE_TAG}}):null`
        : null,
    ),
  ].join(",");
  return (
    `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),(${settingsSource})(),` +
    `(${rulesSource})(),(${viewsSource})(),${JSON.stringify(config)});\n`
  );
}

// ---- the main process
export function planReviewService(source) {
  const ast = parseModule(source);
  const calls = [];
  walk.simple(ast, {
    CallExpression(node) {
      const owner = node.callee.object;
      if (isMember(node.callee, "handle") && (isMember(owner, "protocol") || isIdentifier(owner, "protocol")))
        calls.push(node);
    },
  });
  if (calls.length !== 1) fail(`the app protocol's handler (protocol.handle) found ${calls.length}x (need 1)`);
  const [scheme, handler] = calls[0].arguments;
  // T3's handler as written, or the update service's wrapper around it.
  const wrapped =
    handler?.type === "CallExpression" &&
    isMember(handler.callee, "protocolHandler") &&
    isIdentifier(handler.callee.object) &&
    handler.callee.object.name.startsWith("__t3x") &&
    isFunction(handler.arguments[0]);
  if (!scheme || !(isFunction(handler) || wrapped))
    fail("the app protocol's handler is not a function written at the call");
  const directives = ast.body.filter((node) => node.directive !== undefined);
  const at = directives.length ? directives.at(-1).end : 0;
  return {
    at,
    edits: [
      { start: handler.start, end: handler.start, text: `${SERVICE}.protocolHandler(` },
      { start: handler.end, end: handler.end, text: `)` },
    ],
  };
}

// The service, created first thing in main.cjs. If creating it fails, the handler is used as it is.
export function servicePrelude({ serviceSource, rulesSource, config }) {
  return (
    `\nvar ${SERVICE}=(()=>{try{return(${serviceSource})(require,${JSON.stringify(config)},globalThis,(${rulesSource}))}` +
    `catch(error){console.warn("[t3code-extras review service]",error);return{protocolHandler:(handler)=>handler}}})();\n`
  );
}
