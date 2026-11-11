import { test } from "node:test";
import assert from "node:assert/strict";
import { afterImports, applyEdits, isShadowed, jsxCall, parseModule, walk } from "../../src/ast.mjs";

// Ancestors of the first `name.map(...)` call in `source`.
function ancestorsOfCall(source, name) {
  let found = null;
  walk.ancestor(parseModule(source), {
    CallExpression(call, _state, ancestors) {
      if (!found && call.callee.object?.name === name) found = [...ancestors];
    },
  });
  return found;
}

test("a local binding with the same minified name shadows the module-level one, following JS scope rules", () => {
  const cases = [
    ["import { ze } from './a.js'; function f() { return ze.map(g); }", false],
    ["import { ze } from './a.js'; function f() { let ze = []; return ze.map(g); }", true],
    ["import { ze } from './a.js'; function f(ze) { return ze.map(g); }", true],
    ["import { ze } from './a.js'; function f({ a: ze }) { return ze.map(g); }", true],
    ["import { ze } from './a.js'; function f() { if (x) { var ze = 1; } return ze.map(g); }", true, "var is hoisted"],
    [
      "import { ze } from './a.js'; function f() { if (x) { let ze = 1; } return ze.map(g); }",
      false,
      "a sibling block's let",
    ],
    [
      "import { ze } from './a.js'; function f() { for (let ze of y); return ze.map(g); }",
      false,
      "a finished loop's let",
    ],
    ["import { ze } from './a.js'; function f() { for (let ze of y) ze.map(g); }", true, "inside the loop"],
    [
      "import { ze } from './a.js'; function f() { try {} catch (ze) {} return ze.map(g); }",
      false,
      "another catch clause",
    ],
    ["import { ze } from './a.js'; const f = () => { try {} catch (ze) { ze.map(g); } };", true],
    [
      "import { ze } from './a.js'; function f() { const h = () => { let ze; }; return ze.map(g); }",
      false,
      "a nested function's own",
    ],
    ["import { ze } from './a.js'; { const ze = []; ze.map(g); }", true, "a module-level block"],
    [
      "import { ze } from './a.js'; const C = class ze { m() { return ze.map(g); } };",
      true,
      "a named class expression",
    ],
    [
      "import { ze } from './a.js'; function f() { if (x) { function ze() {} } return ze.map(g); }",
      false,
      "a block function in module code",
    ],
  ];
  for (const [source, shadowed, why = source] of cases)
    assert.equal(isShadowed("ze", ancestorsOfCall(source, "ze")), shadowed, why);
});

test("edits are applied in position order and overlapping edits are refused", () => {
  assert.equal(
    applyEdits("abcdef", [
      { start: 4, end: 4, text: "X" },
      { start: 1, end: 2, text: "B" },
      { start: 4, end: 4, text: "Y" },
    ]),
    "aBcdXYef",
  );
  assert.throws(
    () =>
      applyEdits("abcdef", [
        { start: 1, end: 3, text: "" },
        { start: 2, end: 4, text: "" },
      ]),
    /overlapping/,
  );
});

test("compiled JSX calls are recognized in both forms", () => {
  const calls = [];
  walk.simple(parseModule("(0,a.jsx)('div',{});b.jsxs(C,{});c.other(1);"), {
    CallExpression: (n) => calls.push(jsxCall(n)),
  });
  assert.deepEqual(calls, [{ ns: "a", fn: "jsx" }, { ns: "b", fn: "jsxs" }, null]);
});

test("code that must run first goes right after the imports", () => {
  const source = "import a from './a.js';\nimport { b } from './b.js';\nconst c = a(b);";
  assert.equal(
    source.slice(0, afterImports(parseModule(source))),
    "import a from './a.js';\nimport { b } from './b.js';",
  );
});
