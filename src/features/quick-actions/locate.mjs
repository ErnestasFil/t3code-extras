// Finds where the Quick actions block goes in T3 Code's chat chunk (see src/ast.mjs for the approach).
//
//   automations  the top-level component holding the "thread-details-automations-heading" string.
//                Its render site is `condition ? J(Automations, { environmentId, threadId }) : null`:
//                - up to 0.1.13 an element of the panel's children array; the block becomes the
//                  next element;
//                - since 0.1.14 the `automations` entry of an object of panel sections, which T3
//                  shows in an order the user picks; the entry becomes a fragment of both, so the
//                  block always follows Automations.
//   section      the panel's section component (JSX props headingId + title + children), reused so
//                the block looks like the other sections
//   store        the composer draft store: X.getState().setPrompt(...), or `s = X.getState(); s.setPrompt(...)`
//   ReactDOM     for the editor dialog's portal (createPortal / flushSync)
// Every binding must be a module-level name where it is used: the client is created at module level.
// Throws "locate: ..." when something can't be found; the feature is then skipped.
import {
  Tally,
  containsString,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  isModuleBinding,
  jsxCall,
  moduleBindings,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";

export const CLIENT = "__t3xQuickActions";

// `x === "full"` inside the render site's condition, the check for the panel's full layout:
// { check: its source text, layout: the name holding the layout } or null.
function fullLayoutCheck(condition, text) {
  let found = null;
  walk.simple(condition, {
    BinaryExpression(node) {
      const literal =
        node.right.type === "Literal"
          ? node.right.value
          : node.right.type === "TemplateLiteral"
            ? node.right.quasis[0]?.value.cooked
            : null;
      if (!found && node.operator === "===" && isIdentifier(node.left) && literal === "full")
        found = { check: text(node), layout: node.left.name };
    },
  });
  return found;
}

export function planQuickActions(source) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const fail = (message) => {
    throw new Error(`locate: ${message}`);
  };
  const moduleNames = moduleBindings(ast);

  const automations = ast.body.filter(
    (n) => n.type === "FunctionDeclaration" && containsString(n, "thread-details-automations-heading"),
  );
  if (automations.length !== 1) fail(`Automations section found ${automations.length}x (need 1)`);
  const automationsName = automations[0].id.name;

  const jsxNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const sections = new Tally();
  // Draft stores, by how often their state is used to set a prompt; and which are also read with
  // getComposerDraft (the client needs both).
  const stores = new Tally();
  const storeReads = new Set();
  const STORE_METHODS = ["setPrompt", "getComposerDraft"];
  const noteStoreUse = (store, method, count = 1) => {
    if (method === "setPrompt") stores.add(store, count);
    else storeReads.add(store);
  };
  const domNamespaces = new Tally();
  const sites = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    if (node.type === "CallExpression") {
      const jsx = jsxCall(node);
      if (jsx && atModuleLevel(jsx.ns)) {
        if (jsx.fn === "jsx") jsxNamespaces.add(jsx.ns);
        const [type, props] = node.arguments;
        const isSection =
          getProperty(props, "headingId") && getProperty(props, "title") && getProperty(props, "children");
        if (isSection && isIdentifier(type) && atModuleLevel(type.name)) sections.add(type.name);
        const [parent, holder] = [ancestors.at(-2), ancestors.at(-3)];
        const inArray = holder?.type === "ArrayExpression";
        const inSectionEntry =
          holder?.type === "Property" && holder.value === parent && propertyKey(holder) === "automations";
        if (
          isIdentifier(type, automationsName) &&
          parent?.type === "ConditionalExpression" &&
          parent.consequent === node &&
          (inArray || inSectionEntry)
        )
          sites.push({ call: node, condition: parent, inSectionEntry, ancestors: [...ancestors] });
      }
      // X.getState().setPrompt(...) / X.getState().getComposerDraft(...)
      const callee = node.callee;
      const method = callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null;
      const getState = STORE_METHODS.includes(method) ? callee.object : null;
      if (
        getState?.type === "CallExpression" &&
        isMember(getState.callee, "getState") &&
        isIdentifier(getState.callee.object) &&
        atModuleLevel(getState.callee.object.name)
      )
        noteStoreUse(getState.callee.object.name, method);
    }
    if (node.type === "MemberExpression" && !node.computed && isIdentifier(node.object)) {
      if (["createPortal", "flushSync"].includes(node.property.name) && atModuleLevel(node.object.name))
        domNamespaces.add(node.object.name, node.property.name === "createPortal" ? 10 : 1);
      if (
        ["useState", "useEffect", "useRef", "useMemo"].includes(node.property.name) &&
        atModuleLevel(node.object.name)
      )
        reactNamespaces.add(node.object.name);
    }
    // const s = X.getState(); ... s.setPrompt(...) / s.getComposerDraft(...)
    const init = node.type === "VariableDeclarator" ? node.init : null;
    if (
      init?.type === "CallExpression" &&
      isMember(init.callee, "getState") &&
      isIdentifier(init.callee.object) &&
      isIdentifier(node.id)
    ) {
      const scope = ancestors.at(-3);
      const uses = { setPrompt: 0, getComposerDraft: 0 };
      walk.simple(scope, {
        MemberExpression(m) {
          if (!m.computed && STORE_METHODS.includes(m.property.name) && isIdentifier(m.object, node.id.name))
            uses[m.property.name]++;
        },
      });
      if (atModuleLevel(init.callee.object.name))
        for (const [name, count] of Object.entries(uses)) if (count) noteStoreUse(init.callee.object.name, name, count);
    }
  });

  const bindings = {
    jsx: jsxNamespaces.top(),
    React: reactNamespaces.top(),
    Section: sections.top(),
    store: stores.top(),
    ReactDOM: domNamespaces.top(),
  };
  if (!bindings.jsx || !bindings.React) fail("React bindings not found");
  if (!bindings.store) fail("the composer's draft store (X.getState().setPrompt) not found");
  if (!storeReads.has(bindings.store)) fail("the draft store found is never read with getComposerDraft");
  if (sites.length !== 1) fail(`Automations render site found ${sites.length}x (need 1)`);

  const { call, condition, inSectionEntry, ancestors } = sites[0];
  const props = call.arguments[1];
  const environmentId = getProperty(props, "environmentId");
  const threadId = getProperty(props, "threadId");
  if (!environmentId || !threadId) fail("Automations props (environmentId, threadId) not found");
  // The object holding those props (e.g. `e` in e.environmentId) also carries draftId for new threads.
  const owner =
    environmentId.value.type === "MemberExpression" && isIdentifier(environmentId.value.object)
      ? environmentId.value.object.name
      : null;
  if (!ancestors.some(isFunction)) fail("the render site is not inside a component");

  // Without the layout check the block would also show in the panel's compact layout (up to 0.1.13)
  // or in its smallest one (0.1.14+).
  const full = fullLayoutCheck(condition.test, text);
  if (!full) fail("the panel's full-layout check was not found at the Automations render site");
  // Since 0.1.14 T3 Code builds the panel in the densest layout that fits the screen: "full",
  // "compact" or "essential". Automations shows only in "full", so a busy thread (branch, pull
  // request, changes) or a short window would hide the block with it; it shows in "compact" too.
  const shown = inSectionEntry ? `${full.layout}!==\`essential\`` : full.check;
  const ownerDraft = owner ? `,draftId:${owner}.draftId` : "";
  const element = `(0,${bindings.jsx}.jsx)(${CLIENT}.Block,{environmentId:${text(environmentId.value)},threadId:${text(threadId.value)}${ownerDraft}})`;
  // Also shown for new (draft) threads, unlike Automations.
  const block = `${shown}?${element}:null`;
  // In the sections object the entry stays null where the block doesn't show: T3 Code keeps only
  // non-null entries, so a fragment of two nulls would still get an (empty) section.
  const edits = inSectionEntry
    ? [
        {
          start: condition.start,
          end: condition.start,
          text: `${shown}?(0,${bindings.jsx}.jsxs)(${bindings.jsx}.Fragment,{children:[`,
        },
        { start: condition.end, end: condition.end, text: `,${block}]}):null` },
      ]
    : [{ start: condition.end, end: condition.end, text: `,${block}` }];
  return { edits, bindings, automations: automationsName };
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(bindings, { quickActionsClientSource, featureFlagsSource }) {
  const getter = (key, expression) => `get ${key}(){return ${expression ?? "null"}}`;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsx}.jsxs??${bindings.jsx}.jsx`),
    getter("React", bindings.React),
    getter("Section", bindings.Section),
    getter("store", bindings.store),
    getter("ReactDOM", bindings.ReactDOM),
  ].join(",");
  return `\nvar ${CLIENT}=(${quickActionsClientSource})(()=>({${page}}),(${featureFlagsSource})());\n`;
}
