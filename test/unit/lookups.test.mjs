// The shared lookups (src/features/lookups.mjs) on made-up components, as T3's compiler writes them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getProperty, jsxCall, parseModule, stringValue, walk } from "../../src/ast.mjs";
import { findChunkByClues } from "../../src/features/assets.mjs";
import {
  agree,
  drawnElements,
  draws,
  hasMost,
  hasProps,
  innermost,
  only,
  propsOf,
} from "../../src/features/lookups.mjs";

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

test("agree: clues pointing at one place win, without a word", () => {
  const notes = [];
  assert.equal(agree("the list", { "its name": ["a"], "its shape": new Set(["a"]) }, notes), "a");
  assert.equal(agree("the list", { "its name": ["a", "b"], "its shape": ["b", "c"] }, notes), "b", "each narrows");
  assert.deepEqual(notes, []);
});

test("agree: a clue that finds nothing has no say, and is reported in one line", () => {
  const notes = [];
  assert.equal(agree("the list", { "its name": [], "its shape": ["a"], "its route": ["a"] }, notes), "a");
  assert.deepEqual(notes, ["clues: the list found by 2 of 3 clues; missing: its name"]);
  // The nightly check counts these words as a broken feature.
  assert.doesNotMatch(notes[0], /warning|skipped/);
  assert.equal(agree("the list", { "its name": [], "its shape": ["a"] }), "a", "the last clue left is enough");
});

test("agree: clues naming different places are never settled by a vote", () => {
  assert.throws(() => agree("the list", { "its name": ["a"], "its shape": ["b"], "its route": ["b"] }), {
    message: "locate: the list found 2x (need 1). By clue: its name: a; its shape: b; its route: b",
  });
  assert.throws(() => agree("the list", { "its name": ["a", "b"], "its shape": [] }), /found 2x .*its shape: nothing/);
  const [first, second] = parseModule("f();g();").body;
  assert.throws(() => agree("the call", { one: [first], two: [second] }), /one: at 0; two: at 4/);
});

test("agree: without any clue left the place is not found", () => {
  const notes = [];
  assert.throws(() => agree("the list", { "its name": [], "its shape": [] }, notes), {
    message: "locate: the list found 0x (need 1). By clue: its name: nothing; its shape: nothing",
  });
  assert.deepEqual(notes, []);
});

test("hasMost: more than half of the names, so that one of them may change", () => {
  const object = parseModule("x={a:1,b:2,c:3}").body[0].expression.right;
  assert.equal(hasMost(object, ["a", "b", "z"]), true);
  assert.equal(hasMost(object, ["a", "z"]), false, "half isn't most");
  assert.equal(hasMost(null, ["a"]), false);
});

test("findChunkByClues: by what a chunk contains, or by what another one loads", () => {
  const chunks = { "main-1.js": "route:/labs->labs-2.js", "labs-2.js": "beta", "other-3.js": "" };
  const archive = (sources) => ({
    findScripts: (dir, test) =>
      Object.keys(sources)
        .filter((name) => test(sources[name]))
        .map((name) => `${dir}/${name}`),
  });
  const clues = { "its text": (s) => s === "beta", "its route": (s) => s.match(/->(.*)/)?.[1] };
  const find = (sources, notes) => findChunkByClues(archive(sources), "the page", clues, notes);
  const notes = [];
  assert.match(find(chunks, notes), /\/labs-2\.js$/);
  assert.deepEqual(notes, []);
  assert.match(find({ ...chunks, "labs-2.js": "gamma" }, notes), /\/labs-2\.js$/);
  assert.deepEqual(notes, ["clues: the page found by 1 of 2 clues; missing: its text"]);
  assert.throws(
    () => find({ ...chunks, "labs-2.js": "", "other-3.js": "beta" }),
    /its text: other-3.js; its route: labs-2.js/,
  );
  assert.throws(() => find({ "main-1.js": "->gone.js" }), /gone\.js, which isn't there/);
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
