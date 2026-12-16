// Finds the patch sites in T3 Code's Usage page chunk (see src/ast.mjs for the approach).
//
// planUsagePatch(source, { readImport }) -> { parts, skipped, bindings, edits, warnings, mergeName, contractVersion }
//   readImport(specifier) returns the source of a chunk this one imports (or null); since 0.1.14 the
//   merge function lives in a shared chunk.
//   parts.core     the page's merge function is wrapped to add per-account data (required)
//   parts.meta     provider table lookups go through seriesMeta (labels/colors of account series)
//   parts.rows     account rows under each provider row
//   parts.chart    one chart line per account
//   parts.tab      "Account" tab in the Breakdown section
//   parts.models   accounts under each row of the Breakdown "Model" table
//   parts.tooltip  color swatch on each row of the chart tooltip
//   parts.range    "All time" and "Custom" in the period selector
// Parts that can't be located are skipped (with the reason in `skipped`); only `core` is required.
// Every edit calls into `__t3xUsage`, the client object created at the top of the chunk.
//
// Page bindings the client uses (React, JSX, formatters, ...) are only taken when they are
// module-level bindings at the place they are used: the client is created at module level, where a
// component's local variable would not exist.
import {
  Tally,
  comparedToString,
  containsString,
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  isMethodCall,
  assignedValues,
  isModuleBinding,
  isShadowed,
  jsxCall,
  messagePieces,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  uiText,
  walk,
} from "../../ast.mjs";

export const CLIENT = "__t3xUsage";

const templateText = (node) => node.quasis.map((q) => q.value.cooked).join("\u0000");
const keysOf = (node) =>
  node?.type === "ObjectExpression" || node?.type === "ObjectPattern" ? node.properties.map(propertyKey) : [];
const hasKeys = (node, ...keys) => keys.every((k) => keysOf(node).includes(k));

// Destructurings in a function's own scope (its parameters and its body, not nested functions).
function ownPatterns(fn) {
  const patterns = fn.params.filter((p) => p.type === "ObjectPattern");
  if (fn.body.type === "BlockStatement")
    walk.recursive(fn.body, null, {
      Function() {},
      VariableDeclarator(node, state, visit) {
        if (node.id.type === "ObjectPattern") patterns.push(node.id);
        if (node.init) visit(node.init, state);
      },
    });
  return patterns;
}

// The page component's props { merged, metric, onSelectModel? } visible at a place: from the
// nearest enclosing function that destructures them in its own scope. Ambiguous -> null.
function pageProps(ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (!isFunction(ancestors[i])) continue;
    const matches = ownPatterns(ancestors[i])
      .map((pattern) => {
        const names = {};
        for (const p of pattern.properties)
          if (p.type === "Property" && isIdentifier(p.value)) names[propertyKey(p)] = p.value.name;
        return names;
      })
      .filter((names) => names.merged && names.metric);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }
  return null;
}

// Settings fields the Usage page reads through the settings hook. Since 0.1.16 the hook is bundled
// into a shared chunk instead of its own useSettings-*.js module, so it is also recognized by use:
// an imported function called with a top-level selector `function f(e) { return e.<field> }`.
const SETTINGS_FIELDS = ["timestampFormat", "providerInstances", "usagePriceOverrides", "usageModelAliases"];

function isSettingsSelector(fn) {
  const [param] = fn.params;
  const [statement] = fn.body.body;
  if (fn.params.length !== 1 || !isIdentifier(param) || fn.body.body.length !== 1) return false;
  if (statement.type !== "ReturnStatement") return false;
  let reads = false;
  walk.simple(statement, {
    MemberExpression(m) {
      if (isIdentifier(m.object, param.name) && SETTINGS_FIELDS.some((field) => isMember(m, field))) reads = true;
    },
  });
  return reads;
}

export function planUsagePatch(source, { readImport = () => null } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const edits = [];
  const warnings = [];
  const parts = {
    core: false,
    meta: false,
    rows: false,
    chart: false,
    tab: false,
    models: false,
    tooltip: false,
    range: false,
  };
  const skipped = {};
  const add = (part, start, end, editText) => edits.push({ part, start, end, text: editText });

  // ---- imports and top-level functions
  const moduleNames = moduleBindings(ast);
  const imports = new Map(); // local name -> module path
  const importedNames = new Map(); // local name -> the name the other module exports
  const topFunctions = [];
  for (const node of ast.body) {
    if (node.type === "ImportDeclaration")
      for (const s of node.specifiers) {
        imports.set(s.local.name, node.source.value);
        importedNames.set(s.local.name, s.imported?.name ?? "default");
      }
    if (node.type === "FunctionDeclaration") topFunctions.push(node);
  }
  const settingsHooks = [...imports]
    .filter(([, from]) => /(^|\/)useSettings-[\w-]+\.js$/.test(from))
    .map(([local]) => local);
  const settingsSelectors = new Set(topFunctions.filter(isSettingsSelector).map((f) => f.id.name));

  // ---- one pass collecting candidates
  const jsxNamespaces = new Tally();
  const jsxsNamespaces = new Tally();
  const reactNamespaces = new Tally();
  const tableLookups = new Tally(); // imported X used as X[key].color / .label / .driverKind
  const iconComponents = new Tally(); // J(Icon, { driverKind, displayName, iconClassName })
  const settingsCalls = new Tally();
  const selectorCalls = new Tally(); // imported X called as X(settingsSelector)
  const messages = []; // t({ $_tree: [...] }, { values }): translated messages with placeholders
  const tableReads = [];
  const templates = [];
  const timeOptions = [];
  const tabGuards = [];
  const modelTableSwitches = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const parent = ancestors.at(-2);
    const atModuleLevel = (name) => isModuleBinding(name, ancestors, moduleNames);
    switch (node.type) {
      case "CallExpression": {
        const jsx = jsxCall(node);
        if (jsx && atModuleLevel(jsx.ns)) {
          (jsx.fn === "jsx" ? jsxNamespaces : jsxsNamespaces).add(jsx.ns);
          const [type, props] = node.arguments;
          const isIcon =
            getProperty(props, "driverKind") &&
            getProperty(props, "displayName") &&
            getProperty(props, "iconClassName");
          if (isIcon && isIdentifier(type) && atModuleLevel(type.name)) iconComponents.add(type.name);
        }
        const callsSettings =
          isIdentifier(node.callee) && settingsHooks.includes(node.callee.name) && node.arguments.length === 1;
        if (callsSettings && atModuleLevel(node.callee.name)) settingsCalls.add(node.callee.name);
        const [argument] = node.arguments;
        const callsWithSelector =
          isIdentifier(node.callee) &&
          imports.has(node.callee.name) &&
          node.arguments.length === 1 &&
          isIdentifier(argument) &&
          settingsSelectors.has(argument.name);
        if (callsWithSelector && atModuleLevel(node.callee.name) && atModuleLevel(argument.name))
          selectorCalls.add(node.callee.name);
        if (getProperty(node.arguments[0], "$_tree") && node.arguments[1]?.type === "ObjectExpression")
          messages.push({
            pieces: messagePieces(node.arguments[0]),
            values: node.arguments[1],
            ancestors: [...ancestors],
          });
        break;
      }
      case "MemberExpression": {
        const isHook = ["useMemo", "useState", "useRef", "useLayoutEffect", "useEffect"].includes(node.property.name);
        if (!node.computed && isIdentifier(node.object) && isHook && atModuleLevel(node.object.name))
          reactNamespaces.add(node.object.name);
        if (
          node.computed &&
          isIdentifier(node.object) &&
          imports.has(node.object.name) &&
          atModuleLevel(node.object.name)
        ) {
          const isWrite =
            (parent?.type === "AssignmentExpression" && parent.left === node) ||
            parent?.type === "UpdateExpression" ||
            (parent?.type === "UnaryExpression" && parent.operator === "delete");
          if (!isWrite) tableReads.push(node);
          const readsMeta = parent?.type === "MemberExpression" && parent.object === node && !parent.computed;
          if (readsMeta && ["color", "label", "driverKind"].includes(parent.property.name))
            tableLookups.add(node.object.name);
        }
        break;
      }
      case "TemplateLiteral":
        templates.push({ node, ancestors: [...ancestors] });
        break;
      case "ArrayExpression": {
        // [model, time]: the Breakdown options; since 0.1.14 each option is memoized in a local first
        const isTimeOption = (option) =>
          option?.type === "ObjectExpression" &&
          stringValue(getProperty(option, "value")?.value) === "time" &&
          getProperty(option, "label");
        for (const element of node.elements)
          if (
            isTimeOption(element) ||
            (isIdentifier(element) && assignedValues(element.name, ancestors).some(isTimeOption))
          )
            timeOptions.push(element);
        break;
      }
      case "BinaryExpression":
        // `tab === "time" || tab === "model"`: which Breakdown tabs are valid
        if (comparedToString(node, "time") && parent?.type === "LogicalExpression" && parent.operator === "||") {
          const other = parent.left === node ? parent.right : parent.left;
          if (comparedToString(other, "model") === comparedToString(node, "time"))
            tabGuards.push({ node, name: comparedToString(node, "time") });
        }
        break;
      case "ConditionalExpression":
        // `tab === "model" ? J("table", ...) : ...`: the Breakdown table switch
        if (
          comparedToString(node.test, "model") &&
          jsxCall(node.consequent) &&
          stringValue(node.consequent.arguments[0]) === "table"
        )
          modelTableSwitches.push({ node, ancestors: [...ancestors] });
        break;
    }
  });

  // ---- page bindings
  const jsxName = jsxNamespaces.top();
  const reactName = reactNamespaces.top();
  if (!jsxName || !reactName) throw new Error("locate: React bindings not found");
  const tableName = tableLookups.top();
  const tableModule = tableName ? imports.get(tableName) : null;
  const providerLists = tableModule
    ? [...imports].filter(([local, from]) => from === tableModule && local !== tableName).map(([local]) => local)
    : [];
  // A formatter is the callee of a template part, if it is a module-level function there.
  const formatterAt = (node, ancestors) =>
    node?.type === "CallExpression" &&
    isIdentifier(node.callee) &&
    isModuleBinding(node.callee.name, ancestors, moduleNames)
      ? node.callee.name
      : null;
  const formatters = { cost: null, tokens: null, percent: null, count: null };
  for (const { node, ancestors } of templates) {
    const t = templateText(node);
    const [first, second] = node.expressions;
    if (t.includes(" of tokens · ") && node.expressions.length === 2) {
      formatters.percent ??= formatterAt(first, ancestors);
      formatters.cost ??= formatterAt(second, ancestors);
    }
    if (t.includes(" of cost · ") && t.includes(" tokens") && node.expressions.length === 2)
      formatters.tokens ??= formatterAt(second, ancestors);
    if (
      node.expressions.length === 2 &&
      second.type === "ConditionalExpression" &&
      stringValue(second.consequent) === "session"
    )
      formatters.count ??= formatterAt(first, ancestors);
  }
  // Translated builds (0.1.14+) pass the formatted numbers as message values instead, sometimes
  // through a local: `a = format(n), t({ $_tree: [...] }, { formatted: a })`.
  for (const { pieces, values, ancestors } of messages) {
    const formatterOf = (key) => {
      const value = getProperty(values, key)?.value;
      if (!isIdentifier(value)) return formatterAt(value, ancestors);
      const found = new Set(assignedValues(value.name, ancestors).map((v) => formatterAt(v, ancestors)));
      return found.size === 1 ? [...found][0] : null;
    };
    if (pieces.includes(" of tokens · ")) {
      formatters.percent ??= formatterOf("share");
      formatters.cost ??= formatterOf("cost");
    }
    if (pieces.includes(" of cost · ")) formatters.tokens ??= formatterOf("tokens");
    if (pieces.includes(" session") && pieces.includes(" sessions")) formatters.count ??= formatterOf("formatted");
  }
  const bindings = {
    jsx: jsxName,
    jsxs: jsxsNamespaces.top() ?? jsxName,
    React: reactName,
    useSettings: settingsCalls.top() ?? (settingsHooks.length === 1 ? settingsHooks[0] : null) ?? selectorCalls.top(),
    providerTable: tableName,
    ProviderIcon: iconComponents.top(),
    format: formatters,
  };
  if (!bindings.useSettings)
    warnings.push("settings hook not found: every folder of a provider counts as its default account");
  if (!tableName) warnings.push("provider table not found: providers use generic labels and colors");
  for (const [kind, name] of Object.entries(formatters))
    if (!name) warnings.push(`${kind} formatter not found: using built-in formatting`);
  const J = `(0,${jsxName}.jsx)`;

  // ---- core: the merge function (the innermost function holding "serverBehind" and contractMismatches)
  // Up to 0.1.13 it is in this chunk; it must then be a top-level declaration so it can be wrapped
  // and self-tested. Since 0.1.14 it is imported from a shared chunk: a copy goes into this chunk
  // and the page's calls go to the wrapper. If neither fits, the patch refuses rather than guess.
  const holders = [];
  walk.full(ast, (node) => {
    if (isFunction(node) && text(node).includes("contractMismatches") && containsString(node, "serverBehind"))
      holders.push(node);
  });
  const innermost = holders.filter((h) => !holders.some((o) => o !== h && o.start >= h.start && o.end <= h.end));
  let mergeName;
  let mergeCalls; // the page's calls to the merge function
  if (innermost.length === 0) {
    const imported = locateImportedMerge({ ast, imports, importedNames, readImport });
    mergeName = "__t3xImportedMerge";
    mergeCalls = imported.calls;
    for (const call of mergeCalls) add("core", call.callee.start, call.callee.end, mergeName);
    // The copy is evaluated on first use: it is self-contained (checked when copying).
    const copy =
      `\nfunction __t3xOriginalMerge(...args){__t3xOriginalMerge.merge??=(()=>{"use strict";${imported.code}` +
      `\nreturn ${imported.name}})();return __t3xOriginalMerge.merge(...args)}` +
      `\nfunction ${mergeName}(...args){return ${CLIENT}.mergeWithAccounts(__t3xOriginalMerge,args)}\n`;
    add("core", source.length, source.length, copy);
  } else {
    if (innermost.length !== 1) throw new Error(`locate: expected 1 usage merge function, found ${innermost.length}`);
    let merge = null;
    for (const node of ast.body) {
      if (node === innermost[0]) merge = { kind: "function", node };
      else if (node.type === "VariableDeclaration")
        for (const declarator of node.declarations)
          if (declarator.init === innermost[0]) merge = { kind: "variable", node: declarator };
    }
    if (!merge)
      throw new Error("locate: the usage merge function is not top-level in this build; the patch needs an update");
    mergeName = merge.node.id.name;
    if (merge.kind === "function") {
      add("core", merge.node.id.start, merge.node.id.end, "__t3xOriginalMerge");
      const wrapper = `\nfunction ${mergeName}(...args){return ${CLIENT}.mergeWithAccounts(__t3xOriginalMerge,args)}`;
      add("core", merge.node.end, merge.node.end, wrapper);
    } else {
      const wrapper = `((original)=>(...args)=>${CLIENT}.mergeWithAccounts(original,args))(`;
      add("core", merge.node.init.start, merge.node.init.start, wrapper);
      add("core", merge.node.init.end, merge.node.init.end, ")");
    }
    mergeCalls = [];
    walk.simple(ast, {
      CallExpression(call) {
        if (isIdentifier(call.callee, mergeName)) mergeCalls.push(call);
      },
    });
  }
  parts.core = true;
  // The summary contract version the page passes to the merge function: merge(x, <number>).
  let contractVersion = null;
  for (const call of mergeCalls) {
    const [, version] = call.arguments;
    if (call.arguments.length === 2 && version.type === "Literal" && typeof version.value === "number")
      contractVersion ??= version.value;
  }

  // ---- meta: TABLE[key] -> seriesMeta(key) everywhere (the same object for providers it knows)
  if (tableName) {
    for (const node of tableReads.filter((n) => n.object.name === tableName)) {
      add("meta", node.start, node.property.start, `${CLIENT}.seriesMeta(`);
      add("meta", node.property.end, node.end, ")");
    }
    parts.meta = edits.some((e) => e.part === "meta");
  } else skipped.meta = "provider table not found";

  // ---- rows: after the "<share> of tokens · <cost>" line of each provider row
  {
    const plans = [];
    for (const { node, ancestors } of templates.filter(({ node }) => templateText(node).includes(" of tokens · "))) {
      let line = null;
      let row = null;
      for (let i = ancestors.length - 2; i >= 1; i--) {
        const [current, above] = [ancestors[i], ancestors[i - 1]];
        if (!line && jsxCall(current) && above.type === "ArrayExpression") {
          line = { call: current, array: above };
          continue;
        }
        const holdsLine = getProperty(current.arguments?.[1], "children")?.value === line?.array;
        if (line && jsxCall(current) && isIdentifier(current.arguments[2]) && holdsLine) {
          row = current;
          break;
        }
      }
      const props = pageProps(ancestors);
      if (line && row && props) plans.push({ line, providerKey: row.arguments[2].name, props });
    }
    if (plans.length === 1) {
      const { line, providerKey, props } = plans[0];
      const rows = `,${J}(${CLIENT}.ProviderAccountRows,{provider:${providerKey},merged:${props.merged},metric:${props.metric}})`;
      add("rows", line.call.end, line.call.end, rows);
      parts.rows = true;
    } else skipped.rows = `provider row line found ${plans.length}x (need 1)`;
  }

  // ---- chart: the component with the "... by provider" aria label, and its band helpers
  {
    const charts = topFunctions.filter(
      (f) => containsString(f, " by provider", { substring: true }) && text(f).includes("hourly"),
    );
    // The provider list of a band helper is the one mapped to { provider: item, ... } there; other
    // imports from the table's module are left alone.
    const bandFunctions = topFunctions.filter((fn) => text(fn).includes("bands"));
    const seriesLists = new Set();
    for (const f of bandFunctions)
      walk.ancestor(f, {
        CallExpression(call, _state, ancestors) {
          const [callback] = call.arguments;
          if (
            !isMethodCall(call, "map") ||
            !isIdentifier(call.callee.object) ||
            !providerLists.includes(call.callee.object.name)
          )
            return;
          if (!isFunction(callback) || !isIdentifier(callback.params[0])) return;
          const body = callback.body;
          const providerValue = getProperty(body, "provider")?.value;
          if (
            isIdentifier(providerValue, callback.params[0].name) &&
            isModuleBinding(call.callee.object.name, ancestors, moduleNames)
          )
            seriesLists.add(call.callee.object.name);
        },
      });
    const iterators = ["map", "indexOf", "filter", "forEach", "reduce", "includes", "flatMap"];
    const bandEdits = [];
    for (const f of bandFunctions)
      walk.ancestor(f, {
        MemberExpression(m, _state, ancestors) {
          const isList = !m.computed && isIdentifier(m.object) && seriesLists.has(m.object.name);
          if (isList && iterators.includes(m.property.name) && isModuleBinding(m.object.name, ancestors, moduleNames))
            bandEdits.push(m.object);
        },
      });
    // The chart wrapper uses hooks, so the chart function may only be rendered as a component.
    const onlyRendered = (name) => {
      let ok = true;
      walk.ancestor(ast, {
        Identifier(node, _state, ancestors) {
          const parent = ancestors.at(-2);
          if (node.name !== name || (parent.type === "FunctionDeclaration" && parent.id === node)) return;
          if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return;
          if (!(jsxCall(parent) && parent.arguments[0] === node)) ok = false;
        },
      });
      return ok;
    };
    if (charts.length !== 1) skipped.chart = `chart component found ${charts.length}x (need 1)`;
    else if (!parts.meta) skipped.chart = "needs the provider table";
    else if (bandEdits.length === 0) skipped.chart = "chart band helpers not found";
    else if (!onlyRendered(charts[0].id.name)) skipped.chart = "the chart function is not only rendered as a component";
    else {
      const chart = charts[0];
      add("chart", chart.id.start, chart.id.end, "__t3xOriginalChart");
      const wrapper = `\nfunction ${chart.id.name}(props){return ${CLIENT}.chart(__t3xOriginalChart,props)}`;
      add("chart", chart.end, chart.end, wrapper);
      for (const list of bandEdits) add("chart", list.start, list.end, `${CLIENT}.seriesKeys(${list.name})`);
      parts.chart = true;
    }
  }

  // ---- tab: the Breakdown control gets an "Account" option that renders our table
  const modelSwitch = modelTableSwitches.length === 1 ? modelTableSwitches[0] : null;
  const switchProps = modelSwitch ? pageProps(modelSwitch.ancestors) : null;
  if (timeOptions.length !== 1) skipped.tab = `breakdown options found ${timeOptions.length}x (need 1)`;
  else if (tabGuards.length !== 1) skipped.tab = `breakdown tab check found ${tabGuards.length}x (need 1)`;
  else if (!modelSwitch) skipped.tab = `breakdown table switch found ${modelTableSwitches.length}x (need 1)`;
  else if (!switchProps?.onSelectModel) skipped.tab = "page props (merged, metric, onSelectModel) not found";
  else {
    const tab = comparedToString(modelSwitch.node.test, "model");
    const { node: guard, name: guardTab } = tabGuards[0];
    add("tab", timeOptions[0].start, timeOptions[0].start, `...${CLIENT}.accountTabOptions(),`);
    add("tab", guard.end, guard.end, `||${guardTab}===\`account\``);
    const { merged, metric, onSelectModel } = switchProps;
    const table = `${J}(${CLIENT}.AccountTable,{merged:${merged},metric:${metric},onSelectModel:${onSelectModel}})`;
    add(
      "tab",
      modelSwitch.node.start,
      modelSwitch.node.start,
      `${tab}===\`account\`&&${CLIENT}.accountsEnabled()?${table}:(`,
    );
    add("tab", modelSwitch.node.end, modelSwitch.node.end, ")");
    parts.tab = true;
  }

  // ---- models: accounts under each row of the Model table (after the model name and bar)
  {
    const hits = [];
    if (modelSwitch)
      walk.fullAncestor(modelSwitch.node.consequent, (node, _state, ancestors) => {
        if (!jsxCall(node) || stringValue(node.arguments[0]) !== "button") return;
        const children = getProperty(node.arguments[1], "children")?.value;
        const items = children?.type === "ArrayExpression" ? children.elements : [children];
        const modelName = items.find((item) => isMember(item, "model") && isIdentifier(item.object));
        const array = ancestors.at(-2);
        if (modelName && array?.type === "ArrayExpression") hits.push({ row: modelName.object.name, array });
      });
    if (!modelSwitch) skipped.models = `breakdown table switch found ${modelTableSwitches.length}x (need 1)`;
    else if (!switchProps) skipped.models = "page props (merged, metric) not found";
    else if (hits.length !== 1) skipped.models = `model name button found ${hits.length}x (need 1)`;
    else {
      const { row, array } = hits[0];
      const last = array.elements.at(-1);
      const accounts = `,${J}(${CLIENT}.ModelAccounts,{modelRow:${row},merged:${switchProps.merged},metric:${switchProps.metric}})`;
      add("models", last.end, last.end, accounts);
      parts.models = true;
    }
  }

  // ---- tooltip: a swatch before the provider icon of each chart tooltip row. Rows look like
  // `key => J("div", {children: [J("span", {children: [J(Icon, {driverKind, iconClassName}), label]}), value]}, key)`
  // inside the top-level function that also renders the tooltip's "Total" row.
  {
    const iconName = bindings.ProviderIcon;
    const hits = [];
    if (iconName && parts.meta)
      for (const f of topFunctions.filter((fn) => containsString(fn, "Total") && text(fn).includes("iconClassName")))
        walk.fullAncestor(f, (node, _state, ancestors) => {
          const isIcon =
            jsxCall(node) &&
            isIdentifier(node.arguments[0], iconName) &&
            getProperty(node.arguments[1], "iconClassName");
          if (!isIcon) return;
          const array = ancestors.at(-2);
          const row = [...ancestors].reverse().find((a) => isFunction(a) && a !== f);
          if (array?.type !== "ArrayExpression" || row?.params.length !== 1 || !isIdentifier(row.params[0])) return;
          const key = row.params[0].name;
          let lookups = 0;
          walk.simple(row.body, {
            MemberExpression(m) {
              if (m.computed && isIdentifier(m.object, tableName) && isIdentifier(m.property, key)) lookups++;
            },
          });
          if (lookups > 0) hits.push({ icon: node, key });
        });
    if (!iconName || !parts.meta) skipped.tooltip = "needs the provider table and icon";
    else if (hits.length !== 1) skipped.tooltip = `chart tooltip row found ${hits.length}x (need 1)`;
    else {
      const swatch = `${J}(${CLIENT}.TooltipSwatch,{seriesKey:${hits[0].key}}),`;
      add("tooltip", hits[0].icon.start, hits[0].icon.start, swatch);
      parts.tooltip = true;
    }
  }

  // ---- range: All time / Custom (all or nothing)
  const range = locateRange({ ast, text, imports, moduleNames, topFunctions, J });
  warnings.push(...range.warnings);
  if (range.missing.length) skipped.range = range.missing.join("; ");
  else {
    for (const e of range.edits) add("range", e.start, e.end, e.text);
    parts.range = true;
  }

  return { parts, skipped, bindings, edits, warnings, mergeName, contractVersion };
}

// The time range hooks. Returns { edits, missing, warnings }; with anything missing, none of the
// edits may be used (a half-wired range would confuse the page).
function locateRange({ ast, text, imports, moduleNames, topFunctions, J }) {
  const edits = [];
  const missing = [];
  const warnings = [];
  const edit = (start, end, editText) => edits.push({ start, end, text: editText });

  // (a) "is this a known period?": function f(days) { return LIST.some(p => p.days === days) }
  const periodChecks = topFunctions.filter((f) => {
    const [param] = f.params;
    const statement = f.body.body[0];
    if (
      f.params.length !== 1 ||
      !isIdentifier(param) ||
      f.body.body.length !== 1 ||
      statement.type !== "ReturnStatement"
    )
      return false;
    const call = statement.argument;
    if (!isMethodCall(call, "some") || !isIdentifier(call.callee.object) || !imports.has(call.callee.object.name))
      return false;
    const callback = call.arguments[0];
    if (
      callback?.type !== "ArrowFunctionExpression" ||
      callback.params.length !== 1 ||
      !isIdentifier(callback.params[0])
    )
      return false;
    const isDays = (n) => isMember(n, "days") && isIdentifier(n.object, callback.params[0].name);
    const body = callback.body;
    if (body?.type !== "BinaryExpression" || body.operator !== "===") return false;
    return (
      (isDays(body.left) && isIdentifier(body.right, param.name)) ||
      (isDays(body.right) && isIdentifier(body.left, param.name))
    );
  });
  const periodCheck = periodChecks.length === 1 ? periodChecks[0] : null;
  if (!periodCheck) missing.push(`period check found ${periodChecks.length}x`);
  else {
    const periodList = periodCheck.body.body[0].argument.callee.object.name;
    edit(periodCheck.id.start, periodCheck.id.end, "__t3xOriginalIsPeriod");
    const wrapper = `\nfunction ${periodCheck.id.name}(days){return ${CLIENT}.isPeriod(__t3xOriginalIsPeriod,days)}`;
    edit(periodCheck.end, periodCheck.end, wrapper);
    // (b) where the page renders the list: LIST.map / LIST.find, not a local variable that happens
    // to have the same minified name
    let renders = 0;
    walk.ancestor(ast, {
      CallExpression(call, _state, ancestors) {
        const insideCheck = call.start >= periodCheck.start && call.end <= periodCheck.end;
        const listCall =
          (isMethodCall(call, "map") || isMethodCall(call, "find")) && isIdentifier(call.callee.object, periodList);
        if (listCall && !insideCheck && isModuleBinding(periodList, ancestors, moduleNames)) {
          edit(call.callee.object.start, call.callee.object.end, `${CLIENT}.periods(${periodList})`);
          renders++;
        }
      },
    });
    if (renders === 0) missing.push("period list rendering not found");
  }

  // (c) the page's window state: const { days, window } = state. It becomes a hook call, so it
  // must be a statement directly in the page component's body (the top-level function rendering
  // the page root), where hooks are allowed; anywhere else the time ranges are skipped.
  const pageRoot = findPageRoot(ast);
  const pageComponent = pageRoot
    ? ast.body.find((n) => n.type === "FunctionDeclaration" && n.start <= pageRoot.start && pageRoot.end <= n.end)
    : null;
  const windowStates = [];
  walk.ancestor(ast, {
    VariableDeclarator(d, _state, ancestors) {
      const isWindowState =
        d.id.type === "ObjectPattern" && d.id.properties.length === 2 && hasKeys(d.id, "days", "window");
      if (isWindowState && isIdentifier(d.init)) windowStates.push({ declarator: d, ancestors: [...ancestors] });
    },
  });
  // Directly in the page component's body, with no `return` before it (a hook after an early
  // return would run on some renders only).
  const returnsEarly = (statement) => {
    let found = false;
    walk.recursive(statement, null, {
      Function() {},
      ReturnStatement() {
        found = true;
      },
    });
    return found;
  };
  const atComponentTop = ({ ancestors }) => {
    const [declaration, block, fn] = [ancestors.at(-2), ancestors.at(-3), ancestors.at(-4)];
    const inBody =
      declaration?.type === "VariableDeclaration" &&
      block?.type === "BlockStatement" &&
      fn === pageComponent &&
      fn.body === block;
    return inBody && !block.body.slice(0, block.body.indexOf(declaration)).some(returnsEarly);
  };
  if (windowStates.length !== 1) missing.push(`page window state found ${windowStates.length}x`);
  else if (!pageComponent || !atComponentTop(windowStates[0]))
    missing.push("page window state is not at the top of the page component");
  else {
    const { init } = windowStates[0].declarator;
    edit(init.start, init.end, `${CLIENT}.useUsageWindow(${init.name})`);
  }

  // (d) the summary read in the window atom: get(server.usageSummary({ environmentId, input }))
  const reads = [];
  walk.simple(ast, {
    CallExpression(call) {
      const inner = call.arguments[0];
      const readsSummary =
        isMethodCall(inner, "usageSummary") && isIdentifier(inner.callee.object) && inner.arguments.length === 1;
      if (
        isIdentifier(call.callee) &&
        call.arguments.length === 1 &&
        readsSummary &&
        hasKeys(inner.arguments[0], "environmentId", "input")
      )
        reads.push({ call, inner });
    },
  });
  if (reads.length !== 1) missing.push(`usage summary read found ${reads.length}x`);
  else {
    const { call, inner } = reads[0];
    const read = `${CLIENT}.readSummary(${call.callee.name},${inner.callee.object.name},${text(inner.arguments[0])})`;
    edit(call.start, call.end, read);
  }

  // (e) refresh: function f({ registry, server, environmentIds, input }). Since 0.1.14 it is
  // imported from a shared chunk; then the page's calls to it are wrapped instead:
  // `f({ server, environmentIds, input })` -> `refresh(f, { ... })`.
  const refreshes = topFunctions.filter(
    (f) => f.params[0]?.type === "ObjectPattern" && hasKeys(f.params[0], "server", "environmentIds", "input"),
  );
  const refreshCalls = [];
  if (refreshes.length === 0)
    walk.ancestor(ast, {
      CallExpression(call, _state, ancestors) {
        const name = call.callee.name;
        const callsImport = isIdentifier(call.callee) && imports.has(name) && !isShadowed(name, ancestors);
        if (
          callsImport &&
          call.arguments.length === 1 &&
          hasKeys(call.arguments[0], "server", "environmentIds", "input")
        )
          refreshCalls.push(call);
      },
    });
  const refreshImports = new Set(refreshCalls.map((call) => call.callee.name));
  if (refreshes.length === 0 && refreshImports.size === 1)
    for (const call of refreshCalls)
      edit(call.callee.start, call.arguments[0].start, `${CLIENT}.refresh(${call.callee.name},`);
  else if (refreshes.length === 0 && refreshImports.size > 1)
    missing.push(`usage refresh function: ${refreshImports.size} imported candidates (need 1)`);
  else if (refreshes.length !== 1) missing.push(`usage refresh function found ${refreshes.length}x`);
  else {
    const [refresh] = refreshes;
    edit(refresh.id.start, refresh.id.end, "__t3xOriginalRefresh");
    const wrapper = `\nfunction ${refresh.id.name}(options){return ${CLIENT}.refresh(__t3xOriginalRefresh,options)}`;
    edit(refresh.end, refresh.end, wrapper);
  }

  // (f) where the picker dialog goes: the end of the page root's children
  if (!pageRoot) missing.push("page root not found");
  else {
    const last = getProperty(pageRoot.arguments[1], "children").value.elements.at(-1);
    edit(last.end, last.end, `,${J}(${CLIENT}.RangePicker,{})`);
  }

  // (g) optional: reopen the picker when the selected "Custom" entry is clicked again
  let segmented = 0;
  walk.simple(ast, {
    ObjectExpression(o) {
      const onChange = getProperty(o, "onValueChange");
      const isPeriodControl =
        uiText(getProperty(o, "aria-label")?.value) === "Usage period" &&
        stringValue(getProperty(o, "variant")?.value) === "segmented";
      if (onChange && isPeriodControl) {
        edit(onChange.value.start, onChange.value.start, `${CLIENT}.onPeriodChange(`);
        edit(onChange.value.end, onChange.value.end, ")");
        segmented++;
      }
    },
  });
  if (segmented === 0) warnings.push("range: period control not found; reopening Custom needs another period first");
  return { edits, missing, warnings };
}

// The merge function imported from a shared chunk (0.1.14+): the one top-level function there that
// holds "serverBehind" and contractMismatches, exported and imported by this chunk. Returns its
// source with the top-level declarations it needs ({ name, code }) and the page's calls to it.
function locateImportedMerge({ ast, imports, importedNames, readImport }) {
  const found = [];
  for (const specifier of new Set(imports.values())) {
    const other = readImport(specifier);
    if (!other?.includes("contractMismatches") || !other.includes("serverBehind")) continue;
    const otherAst = parseModule(other);
    const text = (node) => other.slice(node.start, node.end);
    const declarations = new Map(); // name -> { node, code }
    const exportedAs = new Map(); // local name -> exported names
    const otherImports = new Set();
    for (const node of otherAst.body) {
      if (node.type === "ImportDeclaration") for (const s of node.specifiers) otherImports.add(s.local.name);
      if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id)
        declarations.set(node.id.name, { node, code: text(node) });
      if (node.type === "VariableDeclaration")
        for (const d of node.declarations)
          if (isIdentifier(d.id)) declarations.set(d.id.name, { node: d, code: `${node.kind} ${text(d)};` });
      if (node.type === "ExportNamedDeclaration" && !node.source)
        for (const s of node.specifiers)
          exportedAs.set(s.local.name, [...(exportedAs.get(s.local.name) ?? []), s.exported.name ?? s.exported.value]);
    }
    for (const [name, { node }] of declarations) {
      const fn = node.type === "VariableDeclarator" ? node.init : node;
      if (!isFunction(fn) || !text(fn).includes("contractMismatches") || !containsString(fn, "serverBehind")) continue;
      const locals = [...imports].filter(
        ([local, from]) => from === specifier && (exportedAs.get(name) ?? []).includes(importedNames.get(local)),
      );
      if (locals.length === 1) found.push({ name, local: locals[0][0], declarations, otherImports, otherAst });
    }
  }
  if (found.length !== 1) throw new Error(`locate: expected 1 usage merge function, found ${found.length} imported`);
  const { name, local, declarations, otherImports, otherAst } = found[0];

  // The function and every top-level declaration it uses, in source order.
  const needed = new Set();
  const queue = [name];
  while (queue.length) {
    const next = queue.pop();
    if (needed.has(next) || !declarations.has(next)) continue;
    needed.add(next);
    // Only names that refer to the declarations: minified locals often reuse their short names.
    walk.ancestor(declarations.get(next).node, {
      Identifier(n, _state, ancestors) {
        const refersToDeclaration = declarations.has(n.name) && !isShadowed(n.name, [otherAst, ...ancestors]);
        if (refersToDeclaration && !needed.has(n.name)) queue.push(n.name);
      },
    });
  }
  const code = [...needed]
    .map((n) => declarations.get(n))
    .sort((a, b) => a.node.start - b.node.start)
    .map((d) => d.code)
    .join("\n");
  // It must run on its own. A name it reads from its chunk's imports would only fail when the page
  // renders, so that is checked here; defining it catches anything else missing.
  for (const n of needed)
    walk.ancestor(declarations.get(n).node, {
      Identifier(node, _state, ancestors) {
        // ancestors start at the declaration; isShadowed expects the Program first
        if (otherImports.has(node.name) && !isShadowed(node.name, [otherAst, ...ancestors]))
          throw new Error(
            `locate: the imported usage merge function can't be copied (it uses ${node.name}, an import)`,
          );
      },
    });
  try {
    if (typeof new Function(`"use strict";${code}\nreturn ${name}`)() !== "function") throw new Error("not a function");
  } catch (error) {
    throw new Error(`locate: the imported usage merge function can't be copied (${error.message})`);
  }

  // The page's calls to the import, where the name is not shadowed by a local.
  const calls = [];
  walk.ancestor(ast, {
    CallExpression(call, _state, ancestors) {
      if (isIdentifier(call.callee, local) && !isShadowed(local, ancestors)) calls.push(call);
    },
  });
  if (calls.length === 0) throw new Error("locate: the page never calls the imported usage merge function");
  return { name, code, calls };
}

// The page root: the one J(Page, { label: "Usage", children: [...] }) call, or null. Since 0.1.14
// the label is translated and may be kept in a local first: `l = t({ $_tree: "Usage" }) ... label: l`.
function findPageRoot(ast) {
  const roots = [];
  walk.ancestor(ast, {
    CallExpression(call, _state, ancestors) {
      const props = call.arguments[1];
      if (!jsxCall(call) || getProperty(props, "children")?.value.type !== "ArrayExpression") return;
      const label = getProperty(props, "label")?.value;
      const isUsage = (node) => uiText(node) === "Usage";
      if (isUsage(label) || (isIdentifier(label) && assignedValues(label.name, ancestors).some(isUsage)))
        roots.push(call);
    },
  });
  return roots.length === 1 ? roots[0] : null;
}

// The client object, created right after the imports so every hook can use it, even ones that run
// while the chunk loads. Every page binding is a getter, read only when the client needs it: some
// are declared further down the chunk and don't exist yet while it loads.
export function clientPrelude(bindings, { usageClientSource, featureFlagsSource }) {
  const getter = (key, expression) => `get ${key}(){return ${expression ?? "null"}}`;
  const page = [
    getter("jsx", `${bindings.jsx}.jsx`),
    getter("jsxs", `${bindings.jsxs}.jsxs`),
    getter("React", bindings.React),
    getter("useSettings", bindings.useSettings),
    getter("providerTable", bindings.providerTable),
    getter("ProviderIcon", bindings.ProviderIcon),
    `format:{${Object.entries(bindings.format)
      .map(([kind, fn]) => getter(kind, fn))
      .join(",")}}`,
  ].join(",");
  return `\nvar ${CLIENT}=(${usageClientSource})(()=>({${page}}),(${featureFlagsSource})());\n`;
}
