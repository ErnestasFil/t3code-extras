// Checks on the code a feature writes into a T3 Code chunk, shared by the features' self-tests.
//
// Every feature creates one client object right after the chunk's imports (`var __t3xName = ...`)
// and inserts components that call into it. These helpers run that exact statement and check the
// inserted components, so a self-test covers the emitted code and not just the feature's source.
import assert from "node:assert/strict";
import { isMember, isShadowed, jsxCall, moduleBindings, parseModule, walk } from "../ast.mjs";

// Evaluates the `var <clientName> = ...` statement of a patched chunk. `stubs` maps the page
// binding names it refers to (minified names) to stand-ins; names mapped to undefined act as not
// loaded yet.
export function evaluatePrelude(patchedSource, clientName, stubs) {
  const ast = parseModule(patchedSource);
  const declaration = ast.body.find(
    (n) => n.type === "VariableDeclaration" && n.declarations[0].id.name === clientName,
  );
  if (!declaration) throw new Error(`self-test: the ${clientName} prelude is missing`);
  const { init } = declaration.declarations[0];
  const names = [...stubs.keys()].filter((name) => name !== null && name !== undefined);
  return new Function(...names, `return ${patchedSource.slice(init.start, init.end)};`)(
    ...names.map((n) => stubs.get(n)),
  );
}

// Every component inserted as J(<clientName>.Component, { ... }) gets its props from variables
// that exist where it is inserted (another scope's variable would throw while the page renders,
// outside any error boundary). Returns how many insertions were checked.
export function checkInsertedProps(patchedSource, clientName) {
  const ast = parseModule(patchedSource);
  const moduleNames = moduleBindings(ast);
  let checked = 0;
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const [type, props] = node.arguments ?? [];
    if (!jsxCall(node) || !isMember(type, type?.property?.name) || type.object.name !== clientName) return;
    for (const property of props?.properties ?? []) {
      const value = property.value?.type === "MemberExpression" ? property.value.object : property.value;
      if (value?.type !== "Identifier") continue;
      const exists = isShadowed(value.name, ancestors) || moduleNames.has(value.name);
      assert.ok(exists, `self-test: ${type.property.name} uses ${value.name}, which does not exist there`);
    }
    checked++;
  });
  return checked;
}
