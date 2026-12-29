// Helpers for finding patch sites in T3 Code's minified bundles.
//
// Minified identifiers change in every build, so patch sites are found by things that stay stable:
// UI strings, JSX prop names, object shapes and import module names. Code is parsed with acorn and
// edits are positions in the original source: { start, end, text }.
import * as acorn from "acorn";
import * as walk from "acorn-walk";

export { walk };

export const parseModule = (source) => acorn.parse(source, { ecmaVersion: "latest", sourceType: "module" });

// "text" for a string literal or a template literal without expressions, otherwise undefined.
export function stringValue(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

export function propertyKey(property) {
  if (property.type !== "Property") return undefined;
  if (property.computed) return stringValue(property.key);
  return property.key.type === "Identifier" ? property.key.name : stringValue(property.key);
}

export function getProperty(objectNode, key) {
  return objectNode?.type === "ObjectExpression"
    ? objectNode.properties.find((p) => propertyKey(p) === key)
    : undefined;
}

export const isIdentifier = (node, name) => node?.type === "Identifier" && (name === undefined || node.name === name);

export const isFunction = (node) =>
  node?.type === "FunctionDeclaration" ||
  node?.type === "FunctionExpression" ||
  node?.type === "ArrowFunctionExpression";

export const isMember = (node, property) =>
  node?.type === "MemberExpression" && !node.computed && node.property.name === property;

// x.method(...)
export const isMethodCall = (node, method) => node?.type === "CallExpression" && isMember(node.callee, method);

// React's compiled JSX: `(0, ns.jsx)(type, props, key)` or `ns.jsx(...)` -> { ns, fn } or null.
export function jsxCall(node) {
  if (node?.type !== "CallExpression") return null;
  let callee = node.callee;
  if (callee.type === "SequenceExpression" && callee.expressions.length === 2) callee = callee.expressions[1];
  if (isMember(callee, "jsx") || isMember(callee, "jsxs"))
    if (callee.object.type === "Identifier") return { ns: callee.object.name, fn: callee.property.name };
  return null;
}

// Does `node` contain the string `text` (as a whole literal, or inside one with `substring`)?
export function containsString(node, text, { substring = false } = {}) {
  let found = false;
  walk.full(node, (n) => {
    if (found) return;
    const value =
      n.type === "Literal" && typeof n.value === "string"
        ? n.value
        : n.type === "TemplateElement"
          ? n.value.cooked
          : null;
    if (value !== null && (substring ? value.includes(text) : value === text)) found = true;
  });
  return found;
}

// `x === "text"` or `"text" === x` -> "x", otherwise null.
export function comparedToString(node, text) {
  if (node?.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "==")) return null;
  if (node.left.type === "Identifier" && stringValue(node.right) === text) return node.left.name;
  if (node.right.type === "Identifier" && stringValue(node.left) === text) return node.right.name;
  return null;
}

// Since 0.1.14 T3 Code translates its UI: a string is written as a message descriptor
// `{ $_hash, $_tree: "Usage" }`, usually passed straight to the translate function,
// `t({ $_hash, $_tree: "Usage" })`. The text of a plain string, a descriptor or such a call;
// undefined for anything else (including messages with placeholders).
export function uiText(node) {
  if (node?.type === "CallExpression" && node.arguments.length >= 1) node = node.arguments[0];
  return stringValue(node) ?? stringValue(getProperty(node, "$_tree")?.value);
}

// The string pieces of a translated message with placeholders:
// `{ $_tree: [["share"], " of tokens · ", ["cost"]] }` -> ["share", " of tokens · ", "cost"].
export function messagePieces(descriptor) {
  const tree = getProperty(descriptor, "$_tree")?.value;
  const pieces = [];
  if (tree)
    walk.full(tree, (n) => {
      const value = stringValue(n);
      if (value !== undefined) pieces.push(value);
    });
  return pieces;
}

// The values assigned to the local `name` in the innermost enclosing function that assigns it
// (nested functions are not looked into). T3 Code's compiled components keep intermediate values in
// locals, memoized: `t[1] !== x ? (We = {...}, t[2] = We) : (We = t[2])`, then `[Be, We]`, so a
// value is often only an identifier where it is used. `ancestors` are those of the place of use.
export function assignedValues(name, ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (!isFunction(ancestors[i])) continue;
    const values = [];
    walk.recursive(ancestors[i].body, null, {
      Function() {},
      AssignmentExpression(node, state, visit) {
        if (node.operator === "=" && isIdentifier(node.left, name)) values.push(node.right);
        visit(node.right, state);
      },
      VariableDeclarator(node, state, visit) {
        if (isIdentifier(node.id, name) && node.init) values.push(node.init);
        if (node.init) visit(node.init, state);
      },
    });
    if (values.length) return values;
  }
  return [];
}

// The JSX calls an expression can stand for: itself, the branches of a conditional, or (for a local
// name) the values assigned to it in the enclosing component.
export function jsxValues(node, ancestors) {
  if (!node) return [];
  if (node.type === "ConditionalExpression")
    return [...jsxValues(node.consequent, ancestors), ...jsxValues(node.alternate, ancestors)];
  if (node.type === "LogicalExpression") return jsxValues(node.right, ancestors);
  if (node.type === "SequenceExpression") return jsxValues(node.expressions.at(-1), ancestors);
  if (isIdentifier(node))
    return assignedValues(node.name, ancestors).flatMap((value) => (isIdentifier(value) ? [] : jsxValues(value, [])));
  return jsxCall(node) ? [node] : [];
}

// Counts how often each key occurs and returns the most frequent one.
export class Tally {
  #counts = new Map();
  add(key, amount = 1) {
    this.#counts.set(key, (this.#counts.get(key) ?? 0) + amount);
  }
  top() {
    let best = null;
    for (const [key, count] of this.#counts) if (best === null || count > best[1]) best = [key, count];
    return best?.[0] ?? null;
  }
}

// Names bound by a declaration pattern: a, { a, b: c }, [a, ...b], a = 1.
function patternNames(pattern, out = []) {
  if (!pattern) return out;
  if (pattern.type === "Identifier") out.push(pattern.name);
  else if (pattern.type === "ObjectPattern")
    for (const p of pattern.properties) patternNames(p.type === "RestElement" ? p.argument : p.value, out);
  else if (pattern.type === "ArrayPattern") for (const element of pattern.elements) patternNames(element, out);
  else if (pattern.type === "RestElement") patternNames(pattern.argument, out);
  else if (pattern.type === "AssignmentPattern") patternNames(pattern.left, out);
  return out;
}

const isBlockScoped = (declaration) => declaration.type === "VariableDeclaration" && declaration.kind !== "var";

// Names a statement list declares in its own block: let/const, classes and (in module code, which is
// strict) function declarations.
function blockDeclarations(statements) {
  const names = [];
  for (const statement of statements) {
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (!declaration) continue;
    if (isBlockScoped(declaration)) for (const d of declaration.declarations) patternNames(d.id, names);
    if ((declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id)
      names.push(declaration.id.name);
  }
  return names;
}

// `var` declarations anywhere in a function body (they are hoisted to the function), not counting
// nested functions.
function hoistedVars(body) {
  const names = [];
  walk.recursive(body, null, {
    Function() {},
    VariableDeclaration(node, state, visit) {
      if (node.kind === "var") for (const d of node.declarations) patternNames(d.id, names);
      for (const d of node.declarations) if (d.init) visit(d.init, state);
    },
  });
  return names;
}

// Names declared by `scope` itself, if it creates a scope (otherwise []).
export function scopeNames(scope) {
  switch (scope.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression": {
      const names = scope.params.flatMap((param) => patternNames(param));
      if (scope.type === "FunctionExpression" && scope.id) names.push(scope.id.name);
      if (scope.body.type === "BlockStatement") names.push(...hoistedVars(scope.body));
      return names;
    }
    case "ClassExpression":
      return scope.id ? [scope.id.name] : [];
    case "BlockStatement":
    case "StaticBlock":
      return blockDeclarations(scope.body);
    case "SwitchStatement":
      return blockDeclarations(scope.cases.flatMap((c) => c.consequent));
    case "ForStatement":
      return scope.init && isBlockScoped(scope.init) ? scope.init.declarations.flatMap((d) => patternNames(d.id)) : [];
    case "ForInStatement":
    case "ForOfStatement":
      return isBlockScoped(scope.left) ? scope.left.declarations.flatMap((d) => patternNames(d.id)) : [];
    case "CatchClause":
      return patternNames(scope.param);
    default:
      return [];
  }
}

// Minifiers reuse short names, so a module-level name (an import, a top-level function) can be
// shadowed by a local variable with the same name. True when `name`, used at the node whose
// ancestors (from the Program down) are given, refers to such a local binding instead.
export function isShadowed(name, ancestors) {
  for (let i = ancestors.length - 2; i >= 1; i--) if (scopeNames(ancestors[i]).includes(name)) return true;
  return false;
}

// Names declared at module level (imports and top-level declarations).
export function moduleBindings(ast) {
  const names = new Set(blockDeclarations(ast.body));
  for (const node of ast.body) {
    if (node.type === "ImportDeclaration") for (const s of node.specifiers) names.add(s.local.name);
    if (node.type === "VariableDeclaration")
      for (const d of node.declarations) for (const n of patternNames(d.id)) names.add(n);
  }
  return names;
}

// True when `name`, used at the given place, refers to a module-level binding.
export const isModuleBinding = (name, ancestors, bindings) => bindings.has(name) && !isShadowed(name, ancestors);

// A module's top-level declarations by name: name -> { node, code }. `code` declares only that
// name: minifiers merge declarations (`var a = 1, b = f()`), and a copy must be able to take `a`
// without `b`. Exported declarations count too (without the `export`).
export function topLevelDeclarations(ast, source) {
  const text = (node) => source.slice(node.start, node.end);
  const declarations = new Map();
  for (const statement of ast.body) {
    const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if ((node?.type === "FunctionDeclaration" || node?.type === "ClassDeclaration") && node.id)
      declarations.set(node.id.name, { node, code: text(node) });
    if (node?.type === "VariableDeclaration")
      for (const d of node.declarations)
        if (isIdentifier(d.id)) declarations.set(d.id.name, { node: d, code: `${node.kind} ${text(d)};` });
  }
  return declarations;
}

// A module's functions that have a name, however its bundler writes them: [{ name, fn, init }] for
// `function f(){}`, `var f = function(){}`, `var f = () => ...` and `var f = memo(function(){})`. `init` is the
// value of the variable, undefined for a declaration.
export function moduleFunctions(ast) {
  const found = [];
  for (const statement of ast.body) {
    const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (node?.type === "FunctionDeclaration" && node.id) found.push({ name: node.id.name, fn: node });
    if (node?.type !== "VariableDeclaration") continue;
    for (const { id, init } of node.declarations) {
      const fn = init?.type === "CallExpression" && !isFunction(init.callee) ? init.arguments[0] : init;
      if (isIdentifier(id) && isFunction(fn)) found.push({ name: id.name, fn, init });
    }
  }
  return found;
}

// A named function that a bundler wrote where it is used, `(function name(e){...})(n)`, in the shape of an entry of
// `topLevelDeclarations`. Null when there is not exactly one, or when it uses a local around it: then it can't be
// taken out of its place.
export function functionInPlace(ast, source, name) {
  const found = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "FunctionExpression" && node.id?.name === name)
      found.push({ node, around: ancestors.slice(1, -1) });
  });
  if (found.length !== 1) return null;
  const [{ node, around }] = found;
  const locals = new Set(around.flatMap(scopeNames));
  let usesLocal = false;
  walk.fullAncestor(node, (inner, _state, ancestors) => {
    if (inner.type === "ThisExpression") usesLocal = true;
    if (isIdentifier(inner) && locals.has(inner.name) && !isShadowed(inner.name, [ast, ...ancestors])) usesLocal = true;
  });
  return usesLocal ? null : { node, code: source.slice(node.start, node.end) };
}

// The one expression a function returns when it does nothing else, otherwise undefined.
export function returnedValue(fn) {
  if (!isFunction(fn)) return undefined;
  if (fn.body.type !== "BlockStatement") return fn.body;
  const [statement] = fn.body.body;
  return fn.body.body.length === 1 && statement.type === "ReturnStatement" ? statement.argument : undefined;
}

// `roots` and every top-level declaration they use, directly or not: { names } in source order (so
// constants come before the code reading them at load time), and `imports`: the names of `imports`
// (a module's imported names) they use, which a copy would not have.
export function declarationClosure(ast, declarations, roots, imports = new Set()) {
  const needed = new Set();
  const usedImports = new Set();
  const queue = [...roots];
  while (queue.length) {
    const next = queue.pop();
    if (needed.has(next) || !declarations.has(next)) continue;
    needed.add(next);
    // Only names that refer to module-level bindings: minified locals often reuse their short names.
    walk.ancestor(declarations.get(next).node, {
      Identifier(node, _state, ancestors) {
        // ancestors start at the declaration; isShadowed expects the Program first
        if (isShadowed(node.name, [ast, ...ancestors])) return;
        if (declarations.has(node.name)) queue.push(node.name);
        else if (imports.has(node.name)) usedImports.add(node.name);
      },
    });
  }
  const names = [...needed].sort((a, b) => declarations.get(a).node.start - declarations.get(b).node.start);
  return { names, imports: usedImports };
}

// Applies non-overlapping edits. Edits at the same position keep their order.
export function applyEdits(source, edits) {
  const sorted = edits
    .map((edit, index) => ({ ...edit, index }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].start < sorted[i - 1].end) throw new Error(`overlapping edits at ${sorted[i].start}`);
  let out = "";
  let position = 0;
  for (const edit of sorted) {
    out += source.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return out + source.slice(position);
}

// Where to put code that must run before the rest of a module: right after its import block.
export function afterImports(ast) {
  let end = 0;
  for (const node of ast.body) if (node.type === "ImportDeclaration") end = node.end;
  return end;
}
