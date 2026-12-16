import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterImports,
  applyEdits,
  assignedValues,
  isShadowed,
  jsxCall,
  messagePieces,
  parseModule,
  uiText,
  walk,
} from "../../src/ast.mjs";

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

test("UI text is read from plain strings and translated messages (0.1.14+)", () => {
  const [plain, descriptor, translated, withPlaceholders, other] = parseModule(
    '["Usage", { $_hash: "a1", $_tree: "Usage" }, t({ $_hash: "a1", $_tree: `Usage` }), t({ $_tree: [["n"], " runs"] }), f(x)]',
  ).body[0].expression.elements;
  assert.equal(uiText(plain), "Usage");
  assert.equal(uiText(descriptor), "Usage");
  assert.equal(uiText(translated), "Usage");
  assert.equal(uiText(withPlaceholders), undefined, "a message with placeholders is no plain text");
  assert.equal(uiText(other), undefined);
  assert.deepEqual(messagePieces(withPlaceholders.arguments[0]), ["n", " runs"]);
});

test("a memoized local's values are found in the function that assigns it, not in nested ones", () => {
  const source = `function Page(t) {
    let We, Ge;
    t[1] === x ? (We = t[2]) : ((We = { value: "time" }), (t[2] = We));
    const nested = () => { We = "not this one"; };
    Ge = [We];
  }`;
  const values = assignedValues("We", ancestorsOfArray(source));
  assert.deepEqual(
    values.map((v) => source.slice(v.start, v.end)),
    ["t[2]", '{ value: "time" }'],
  );
  assert.deepEqual(assignedValues("missing", ancestorsOfArray(source)), []);
});

// Ancestors of the first array literal in `source`.
function ancestorsOfArray(source) {
  let found = null;
  walk.ancestor(parseModule(source), {
    ArrayExpression(node, _state, ancestors) {
      found ??= [...ancestors];
    },
  });
  return found;
}
