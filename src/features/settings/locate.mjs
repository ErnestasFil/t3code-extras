// Finds where the "T3 Code Extras" section goes on T3 Code's Settings > Labs page (see src/ast.mjs for
// the approach).
//
//   Section  T3's settings section: the component rendered with JSX props id + title + children
//   Row      T3's settings row: the component rendered with JSX props description + control
//   Switch   the control of those rows that is rendered with checked + onCheckedChange. T3's plain
//            switch is preferred; its scoped switch (which also takes settingKeys, the server
//            settings it reflects) is the fallback and then gets an empty settingKeys.
//   site     the page: an element whose only prop is `children`, holding a settings section (the
//            Beta section). Its children become a fragment of that section and ours, so the extras
//            sit right below T3's own Labs switches, in the same page layout.
// Every binding must be a module-level name where it is used: the client is created at module level.
// Throws "locate: ..." when something can't be found; the feature is then skipped.
import {
  Tally,
  getProperty,
  isFunction,
  isIdentifier,
  isModuleBinding,
  jsxCall,
  jsxValues,
  moduleBindings,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";
import path from "node:path";

export const CLIENT = "__t3xSettings";

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

const propsOf = (call) => call.arguments[1];
const hasProps = (call, ...keys) => keys.every((key) => getProperty(propsOf(call), key));

export function planSettings(source) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);

  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const sections = new Tally();
  const rows = new Tally();
  const switches = new Tally();
  const scopedSwitches = new Tally();
  // Elements whose only prop is `children`: candidates for the page around the sections.
  const wrappers = [];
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
    const jsx = jsxCall(node);
    if (!jsx || !atModuleLevel(jsx.ns)) return;
    if (jsx.fn === "jsx") jsxNamespaces.add(jsx.ns);
    const [type, props] = node.arguments;
    if (!isIdentifier(type) || !atModuleLevel(type.name)) return;
    if (hasProps(node, "id", "title", "children")) sections.add(type.name);
    if (hasProps(node, "description", "control")) {
      rows.add(type.name);
      for (const control of jsxValues(getProperty(props, "control").value, ancestors)) {
        const [controlType] = control.arguments;
        if (!hasProps(control, "checked", "onCheckedChange") || !isIdentifier(controlType)) continue;
        if (!atModuleLevel(controlType.name)) continue;
        (hasProps(control, "settingKeys") ? scopedSwitches : switches).add(controlType.name);
      }
    }
    if (props?.type === "ObjectExpression" && props.properties.length === 1 && getProperty(props, "children"))
      wrappers.push({ call: node, ancestors: [...ancestors] });
  });

  const bindings = {
    jsx: jsxNamespaces.top(),
    React: reactNamespaces.top(),
    Section: sections.top(),
    Row: rows.top(),
    Switch: switches.top() ?? scopedSwitches.top(),
    scopedSwitch: !switches.top() && Boolean(scopedSwitches.top()),
  };
  if (!bindings.jsx || !bindings.React) fail("React bindings not found");
  if (!bindings.Section) fail("the settings section component (id, title, children) not found");
  if (!bindings.Row) fail("the settings row component (description, control) not found");
  if (!bindings.Switch) fail("the switch of the settings rows (checked, onCheckedChange) not found");

  const holdsSection = (call) => isIdentifier(call.arguments[0], bindings.Section);
  const sites = wrappers.filter(
    ({ call, ancestors }) =>
      !holdsSection(call) && jsxValues(getProperty(propsOf(call), "children").value, ancestors).some(holdsSection),
  );
  if (sites.length !== 1) fail(`the Labs page around its settings section found ${sites.length}x (need 1)`);

  const children = getProperty(propsOf(sites[0].call), "children").value;
  const ns = bindings.jsx;
  const edits = [
    { start: children.start, end: children.start, text: `(0,${ns}.jsxs)(${ns}.Fragment,{children:[` },
    { start: children.end, end: children.end, text: `,(0,${ns}.jsx)(${CLIENT}.Section,{})]})` },
  ];
  return { edits, bindings, page: text(sites[0].call.arguments[0]) };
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
  ].join(",");
  const extras = extraSources.map((source) => `,(${source})()`).join("");
  return `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),${JSON.stringify(config)}${extras});\n`;
}
