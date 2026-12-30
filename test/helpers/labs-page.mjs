// What T3's Labs page draws, in order, read from the (patched) chunk's code.
import { getProperty, isIdentifier, jsxCall, parseModule, walk } from "../../src/ast.mjs";
import { drawnElements, propsOf } from "../../src/features/lookups.mjs";
import { CLIENT } from "../../src/features/settings/locate.mjs";

const isMember = (node, object, property) =>
  node?.type === "MemberExpression" && isIdentifier(node.object, object) && node.property.name === property;
const isFragment = ({ call }) =>
  call.arguments[0].type === "MemberExpression" && call.arguments[0].property.name === "Fragment";
const isOurs = ({ call }) => isMember(call.arguments[0], CLIENT, "Section");

// `PageWrapper`, `Section`: the chunk's names for T3's page container and settings section.
// { all, page, places }: `all` is how often our section is drawn anywhere in the chunk. `page` lists what is
// directly in the page container, fragments opened: "ours", "section" for a section of T3's, else "other".
// `places`: the same with the elements themselves.
export function labsPage(code, { PageWrapper, Section: section }) {
  const ast = parseModule(code);
  const pages = [];
  let all = 0;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "CallExpression" || !jsxCall(node)) return;
    if (isOurs({ call: node })) all++;
    if (isIdentifier(node.arguments[0], PageWrapper)) pages.push({ call: node, ancestors: [...ancestors] });
  });
  if (!pages.length) throw new Error("test: T3's page container isn't drawn");
  const childrenOf = ({ call, ancestors }) => {
    const drawn = drawnElements(getProperty(propsOf(call), "children")?.value, ancestors);
    // The elements in the props of another one are inside it, not next to it.
    const inside = new Set(drawn.flatMap((e) => drawnElements(propsOf(e.call), e.ancestors).map((i) => i.call)));
    return drawn.filter((e) => !inside.has(e.call)).flatMap((e) => (isFragment(e) ? childrenOf(e) : [e]));
  };
  const nameOf = (e) => (isOurs(e) ? "ours" : isIdentifier(e.call.arguments[0], section) ? "section" : "other");
  // T3 may draw its container more than once, such as while loading: the one with ours, else the first.
  const inside = pages.map(childrenOf);
  const places = (inside.find((elements) => elements.some(isOurs)) ?? inside[0]).map((e) => ({
    name: nameOf(e),
    ...e,
  }));
  return { all, places, page: places.map(({ name }) => name) };
}
