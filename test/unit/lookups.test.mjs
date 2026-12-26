// The shared lookups (src/features/lookups.mjs) on made-up components, as T3's compiler writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getProperty, jsxCall, parseModule, stringValue, walk } from "../../src/ast.mjs";
import { drawnElements, draws, hasProps, innermost, only, propsOf } from "../../src/features/lookups.mjs";

// Every element of `source` with the prop `key`, as the locators collect them: [{ call, ancestors }].
function elementsWith(source, key) {
  const found = [];
  walk.fullAncestor(parseModule(source), (node, _state, ancestors) => {
    if (jsxCall(node) && hasProps(node, key)) found.push({ call: node, ancestors: [...ancestors] });
  });
  return found;
}
const nameOf = ({ call }) => stringValue(call.arguments[0]) ?? call.arguments[0].name;
// What the `slot` of the one element with that prop draws, by element type.
function drawnIn(body) {
  const { call, ancestors } = only(elementsWith(`function C(e){${body}}`, "slot"), "slot");
  return drawnElements(getProperty(propsOf(call), "slot").value, ancestors).map(nameOf);
}
const X = "(0,Q.jsx)(X,{})";

test("only: one is taken, none and two are a locate error", () => {
  assert.equal(only(["a"], "the place"), "a");
  assert.equal(only(new Set(["a"]), "the place"), "a");
  assert.equal(only(["a", "a"], "the hook"), "a", "the same one, found in two ways");
  assert.throws(() => only([], "the place"), /^Error: locate: the place found 0x \(need 1\)$/);
  assert.throws(() => only(["a", "b"], "the place"), /^Error: locate: the place found 2x \(need 1\)$/);
});

test("drawnElements: found however T3 wraps, shows, orders or keeps it", () => {
  for (const [what, body, expected] of [
    ["itself", `return(0,Q.jsx)(A,{slot:${X}})`, ["X"]],
    ["deep inside", `return(0,Q.jsx)(A,{slot:(0,Q.jsx)(B,{children:(0,Q.jsx)(D,{children:${X}})})})`, ["B", "D", "X"]],
    ["next to others", `return(0,Q.jsx)(A,{slot:[(0,Q.jsx)(B,{}),${X}]})`, ["B", "X"]],
    ["in another prop", `return(0,Q.jsx)(A,{slot:(0,Q.jsx)(B,{render:${X}})})`, ["B", "X"]],
    ["on a condition", `return(0,Q.jsx)(A,{slot:e.on?${X}:null})`, ["X"]],
    ["with &&", `return(0,Q.jsx)(A,{slot:e.on&&${X}})`, ["X"]],
    ["as a fallback", `return(0,Q.jsx)(A,{slot:e.own??${X}})`, ["X"]],
    ["for each of a list", `return(0,Q.jsx)(A,{slot:e.list.map(t=>${X})})`, ["X"]],
    ["filtered", `return(0,Q.jsx)(A,{slot:[e.a,${X}].filter(Boolean)})`, ["X"]],
    ["kept by the compiler", `let t=[],n;return t[0]!==e?(n=${X},t[0]=e,t[1]=n):n=t[1],(0,Q.jsx)(A,{slot:n})`, ["X"]],
    ["kept twice", `let n=${X},r=(0,Q.jsx)(B,{children:n});return(0,Q.jsx)(A,{slot:r})`, ["B", "X"]],
  ])
    assert.deepEqual(drawnIn(body), expected, what);
});

test("drawnElements: what isn't drawn there isn't found", () => {
  for (const [what, body] of [
    ["an event handler's", `return(0,Q.jsx)(A,{slot:(0,Q.jsx)(B,{onClick:()=>e.show(${X})})})`],
    ["a kept handler's", `let go=()=>e.show(${X});return(0,Q.jsx)(A,{slot:(0,Q.jsx)(B,{action:go})})`],
    ["what a condition tests", `let n=${X};return(0,Q.jsx)(A,{slot:n?(0,Q.jsx)(B,{}):null})`],
    ["the left of &&", `let n=${X};return(0,Q.jsx)(A,{slot:n&&(0,Q.jsx)(B,{})})`],
    ["another name", `let n=${X},r=(0,Q.jsx)(B,{});return(0,Q.jsx)(A,{slot:r,other:n})`],
    ["a property of that name", `let n=${X};return(0,Q.jsx)(A,{slot:(0,Q.jsx)(B,{n:e.n})})`],
  ])
    assert.deepEqual(drawnIn(body), ["B"], what);
});

test("drawnElements: short names reused by inner scopes aren't mixed up", () => {
  // The callback's own `n` is a list item, not the component's `n`.
  assert.deepEqual(drawnIn(`let n=${X};return(0,Q.jsx)(A,{slot:e.list.map(n=>(0,Q.jsx)(B,{children:n}))})`), ["B"]);
  assert.deepEqual(drawnIn(`let n=${X};return(0,Q.jsx)(A,{slot:e.list.map(t=>(0,Q.jsx)(B,{children:n}))})`), [
    "B",
    "X",
  ]);
  const inner = `let n=${X};return(0,Q.jsx)(A,{slot:e.list.map(t=>{let n=(0,Q.jsx)(D,{});return n})})`;
  assert.deepEqual(new Set(drawnIn(inner)), new Set(["D"]));
  // A local that stands for itself (T3's compiler reuses its cache) doesn't loop.
  assert.deepEqual(drawnIn(`let n=${X};n=[n,n];return(0,Q.jsx)(A,{slot:n})`), ["X"]);
});

test("innermost: the element right around it; two separate ones stay two", () => {
  const around = (source) => {
    const holds = ({ call, ancestors }) =>
      draws(getProperty(propsOf(call), "children").value, ancestors, (c) => nameOf({ call: c }) === "X");
    return innermost(elementsWith(source, "children").filter(holds)).map(nameOf);
  };
  const nested = `function C(){let n=(0,Q.jsx)(B,{children:${X}});return(0,Q.jsx)(A,{children:[n,(0,Q.jsx)(D,{children:1})]})}`;
  assert.deepEqual(around(nested), ["B"]);
  const two = `function C(){return(0,Q.jsx)(A,{children:[(0,Q.jsx)(B,{children:${X}}),(0,Q.jsx)(D,{children:${X}})]})}`;
  assert.deepEqual(around(two), ["B", "D"]);
});
