// Features "settings-route" and "settings-nav": a "T3 Code Extras" entry in T3 Code's Settings
// sidebar, right under Labs, opening a page of its own inside T3's settings layout (same header,
// padding and active highlight as T3's entries). The page itself is drawn by the "settings" feature
// (index.mjs) from the Labs chunk.
//
// T3's settings sidebar is a fixed list in T3's code, spread over two chunks:
//
//   main chunk     the router's route tree (TanStack Router: one file route per settings page,
//                  `F("/_chat/settings/labs")({ component })`, attached to the settings layout with
//                  `.update({ id: "/labs", path: "/labs", getParentRoute })` and listed in the layout's
//                  children object as ChatSettingsLabsRoute), the sidebar groups (`{ heading, paths }`)
//                  and the label of each path.
//   layout chunk   the settings layout: the icon of each path (`{ "/settings/labs": FlaskIcon, ... }`),
//                  the sidebar rendering every group's paths (`group.paths.map(path => <item
//                  data-settings-section={path} isActive={pathname === path || ...}>)`), and the set of
//                  paths whose settings don't depend on an environment (no environment picker).
//
// "settings-route" (main chunk) adds the route /settings/t3code-extras, rendered by the Labs route's
// own component (the Labs chunk tells the two apart by the path, see client.js) with its own remount
// key, plus its label. It is built only when the Labs chunk can draw the page: without that it would be
// a route showing the Labs page again. On its own it changes nothing visible: no sidebar entry leads
// there.
// "settings-nav" (layout chunk) adds the entry: its icon, its place after Labs, and the path to the
// environment-free set. It is built only when "settings-route" was and the Labs chunk can take the
// page (see assertLabsReady), so the entry never leads nowhere. When either is skipped the
// extras stay on the Labs page, as before.
import assert from "node:assert/strict";
import {
  Tally,
  afterImports,
  applyEdits,
  comparedToString,
  getProperty,
  isIdentifier,
  isMember,
  isModuleBinding,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";
import { findClientChunk } from "../assets.mjs";
import { evaluatePrelude } from "../emitted-code.mjs";

export const EXTRAS_PATH = "/settings/t3code-extras";
export const EXTRAS_LABEL = "T3 Code Extras";
const LABS_PATH = "/settings/labs";
const LABS_FILE_ROUTE = "/_chat/settings/labs";
const EXTRAS_FILE_ROUTE = "/_chat/settings/t3code-extras";
const LABS_CHILD_KEY = "ChatSettingsLabsRoute";
const EXTRAS_CHILD_KEY = "ChatSettingsT3codeExtrasRoute";
export const ROUTE_VAR = "__t3xExtrasRoute";
export const NAV = "__t3xSettingsNav";

// Lucide's "puzzle" (the same drawing T3's project icon picker offers).
const PUZZLE = [
  [
    "path",
    {
      d: "M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z",
      key: "w46dr5",
    },
  ],
];

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// Object literals with a property for each of `keys`.
function objectsWith(ast, keys) {
  const found = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ObjectExpression") return;
    if (keys.every((key) => getProperty(node, key))) found.push({ node, ancestors: [...ancestors] });
  });
  return found;
}

// ---------------------------------------------------------------- settings-route (main chunk)

// The main chunk is the one listing the Labs route in the settings layout's children.
export const isRouteTreeChunk = (source) => source.includes(LABS_CHILD_KEY) && source.includes(LABS_FILE_ROUTE);

export function planSettingsRoute(source) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);
  const topLevel = (declarator) =>
    ast.body.find((s) => s.type === "VariableDeclaration" && s.declarations.includes(declarator));

  // R = F("/_chat/settings/labs")({ component, ... })
  const fileRoutes = [];
  // L = R.update({ id: "/labs", path: "/labs", getParentRoute })
  const updates = [];
  walk.simple(ast, {
    VariableDeclarator(node) {
      const init = node.init;
      if (!isIdentifier(node.id) || init?.type !== "CallExpression") return;
      const [options] = init.arguments;
      const callee = init.callee;
      if (
        callee.type === "CallExpression" &&
        isIdentifier(callee.callee) &&
        stringValue(callee.arguments[0]) === LABS_FILE_ROUTE &&
        options?.type === "ObjectExpression"
      )
        fileRoutes.push({ node, factory: callee.callee.name, options });
      if (
        isMember(callee, "update") &&
        isIdentifier(callee.object) &&
        options?.type === "ObjectExpression" &&
        stringValue(getProperty(options, "path")?.value) === "/labs"
      )
        updates.push({ node, route: callee.object.name, options });
    },
  });
  if (fileRoutes.length !== 1) fail(`the Labs file route found ${fileRoutes.length}x (need 1)`);
  const labs = fileRoutes[0];
  if (!getProperty(labs.options, "component")) fail("the Labs route names no component");
  if (!topLevel(labs.node) || !moduleNames.has(labs.factory)) fail("the Labs file route isn't at module level");
  const attached = updates.filter((u) => u.route === labs.node.id.name);
  if (attached.length !== 1) fail(`the Labs route's place in the tree found ${attached.length}x (need 1)`);
  const update = attached[0];
  const parent = getProperty(update.options, "getParentRoute")?.value;
  if (!parent) fail("the Labs route has no getParentRoute");
  if (!topLevel(update.node)) fail("the Labs route isn't attached at module level");

  // { ..., ChatSettingsLabsRoute: L, ... }: the settings layout's children.
  const children = objectsWith(ast, [LABS_CHILD_KEY]).filter(({ node }) =>
    isIdentifier(getProperty(node, LABS_CHILD_KEY).value, update.node.id.name),
  );
  if (children.length !== 1) fail(`the settings layout's children found ${children.length}x (need 1)`);
  if (children[0].node.start < update.node.end) fail("the settings layout's children come before the Labs route");
  if (getProperty(children[0].node, EXTRAS_CHILD_KEY)) fail("the route is already there");

  // The sidebar's labels: { "/settings/labs": q`Labs`, "/settings/about": q`About`, ... }; the other
  // maps keyed by path have plain values (null, a scope name).
  const labels = objectsWith(ast, [LABS_PATH, "/settings/about"]).filter(({ node }) =>
    ["CallExpression", "TaggedTemplateExpression"].includes(getProperty(node, LABS_PATH).value.type),
  );
  if (labels.length !== 1) fail(`the settings sidebar's labels found ${labels.length}x (need 1)`);

  const route =
    `${labs.factory}(${JSON.stringify(EXTRAS_FILE_ROUTE)})({component:${labs.node.id.name}.options.component,` +
    `remountDeps:()=>[${JSON.stringify(EXTRAS_PATH)}]})` +
    `.update({id:"/t3code-extras",path:"/t3code-extras",getParentRoute:${text(parent)}})`;
  const after = (node) => node.end;
  const edits = [
    { start: after(update.node), end: after(update.node), text: `,${ROUTE_VAR}=${route}` },
    {
      start: after(getProperty(children[0].node, LABS_CHILD_KEY)),
      end: after(getProperty(children[0].node, LABS_CHILD_KEY)),
      text: `,${EXTRAS_CHILD_KEY}:${ROUTE_VAR}`,
    },
    {
      start: after(getProperty(labels[0].node, LABS_PATH)),
      end: after(getProperty(labels[0].node, LABS_PATH)),
      text: `,${JSON.stringify(EXTRAS_PATH)}:${JSON.stringify(EXTRAS_LABEL)}`,
    },
  ];
  return { edits, route, bindings: { factory: labs.factory, labsRoute: labs.node.id.name } };
}

// Runs the inserted route with a stand-in for T3's file route factory, and checks the three edits
// landed where they belong.
export function selfTestSettingsRoute(code, plan) {
  const ast = parseModule(code);
  const declarator = [];
  walk.simple(ast, {
    VariableDeclarator(node) {
      if (isIdentifier(node.id, ROUTE_VAR)) declarator.push(node);
    },
  });
  assert.equal(declarator.length, 1, "one extras route");
  const LabsComponent = function LabsComponent() {};
  const factory = (path) => (options) => ({
    path,
    options: { ...options },
    update(more) {
      Object.assign(this.options, more);
      return this;
    },
  });
  const labsRoute = { options: { component: LabsComponent } };
  const route = new Function(
    plan.bindings.factory,
    plan.bindings.labsRoute,
    `return ${code.slice(declarator[0].init.start, declarator[0].init.end)};`,
  )(factory, labsRoute);
  assert.equal(route.path, EXTRAS_FILE_ROUTE);
  assert.equal(route.options.component, LabsComponent, "rendered by the Labs route's component");
  assert.deepEqual(route.options.remountDeps(), [EXTRAS_PATH], "its own remount key");
  assert.equal(route.options.path, "/t3code-extras");
  assert.equal(route.options.id, "/t3code-extras");
  assert.equal(typeof route.options.getParentRoute, "function");

  const children = objectsWith(ast, [LABS_CHILD_KEY, EXTRAS_CHILD_KEY]);
  assert.equal(children.length, 1, "in the settings layout's children");
  assert.ok(isIdentifier(getProperty(children[0].node, EXTRAS_CHILD_KEY).value, ROUTE_VAR));
  const labels = objectsWith(ast, [LABS_PATH, EXTRAS_PATH]).filter(
    ({ node }) => stringValue(getProperty(node, EXTRAS_PATH).value) === EXTRAS_LABEL,
  );
  assert.equal(labels.length, 1, "a sidebar label");
  return [`route: ${EXTRAS_PATH}, rendered by the Labs route's component`, `label: ${EXTRAS_LABEL}`];
}

export function buildSettingsRoutePatch(source) {
  const plan = planSettingsRoute(source);
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  return { code, plan, report: selfTestSettingsRoute(code, plan) };
}

// ---------------------------------------------------------------- settings-nav (layout chunk)

// The settings layout: its sidebar items carry data-settings-section.
export const isSettingsLayoutChunk = (source) =>
  source.includes("data-settings-section") && source.includes(`${JSON.stringify(LABS_PATH)}:`);

// Runs inside T3 Code (injected with Function.prototype.toString). `config`: { path, after, icon:
// { name, node } }. `getBindings()`: { factory (lucide's icon factory, or null), fallback (the Labs
// icon), globalPaths (T3's set of environment-free settings paths) }, read lazily.
export function createSettingsNav(config, getBindings) {
  let icon = null;
  // Settings that don't depend on an environment: no environment picker above the page, and the
  // page shows even when no environment is connected.
  const markGlobal = () => {
    try {
      const set = getBindings().globalPaths;
      if (set && typeof set.add === "function" && !set.has(config.path)) set.add(config.path);
    } catch {
      // not loaded yet: tried again on the next render
    }
  };
  markGlobal();
  return {
    get Icon() {
      if (icon) return icon;
      const { factory, fallback } = getBindings();
      try {
        icon = typeof factory === "function" ? factory(config.icon.name, config.icon.node) : fallback;
      } catch {
        icon = fallback;
      }
      return icon || fallback;
    },
    // A group's paths: ours right after Labs (only in Labs' group).
    paths(list) {
      markGlobal();
      if (!Array.isArray(list) || list.includes(config.path)) return list;
      const at = list.indexOf(config.after);
      return at < 0 ? list : [...list.slice(0, at + 1), config.path, ...list.slice(at + 1)];
    },
  };
}

export function planSettingsNav(source) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);

  // { "/settings/general": GearIcon, ..., "/settings/labs": FlaskIcon, ... }
  const icons = objectsWith(ast, [LABS_PATH, "/settings/about"]).filter(
    ({ node }) =>
      node.properties.length >= 5 &&
      node.properties.every((p) => p.type === "Property" && isIdentifier(p.value) && propertyKey(p)?.startsWith("/")),
  );
  if (icons.length !== 1) fail(`the settings sidebar's icons found ${icons.length}x (need 1)`);
  const labsIcon = getProperty(icons[0].node, LABS_PATH).value;
  if (!isModuleBinding(labsIcon.name, icons[0].ancestors, moduleNames)) fail("the Labs icon isn't a module binding");
  if (getProperty(icons[0].node, EXTRAS_PATH)) fail("the entry is already there");

  // group.paths.map((path) => ...{ "data-settings-section": path, ... }...)
  const lists = [];
  // G.has(pathname) || pathname === "/settings/projects" ...: the environment-free paths.
  const globals = new Tally();
  // F("snap-shot", [["path", {...}], ...]): lucide's icon factory, for an icon of our own.
  const factories = new Tally();
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "CallExpression" && isMember(node.callee, "map") && isMember(node.callee.object, "paths")) {
      let item = false;
      walk.full(node.arguments[0] ?? node, (n) => {
        if (n.type === "Property" && propertyKey(n) === "data-settings-section") item = true;
      });
      if (item) lists.push(node.callee.object);
    }
    if (node.type === "LogicalExpression" && node.operator === "||") {
      const operands = [];
      const flatten = (n) =>
        n.type === "LogicalExpression" && n.operator === "||" ? (flatten(n.left), flatten(n.right)) : operands.push(n);
      flatten(node);
      const compared = operands.map((n) => comparedToString(n, "/settings/projects")).find(Boolean);
      if (compared)
        for (const n of operands)
          if (
            n.type === "CallExpression" &&
            isMember(n.callee, "has") &&
            isIdentifier(n.callee.object) &&
            isIdentifier(n.arguments[0], compared) &&
            isModuleBinding(n.callee.object.name, ancestors, moduleNames)
          )
            globals.add(n.callee.object.name);
    }
    if (
      node.type === "CallExpression" &&
      isIdentifier(node.callee) &&
      node.arguments.length === 2 &&
      /^[a-z0-9]+(-[a-z0-9]+)*$/.test(stringValue(node.arguments[0]) ?? "") &&
      node.arguments[1].type === "ArrayExpression" &&
      node.arguments[1].elements.length > 0 &&
      node.arguments[1].elements.every(
        (e) =>
          e?.type === "ArrayExpression" &&
          ["path", "rect", "circle", "line", "polyline", "polygon", "ellipse"].includes(stringValue(e.elements[0])) &&
          e.elements[1]?.type === "ObjectExpression",
      ) &&
      isModuleBinding(node.callee.name, ancestors, moduleNames)
    )
      factories.add(node.callee.name);
  });
  if (lists.length !== 1) fail(`the settings sidebar's items found ${lists.length}x (need 1)`);
  const globalPaths = globals.top();
  if (!globalPaths) fail("the settings without an environment not found");
  const factory = factories.top() ?? null;

  const labsProperty = getProperty(icons[0].node, LABS_PATH);
  const edits = [
    { start: labsProperty.end, end: labsProperty.end, text: `,${JSON.stringify(EXTRAS_PATH)}:${NAV}.Icon` },
    { start: lists[0].start, end: lists[0].start, text: `${NAV}.paths(` },
    { start: lists[0].end, end: lists[0].end, text: `)` },
  ];
  return {
    edits,
    bindings: { factory, fallback: labsIcon.name, globalPaths },
    list: text(lists[0]),
  };
}

export function navPrelude(bindings) {
  const config = { path: EXTRAS_PATH, after: LABS_PATH, icon: { name: "t3code-extras", node: PUZZLE } };
  const getter = (key, expression) => `get ${key}(){return ${expression}}`;
  const page = [
    getter("factory", bindings.factory ?? "null"),
    getter("fallback", bindings.fallback),
    getter("globalPaths", bindings.globalPaths),
  ].join(",");
  return `\nvar ${NAV}=(${createSettingsNav.toString()})(${JSON.stringify(config)},()=>({${page}}));\n`;
}

// Runs the emitted nav with stand-ins for lucide's factory, the Labs icon and T3's set.
export function selfTestSettingsNav(code, plan) {
  const report = [];
  const made = [];
  const factory = (name, node) => (made.push({ name, node }), { icon: name });
  const fallback = { icon: "labs" };
  const globalPaths = new Set(["/settings/general"]);
  const stubs = new Map([
    [plan.bindings.factory, factory],
    [plan.bindings.fallback, fallback],
    [plan.bindings.globalPaths, globalPaths],
  ]);
  const nav = evaluatePrelude(code, NAV, stubs);
  assert.ok(globalPaths.has(EXTRAS_PATH), "a page without an environment picker");
  const more = ["/settings/maintenance", LABS_PATH, "/settings/about", "/settings/archived"];
  assert.deepEqual(nav.paths(more), [
    "/settings/maintenance",
    LABS_PATH,
    EXTRAS_PATH,
    "/settings/about",
    "/settings/archived",
  ]);
  const other = ["/settings/general", "/settings/chat"];
  assert.equal(nav.paths(other), other, "other groups unchanged");
  assert.equal(nav.paths(nav.paths(more)).filter((p) => p === EXTRAS_PATH).length, 1, "only once");
  if (plan.bindings.factory) {
    assert.deepEqual(nav.Icon, { icon: "t3code-extras" });
    assert.equal(made[0].node[0][0], "path");
    report.push("nav: a puzzle icon made with T3's lucide factory");
  } else {
    assert.equal(nav.Icon, fallback);
    report.push("nav: lucide's icon factory not found, the Labs icon is used");
  }
  assert.equal(nav.Icon, nav.Icon, "made once");

  const ast = parseModule(code);
  const icons = objectsWith(ast, [LABS_PATH, EXTRAS_PATH]);
  assert.equal(icons.length, 1, "an icon for the entry");
  assert.equal(
    code.slice(getProperty(icons[0].node, EXTRAS_PATH).value.start, getProperty(icons[0].node, EXTRAS_PATH).value.end),
    `${NAV}.Icon`,
  );
  assert.ok(code.includes(`${NAV}.paths(${plan.list}).map(`), "the sidebar lists the entry");
  report.push(`nav: "${EXTRAS_LABEL}" after Labs, without an environment picker`);
  return report;
}

// `labsReady({ archive, built })`: throws unless the Labs chunk can draw the page (index.mjs), so the
// route and the entry are only added when they will lead somewhere.
async function assertLabsReady(labsReady, context) {
  try {
    await labsReady?.(context);
  } catch (error) {
    throw new Error(`the extras page can't be drawn: ${error.message}`, { cause: error });
  }
}

// `built`: the route must be there.
export async function buildSettingsNavPatch(source, { built = [], archive, labsReady } = {}) {
  if (!built.includes("settings-route")) throw new Error("the settings route was not added (settings-route skipped)");
  await assertLabsReady(labsReady, { archive, built });
  const plan = planSettingsNav(source);
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: navPrelude(plan.bindings) }]);
  parseModule(code); // throws on a syntax error
  return { code, plan, report: selfTestSettingsNav(code, plan) };
}

export function settingsRouteFeatureFor(labsReady) {
  return {
    id: "settings-route",
    title: "A route for the T3 Code Extras settings page",
    findTarget: (archive) => findClientChunk(archive, "the router's route tree", isRouteTreeChunk),
    async build(source, { built, archive }) {
      await assertLabsReady(labsReady, { archive, built });
      return buildSettingsRoutePatch(source);
    },
  };
}

export function settingsNavFeature(labsReady) {
  return {
    id: "settings-nav",
    title: "T3 Code Extras entry in the Settings sidebar, under Labs",
    findTarget: (archive) => findClientChunk(archive, "the settings sidebar", isSettingsLayoutChunk),
    build: (source, { built, archive }) => buildSettingsNavPatch(source, { built, archive, labsReady }),
  };
}
