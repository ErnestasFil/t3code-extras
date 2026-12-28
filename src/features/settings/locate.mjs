// Finds what the "T3 Code Extras" settings need in T3 Code's Labs chunk (see src/ast.mjs for the
// approach). The extras either get a page of their own (Settings > T3 Code Extras, see sidebar.mjs),
// drawn by the Labs route's component, or sit on the Labs page below T3's own switches.
//
//   Section  T3's settings section: the component of its Beta section, which holds the Labs page's rows
//            (see isBeta)
//   Row      T3's settings row: the component rendered with JSX props description + control
//   Switch   the control of those rows that is rendered with checked + onCheckedChange. T3's plain
//            switch is preferred; its scoped switch (which also takes settingKeys, the server
//            settings it reflects) is the fallback and then gets an empty settingKeys.
//   React    the namespace the chunk calls hooks on. Since 0.1.18-nightly.20261223.6656 the chunk calls
//            none itself: React is then imported from where a neighbour chunk gets it (planReact).
//   site     the element right around the Beta section, whatever its other props and however the section
//            gets there (see drawnElements in ../lookups.mjs). On the Labs page its children become a
//            fragment of them and ours, so the extras sit right below T3's own Labs switches, in the
//            same page layout; its other props stay as they are (T3's page has a `banner` since 6656).
//   PageWrapper  T3's settings page container, which holds our own page: the element around the Beta
//            section that comes from the same T3 module as the section, or else the only one there is.
//   useNavigate, Link  optional: T3's navigate hook (`n = N()`, later `n({ to })`), or else its link
//            component (JSX props to: "/settings/..." + children), for the Labs page's link to the
//            extras' own page.
//   component  the chunk's export `component`: the Labs route's component. For a page of our own it
//            is wrapped (see planLabsRoute).
// Every binding must be a module-level name where it is used: the client is created at module level.
// Throws "locate: ..." when something can't be found; the feature is then skipped.
import {
  Tally,
  assignedValues,
  getProperty,
  isFunction,
  isIdentifier,
  isModuleBinding,
  jsxCall,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";
import { CLIENT_ASSETS } from "../assets.mjs";
import { drawnElements, draws, hasProps, innermost, only, propsOf } from "../lookups.mjs";
import path from "node:path";

export const CLIENT = "__t3xSettings";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// T3's Beta section, which is on the Labs page only: <Section id="beta" title=...> or, since
// 0.1.19-nightly.20261228.6911, <Section {...subsection("beta")}>, whose props are kept in a local first.
const isBeta = (call, ancestors) => {
  if (!hasProps(call, "children")) return false;
  const props = propsOf(call);
  if (getProperty(props, "id"))
    return hasProps(call, "title") && stringValue(getProperty(props, "id").value) === "beta";
  const named = (value) =>
    value.type === "CallExpression" && !jsxCall(value) && value.arguments.some((arg) => stringValue(arg) === "beta");
  return props.properties.some(
    ({ type, argument }) =>
      type === "SpreadElement" &&
      (isIdentifier(argument) ? assignedValues(argument.name, ancestors) : [argument]).some(named),
  );
};

// Which module each imported name comes from.
const importedFrom = (ast) =>
  new Map(
    ast.body
      .filter((node) => node.type === "ImportDeclaration")
      .flatMap((node) => node.specifiers.map((spec) => [spec.local.name, node.source.value])),
  );

// `archive`: where the chunk's neighbours are, to import React when the chunk doesn't use it itself.
export function planSettings(source, { archive } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);

  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const sections = new Set();
  const rows = new Set();
  const switches = new Set();
  const scopedSwitches = new Set();
  const links = new Tally();
  // Elements with `children`: candidates for the page around the Beta section.
  const wrappers = [];
  const betas = new Set();
  // `n = N()` ... `n({ to: ... })`: T3's navigate hook (optional; the Labs page's link to our page).
  const navigators = new Tally();
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    if (node.type === "MemberExpression" && !node.computed && isIdentifier(node.object)) {
      if (
        ["useSyncExternalStore", "useState", "useEffect"].includes(node.property.name) &&
        atModuleLevel(node.object.name)
      )
        reactNamespaces.add(node.object.name);
      return;
    }
    // n({ to, ... }) where, in the same component, n = N(): N is the navigate hook.
    if (
      node.type === "CallExpression" &&
      isIdentifier(node.callee) &&
      node.arguments[0]?.type === "ObjectExpression" &&
      getProperty(node.arguments[0], "to")
    )
      for (const value of assignedValues(node.callee.name, ancestors))
        if (
          value.type === "CallExpression" &&
          value.arguments.length === 0 &&
          isIdentifier(value.callee) &&
          atModuleLevel(value.callee.name)
        )
          navigators.add(value.callee.name);
    const jsx = jsxCall(node);
    if (!jsx || !atModuleLevel(jsx.ns)) return;
    if (jsx.fn === "jsx") jsxNamespaces.add(jsx.ns);
    const [type, props] = node.arguments;
    if (hasProps(node, "children")) wrappers.push({ call: node, ancestors: [...ancestors] });
    if (isBeta(node, ancestors)) betas.add(node);
    if (!isIdentifier(type) || !atModuleLevel(type.name)) return;
    if (betas.has(node)) sections.add(type.name);
    if (hasProps(node, "to", "children") && stringValue(getProperty(props, "to").value)?.startsWith("/settings/"))
      links.add(type.name);
    if (hasProps(node, "description", "control")) {
      rows.add(type.name);
      for (const { call, ancestors: around } of drawnElements(getProperty(props, "control").value, ancestors)) {
        const [controlType] = call.arguments;
        if (!hasProps(call, "checked", "onCheckedChange") || !isIdentifier(controlType)) continue;
        if (!isModuleBinding(controlType.name, around, moduleNames)) continue;
        (hasProps(call, "settingKeys") ? scopedSwitches : switches).add(controlType.name);
      }
    }
  });

  const jsx = jsxNamespaces.top();
  const React = reactNamespaces.top();
  if (!jsx) fail("React bindings not found");
  const imported = React ? null : planReact(ast, archive);
  const Section = only(sections, "the settings section component (T3's Beta section)");
  // Other components may take the same props: those from the section's module, T3's settings layout, count first.
  const modules = importedFrom(ast);
  const ofLayout = (names) => {
    const same = [...names].filter((name) => modules.has(Section) && modules.get(name) === modules.get(Section));
    return same.length ? same : [...names];
  };
  const bindings = {
    useNavigate: navigators.top() ?? null,
    Link: links.top() ?? null,
    jsx,
    React: React ?? REACT,
    Section,
    Row: only(ofLayout(rows), "the settings row component (description, control)"),
    Switch: only(
      switches.size ? switches : scopedSwitches,
      "the switch of the settings rows (checked, onCheckedChange)",
    ),
    scopedSwitch: switches.size === 0,
  };

  const childrenOf = (call) => getProperty(propsOf(call), "children").value;
  const holdsBeta = ({ call, ancestors }) => draws(childrenOf(call), ancestors, (c) => betas.has(c));
  const around = wrappers.filter((element) => !betas.has(element.call) && holdsBeta(element));
  const site = only(innermost(around), "the Labs page around its settings section").call;
  const children = childrenOf(site);
  const ns = bindings.jsx;
  const edits = [
    { start: children.start, end: children.start, text: `(0,${ns}.jsxs)(${ns}.Fragment,{children:[` },
    { start: children.end, end: children.end, text: `,(0,${ns}.jsx)(${CLIENT}.Section,{})]})` },
    ...(imported?.edits ?? []),
  ];
  // Our own page needs T3's page container itself. When it can't be told which element that is, there
  // is no page of our own and the extras stay on the Labs page.
  const pages = ofLayout(
    new Set(
      around.map(({ call, ancestors }) => {
        const [type] = call.arguments;
        return isIdentifier(type) && isModuleBinding(type.name, ancestors, moduleNames) ? type.name : null;
      }),
    ),
  );
  bindings.PageWrapper = pages.length === 1 ? pages[0] : null;
  return { edits, bindings, page: text(site.arguments[0]), declaration: imported?.declaration ?? "" };
}

// React for a chunk that doesn't use it itself. A chunk it imports from (its neighbour, e.g. T3's
// settings layout) has `R = interop(load(), 1)` with R.useState(...) calls, and imports `load`, the
// loader of the React module, from a third chunk. When our chunk imports from that one too, it gets
// the same loader under a name of our own. Smallest neighbour first: T3's largest chunks take long
// to parse. Throws "locate: ..." when there is none.
export const REACT = "__t3xReact";
const REACT_LOADER = "__t3xReactLoader";
const HOOKS = ["useState", "useEffect", "useSyncExternalStore"];
const namedImports = (ast) =>
  ast.body.filter(
    (node) =>
      node.type === "ImportDeclaration" &&
      /^\.\/[^/]+$/.test(node.source.value) &&
      node.specifiers.length > 0 &&
      node.specifiers.every((spec) => spec.type === "ImportSpecifier"),
  );
function planReact(ast, archive) {
  const missing = "React bindings not found";
  if (!archive) fail(`${missing} (the chunk calls no hooks; its neighbours weren't looked at)`);
  const own = moduleBindings(ast);
  if (own.has(REACT) || own.has(REACT_LOADER)) fail("our names for React are taken");
  const targets = new Map(namedImports(ast).map((node) => [node.source.value, node]));
  const neighbours = [...targets.keys()]
    .map((from) => ({ from, source: archive.readText(path.posix.join(CLIENT_ASSETS, from)) }))
    .sort((a, b) => a.source.length - b.source.length);
  for (const { source } of neighbours) {
    if (!HOOKS.some((hook) => source.includes(`.${hook}`))) continue;
    const other = parseModule(source);
    const names = moduleBindings(other);
    const namespaces = new Tally();
    walk.fullAncestor(other, (node, _state, ancestors) => {
      if (
        node.type === "MemberExpression" &&
        !node.computed &&
        isIdentifier(node.object) &&
        HOOKS.includes(node.property.name) &&
        isModuleBinding(node.object.name, ancestors, names)
      )
        namespaces.add(node.object.name);
    });
    if (!namespaces.top()) continue;
    const init = other.body
      .flatMap((node) => (node.type === "VariableDeclaration" ? node.declarations : []))
      .find((d) => isIdentifier(d.id, namespaces.top()))?.init;
    // interop(load(), 1), or load() alone
    const load = init?.arguments?.[0]?.type === "CallExpression" ? init.arguments[0] : init;
    if (load?.type !== "CallExpression" || load.arguments.length > 0 || !isIdentifier(load.callee)) continue;
    for (const node of namedImports(other)) {
      const spec = node.specifiers.find((s) => s.local.name === load.callee.name);
      const target = spec && targets.get(node.source.value);
      if (!target) continue;
      const at = target.specifiers.at(-1).end;
      return {
        edits: [{ start: at, end: at, text: `,${spec.imported.name ?? spec.imported.value} as ${REACT_LOADER}` }],
        declaration: `\nvar ${REACT}=${REACT_LOADER}();\n`,
      };
    }
  }
  return fail(`${missing} (neither in the chunk nor in one it imports from)`);
}

// The route component wrapper for a page of our own: `export { Te as component }` becomes
// `export { __t3xLabsRoute as component }`, a function that draws the extras on their own route and
// T3's Labs page (Te, unchanged) everywhere else. Throws "locate: ..." when the export isn't there.
export const LABS_ROUTE = "__t3xLabsRoute";
export function planLabsRoute(source) {
  const ast = parseModule(source);
  const moduleNames = moduleBindings(ast);
  const specifiers = ast.body
    .filter((node) => node.type === "ExportNamedDeclaration" && !node.source && !node.declaration)
    .flatMap((node) => node.specifiers)
    .filter((s) => (s.exported.name ?? s.exported.value) === "component");
  if (specifiers.length !== 1) fail(`the Labs route's component export found ${specifiers.length}x (need 1)`);
  const local = specifiers[0].local;
  if (!isIdentifier(local) || !moduleNames.has(local.name)) fail("the Labs route's component isn't a module binding");
  if (moduleNames.has(LABS_ROUTE)) fail("the Labs route is already wrapped");
  return {
    component: local.name,
    // `export { component }` names both with one identifier: keep the exported name.
    edits: [
      {
        start: local.start,
        end: local.end,
        text: local.start === specifiers[0].exported.start ? `${LABS_ROUTE} as component` : LABS_ROUTE,
      },
    ],
    // A function declaration: hoisted, and it reads the component only when rendered.
    declaration: `\nfunction ${LABS_ROUTE}(props){return ${CLIENT}.Route(${local.name},props)}\n`,
  };
}

// Where the header's version and links go: "titleAction" when T3's settings section takes that prop
// (it shows it right after the title), otherwise "title" (they go into the title itself). The
// section usually comes from another chunk: it is followed through the import to its declaration,
// whose props must name titleAction. Without the archive, or when that can't be confirmed, "title".
// Returns { slot, reason }.
export function planHeader(source, section, { archive, relPath } = {}) {
  const title = (reason) => ({ slot: "title", reason });
  if (!archive || !relPath) return title("the section's chunk wasn't looked at");
  try {
    let declaring = { source, ast: parseModule(source), name: section };
    const specifier = declaring.ast.body
      .filter((node) => node.type === "ImportDeclaration")
      .flatMap((node) => node.specifiers.map((spec) => ({ spec, from: node.source.value })))
      .find(({ spec }) => spec.local.name === section);
    if (specifier) {
      const { spec, from } = specifier;
      if (spec.type !== "ImportSpecifier" || !/^\.\.?\//.test(from)) return title(`the section is imported oddly`);
      const file = path.posix.normalize(path.posix.join(path.posix.dirname(relPath), from));
      const imported = spec.imported.name ?? spec.imported.value;
      const otherSource = archive.readText(file);
      const otherAst = parseModule(otherSource);
      const exported = otherAst.body
        .filter((node) => node.type === "ExportNamedDeclaration" && !node.source)
        .flatMap((node) => node.specifiers)
        .find((s) => (s.exported.name ?? s.exported.value) === imported);
      if (!exported) return title(`the section's export not found in ${file}`);
      declaring = { source: otherSource, ast: otherAst, name: exported.local.name };
    }
    const declaration = declaring.ast.body
      .flatMap((node) =>
        node.type === "FunctionDeclaration"
          ? [{ id: node.id, fn: node }]
          : node.type === "VariableDeclaration"
            ? node.declarations.map((d) => ({ id: d.id, fn: d.init }))
            : [],
      )
      .find(({ id, fn }) => isIdentifier(id, declaring.name) && isFunction(fn));
    if (!declaration) return title("the section's declaration not found");
    let takes = false;
    walk.full(declaration.fn, (node) => {
      if (node.type === "ObjectPattern" && node.properties.some((p) => propertyKey(p) === "titleAction")) takes = true;
    });
    return takes ? { slot: "titleAction", reason: null } : title("the section takes no titleAction");
  } catch (error) {
    return title(`the section's chunk could not be read: ${error.message}`);
  }
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(bindings, { clientSource, featureFlagsSource, config, extraSources = [] }) {
  const getter = (key, expression) => `get ${key}(){return ${expression}}`;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsx}.jsxs??${bindings.jsx}.jsx`),
    getter("Fragment", `${bindings.jsx}.Fragment`),
    getter("React", bindings.React),
    getter("Section", bindings.Section),
    getter("Row", bindings.Row),
    getter("Switch", bindings.Switch),
    getter("scopedSwitch", String(bindings.scopedSwitch)),
    getter("PageWrapper", bindings.PageWrapper ?? "null"),
    getter("useNavigate", bindings.useNavigate ?? "null"),
    getter("Link", bindings.Link ?? "null"),
    getter("useProjects", bindings.useProjects ?? "null"),
  ].join(",");
  const extras = extraSources.map((source) => `,(${source})()`).join("");
  return `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),${JSON.stringify(config)}${extras});\n`;
}
