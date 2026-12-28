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
// Before a T3 Code update (planT3Update and planInstallDetail, both optional: without them the notice
// works, and `plan` says what is off), the notice says whether the extras work with the new build. T3's
// own functions and elements are wrapped, no click is listened for:
//   install   T3's function that installs a downloaded update: (bridge, version, ...) -> did it. Every way
//             to an update in T3's window ends there: the sidebar's button, its "update everything" dialog
//             and Restart, the button and the track switch in Settings (they import it)
//   confirm   (optional) T3's "Install update … and restart?" in front of it, so that our question comes
//             first and not second
//   button    the sidebar's update button: its icon gets the dot, its tooltip and (optional) the release
//             notes shown instead of it get our line
//   toasts    (optional) T3's toast manager, for "You can update T3 Code now"
//   menu      in main.cjs, the text of the native "Restart to install?" of Check for Updates…
//
// Every binding must be a module-level name: the client is created at module level.
// Throws "locate: ..." when something can't be found; the feature is then skipped.
import {
  Tally,
  assignedValues,
  containsString,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  isModuleBinding,
  isMethodCall,
  jsxCall,
  jsxValues,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";
import { agree } from "../lookups.mjs";

export const CLIENT = "__t3xUpdateNotice";
export const SERVICE = "__t3xUpdateService";
export const ROUTE = "/__t3code-extras/update/";
// The window event that asks the sidebar's update notice to open its dialog (sent by the header of
// the "T3 Code Extras" settings, another chunk).
export const OPEN_EVENT = "t3code-extras:open-update";
// Sent by the extras settings after "Check now", so the sidebar's notice asks the main process again.
export const CHECKED_EVENT = "t3code-extras:update-checked";

// The hidden line about the offered build that describes T3's update button to a screen reader.
export const DESCRIPTION_ID = "t3x-un-t3-fit";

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

export function planUpdateNotice(source, { notes = [] } = {}) {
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
        tooltips.push({ Root: type.name, Trigger: trigger.arguments[0].name, Popup: popup.arguments[0].name, popup });
    }
  });
  bindings.Item = items.top();
  bindings.Icon = icons.top();
  if (!bindings.Item) fail("the sidebar update item's component not found");
  if (!bindings.Icon) fail("T3's update icon (status, downloadPercent, isCheckAnimating) not found");
  // The tooltip around a button (Trigger renders an element we pass): one shape only, else none.
  const tooltipKeys = new Set(tooltips.map((t) => `${t.Root},${t.Trigger},${t.Popup}`));
  bindings.Tooltip = null;
  if (tooltipKeys.size === 1) {
    const { Root, Trigger, Popup } = tooltips[0];
    bindings.Tooltip = { Root, Trigger, Popup };
  }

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

  // What's said before a T3 Code update.
  let t3Update = null;
  let t3UpdateOff = null;
  bindings.toasts = null;
  try {
    const popups = [...new Set(tooltips.map((t) => t.popup))];
    t3Update = planT3Update(ast, { site, component, moduleNames, bindings, popups, notes });
    bindings.toasts = t3Update.toasts;
    edits.push(...t3Update.edits);
  } catch (error) {
    t3UpdateOff = error.message;
  }
  return { edits, bindings, widget: component.id?.name ?? null, t3Update, t3UpdateOff };
}

// The value of a prop, replaced by what `method` of our client makes of it.
const wrapped = (value, method) => [
  { start: value.start, end: value.start, text: `${CLIENT}.${method}(` },
  { start: value.end, end: value.end, text: ")" },
];
// An async function's body, run by `method` of our client: it gets the function's second parameter, the
// body and `extra`. (T3's function declarations use neither `this` nor `arguments`: checked.)
const guarded = (fn, method, extra = "") => [
  {
    start: fn.body.start + 1,
    end: fn.body.start + 1,
    text: `return ${CLIENT}.${method}(${fn.params[1].name},async()=>{`,
  },
  { start: fn.body.end - 1, end: fn.body.end - 1, text: `}${extra});` },
];

function planT3Update(ast, { site, component, moduleNames, bindings, popups, notes }) {
  const functions = new Map();
  for (const statement of ast.body) {
    const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (node?.type === "FunctionDeclaration") functions.set(node.id.name, node);
  }
  // Which of T3's functions a node calls, and whether something in it is a call to one of `names`.
  const callsTo = (node, names) => {
    let found = false;
    walk.full(node, (n) => {
      if (n.type === "CallExpression" && isIdentifier(n.callee) && names.has(n.callee.name)) found = true;
    });
    return found;
  };
  const has = (node, test) => {
    let found = false;
    walk.full(node, (n) => {
      if (!found && test(n)) found = true;
    });
    return found;
  };
  // An async declaration we can wrap: (x, version, ...) with a body of its own.
  const wrappable = ([, fn]) =>
    fn.async &&
    !fn.generator &&
    isIdentifier(fn.params[1]) &&
    !has(fn.body, (n) => n.type === "ThisExpression" || isIdentifier(n, "arguments"));
  const candidates = [...functions].filter(wrappable);
  const namesOf = (entries) => entries.map(([name]) => name);

  // T3's install function.
  const direct = new Set(namesOf([...functions].filter(([, fn]) => has(fn, (n) => isMethodCall(n, "installUpdate")))));
  const handedOver = new Set();
  walk.full(ast, (node) => {
    if (node.type !== "Property" || propertyKey(node) !== "installLocal" || !isFunction(node.value)) return;
    walk.full(node.value, (n) => {
      if (n.type === "CallExpression" && isIdentifier(n.callee) && functions.has(n.callee.name))
        handedOver.add(n.callee.name);
    });
  });
  const install = agree(
    "T3's function that installs an update",
    {
      "it runs the desktop bridge's installUpdate": namesOf(
        candidates.filter(([name, fn]) => direct.has(name) || callsTo(fn, direct)),
      ),
      "its message when that fails": namesOf(
        candidates.filter(([, fn]) => containsString(fn, "Could not install update")),
      ),
      "handed over as installLocal": [...handedOver],
    },
    notes,
  );
  if (!candidates.some(([name]) => name === install))
    fail(`T3's function that installs an update (${install}) changed`);
  const edits = guarded(functions.get(install), "installing", ",!1");

  // Its question in front of it. Without it ours comes after T3's.
  let confirm = null;
  try {
    confirm = agree(
      "T3's question before an update",
      {
        "it installs what was downloaded": namesOf(
          candidates.filter(
            ([name, fn]) =>
              name !== install && callsTo(fn, new Set([install])) && has(fn, (n) => isMember(n, "downloadedVersion")),
          ),
        ),
        "its message when that fails": namesOf(
          candidates.filter(([, fn]) => containsString(fn, "Could not confirm update")),
        ),
      },
      notes,
    );
    edits.push(...guarded(functions.get(confirm), "confirming"));
  } catch (error) {
    confirm = null;
    notes.push(`before a T3 Code update: our question comes after T3's (${error.message})`);
  }

  // The sidebar's button.
  const outside = site.ancestors.slice(0, site.ancestors.indexOf(component));
  const by = { rendered: [], installs: [], icon: [] };
  const runs = new Set([install, confirm].filter(Boolean));
  const popovers = [];
  walk.fullAncestor(component, (node, _state, inner) => {
    if (!jsxCall(node)) return;
    const [type, props] = node.arguments;
    const ancestors = [...outside, ...inner];
    if (
      getProperty(props, "tooltipStyle") ||
      jsxValues(getProperty(props, "children")?.value, ancestors).some(
        (child) => hasProps(child, "shell", "state") && !hasProps(child, "embedded"),
      )
    )
      popovers.push(node);
    const render = getProperty(props, "render")?.value;
    for (const element of render ? jsxValues(render, ancestors) : [])
      by.rendered.push(
        ...(stringValue(element.arguments[0]) === "button"
          ? [element]
          : jsxValues(getProperty(propsOf(element), "render")?.value, ancestors)),
      );
    if (stringValue(type) !== "button") return;
    const click = getProperty(props, "onClick")?.value;
    const handlers = isIdentifier(click) ? assignedValues(click.name, ancestors) : [click];
    if (handlers.some((handler) => isFunction(handler) && callsTo(handler, runs))) by.installs.push(node);
    if (
      iconsIn(getProperty(props, "children")?.value, ancestors).some((c) => isIdentifier(c.arguments[0], bindings.Icon))
    )
      by.icon.push(node);
  });
  const button = agree(
    "T3's update button",
    {
      "the button its tooltip is around": by.rendered.filter((n) => stringValue(n.arguments[0]) === "button"),
      "its click installs the update": by.installs,
      "it shows T3's update icon": by.icon,
    },
    notes,
  );
  const props = propsOf(button);
  const icon = getProperty(props, "children")?.value;
  if (!icon) fail("the icon of T3's update button not found");
  if (getProperty(props, "aria-describedby")) fail("T3's update button already has a description");
  edits.push(...wrapped(icon, "mark"));
  const first = props.properties[0].start;
  edits.push({ start: first, end: first, text: `"aria-describedby":${JSON.stringify(DESCRIPTION_ID)},` });

  if (popups.length !== 1) fail(`the tooltip of T3's update button found ${popups.length}x (need 1)`);
  edits.push(...wrapped(getProperty(propsOf(popups[0]), "children").value, "tip"));
  const releaseNotes = [...new Set(popovers)];
  const shown = releaseNotes.length === 1 ? getProperty(propsOf(releaseNotes[0]), "children")?.value : null;
  if (shown) edits.push(...wrapped(shown, "notes"));
  else notes.push("before a T3 Code update: the release notes shown instead of the tooltip not found");

  // T3's toast manager: X.add({ type, title, ... }), or X.add(f({ ... })), with X.update or X.close too.
  const adds = new Tally();
  const others = new Set();
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const owner = node.type === "MemberExpression" && !node.computed ? node.object : null;
    if (isIdentifier(owner) && ["update", "close"].includes(node.property.name)) others.add(owner.name);
    if (!isMethodCall(node, "add") || !isIdentifier(node.callee.object)) return;
    const given = node.arguments[0]?.type === "CallExpression" ? node.arguments[0].arguments[0] : node.arguments[0];
    const { name } = node.callee.object;
    if (getProperty(given, "title") && getProperty(given, "type") && isModuleBinding(name, ancestors, moduleNames))
      adds.add(name);
  });
  const toasts = adds.top() && others.has(adds.top()) ? adds.top() : null;
  if (!toasts) notes.push("before a T3 Code update: T3's toasts not found, so none says when it can be installed");
  return { edits, install, confirm, toasts };
}

// The elements a button's children can be, also through a local that only holds another one.
function iconsIn(node, ancestors) {
  if (!isIdentifier(node)) return jsxValues(node, ancestors);
  return assignedValues(node.name, ancestors).flatMap((value) =>
    isIdentifier(value) && value.name !== node.name ? iconsIn(value, ancestors) : jsxValues(value, ancestors),
  );
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(bindings, { clientSource, featureFlagsSource, fitSource, config }) {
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
    getter("Fragment", `${bindings.jsx}.Fragment`),
    getter("toasts", bindings.toasts ?? "null"),
  ].join(",");
  return `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${featureFlagsSource})(),${JSON.stringify(config)},${fitSource});\n`;
}

// ---- the main process
// The text of T3's native question before it installs an update from its menu: `detail` of the message box.
function planInstallDetail(ast, notes) {
  const boxes = (test) => {
    const found = [];
    walk.full(ast, (node) => {
      if (isMethodCall(node, "showMessageBox") && getProperty(node.arguments[0], "buttons") && test(node))
        found.push(node);
    });
    return found;
  };
  // Blocks that ask and then install the version they asked about: { box, version }.
  const asking = [];
  walk.full(ast, (block) => {
    if (block.type !== "BlockStatement") return;
    const direct = { boxes: [], versions: [] };
    walk.recursive(block, null, {
      BlockStatement(node, state, visit) {
        if (node === block) for (const statement of node.body) visit(statement, state);
      },
      Function() {},
      CallExpression(node, state, visit) {
        if (isMethodCall(node, "showMessageBox")) direct.boxes.push(node);
        if (isMethodCall(node, "installPrepared") && isIdentifier(node.arguments[0]))
          direct.versions.push(node.arguments[0].name);
        visit(node.callee, state);
        for (const argument of node.arguments) visit(argument, state);
      },
    });
    if (direct.versions.length === 1) asking.push(...direct.boxes.map((box) => ({ box, version: direct.versions[0] })));
  });
  const box = agree(
    "the question of T3's menu before an update",
    {
      "it installs the version it asked about": asking.map((a) => a.box),
      "its title": boxes((node) =>
        containsString(getProperty(node.arguments[0], "title")?.value ?? node.callee, "Update ready"),
      ),
    },
    notes,
  );
  const version = asking.find((a) => a.box === box)?.version;
  const detail = getProperty(box.arguments[0], "detail")?.value;
  if (!version || !detail) fail("the text or the version of T3's menu question before an update not found");
  return [
    { start: detail.start, end: detail.start, text: `${SERVICE}.installDetail(` },
    { start: detail.end, end: detail.end, text: `,${version})` },
  ];
}

export function planUpdateService(source, { notes = [] } = {}) {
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
  let menu = [];
  let menuOff = null;
  try {
    menu = planInstallDetail(ast, notes);
  } catch (error) {
    menuOff = error.message;
  }
  return {
    at,
    menuOff,
    edits: [
      ...menu,
      { start: handler.start, end: handler.start, text: `${SERVICE}.protocolHandler(` },
      { start: handler.end, end: handler.end, text: `)` },
    ],
  };
}

// The service, created first thing in main.cjs. If creating it fails, T3 Code's handler is used as
// it is: the patch must never keep the app from starting.
export function servicePrelude({ serviceSource, toolConfigSource, config }) {
  return (
    `\nvar ${SERVICE}=(()=>{try{return(${serviceSource})(require,${JSON.stringify(config)},globalThis,(${toolConfigSource}))}` +
    `catch(error){console.warn("[t3code-extras update service]",error);return{protocolHandler:(handler)=>handler,installDetail:(text)=>text}}})();\n`
  );
}
