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
  uiText,
  afterImports,
  applyEdits,
  comparedToString,
  getProperty,
  assignedValues,
  isIdentifier,
  isMember,
  isMethodCall,
  isModuleBinding,
  moduleBindings,
  parseModule,
  propertyKey,
  scopeNames,
  stringValue,
  walk,
} from "../../ast.mjs";
import { CLIENT_ASSETS, findChunkByClues } from "../assets.mjs";
import { evaluatePrelude } from "../emitted-code.mjs";
import { agree } from "../lookups.mjs";

export const EXTRAS_PATH = "/settings/t3code-extras";
export const EXTRAS_LABEL = "T3 Code Extras";
export const LABS_PATH = "/settings/labs";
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

// The settings pages the source declares routes for: [{ path: "/settings/labs", file: "the chunk it loads" }].
// Its options may have whole functions before the component, but the next route isn't looked into.
const FILE_ROUTE =
  /[`"']\/_chat(\/settings(?:\/[\w-]+)?)[`"']\)\(\{(?:(?![`"']\/_chat|[`"']\)\(\{)[\s\S]){0,3000}?import\([`"']\.\/([^`"']+)[`"']\)/g;
export const settingsRoutes = (source) =>
  source.includes("/_chat/settings") ? [...source.matchAll(FILE_ROUTE)].map(([, path, file]) => ({ path, file })) : [];

// Object literals listing settings pages by path, "/settings/labs" (or what T3 calls it now) among them.
const pathMaps = (ast, labsPath) =>
  objectsWith(ast, [labsPath]).filter(
    ({ node }) => node.properties.filter((p) => propertyKey(p)?.startsWith("/settings/")).length >= 3,
  );

// ---------------------------------------------------------------- settings-route (main chunk)

// The main chunk is the one with the router's route tree.
const routeTreeClues = {
  "the settings layout's children": (source) => source.includes(LABS_CHILD_KEY),
  "the settings pages' routes": (source) => settingsRoutes(source).length > 1,
};

// `labs`: { path, file }, the Labs page's address and the chunk it loads (see labsPage).
export function planSettingsRoute(source, { labs = { path: LABS_PATH, file: null }, notes } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);
  // The module's `name = <init>` declarators; the route tree is made of them.
  const declarators = new Map(
    ast.body
      .flatMap((node) => (node.type === "VariableDeclaration" ? node.declarations : []))
      .filter((d) => isIdentifier(d.id) && d.init)
      .map((d) => [d.id.name, d]),
  );
  // R = F("/_chat/settings/labs")({ component, ... })
  const fileRoute = (d) => {
    const { callee, arguments: args } = d?.init?.type === "CallExpression" ? d.init : {};
    if (callee?.type !== "CallExpression" || !isIdentifier(callee.callee) || args[0]?.type !== "ObjectExpression")
      return null;
    return { node: d, factory: callee.callee.name, address: stringValue(callee.arguments[0]), options: args[0] };
  };
  // L = R.update({ id: "/labs", path: "/labs", getParentRoute }): R's place in the tree
  const placed = [...declarators.values()].flatMap((node) => {
    const { callee, arguments: args } = node.init.type === "CallExpression" ? node.init : {};
    if (!isMember(callee, "update") || !isIdentifier(callee.object) || args[0]?.type !== "ObjectExpression") return [];
    const route = fileRoute(declarators.get(callee.object.name));
    return route ? [{ node, route, options: args[0] }] : [];
  });
  const where = (test) => placed.filter(test).map(({ node }) => node);
  const segment = labs.path.replace(/^\/settings/, "");
  const listed = objectsWith(ast, [LABS_CHILD_KEY])
    .map(({ node }) => getProperty(node, LABS_CHILD_KEY).value)
    .filter((value) => isIdentifier(value));
  const place = agree(
    "the Labs page's place in the route tree",
    {
      "its route's address": where(({ route }) => route.address === `/_chat${labs.path}`),
      "its path": where(({ options }) =>
        ["id", "path"].some((key) => stringValue(getProperty(options, key)?.value) === segment),
      ),
      "its name among the settings layout's children": where(({ node }) =>
        listed.some((value) => value.name === node.id.name),
      ),
      ...(labs.file && {
        "the chunk it loads": where(({ route }) => text(route.options).includes(`./${labs.file}`)),
      }),
    },
    notes,
  );
  const { node: update, route: labsRoute, options } = placed.find(({ node }) => node === place);
  if (!getProperty(labsRoute.options, "component")) fail("the Labs route names no component");
  if (!moduleNames.has(labsRoute.factory)) fail("the Labs file route isn't at module level");
  const parent = getProperty(options, "getParentRoute")?.value;
  if (!parent) fail("the Labs route has no getParentRoute");

  // { ..., ChatSettingsLabsRoute: L, ... }: the settings layout's children.
  const lists = objectsWith(ast, []).flatMap(({ node }) => {
    const entry = node.properties.find((p) => p.type === "Property" && isIdentifier(p.value, update.id.name));
    return entry ? [{ node, entry }] : [];
  });
  const children = agree(
    "the settings layout's children",
    {
      "the Labs route's name": lists.filter(({ entry }) => propertyKey(entry) === LABS_CHILD_KEY).map((l) => l.node),
      "a list of routes with the Labs route": lists
        .filter(({ node }) => node.properties.every((p) => p.type === "Property" && isIdentifier(p.value)))
        .map((l) => l.node),
    },
    notes,
  );
  const { entry } = lists.find(({ node }) => node === children);
  if (children.start < update.end) fail("the settings layout's children come before the Labs route");
  if (getProperty(children, EXTRAS_CHILD_KEY)) fail("the route is already there");

  // The sidebar's labels: { "/settings/labs": q`Labs`, "/settings/about": q`About`, ... }; the other
  // maps keyed by path have plain values (null, a scope name).
  const maps = pathMaps(ast, labs.path);
  const mapped = (test) => maps.filter(({ node }) => test(getProperty(node, labs.path).value)).map(({ node }) => node);
  const labels = agree(
    "the settings sidebar's labels",
    {
      "texts to translate": mapped((value) => ["CallExpression", "TaggedTemplateExpression"].includes(value.type)),
      'the label "Labs"': mapped((value) => uiText(value) === "Labs"),
    },
    notes,
  );

  const route =
    `${labsRoute.factory}(${JSON.stringify(EXTRAS_FILE_ROUTE)})({component:${labsRoute.node.id.name}.options.component,` +
    `remountDeps:()=>[${JSON.stringify(EXTRAS_PATH)}]})` +
    `.update({id:"/t3code-extras",path:"/t3code-extras",getParentRoute:${text(parent)}})`;
  const after = ({ end }, inserted) => ({ start: end, end, text: inserted });
  const edits = [
    after(update, `,${ROUTE_VAR}=${route}`),
    after(entry, `,${EXTRAS_CHILD_KEY}:${ROUTE_VAR}`),
    after(getProperty(labels, labs.path), `,${JSON.stringify(EXTRAS_PATH)}:${JSON.stringify(EXTRAS_LABEL)}`),
  ];
  return { edits, route, bindings: { factory: labsRoute.factory, labsRoute: labsRoute.node.id.name } };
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

  const children = objectsWith(ast, [EXTRAS_CHILD_KEY]);
  assert.equal(children.length, 1, "in the settings layout's children");
  assert.ok(isIdentifier(getProperty(children[0].node, EXTRAS_CHILD_KEY).value, ROUTE_VAR));
  const labels = objectsWith(ast, [EXTRAS_PATH]).filter(
    ({ node }) => stringValue(getProperty(node, EXTRAS_PATH).value) === EXTRAS_LABEL,
  );
  assert.equal(labels.length, 1, "a sidebar label");
  return [`route: ${EXTRAS_PATH}, rendered by the Labs route's component`, `label: ${EXTRAS_LABEL}`];
}

export function buildSettingsRoutePatch(source, context) {
  const plan = planSettingsRoute(source, context);
  const code = applyEdits(source, plan.edits);
  parseModule(code); // throws on a syntax error
  return { code, plan, report: selfTestSettingsRoute(code, plan) };
}

// ---------------------------------------------------------------- settings-nav (layout chunk)

// The settings layout: its sidebar items carry data-settings-section, and it is what the route around the
// settings pages loads.
const layoutClues = {
  "the sidebar's items": (source) =>
    source.includes("data-settings-section") && /["'`]\/settings\/[\w-]+["'`]:/.test(source),
  "the chunk its route loads": (source) => settingsRoutes(source).find((r) => r.path === "/settings")?.file,
};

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

export function planSettingsNav(source, { labs = { path: LABS_PATH }, notes } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);

  // group.paths.map((path) => ... <item data-settings-section={path}> <Icon of icons[path]> ...): every
  // `x.map((path) => ...)` with what tells whether it is that one.
  const lists = new Map();
  // Which of this module's variables its callback reads by path: { name of the variable -> its `.map` calls }.
  const readByPath = new Map();
  // G.has(pathname) || pathname === "/settings/projects" ...: the environment-free paths, and
  // <provider deviceOnly={G.has(pathname)}>.
  const globals = { compared: new Set(), deviceOnly: new Set() };
  // F("snap-shot", [["path", {...}], ...]): lucide's icon factory, for an icon of our own.
  const factories = new Tally();
  // The `.map` call whose callback has `name` as its first parameter, for a use of it at `ancestors`.
  const mapOf = (name, ancestors) => {
    const at = ancestors.findLastIndex((node) => scopeNames(node).includes(name));
    const [call, fn] = [ancestors[at - 1], ancestors[at]];
    return isMethodCall(call, "map") && call.arguments[0] === fn && isIdentifier(fn.params?.[0], name) ? call : null;
  };
  // The set asked in `G.has(...)`, a module-level name, or null.
  const askedSet = (node, ancestors) =>
    isMethodCall(node, "has") &&
    isIdentifier(node.callee.object) &&
    isModuleBinding(node.callee.object.name, ancestors, moduleNames)
      ? node.callee.object.name
      : null;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "Property" && propertyKey(node) === "data-settings-section" && isIdentifier(node.value)) {
      const call = mapOf(node.value.name, ancestors);
      if (call) lists.set(call, true);
    }
    if (isMethodCall(node, "map") && !lists.has(node)) lists.set(node, false);
    if (node.type === "MemberExpression" && node.computed && isIdentifier(node.object) && isIdentifier(node.property)) {
      const call = isModuleBinding(node.object.name, ancestors, moduleNames) && mapOf(node.property.name, ancestors);
      if (call) readByPath.set(node.object.name, (readByPath.get(node.object.name) ?? new Set()).add(call));
    }
    if (node.type === "LogicalExpression" && node.operator === "||") {
      const operands = [];
      const flatten = (n) =>
        n.type === "LogicalExpression" && n.operator === "||" ? (flatten(n.left), flatten(n.right)) : operands.push(n);
      flatten(node);
      const compared = operands.map((n) => comparedToString(n, "/settings/projects")).find(Boolean);
      if (compared)
        for (const n of operands)
          if (askedSet(n, ancestors) && isIdentifier(n.arguments[0], compared))
            globals.compared.add(askedSet(n, ancestors));
    }
    if (node.type === "Property" && propertyKey(node) === "deviceOnly")
      for (const value of isIdentifier(node.value) ? assignedValues(node.value.name, ancestors) : [node.value])
        if (askedSet(value, ancestors)) globals.deviceOnly.add(askedSet(value, ancestors));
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

  // { "/settings/general": GearIcon, ..., "/settings/labs": FlaskIcon, ... }
  const maps = pathMaps(ast, labs.path);
  const variableOf = ({ ancestors }) => ancestors.findLast((node) => node.type === "VariableDeclarator")?.id.name;
  const icons = agree(
    "the settings sidebar's icons",
    {
      "a component for each path": maps
        .filter(({ node }) => node.properties.every((p) => p.type === "Property" && isIdentifier(p.value)))
        .map(({ node }) => node),
      "read by the path of an item": maps.filter((map) => readByPath.has(variableOf(map))).map(({ node }) => node),
    },
    notes,
  );
  const labsProperty = getProperty(icons, labs.path);
  if (getProperty(icons, EXTRAS_PATH)) fail("the entry is already there");
  const iconsRead = readByPath.get(variableOf(maps.find(({ node }) => node === icons))) ?? new Set();
  const labsIcon = isIdentifier(labsProperty.value) && moduleNames.has(labsProperty.value.name);

  const list = agree(
    "the settings sidebar's items",
    {
      "data-settings-section": [...lists].filter(([, marked]) => marked).map(([call]) => call),
      "a list of paths": [...lists.keys()].filter((call) => isMember(call.callee.object, "paths")),
      "their icons": [...iconsRead],
    },
    notes,
  ).callee.object;
  // Without it the page has an environment picker above it, like most of T3's: no reason to lose the entry.
  let globalPaths = null;
  try {
    globalPaths = agree(
      "the settings without an environment",
      { "the paths compared next to them": globals.compared, "what switches the picker off": globals.deviceOnly },
      notes,
    );
  } catch (error) {
    notes?.push(`nav: the page has an environment picker (${error.message})`);
  }

  const edits = [
    { start: labsProperty.end, end: labsProperty.end, text: `,${JSON.stringify(EXTRAS_PATH)}:${NAV}.Icon` },
    { start: list.start, end: list.start, text: `${NAV}.paths(` },
    { start: list.end, end: list.end, text: `)` },
  ];
  return {
    edits,
    bindings: { factory: factories.top() ?? null, fallback: labsIcon ? labsProperty.value.name : null, globalPaths },
    after: labs.path,
    list: text(list),
  };
}

export function navPrelude(bindings, after = LABS_PATH) {
  const config = { path: EXTRAS_PATH, after, icon: { name: "t3code-extras", node: PUZZLE } };
  const getter = (key, expression) => `get ${key}(){return ${expression}}`;
  const page = [
    getter("factory", bindings.factory ?? "null"),
    getter("fallback", bindings.fallback ?? "()=>null"),
    getter("globalPaths", bindings.globalPaths ?? "null"),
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
  if (plan.bindings.globalPaths) assert.ok(globalPaths.has(EXTRAS_PATH), "a page without an environment picker");
  const more = ["/settings/maintenance", plan.after, "/settings/about", "/settings/archived"];
  assert.deepEqual(nav.paths(more), [
    "/settings/maintenance",
    plan.after,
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
    if (plan.bindings.fallback) assert.equal(nav.Icon, fallback);
    report.push("nav: lucide's icon factory not found, the Labs icon is used");
  }
  assert.equal(nav.Icon, nav.Icon, "made once");

  const ast = parseModule(code);
  const icons = objectsWith(ast, [plan.after, EXTRAS_PATH]);
  assert.equal(icons.length, 1, "an icon for the entry");
  assert.equal(
    code.slice(getProperty(icons[0].node, EXTRAS_PATH).value.start, getProperty(icons[0].node, EXTRAS_PATH).value.end),
    `${NAV}.Icon`,
  );
  assert.ok(code.includes(`${NAV}.paths(${plan.list}).map(`), "the sidebar lists the entry");
  report.push(`nav: "${EXTRAS_LABEL}" after Labs${plan.bindings.globalPaths ? ", without an environment picker" : ""}`);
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
export async function buildSettingsNavPatch(source, { built = [], archive, labsReady, labs, notes } = {}) {
  if (!built.includes("settings-route")) throw new Error("the settings route was not added (settings-route skipped)");
  await assertLabsReady(labsReady, { archive, built });
  const plan = planSettingsNav(source, { labs, notes });
  const at = afterImports(parseModule(source));
  const code = applyEdits(source, [...plan.edits, { start: at, end: at, text: navPrelude(plan.bindings, plan.after) }]);
  parseModule(code); // throws on a syntax error
  return { code, plan, report: selfTestSettingsNav(code, plan) };
}

// The Labs page: { path, file }. Its address is that of the route loading its chunk, so that the entry still
// goes right after the page if T3 gives it another address.
function labsPage(archive, findLabs, notes) {
  const file = findLabs(archive).split("/").at(-1);
  let path = null;
  archive.findScripts(CLIENT_ASSETS, (source) => {
    path ??= settingsRoutes(source).find((route) => route.file === file)?.path;
    return false;
  });
  if (path && path !== LABS_PATH) notes?.push(`clues: T3's Labs page is at ${path} now, known by its content`);
  return { path: path ?? LABS_PATH, file };
}

// `labsReady`, `findLabs(archive)`: see index.mjs.
export function settingsRouteFeatureFor(labsReady, findLabs) {
  return {
    id: "settings-route",
    title: "A route for the T3 Code Extras settings page",
    findTarget: (archive, notes) => findChunkByClues(archive, "the router's route tree", routeTreeClues, notes),
    async build(source, { built, archive, notes }) {
      await assertLabsReady(labsReady, { archive, built });
      return buildSettingsRoutePatch(source, { labs: labsPage(archive, findLabs, notes), notes });
    },
  };
}

export function settingsNavFeature(labsReady, findLabs) {
  return {
    id: "settings-nav",
    title: "T3 Code Extras entry in the Settings sidebar, under Labs",
    findTarget: (archive, notes) => findChunkByClues(archive, "the settings sidebar", layoutClues, notes),
    build: (source, { built, archive, notes }) =>
      buildSettingsNavPatch(source, { built, archive, labsReady, labs: labsPage(archive, findLabs), notes }),
  };
}
