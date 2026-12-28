// Finds where "usage by project" goes in T3 Code's Usage page chunk (see src/ast.mjs for the approach).
// It runs on the chunk as the feature "usage" left it: that one's client (`__t3xUsage`) is used too.
//
//   body     the component of the page's content, the one given `merged`, `shownWindow`, `metric` and
//            `selectedEnvironments`: ours is drawn instead, around it
//   chart    the chart in it, the one given `daily`, `hourly`, `days` and `hours`: ours is drawn instead,
//            with T3's or our lines. The title before it gets the switch, and the counts go right after it, at
//            the end of their column
//   shown    T3's hook in the page that says which numbers are on it, called with the chosen time range: ours
//            is around it, so that a new range shows when all of its numbers are there
//   list     the element with the chart's section and T3's Breakdown in its children: the projects go right
//            after the Breakdown
//   header   the two groups of controls in the page's header (wide and narrow windows), both ending in the
//            refresh button: the project menu goes first
//   read     the read of a machine's usage: ours is called instead
//   segmented  T3's segmented control and its items, for the switch
//   tooltip  (optional) the provider icon in the chart's tooltip, not drawn for our lines
import {
  assignedValues,
  containsString,
  getProperty,
  isIdentifier,
  isMember,
  isMethodCall,
  isModuleBinding,
  jsxCall,
  jsxValues,
  moduleBindings,
  parseModule,
  propertyKey,
  stringValue,
  uiText,
  walk,
} from "../../ast.mjs";
import { agree, draws, hasMost, only, propsOf } from "../lookups.mjs";
import { CLIENT as USAGE } from "../usage/locate.mjs";

export const CLIENT = "__t3xProjects";

const BODY_PROPS = ["merged", "shownWindow", "showingKept", "selectedEnvironments", "hiddenProviders", "metric"];
const SHOWN_KEYS = ["merged", "environments", "selectedEnvironments", "shown", "isPartial", "refresh"];
const CHART_PROPS = ["daily", "hourly", "days", "hours", "metric", "resolution"];
const CHART_TITLES = ["Daily cost", "Hourly cost", "Daily processed tokens", "Hourly processed tokens"];

export function planUsageProjects(source, { notes } = {}) {
  const ast = parseModule(source);
  const text = (node) => source.slice(node.start, node.end);
  const moduleNames = moduleBindings(ast);
  const usageClient = ast.body.find(
    (node) => node.type === "VariableDeclaration" && isIdentifier(node.declarations[0].id, USAGE),
  );
  if (!usageClient) throw new Error("locate: needs the feature usage on the Usage page");

  const elements = []; // every JSX call: { call, ancestors }
  const reads = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (ancestors[1] === usageClient) return; // not T3's code
    if (jsxCall(node)) elements.push({ call: node, ancestors: [...ancestors] });
    if (node.type !== "CallExpression") return;
    // __t3xUsage.readSummary(get, server, request), or T3's get(server.usageSummary(request))
    if (isMethodCall(node, "readSummary") && isIdentifier(node.callee.object, USAGE)) reads.push(node);
    const [inner] = node.arguments;
    if (isIdentifier(node.callee) && isMethodCall(inner, "usageSummary") && isIdentifier(inner.callee.object))
      reads.push(node);
  });
  const childrenOf = (call) => {
    const value = getProperty(propsOf(call), "children")?.value;
    return value?.type === "ArrayExpression" ? value : null;
  };
  // Elements of a component of the module (not a local, which our client could not reach).
  const drawnWith = (keys) =>
    elements.filter(
      ({ call, ancestors }) =>
        isIdentifier(call.arguments[0]) &&
        isModuleBinding(call.arguments[0].name, ancestors, moduleNames) &&
        hasMost(propsOf(call), keys),
    );
  const edits = [];
  const insert = (at, value) => edits.push({ start: at, end: at, text: value });
  const replace = (node, value) => edits.push({ start: node.start, end: node.end, text: value });

  // ---- body, and the function that draws it
  const body = only(drawnWith(BODY_PROPS), "the page's content");
  const missing = BODY_PROPS.concat("days", "hours", "hour12").filter((key) => !getProperty(propsOf(body.call), key));
  if (missing.length) throw new Error(`locate: the page's content gets no ${missing.join(", ")}`);
  const Body = body.call.arguments[0];
  const { ns } = jsxCall(body.call);
  if (!isModuleBinding(ns, body.ancestors, moduleNames)) throw new Error("locate: the JSX runtime is not the module's");
  const J = `(0,${ns}.jsx)`;
  const bodyFunction = only(
    ast.body.filter((node) => node.type === "FunctionDeclaration" && node.id.name === Body.name),
    "the function of the page's content",
  );
  const inBody = ({ ancestors }) => ancestors.includes(bodyFunction);
  replace(Body, `${CLIENT}.Body`);

  // ---- chart: in a column [title, chart], in a section [accounts, that column], in the page's list
  const isTitle = (value) =>
    stringValue(value.arguments[0]) === "h2" && CHART_TITLES.some((title) => containsString(propsOf(value), title));
  const underTitle = elements.filter(inBody).filter(({ call, ancestors }) => {
    const array = ancestors.at(-2);
    const above = array?.type === "ArrayExpression" ? array.elements[array.elements.indexOf(call) - 1] : null;
    return jsxValues(above, ancestors).some(isTitle);
  });
  const chartCall = agree(
    "the chart in the page's content",
    {
      "what it is given": drawnWith(CHART_PROPS)
        .filter(inBody)
        .map(({ call }) => call),
      "the title before it": underTitle.map(({ call }) => call),
    },
    notes,
  );
  const chart = elements.find(({ call }) => call === chartCall);
  // Ours gives it other lines, and draws it for one project too.
  const unknown = CHART_PROPS.concat("providers").filter((key) => !getProperty(propsOf(chartCall), key));
  if (unknown.length) throw new Error(`locate: the chart gets no ${unknown.join(", ")}`);
  const holderOf = (site) => {
    const array = site.ancestors.at(-2);
    const at = site.ancestors.findLastIndex((node, i) => i < site.ancestors.length - 1 && jsxCall(node));
    const call = site.ancestors[at];
    if (!call || array?.type !== "ArrayExpression" || childrenOf(call) !== array)
      throw new Error("locate: the chart is not where it is expected in the page");
    return { call, array, ancestors: site.ancestors.slice(0, at + 1) };
  };
  const column = holderOf(chart);
  const section = holderOf(column);
  const list = holderOf(section);
  const before = (holder, node) => holder.array.elements[holder.array.elements.indexOf(node) - 1];
  const title = before(column, chart.call);
  if (!title) throw new Error("locate: the chart has no title before it");
  const Chart = chart.call.arguments[0];
  replace(Chart, `${CLIENT}.Chart`);
  insert(title.start, `${J}(${CLIENT}.ChartHeader,{title:`);
  insert(title.end, "})");
  insert(chartCall.end, `,${J}(${CLIENT}.Counts,{})`);

  // ---- list: after the section of the Breakdown in the page's list
  const inside = (test) =>
    list.array.elements.filter((element) => element && draws(element, list.ancestors, (call) => test(call)));
  const labelOf = (value) => {
    const all = isIdentifier(value) ? assignedValues(value.name, chart.ancestors) : [value];
    return all.map(uiText);
  };
  const breakdown = agree(
    "T3's Breakdown",
    {
      "its heading": inside((call) => labelOf(getProperty(propsOf(call), "children")?.value).includes("Breakdown")),
      "the label of its switch": inside((call) =>
        labelOf(getProperty(propsOf(call), "aria-label")?.value).includes("Usage breakdown"),
      ),
      "its table": inside((call) => stringValue(call.arguments[0]) === "table"),
    },
    notes,
  );
  insert(breakdown.end, `,${J}(${CLIENT}.ProjectList,{})`);

  const pageFunction = body.ancestors.find((node) => node.type === "FunctionDeclaration");
  if (!pageFunction) throw new Error("locate: the page's content is not drawn by a component of the module");

  // ---- shown: `{ merged, selectedEnvironments, shown, ... } = useShown(window, selectedIds, hiddenProviders)`,
  // straight in the page's component, where a hook of ours can be too
  const calls = pageFunction.body.body
    .filter((node) => node.type === "VariableDeclaration")
    .flatMap((node) => node.declarations)
    .filter(
      ({ id, init }) => id.type === "ObjectPattern" && init?.type === "CallExpression" && init.arguments.length === 3,
    );
  const windowNames = calls
    .map(({ init }) => init.arguments[0])
    .filter((range) => isIdentifier(range))
    .map(({ name }) => name);
  const keyOf = (pattern, key) => pattern.properties.find((p) => propertyKey(p) === key);
  const chosen = new Set();
  walk.full(pageFunction, (node) => {
    // { days, window: P } = state
    const value = node.type === "ObjectPattern" && keyOf(node, "days") && keyOf(node, "window")?.value;
    if (isIdentifier(value) && windowNames.includes(value.name)) chosen.add(value.name);
  });
  const shown = agree(
    "the numbers on the page",
    {
      "what it gives": calls.filter(({ id }) => hasMost(id, SHOWN_KEYS)),
      "the chosen range it gets": calls.filter(({ init }) => chosen.has(init.arguments[0].name)),
    },
    notes,
  );
  const absent = ["merged", "selectedEnvironments", "shown"].filter((key) => !keyOf(shown.id, key));
  if (absent.length) throw new Error(`locate: the numbers on the page have no ${absent.join(", ")}`);
  insert(shown.init.start, `${CLIENT}.useSettled(`);
  insert(shown.init.end, `,[${shown.init.arguments.map(text).join(",")}])`);

  // ---- header
  const inPage = elements.filter(({ ancestors }) => ancestors.includes(pageFunction));
  const refreshes = (value) =>
    jsxCall(value) && getProperty(propsOf(value), "aria-busy") && getProperty(propsOf(value), "onClick");
  const groups = inPage.filter(({ call, ancestors }) => {
    const last = childrenOf(call)?.elements.at(-1);
    return refreshes(last) || (isIdentifier(last) && assignedValues(last.name, ancestors).some(refreshes));
  });
  if (groups.length !== 2) throw new Error(`locate: the header's controls found ${groups.length}x (need 2)`);
  // The narrow one is hidden from the header's wide size on.
  const classOf = ({ call, ancestors }) => {
    const value = getProperty(propsOf(call), "className")?.value;
    const all = isIdentifier(value) ? assignedValues(value.name, ancestors) : [value];
    return all.map(stringValue).filter(Boolean).join(" ");
  };
  const compact = groups.filter((group) => /(^|\s)@[\w/[\]-]+:hidden(\s|$)/.test(classOf(group)));
  if (compact.length !== 1) throw new Error(`locate: the narrow header found ${compact.length}x (need 1)`);
  for (const group of groups)
    insert(
      childrenOf(group.call).elements[0].start,
      `${J}(${CLIENT}.Menu,{compact:${group === compact[0] ? "!0" : "!1"}}),`,
    );

  // ---- read
  const read = only(reads, "the read of a machine's usage");
  if (isMethodCall(read, "readSummary")) replace(read.callee, `${CLIENT}.readSummary`);
  else {
    const [inner] = read.arguments;
    const request = inner.arguments.map(text).join(",");
    replace(read, `${CLIENT}.readSummary(${read.callee.name},${inner.callee.object.name},${request})`);
  }

  // ---- segmented control and its items
  const isSegmented = ({ call }) => stringValue(getProperty(propsOf(call), "variant")?.value) === "segmented";
  const typeNames = (sites) =>
    sites
      .filter(({ call, ancestors }) => {
        const [type] = call.arguments;
        return isIdentifier(type) && isModuleBinding(type.name, ancestors, moduleNames);
      })
      .map(({ call }) => call.arguments[0].name);
  const labelled = (label) => (site) => {
    const value = getProperty(propsOf(site.call), "aria-label")?.value;
    const all = isIdentifier(value) ? assignedValues(value.name, site.ancestors) : [value];
    return isSegmented(site) && all.some((node) => uiText(node) === label);
  };
  const Segmented = agree(
    "T3's segmented control",
    {
      "the one of the breakdown": typeNames(elements.filter(labelled("Usage breakdown"))),
      "the ones of the header": typeNames(inPage.filter(isSegmented)),
    },
    notes,
  );
  // (option) => J(Item, { value: option.value, children: option.label }, option.value)
  const SegmentedItem = only(
    typeNames(
      elements.filter(({ call }) => {
        const props = propsOf(call);
        return (
          props?.type === "ObjectExpression" &&
          props.properties.length === 2 &&
          isMember(getProperty(props, "value")?.value, "value") &&
          isMember(getProperty(props, "children")?.value, "label")
        );
      }),
    ),
    "the items of T3's segmented control",
  );

  // ---- tooltip: the icon right after usage's swatch
  const swatches = elements.filter(
    ({ call }) => isMember(call.arguments[0], "TooltipSwatch") && isIdentifier(call.arguments[0].object, USAGE),
  );
  const icons = swatches.flatMap(({ call, ancestors }) => {
    const array = ancestors.at(-2);
    const icon = array?.type === "ArrayExpression" ? array.elements[array.elements.indexOf(call) + 1] : null;
    const key = getProperty(propsOf(call), "seriesKey")?.value;
    return jsxCall(icon) && isIdentifier(key) ? [{ icon, key: key.name }] : [];
  });
  const warnings = [];
  if (icons.length === 1) {
    insert(icons[0].icon.start, `${CLIENT}.isOwnSeries(${icons[0].key})?null:`);
  } else warnings.push(`tooltip icon found ${icons.length}x: a project's row shows a provider icon`);

  // ---- React, for our client: the namespace whose hooks the page calls
  const reacts = [];
  walk.fullAncestor(pageFunction, (node, _state, ancestors) => {
    if (isMember(node, "useState") && isIdentifier(node.object))
      if (isModuleBinding(node.object.name, ancestors, moduleNames)) reacts.push(node.object.name);
  });
  const bindings = {
    jsx: `${ns}.jsx`,
    jsxs: `${ns}.jsxs`,
    React: only(reacts, "React"),
    usage: USAGE,
    Body: Body.name,
    Chart: Chart.name,
    Segmented,
    SegmentedItem,
  };
  return { edits, at: usageClient.end, bindings, warnings };
}

// The client, right after usage's. Every page binding is a getter: some don't exist yet while the chunk loads.
export function projectsPrelude(bindings, { clientSource, flagsSource, splitCall, kindsSource, pickerSource }) {
  const page = Object.entries(bindings)
    .map(([key, expression]) => `get ${key}(){return ${expression}}`)
    .join(",");
  return `\nvar ${CLIENT}=(${clientSource})(()=>({${page}}),(${flagsSource})(),${splitCall},(${kindsSource})(),(${pickerSource})());\n`;
}
