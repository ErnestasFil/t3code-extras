// The component of T3 Code's Usage page and what it draws, for the features that put hooks into it. By several
// clues (`agree` in ../lookups.mjs), whether T3's bundler writes it as `function Page(){}`, as
// `var Page = function(){}` or inside another call.
import {
  assignedValues,
  getProperty,
  isFunction,
  isIdentifier,
  jsxCall,
  jsxValues,
  moduleFunctions,
  propertyKey,
  uiText,
  walk,
} from "../../ast.mjs";
import { agree } from "../lookups.mjs";

const HOOK = /^use[A-Z]/;

// What `test` finds in a function's own code, not in the functions inside it.
export function inOwnCode(fn, test) {
  const found = [];
  const look = (node) => test(node) && found.push(node);
  walk.recursive(fn.body, null, {
    Function() {},
    CallExpression(node, state, visit) {
      look(node);
      visit(node.callee, state);
      for (const argument of node.arguments) visit(argument, state);
    },
    VariableDeclarator(node, state, visit) {
      look(node);
      if (node.init) visit(node.init, state);
    },
    ReturnStatement(node, state, visit) {
      look(node);
      if (node.argument) visit(node.argument, state);
    },
  });
  return found;
}

// `React.useState(...)` or `(0, React.useState)(...)` -> "useState", otherwise null.
function reactHook(node) {
  if (node?.type !== "CallExpression") return null;
  const callee = node.callee.type === "SequenceExpression" ? node.callee.expressions.at(-1) : node.callee;
  const name = callee.type === "MemberExpression" && !callee.computed ? callee.property.name : "";
  return HOOK.test(name) ? name : null;
}
const callsReactHook = (node) => reactHook(node) !== null;

// The component a place is in: the nearest function around it that calls React's hooks itself. (A callback or a
// function called on the spot in a component calls none.)
const componentAround = (ancestors) =>
  ancestors.findLast((node) => isFunction(node) && inOwnCode(node, callsReactHook).length > 0);

// The function exported as `component`: the route's.
function routeComponent(ast) {
  const functions = moduleFunctions(ast);
  const exported = ast.body
    .flatMap((node) => (node.type === "ExportNamedDeclaration" && !node.source ? node.specifiers : []))
    .find((s) => (s.exported.name ?? s.exported.value) === "component");
  let name = exported?.local.name;
  // `var a = b; export { a as component }`
  for (let i = 0; i < 5; i++) {
    const fn = functions.find((known) => known.name === name)?.fn;
    if (fn) return fn;
    const declarator = ast.body
      .flatMap((node) => (node.type === "VariableDeclaration" ? node.declarations : []))
      .find(({ id, init }) => isIdentifier(id, name) && isIdentifier(init));
    name = declarator?.init.name;
  }
  return undefined;
}

// A pattern `{ days, window }`, with the names it gives them; otherwise null.
export function rangePattern(pattern) {
  if (pattern?.type !== "ObjectPattern" || pattern.properties.length !== 2) return null;
  const valueOf = (key) => pattern.properties.find((p) => propertyKey(p) === key)?.value;
  const [days, window] = [valueOf("days"), valueOf("window")];
  return isIdentifier(days) && isIdentifier(window) ? { days: days.name, window: window.name } : null;
}

// The components with `[state, set] = useState(...)`, the state being taken apart as { days, window } at the
// places of `ranges` ([{ init, ancestors }]).
function keepersOf(ranges) {
  return ranges.flatMap(({ init, ancestors }) => {
    // As T3 wrote it, or through a hook of ours: `useUsageWindow(state)`.
    const state = init?.type === "CallExpression" && init.arguments.length === 1 ? init.arguments[0] : init;
    if (!isIdentifier(state)) return [];
    const keeps = (node) =>
      node.type === "VariableDeclarator" &&
      node.id.type === "ArrayPattern" &&
      isIdentifier(node.id.elements[0], state.name) &&
      reactHook(node.init) === "useState";
    const keeper = ancestors.findLast((node) => isFunction(node) && inOwnCode(node, keeps).length > 0);
    return keeper ? [keeper] : [];
  });
}

// { root, component }: the call J(Page, { label: "Usage", children: [...] }) that draws the whole page, and the
// function of the component it is in. Throws "locate: ..." otherwise.
export function findUsagePage(ast, notes) {
  const labelled = [];
  const ranges = [];
  const around = new Map(); // element -> its component
  const isUsage = (node) => uiText(node) === "Usage";
  const isRoot = (call) =>
    getProperty(call.arguments[1], "label") &&
    getProperty(call.arguments[1], "children")?.value.type === "ArrayExpression";
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "VariableDeclarator" && rangePattern(node.id))
      ranges.push({ init: node.init, ancestors: [...ancestors] });
    if (!jsxCall(node) || !isRoot(node)) return;
    around.set(node, componentAround(ancestors));
    const label = getProperty(node.arguments[1], "label").value;
    // Since 0.1.14 it is translated and may be kept in a local first: `l = t({ $_tree: "Usage" }) ... label: l`
    if (isUsage(label) || (isIdentifier(label) && assignedValues(label.name, ancestors).some(isUsage)))
      labelled.push(node);
  });
  const keepers = keepersOf(ranges);
  const route = routeComponent(ast);
  const drawnBy = (fn) =>
    inOwnCode(fn, (node) => node.type === "ReturnStatement")
      .flatMap(({ argument }) => jsxValues(argument, [ast, fn]))
      .filter((call) => around.has(call));
  const root = agree(
    "the Usage page",
    {
      "its label": labelled,
      "what the component with the chosen range draws": keepers.flatMap(drawnBy),
    },
    notes,
  );
  const component = agree(
    "the component of the Usage page",
    {
      "what draws the page": around.get(root) ? [around.get(root)] : [],
      "what keeps the chosen range": keepers,
      // A route that only passes the page's component on says nothing.
      "the route's component": route && drawnBy(route).length > 0 ? [route] : [],
    },
    notes,
  );
  return { root, component };
}
