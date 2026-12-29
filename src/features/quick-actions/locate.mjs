// Finds where the Quick actions block goes in T3 Code's chat chunk (see src/ast.mjs for the approach).
//
//   automations  the top-level component holding the "thread-details-automations-heading" string.
//                Its render site is `condition ? J(Automations, { environmentId, threadId }) : null`:
//                - up to 0.1.13 an element of the panel's children array; the block becomes the
//                  next element;
//                - since 0.1.14 the `automations` entry of an object of panel sections (`blocks`),
//                  which T3 shows in an order the user picks by dragging each section's grip. The
//                  block gets its own entry, SECTION_ID, next to it: a section of its own that T3
//                  makes draggable like the others, once the feature "quick-actions-section" has
//                  added SECTION_ID to T3's list of sections (see planSectionList). Without that the
//                  entry would never show, so the automations entry becomes a fragment of both
//                  instead and the block follows Automations (moving with its grip).
//   section      the panel's section component (JSX props headingId + title + children), reused so
//                the block looks like the other sections. compactSection: T3 also uses it without its
//                title line, for sections with low rows (JSX props showHeading and
//                data-thread-details-compact-rows)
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
  isMethodCall,
  isModuleBinding,
  jsxCall,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  walk,
} from "../../ast.mjs";

export const CLIENT = "__t3xQuickActions";
// The block's id among T3 Code's thread panel sections: the key of its `blocks` entry, its entry in
// the list of sections, and what T3 saves in the threadDetailsOrder setting. Prefixed so it can't
// collide with a section T3 adds later.
export const SECTION_ID = "t3codeExtrasQuickActions";
// Its name where T3 names sections: the grip's "Move Quick actions", the order menus.
export const SECTION_LABEL = "Quick actions";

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

// Is the sections object at `ancestors` (from the automations entry's call) handed to T3's sortable
// list, i.e. `blocks = { ..., automations: ... }` and then J(List, { order, blocks, ... }) in the same
// component? Only then does an entry of its own become a section that can be dragged.
function reachesSortableList(ancestors) {
  const object = ancestors.at(-4);
  const declarator = ancestors.at(-5);
  if (object?.type !== "ObjectExpression" || declarator?.type !== "VariableDeclarator") return false;
  if (declarator.init !== object || !isIdentifier(declarator.id)) return false;
  const component = ancestors.findLast(isFunction);
  let found = false;
  walk.simple(component, {
    CallExpression(node) {
      const props = jsxCall(node) ? node.arguments[1] : null;
      if (isIdentifier(getProperty(props, "blocks")?.value, declarator.id.name) && getProperty(props, "order"))
        found = true;
    },
  });
  return found;
}

function usesMember(fn, object, property) {
  let found = false;
  walk.simple(fn, {
    MemberExpression(node) {
      if (isMember(node, property) && isIdentifier(node.object, object)) found = true;
    },
  });
  return found;
}

// `ownSection`: give the block its own entry in the panel's sections (only when T3's list of
// sections has SECTION_ID, see the header).
export function planQuickActions(source, { ownSection = false } = {}) {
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
  const compactSections = new Set(); // those T3 also shows without its title line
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
        if (isSection && isIdentifier(type) && atModuleLevel(type.name)) {
          sections.add(type.name);
          if (getProperty(props, "showHeading") && getProperty(props, "data-thread-details-compact-rows"))
            compactSections.add(type.name);
        }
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
  bindings.compactSection = compactSections.has(bindings.Section);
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
  // The thread's (or draft's) project, for the actions of single projects; not passed when the
  // panel doesn't use it (then only the all-projects actions show).
  const hasProject = owner !== null && usesMember(ancestors.findLast(isFunction), owner, "projectId");
  const ownerProject = hasProject ? `,projectId:${owner}.projectId` : "";
  const element = `(0,${bindings.jsx}.jsx)(${CLIENT}.Block,{environmentId:${text(environmentId.value)},threadId:${text(threadId.value)}${ownerDraft}${ownerProject}})`;
  // Also shown for new (draft) threads, unlike Automations.
  const block = `${shown}?${element}:null`;
  // In the sections object the entry stays null where the block doesn't show: T3 Code keeps only
  // non-null entries, so a fragment of two nulls would still get an (empty) section.
  const sortable = inSectionEntry && reachesSortableList(ancestors);
  if (ownSection && !sortable) fail("the panel's sections don't reach T3 Code's sortable list");
  const holder = ancestors.at(-3);
  if (ownSection && getProperty(ancestors.at(-4), SECTION_ID)) fail(`the panel already has a ${SECTION_ID} entry`);
  const edits = ownSection
    ? [{ start: holder.end, end: holder.end, text: `,${SECTION_ID}:${block}` }]
    : inSectionEntry
      ? [
          {
            start: condition.start,
            end: condition.start,
            text: `${shown}?(0,${bindings.jsx}.jsxs)(${bindings.jsx}.Fragment,{children:[`,
          },
          { start: condition.end, end: condition.end, text: `,${block}]}):null` },
        ]
      : [{ start: condition.end, end: condition.end, text: `,${block}` }];
  return { edits, bindings, automations: automationsName, sortable, ownSection, hasProject };
}

// The client object, created right after the imports; page bindings are read lazily (getters).
export function clientPrelude(
  bindings,
  { quickActionsClientSource, featureFlagsSource, storeSource, editorSource, pickerSource },
) {
  const getter = (key, expression) => `get ${key}(){return ${expression ?? "null"}}`;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsx}.jsxs??${bindings.jsx}.jsx`),
    getter("React", bindings.React),
    getter("Section", bindings.Section),
    getter("store", bindings.store),
    getter("ReactDOM", bindings.ReactDOM),
    getter("useProjects", bindings.useProjects),
    getter("compactSection", bindings.compactSection),
    getter("canShowAgain", bindings.canShowAgain),
  ].join(",");
  return `\nvar ${CLIENT}=(${quickActionsClientSource})(()=>({${page}}),(${featureFlagsSource})(),(${storeSource})(),(${editorSource})(),(${pickerSource})());\n`;
}

// T3 Code's list of thread panel sections (since 0.1.14, in its own small chunk), the one place
// that makes a section movable:
//   sections   [{ id, group, label }, ...]: the sections in their default order. T3's sortable
//              list renders `blocks[id]` for each, with a grip (group null: a section of its own)
//   ids        sections.map(e => e.id)
//   normalize  (settings) => the order to show: the saved threadDetailsOrder, unknown ids dropped,
//              missing ones put after the section before them in the default order
//   move       (order, from, to) => the order to save after a drag ([] when it is the default one)
// The edit adds SECTION_ID right after Automations, so the saved order (threadDetailsOrder, kept by
// T3 with its other settings) holds it like any other section, and an order saved before keeps
// every section where the user put it, with Quick actions after Automations.
export function planSectionList(source) {
  const ast = parseModule(source);
  const fail = (message) => {
    throw new Error(`locate: ${message}`);
  };
  const declarators = ast.body
    .filter((n) => n.type === "VariableDeclaration")
    .flatMap((n) => n.declarations)
    .filter((d) => isIdentifier(d.id));
  const isSectionEntry = (e) =>
    e?.type === "ObjectExpression" && ["id", "group", "label"].every((key) => getProperty(e, key));
  const lists = declarators.filter(
    (d) =>
      d.init?.type === "ArrayExpression" &&
      d.init.elements.length > 0 &&
      d.init.elements.every(isSectionEntry) &&
      d.init.elements.some((e) => stringValue(getProperty(e, "id").value) === "automations"),
  );
  if (lists.length !== 1) fail(`the list of panel sections found ${lists.length}x (need 1)`);
  const list = lists[0];
  const entries = list.init.elements;
  const idOf = (e) => stringValue(getProperty(e, "id").value);
  if (entries.some((e) => idOf(e) === SECTION_ID)) fail(`the list of panel sections already has ${SECTION_ID}`);
  const automations = entries.find((e) => idOf(e) === "automations");
  if (
    getProperty(automations, "group").value.type !== "Literal" ||
    getProperty(automations, "group").value.value !== null
  )
    fail("Automations is not a section of its own in the list of panel sections");

  // ids = sections.map(...)
  const idLists = declarators.filter(
    (d) => isMethodCall(d.init, "map") && isIdentifier(d.init.callee.object, list.id.name),
  );
  if (idLists.length !== 1) fail(`the panel section ids found ${idLists.length}x (need 1)`);
  const ids = idLists[0].id.name;
  const functions = ast.body.filter((n) => n.type === "FunctionDeclaration");
  const uses = (fn, test) => {
    let found = false;
    walk.simple(fn.body, { Identifier: (n) => (found ||= test(n)), MemberExpression: (n) => (found ||= test(n)) });
    return found;
  };
  const normalizers = functions.filter(
    (fn) => uses(fn, (n) => isMember(n, "threadDetailsOrder")) && uses(fn, (n) => isIdentifier(n, ids)),
  );
  if (normalizers.length !== 1) fail(`the saved order's reader found ${normalizers.length}x (need 1)`);
  // move(order, from, to): looks up both ids in `order` with indexOf.
  const movers = functions.filter((fn) => {
    const [order] = fn.params;
    if (fn.params.length !== 3 || !isIdentifier(order)) return false;
    let lookups = 0;
    walk.simple(fn.body, {
      CallExpression(n) {
        if (isMethodCall(n, "indexOf") && isIdentifier(n.callee.object, order.name)) lookups++;
      },
    });
    return lookups === 2;
  });
  if (movers.length !== 1) fail(`the order's move after a drag found ${movers.length}x (need 1)`);
  const text = `,{id:\`${SECTION_ID}\`,group:null,label:\`${SECTION_LABEL}\`}`;
  return {
    edits: [{ start: automations.end, end: automations.end, text }],
    sections: list.id.name,
    normalize: normalizers[0].id.name,
    move: movers[0].id.name,
  };
}

// The client of the menu item (feature "quick-actions-visibility"), created right after the
// imports of T3's list of thread panel items.
export const VISIBILITY_CLIENT = "__t3xQuickActionsItem";

// T3 Code's "Show in thread details" menu (a right-click on the thread panel, and Settings >
// Appearance) lists the items of the same chunk as the sections (see planSectionList), each a check
// item that shows or hides one part of the panel:
//   items     [{ id, label, defaultVisible }, ...]: the menu, in this order
//   visible   (settings) => { [id]: shown }: threadDetailsItems[id] ?? the default. The panel, the
//             menu's checks and "Reset to default" (enabled unless all are at their default) read it
//   set       (settings, item, checked) => the threadDetailsItems to save after a click
//   defaults  { threadDetailsItems: {}, threadDetailsOrder: [], ... }: what "Reset to default" (the
//             menu, Settings > Appearance) and Settings' "Restore defaults" save
// The edits add a Quick actions item after Automations (where the section starts in the panel),
// shown by default, and make it the extras' Quick actions switch (see visibility-client.js):
// `visible` reports the switch, `set` sets it, and reading the defaults turns it back on.
// threadDetailsItems is a record of any ids in T3's settings, so T3 keeps what is saved under ours.
export function planVisibility(source) {
  const ast = parseModule(source);
  const fail = (message) => {
    throw new Error(`locate: ${message}`);
  };
  const declarators = ast.body
    .filter((n) => n.type === "VariableDeclaration")
    .flatMap((n) => n.declarations)
    .filter((d) => isIdentifier(d.id));
  const isItem = (e) =>
    e?.type === "ObjectExpression" && ["id", "label", "defaultVisible"].every((key) => getProperty(e, key));
  const idOf = (e) => stringValue(getProperty(e, "id").value);
  const lists = declarators.filter(
    (d) =>
      d.init?.type === "ArrayExpression" &&
      d.init.elements.length > 0 &&
      d.init.elements.every(isItem) &&
      d.init.elements.some((e) => idOf(e) === "automations"),
  );
  if (lists.length !== 1) fail(`the menu's list of panel items found ${lists.length}x (need 1)`);
  const list = lists[0];
  const entries = list.init.elements;
  if (entries.some((e) => idOf(e) === SECTION_ID)) fail(`the menu's list of panel items already has ${SECTION_ID}`);
  const automations = entries.find((e) => idOf(e) === "automations");

  const functions = ast.body.filter((n) => n.type === "FunctionDeclaration");
  const mentions = (node, test) => {
    let found = false;
    walk.simple(node, { Identifier: (n) => (found ||= test(n)), MemberExpression: (n) => (found ||= test(n)) });
    return found;
  };
  const readsItems = (fn) => mentions(fn.body, (n) => isMember(n, "threadDetailsItems"));
  // visible(settings): `return Object.fromEntries(items.map(...))`, reading threadDetailsItems.
  const readers = functions.filter((fn) => {
    const [statement] = fn.body.body;
    const value = statement?.type === "ReturnStatement" ? statement.argument : null;
    return (
      fn.params.length === 1 &&
      fn.body.body.length === 1 &&
      isMethodCall(value, "fromEntries") &&
      isIdentifier(value.callee.object, "Object") &&
      mentions(value, (n) => isIdentifier(n, list.id.name)) &&
      readsItems(fn)
    );
  });
  if (readers.length !== 1) fail(`the reader of the shown items found ${readers.length}x (need 1)`);
  const reader = readers[0];
  // set(settings, item, checked): reads settings.threadDetailsItems and item.id.
  const setters = functions.filter((fn) => {
    if (fn.params.length !== 3 || !fn.params.every((p) => isIdentifier(p))) return false;
    const [settings, item] = fn.params;
    return (
      mentions(fn.body, (n) => isMember(n, "threadDetailsItems") && isIdentifier(n.object, settings.name)) &&
      mentions(fn.body, (n) => isMember(n, "id") && isIdentifier(n.object, item.name))
    );
  });
  if (setters.length !== 1) fail(`the menu's setter of an item found ${setters.length}x (need 1)`);
  const setter = setters[0];
  // defaults: { threadDetailsItems: {}, threadDetailsOrder: [], ... }
  const defaults = declarators.filter((d) => {
    const items = getProperty(d.init, "threadDetailsItems");
    return (
      items &&
      !items.computed &&
      items.kind === "init" &&
      items.value.type === "ObjectExpression" &&
      items.value.properties.length === 0 &&
      getProperty(d.init, "threadDetailsOrder")
    );
  });
  if (defaults.length !== 1) fail(`the defaults of the panel items found ${defaults.length}x (need 1)`);
  const defaultItems = getProperty(defaults[0].init, "threadDetailsItems");

  const [settings, item, checked] = setter.params.map((p) => p.name);
  const value = reader.body.body[0].argument;
  const at = (node, insert) => ({ start: node, end: node, text: insert });
  return {
    edits: [
      at(automations.end, `,{id:\`${SECTION_ID}\`,label:\`${SECTION_LABEL}\`,defaultVisible:!0}`),
      at(value.start, `${VISIBILITY_CLIENT}.shown(`),
      at(value.end, `)`),
      at(
        setter.body.start + 1,
        `if(${item}.id===\`${SECTION_ID}\`)return ${VISIBILITY_CLIENT}.set(${settings}.threadDetailsItems,${checked});`,
      ),
      {
        start: defaultItems.start,
        end: defaultItems.end,
        text: `get threadDetailsItems(){return ${VISIBILITY_CLIENT}.reset()}`,
      },
    ],
    items: list.id.name,
    visible: reader.id.name,
    set: setter.id.name,
    defaults: defaults[0].id.name,
  };
}
