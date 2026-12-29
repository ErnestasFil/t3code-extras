// T3 Code's own usage aggregator, copied out of its server bundle for the real-data self-test
// (selftest.mjs compares our numbers with what T3's server would return for the same records).
//
// The copy is found by structure, not by position: older builds' server bundles kept esbuild's
// `// src/usage/...` region comments, so the code between two of them could be sliced out; newer
// ones (0.1.17-nightly 6360 already) are minified by rolldown without them, and a constant it uses
// (the zero token totals) moved to another chunk. What stays: the top-level names of the server's
// own functions, also when it writes one where it is used. So the copy is those functions and every top-level declaration they use, plus
// imported constants.
import { declarationClosure, functionInPlace, parseModule, stringValue, topLevelDeclarations } from "../../ast.mjs";
import { SERVER_DIST } from "../assets.mjs";

// What the self-test needs from the server, by the names T3 Code's source gives them.
export const AGGREGATOR_EXPORTS = [
  "UsageAggregator",
  "parseRateTable",
  "createOverrideRateTable",
  "resolveModelAliases",
];

// The copy runs in our process, so it may only *define* things when it loads. Values created at the
// top level must be inert: literals, regular expressions, Set/Map/WeakMap of those, functions and
// classes (which run only when the self-test calls them). Anything else (a call into T3's runtime)
// means the code is no longer the self-contained aggregator this copy was written for.
// `functions: false` also refuses functions and classes, at any depth: plain data only.
const INERT_CONSTRUCTORS = new Set(["Set", "Map", "WeakMap", "WeakSet"]);
function isInert(node, { functions = true } = {}) {
  const inert = (child) => isInert(child, { functions });
  switch (node?.type) {
    case "Literal":
      return true;
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return functions;
    case "ClassExpression":
    case "ClassDeclaration":
      return functions && isInertClass(node);
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "UnaryExpression":
      return inert(node.argument);
    case "ArrayExpression":
      return node.elements.every((e) => e === null || inert(e));
    case "ObjectExpression":
      return node.properties.every((p) => p.type === "Property" && !p.computed && inert(p.value));
    case "NewExpression":
      return (
        node.callee.type === "Identifier" && INERT_CONSTRUCTORS.has(node.callee.name) && node.arguments.every(inert)
      );
    default:
      return false;
  }
}

// A class runs code the moment it is defined through `extends <expression>`, computed member names,
// static blocks and static field values; methods and instance fields run only when used.
const isInertClass = (node) =>
  !node.superClass &&
  node.body.body.every(
    (member) =>
      !member.computed &&
      member.type !== "StaticBlock" &&
      !(member.type === "PropertyDefinition" && member.static && member.value && !isInert(member.value)),
  );

// What an imported constant may be, so taking it out of its chunk can't change what it means.
const isPlainData = (node) => isInert(node, { functions: false });

// The value an import refers to: `{ source }` of the constant's initializer, or throws.
function importedConstant(local, { specifier, imported }, readModule) {
  const fail = (why) => {
    throw new Error(`${local} (imported from ${specifier}) ${why}`);
  };
  const other = readModule(specifier);
  if (other === null) fail("could not be read");
  const ast = parseModule(other);
  // export { localName as imported }, or export const imported = ...
  let name = null;
  for (const node of ast.body)
    if (node.type === "ExportNamedDeclaration" && !node.source) {
      for (const s of node.specifiers)
        if ((s.exported.name ?? stringValue(s.exported)) === imported) name = s.local.name;
      for (const d of node.declaration?.declarations ?? []) if (d.id.name === imported) name = imported;
    }
  const declaration = name === null ? null : topLevelDeclarations(ast, other).get(name);
  const init = declaration?.node.type === "VariableDeclarator" ? declaration.node.init : null;
  if (!init) fail("is not a constant");
  if (!isPlainData(init)) fail("is not plain data");
  return other.slice(init.start, init.end);
}

// The body of a function returning { UsageAggregator, parseRateTable, ... }, built from a server
// bundle's source. `readModule(specifier)` returns the source of a module it imports (or null).
// Throws with the reason when the aggregator can't be copied.
export function copyAggregator(source, readModule) {
  const ast = parseModule(source);
  const declarations = topLevelDeclarations(ast, source);
  const imports = new Map(); // local name -> { specifier, imported }
  for (const node of ast.body)
    if (node.type === "ImportDeclaration")
      for (const s of node.specifiers)
        imports.set(s.local.name, {
          specifier: node.source.value,
          imported: s.type === "ImportSpecifier" ? (s.imported.name ?? stringValue(s.imported)) : null,
        });

  // `new Map()` and the like are only inert while those names are the built-ins.
  const shadowed = [...INERT_CONSTRUCTORS].filter((name) => declarations.has(name) || imports.has(name));
  if (shadowed.length) throw new Error(`${shadowed.join(", ")} is redefined by the bundle`);
  // Since build 6952 one that is used once is written where it is used.
  for (const name of AGGREGATOR_EXPORTS) {
    const inPlace = declarations.has(name) ? null : functionInPlace(ast, source, name);
    if (inPlace) declarations.set(name, inPlace);
  }
  const missing = AGGREGATOR_EXPORTS.filter((name) => !declarations.has(name));
  if (missing.length) throw new Error(`${missing.join(", ")} not found`);
  const closure = declarationClosure(ast, declarations, AGGREGATOR_EXPORTS, new Set(imports.keys()));
  for (const name of closure.names) {
    const { node } = declarations.get(name);
    const value = node.type === "VariableDeclarator" ? node.init : node.type === "ClassDeclaration" ? node : null;
    if (value && !isInert(value)) throw new Error(`${name} is not a plain definition`);
  }
  const constants = [...closure.imports].map((local) => {
    const from = imports.get(local);
    if (from.imported === null) throw new Error(`${local} is a namespace or default import`);
    return `const ${local}=${importedConstant(local, from, readModule)};`;
  });
  const code = closure.names.map((name) => declarations.get(name).code);
  return `"use strict";\n${[...constants, ...code].join("\n")}\nreturn {${AGGREGATOR_EXPORTS.join(",")}};`;
}

// The aggregator's code (see copyAggregator) from an archive: { code } or { code: null, problem }.
export function aggregatorOf(archive) {
  const read = (relPath) => {
    try {
      return archive.readText(relPath);
    } catch {
      return null;
    }
  };
  // Server modules import each other as "./name.mjs", all in the server's dist directory.
  const readModule = (specifier) => {
    const name = specifier.match(/^\.\/([\w.-]+\.m?js)$/)?.[1];
    return name ? read(`${SERVER_DIST}/${name}`) : null;
  };
  const problems = [];
  for (const name of archive.list(SERVER_DIST).filter((n) => /\.m?js$/.test(n))) {
    const source = read(`${SERVER_DIST}/${name}`);
    // The class name is kept by every bundler so far; cheap to check before parsing ~2 MB.
    if (!source?.includes("UsageAggregator")) continue;
    try {
      return { code: copyAggregator(source, readModule), problem: null };
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
  return { code: null, problem: problems.join("; ") || "no server module defines UsageAggregator" };
}
