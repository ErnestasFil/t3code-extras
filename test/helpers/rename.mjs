// Simulates a future T3 Code build: renames every identifier (declarations and references, in all
// scopes) to a fresh name. Property names, import/export names and globals stay, as they would in a
// real new build. The patch must still find every site in the result.
import { parseModule, walk } from "../../src/ast.mjs";

const GLOBALS = new Set(
  (
    "Object Array Map Set Math JSON Date Number String Symbol Promise Error console window document globalThis Intl " +
    "Boolean RegExp Infinity NaN undefined parseInt parseFloat isFinite isNaN setTimeout clearTimeout setInterval " +
    "clearInterval requestAnimationFrame cancelAnimationFrame navigator localStorage structuredClone AbortController " +
    "URL WeakMap WeakSet Reflect Proxy BigInt encodeURIComponent decodeURIComponent queueMicrotask performance " +
    "ResizeObserver IntersectionObserver MutationObserver Element HTMLElement fetch atob btoa TextEncoder TextDecoder " +
    "location history matchMedia getComputedStyle CSS Event CustomEvent KeyboardEvent MouseEvent PointerEvent " +
    "Uint8Array Int32Array Float64Array ArrayBuffer DataView Blob File FileReader FormData Headers Request Response " +
    "crypto arguments Function eval Image Node Range Selection DOMParser XMLSerializer SVGElement alert confirm prompt " +
    "screen devicePixelRatio innerWidth innerHeight self top parent Notification WebSocket Worker SharedWorker " +
    "BroadcastChannel MessageChannel EventTarget AggregateError TypeError RangeError SyntaxError ReferenceError " +
    "escape unescape Iterator"
  ).split(" "),
);

export function renameAll(source) {
  const ast = parseModule(source);
  const names = new Map();
  const fresh = (name) => {
    if (!names.has(name)) names.set(name, `ζ${names.size.toString(36)}`);
    return names.get(name);
  };
  const edits = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "Identifier" || GLOBALS.has(node.name)) return;
    const parent = ancestors.at(-2);
    if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return;
    if (
      ["Property", "PropertyDefinition", "MethodDefinition"].includes(parent.type) &&
      parent.key === node &&
      !parent.computed
    ) {
      // { a } -> { a: ζ1 }: keep the key, rename the binding
      if (parent.shorthand) edits.push({ start: node.start, end: node.end, text: `${node.name}:${fresh(node.name)}` });
      return;
    }
    if (parent.type === "Property" && parent.shorthand && parent.value === node) return; // handled with the key
    if (
      parent.type === "ImportSpecifier" ||
      parent.type === "ImportDefaultSpecifier" ||
      parent.type === "ImportNamespaceSpecifier"
    )
      return; // below
    if (parent.type === "ExportSpecifier") return; // below
    if (["LabeledStatement", "BreakStatement", "ContinueStatement"].includes(parent.type) && parent.label === node)
      return;
    if (parent.type === "MetaProperty") return;
    edits.push({ start: node.start, end: node.end, text: fresh(node.name) });
  });
  for (const node of ast.body) {
    if (node.type === "ImportDeclaration")
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier" && specifier.imported.start === specifier.local.start)
          edits.push({
            start: specifier.start,
            end: specifier.end,
            text: `${specifier.imported.name} as ${fresh(specifier.local.name)}`,
          });
        else edits.push({ start: specifier.local.start, end: specifier.local.end, text: fresh(specifier.local.name) });
      }
    if (node.type === "ExportNamedDeclaration" && !node.source)
      for (const specifier of node.specifiers) {
        if (specifier.exported.start === specifier.local.start)
          edits.push({
            start: specifier.start,
            end: specifier.end,
            text: `${fresh(specifier.local.name)} as ${specifier.exported.name}`,
          });
        else edits.push({ start: specifier.local.start, end: specifier.local.end, text: fresh(specifier.local.name) });
      }
  }
  const seen = new Set();
  // Joined once: cutting up the whole source again for every edit takes minutes on T3's chat chunk.
  const parts = [];
  let position = 0;
  for (const edit of edits.filter((e) => !seen.has(e.start) && seen.add(e.start)).sort((a, b) => a.start - b.start)) {
    parts.push(source.slice(position, edit.start), edit.text);
    position = edit.end;
  }
  return parts.join("") + source.slice(position);
}
