// Finds where the update notice goes (see src/ast.mjs for the approach). Two files are patched:
//
// T3 Code's main web chunk (planUpdateNotice):
//   site     the sidebar's update widget: the component returning a fragment whose children include
//            the item with the `data-sidebar-update` prop (T3's own update button). The notice
//            becomes the next child, so both show when both have an update.
//   Item     the type of that item (the sidebar menu item), reused for the notice
//   Icon     T3's update icon: the component rendered with { status, downloadPercent,
//            isCheckAnimating } in that widget
//   Dialog   the alert dialog's parts, each the component carrying its `data-slot` string
//            ("alert-dialog-popup", "-header", ...); Root is rendered with { open, onOpenChange }
//            around the popup
//   Button   rendered as the dialog's close button (`render` of the alert-dialog-close part)
//   Tooltip  (optional) the tooltip around T3's update button: { Root, Trigger, Popup }; without
//            it the notice uses the browser's own tooltip
//
// T3 Code's desktop main process, main.cjs (planUpdateService): the handler passed to
// `electron.protocol.handle(scheme, handler)`, which serves the app's pages, is wrapped so the
// notice's requests reach the update service (service.js).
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
  jsxCall,
  moduleBindings,
  parseModule,
  stringValue,
  walk,
} from "../../ast.mjs";

export const CLIENT = "__t3xUpdateNotice";
export const SERVICE = "__t3xUpdateService";
export const ROUTE = "/__t3code-extras/update/";

const DIALOG_SLOTS = {
  Popup: "alert-dialog-popup",
  Header: "alert-dialog-header",
  Footer: "alert-dialog-footer",
  Title: "alert-dialog-title",
  Description: "alert-dialog-description",
  Close: "alert-dialog-close",
};

const fail = (message) => {
  throw new Error(`locate: ${message}`);
};

// The JSX calls an expression can stand for: itself, the branches of a conditional, or (for a local
// name) the values assigned to it in the enclosing component.
function jsxValues(node, ancestors) {
  if (!node) return [];
  if (node.type === "ConditionalExpression")
    return [...jsxValues(node.consequent, ancestors), ...jsxValues(node.alternate, ancestors)];
  if (node.type === "LogicalExpression") return jsxValues(node.right, ancestors);
  if (node.type === "SequenceExpression") return jsxValues(node.expressions.at(-1), ancestors);
  if (isIdentifier(node))
    return assignedValues(node.name, ancestors).flatMap((value) => (isIdentifier(value) ? [] : jsxValues(value, [])));
  return jsxCall(node) ? [node] : [];
}

const propsOf = (call) => call.arguments[1];
const hasProps = (call, ...keys) => keys.every((key) => getProperty(propsOf(call), key));
const isSidebarUpdateItem = (call) => hasProps(call, "data-sidebar-update");

// The module-level function (declaration, or `var x = function/arrow`) around the node with these
// ancestors: its name, or null.
function topLevelFunctionName(ancestors) {
  const [, statement, declarator, init] = ancestors;
  if (statement?.type === "FunctionDeclaration") return statement.id.name;
  if (statement?.type === "VariableDeclaration" && declarator?.type === "VariableDeclarator" && isFunction(init))
    return isIdentifier(declarator.id) ? declarator.id.name : null;
  return null;
}

export function planUpdateNotice(source) {
  const ast = parseModule(source);
  const moduleNames = moduleBindings(ast);
  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const slots = Object.fromEntries(Object.keys(DIALOG_SLOTS).map((part) => [part, new Set()]));
  const sites = [];
  const openCalls = []; // { call, ancestors } with { open, onOpenChange }
  const closeCalls = []; // { call, ancestors } rendering something
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    if (node.type === "MemberExpression" && !node.computed && isIdentifier(node.object)) {
      if (
        ["useState", "useEffect", "useSyncExternalStore"].includes(node.property.name) &&
        atModuleLevel(node.object.name)
      )
        reactNamespaces.add(node.object.name);
      return;
    }
    const jsx = jsxCall(node);
    if (!jsx || !atModuleLevel(jsx.ns)) return;
    if (jsx.fn === "jsx") jsxNamespaces.add(jsx.ns);
    const [type, props] = node.arguments;
    const slot = stringValue(getProperty(props, "data-slot")?.value);
    for (const [part, name] of Object.entries(DIALOG_SLOTS))
      if (slot === name) {
        const owner = topLevelFunctionName(ancestors);
        if (owner) slots[part].add(owner);
      }
    if (hasProps(node, "open", "onOpenChange", "children")) openCalls.push({ call: node, ancestors: [...ancestors] });
    if (hasProps(node, "render") && isIdentifier(type)) closeCalls.push({ call: node, ancestors: [...ancestors] });
    // The fragment holding T3's update item.
    const children = getProperty(props, "children")?.value;
    if (isMember(type, "Fragment") && children?.type === "ArrayExpression")
      for (const element of children.elements)
        if (jsxValues(element, ancestors).some(isSidebarUpdateItem))
          sites.push({ array: children, element, ancestors: [...ancestors] });
  });

  const bindings = { jsx: jsxNamespaces.top(), React: reactNamespaces.top() };
  if (!bindings.jsx || !bindings.React) fail("React bindings not found");
  if (sites.length !== 1) fail(`the sidebar's update widget found ${sites.length}x (need 1)`);
  const site = sites[0];
  const component = site.ancestors.findLast(isFunction);
  if (!component) fail("the update widget is not inside a component");
  const moduleLevel = (node) => isIdentifier(node) && moduleNames.has(node.name);

  // Within the widget: T3's update item, its icon and its tooltip.
  const items = new Tally();
  const icons = new Tally();
  const tooltips = [];
  walk.fullAncestor(component, (node, _state, inner) => {
    if (!jsxCall(node)) return;
    const [type, props] = node.arguments;
    const ancestors = [...site.ancestors.slice(0, site.ancestors.indexOf(component)), ...inner];
    const usable = isIdentifier(type) && isModuleBinding(type.name, ancestors, moduleNames);
    if (isSidebarUpdateItem(node) && usable) items.add(type.name);
    if (hasProps(node, "status", "downloadPercent", "isCheckAnimating") && usable) icons.add(type.name);
    // Tooltip: Root { children: [Trigger { render }, Popup { side, ... } (possibly conditional)] }
    const children = getProperty(props, "children")?.value;
    if (usable && children?.type === "ArrayExpression" && children.elements.length === 2) {
      const [trigger] = jsxValues(children.elements[0], ancestors).filter((c) => hasProps(c, "render"));
      const [popup] = jsxValues(children.elements[1], ancestors).filter((c) => hasProps(c, "side", "children"));
      if (trigger && popup && moduleLevel(trigger.arguments[0]) && moduleLevel(popup.arguments[0]))
        tooltips.push({ Root: type.name, Trigger: trigger.arguments[0].name, Popup: popup.arguments[0].name });
    }
  });
  bindings.Item = items.top();
  bindings.Icon = icons.top();
  if (!bindings.Item) fail("the sidebar update item's component not found");
  if (!bindings.Icon) fail("T3's update icon (status, downloadPercent, isCheckAnimating) not found");
  // The tooltip around a button (Trigger renders an element we pass): one shape only, else none.
  const tooltipKeys = new Set(tooltips.map((t) => `${t.Root},${t.Trigger},${t.Popup}`));
  bindings.Tooltip = tooltipKeys.size === 1 ? tooltips[0] : null;

  // The alert dialog.
  const dialog = {};
  for (const [part, names] of Object.entries(slots)) {
    const found = [...names].filter((name) => moduleNames.has(name));
    if (found.length !== 1) fail(`the alert dialog's ${DIALOG_SLOTS[part]} found ${found.length}x (need 1)`);
    dialog[part] = found[0];
  }
  const roots = new Set();
  for (const { call, ancestors } of openCalls) {
    const type = call.arguments[0];
    const children = getProperty(propsOf(call), "children").value;
    if (moduleLevel(type) && jsxValues(children, ancestors).some((c) => isIdentifier(c.arguments[0], dialog.Popup)))
      roots.add(type.name);
  }
  if (roots.size !== 1) fail(`the alert dialog's root found ${roots.size}x (need 1)`);
  dialog.Root = [...roots][0];
  const buttons = new Tally();
  for (const { call, ancestors } of closeCalls)
    if (isIdentifier(call.arguments[0], dialog.Close))
      for (const rendered of jsxValues(getProperty(propsOf(call), "render").value, ancestors))
        if (moduleLevel(rendered.arguments[0])) buttons.add(rendered.arguments[0].name);
  bindings.Button = buttons.top();
  if (!bindings.Button) fail("the button rendered by the alert dialog's close part not found");
  bindings.Dialog = dialog;

  const element = `(0,${bindings.jsx}.jsx)(${CLIENT}.Indicator,{})`;
  const edits = [{ start: site.element.end, end: site.element.end, text: `,${element}` }];
  return { edits, bindings, widget: component.id?.name ?? null };
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(bindings, { clientSource, featureFlagsSource, config }) {
  const getter = (key, expression) => `get ${key}(){return ${expression}}`;
  const object = (parts) =>
    `{${Object.entries(parts)
      .map(([key, name]) => getter(key, name))
      .join(",")}}`;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsx}.jsxs??${bindings.jsx}.jsx`),
    getter("React", bindings.React),
    getter("Item", bindings.Item),
    getter("Icon", bindings.Icon),
    getter("Button", bindings.Button),
    getter("Dialog", object(bindings.Dialog)),
    getter("Tooltip", bindings.Tooltip ? object(bindings.Tooltip) : "null"),
  ].join(",");
  return `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),${JSON.stringify(config)});\n`;
}

// ---- the main process
export function planUpdateService(source) {
  const ast = parseModule(source);
  // Every protocol.handle(...) call counts: with a second one (another scheme, a handler passed by
  // name) it would be unclear which one serves the app's pages.
  const calls = [];
  walk.simple(ast, {
    CallExpression(node) {
      // electron.protocol.handle(...) or, destructured, protocol.handle(...): the same call sites
      // findMainProcessScript's text search sees.
      const owner = node.callee.object;
      if (isMember(node.callee, "handle") && (isMember(owner, "protocol") || isIdentifier(owner, "protocol")))
        calls.push(node);
    },
  });
  if (calls.length !== 1) fail(`the app protocol's handler (protocol.handle) found ${calls.length}x (need 1)`);
  const [scheme, handler] = calls[0].arguments;
  if (!scheme || !isFunction(handler)) fail("the app protocol's handler is not a function written at the call");
  // Before the first statement, after a "use strict" directive if there is one.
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

// The service, created first thing in main.cjs. If creating it fails, T3 Code's handler is used as
// it is: the patch must never keep the app from starting.
export function servicePrelude({ serviceSource, config }) {
  return (
    `\nvar ${SERVICE}=(()=>{try{return(${serviceSource})(require,${JSON.stringify(config)},globalThis)}` +
    `catch(error){console.warn("[t3code-extras update service]",error);return{protocolHandler:(handler)=>handler}}})();\n`
  );
}
