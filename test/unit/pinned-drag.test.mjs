// Dragging pinned threads in folder view, on a small stand-in for T3 Code's sidebar chunk (the real chunk is
// covered by test/app/pinned-drag.test.mjs when the app is installed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { createPinnedDrag } from "../../src/features/pinned-drag/client.js";
import { buildPinnedDragPatch } from "../../src/features/pinned-drag/index.mjs";
import { T3_DOES_IT, planPinnedDrag } from "../../src/features/pinned-drag/locate.mjs";
import { fakeCollision, fakeItems, fakePlan, fakeThreads } from "../../src/features/pinned-drag/selftest.mjs";
import { renameAll } from "../helpers/rename.mjs";

// T3's sidebar in miniature, with its own drag switched off in folder view.
const chunk = () => `
import { j as Q } from "./react.js";
import { D, O, K, P, X, R } from "./dnd.js";
function Side(e) {
  const [Ot, kt] = R();
  const { projectFolders: Tr, threadByKey: Mr, sectionByThreadKey: Fr, pinnedKeys: Ir, activeKeys: Rr } = H(e),
    Ba = Tr !== null || Ot?.contextDrag === !0 || Ot?.activeSection === \`working\`,
    Va = Ba ? null : (Ot?.targetSection ?? null),
    go = start(Fr, Tr, kt),
    move = away(e),
    es = Ot?.activeKey,
    ns = (e, t) => X(Ao, e, t),
    Ao = e.items,
    rs = es === void 0 ? K(none) : K((e) => ns(es, e) !== null, { items: Ao }),
    as = (e) => {
      if (Tr !== null) return;
      const n = ns(String(e.active.id), String(e.over.id));
      if (n !== null && n.plan.kind === \`reorder-pinned\`) for (const a of n.plan.assignments) P(Mr.get(a.id), a.orderKey);
    };
  return (0, Q.jsx)(D, {
    sensors: move, autoScroll: !Ba && e.scroll, collisionDetection: rs, modifiers: e.m,
    onDragStart: go, onDragOver: e.over, onDragEnd: as,
    children: (0, Q.jsx)(O, {
      items: Ao, dragging: Ot !== null, enabled: !Ba, settledOrder: e.o, settledExpanded: e.x,
      settledVisibleCount: 1, routeThreadKey: e.r, snoozedThreadCount: 0,
      children: (() => { const g = e.group, n = Ba || g ? null : (Ot?.activeSection ?? null); return [n, Va]; })(),
    }),
  });
}
function start(n, o, d) {
  return (p) => {
    const h = p.group, y = 24, t = 1, s = {};
    s.current = p.top + (h ? 0 : y * t);
    d({ activeKey: p.id, activeSection: n.get(p.id), targetSection: null, targetGroup: null, contextDrag: !1, reach: 2 * y, at: s });
  };
}
function away(e) {
  return (i) => {
    const s = document.elementFromPoint(i.x, i.y), o = e.thread, l = s && e.projects.find(Boolean);
    return l ? { row: s, thread: o, projectId: l.id } : null;
  };
}
function H(e) { return e.sections; }
function none() { return !0; }
export { Side as S };
`;
const without = (...replacements) =>
  replacements.reduce((source, [from, to]) => {
    assert.ok(source.includes(from), from);
    return source.replace(from, () => to);
  }, chunk());
// The same since build 6978: T3's lock lets a drag from Pinned through, another one also stops the list over a
// folder that takes the thread, and the plan keeps the drop within Pinned.
const T3_SORTS = [
  ["Ba = Tr !== null || ", "Ra = Tr !== null && Ot?.activeSection !== `pinned` || "],
  ["=== `working`,", "=== `working`, Ba = Ra || Ot?.overFolder === !0,"],
  ["contextDrag: !1,", "contextDrag: !1, overFolder: !1,"],
  ["if (Tr !== null) return;", ""],
  [
    "ns = (e, t) => X(Ao, e, t),",
    "ns = (e, t) => { const n = X(Ao, e, t), i = Fr.get(e); if (Tr !== null && (i !== `pinned` || n.section !== `pinned`)) return null; return n; },",
  ],
];
const client = (flags = createFeatureFlags()) => createPinnedDrag(flags);

test("pinned drag: T3's drag is let through for pinned rows only", () => {
  const { code, plan } = buildPinnedDragPatch(chunk());
  assert.deepEqual(plan.names, { folders: "Tr", drag: "Ot", lock: "Ba", planner: "ns", threads: "Mr", items: "Ao" });
  const on = "__t3xPinnedDrag.sorts(Tr,Ot)";
  assert.ok(code.includes(`Ba = Tr !== null&&!${on} || Ot?.contextDrag`), "the lock");
  assert.ok(code.includes(`if (Tr !== null&&!${on}) return;`), "the drop");
  assert.ok(code.includes("n = Tr!==null||Ba || g ? null"), "no section names in folder view");
  assert.ok(code.includes("(o!==null||h ? 0 : y * t)") && code.includes("reach: o!==null?0:(2 * y)"));
  assert.ok(code.includes("return __t3xPinnedDrag.changesProject(o)&&(l) ?"));
});

test("pinned drag: found after every name changed", () => {
  assert.doesNotThrow(() => buildPinnedDragPatch(renameAll(chunk())));
});

test("pinned drag: each clue can go, and the same places are found", () => {
  const names = planPinnedDrag(chunk()).names;
  for (const [what, from, to] of [
    ["what stops T3's reordering", "autoScroll: !Ba && e.scroll,", "autoScroll: e.scroll,"],
    ["what stops T3's reordering", "enabled: !Ba,", "enabled: e.enabled,"],
    ["T3's state of the drag", "dragging: Ot !== null,", "dragging: e.dragging,"],
    ["T3's threads by key", "Mr.get(a.id)", "Mr.get(a.key)"],
    ["T3's plan of a drop", "ns(String(e.active.id), String(e.over.id))", "ns(e.active.id, e.over.id)"],
  ]) {
    const notes = [];
    assert.deepEqual(planPinnedDrag(without([from, to]), { notes }).names, names, from);
    assert.ok(
      notes.some((note) => note.includes(`${what} found by`)),
      `${from}: ${notes}`,
    );
  }
});

test("pinned drag: not needed once T3 sorts pinned threads in folder view itself", () => {
  const free = without(["Ba = Tr !== null || ", "Ba = "], ["if (Tr !== null) return;", ""]);
  for (const source of [without(...T3_SORTS), renameAll(without(...T3_SORTS)), free]) {
    const notes = [];
    assert.deepEqual(buildPinnedDragPatch(source, { notes }), { notNeeded: T3_DOES_IT });
    assert.deepEqual(notes, [], "every clue agrees on the lock");
  }
});

test("pinned drag: a failure, never 'not needed', while it is unclear whether T3 does it", () => {
  const [lock, second, state, drop, plan] = T3_SORTS;
  for (const [what, ...replacements] of [
    ["the lock lets it through, the drop does not", lock, second, state, plan],
    ["the drop saves it, the lock stops it", drop, plan],
    [
      "the drop is stopped by a condition in a variable",
      ...T3_SORTS,
      ["es = Ot", "sv = Tr !== null, es = Ot"],
      ["const n = ns(", "if (sv) return; const n = ns("],
    ],
    [
      "the plan stops every drop in folder view",
      ...T3_SORTS,
      ["(i !== `pinned` || n.section !== `pinned`)", "n.group"],
    ],
    ["the lock has a term of its own", ...T3_SORTS, ["Ba = Ra ||", "Ba = Ra || e.frozen ||"]],
    [
      "the lock asks for a state T3 does not start with",
      ...T3_SORTS,
      ["contextDrag: !1, overFolder: !1,", "contextDrag: !1,"],
    ],
    [
      "the lock lets another section through",
      ...T3_SORTS,
      ["activeSection !== `pinned`", "activeSection !== `active`"],
    ],
    ["the drop does not save an order", ...T3_SORTS, ["n.plan.kind === `reorder-pinned`", "n.plan"]],
  ])
    assert.throws(() => buildPinnedDragPatch(without(...replacements)), /^Error: locate: /, what);
});

test("pinned drag: skipped as a whole when a place is gone or T3 changed only half", () => {
  for (const [from, to] of [
    ["if (Tr !== null) return;", ""],
    ["Ba = Tr !== null || ", "Ba = "],
    ["Ba || g ? null", "Ba && g ? null"],
    ["(h ? 0 : y * t)", "y"],
    ["reach: 2 * y,", ""],
    ["start(Fr, Tr, kt)", "start(Fr, kt)"],
    ["collisionDetection: rs", "collision: rs"],
  ])
    assert.throws(() => buildPinnedDragPatch(without([from, to])), /^Error: locate: /, from);
});

test("pinned drag: works without T3's move to another project, and says so", () => {
  const { report, plan } = (() => {
    const notes = [];
    const built = buildPinnedDragPatch(without(["projectId: l.id", "target: l.id"], ["row: s", "at: s"]), { notes });
    return { ...built, report: notes };
  })();
  assert.equal(plan.move, false);
  assert.ok(report.some((note) => note.startsWith("project: ")));
});

test("pinned drag: only a new order of pinned threads is a drop", () => {
  const drop = (over) => client().plan(true, fakeThreads(), () => fakePlan(over))("p1", "p2");
  assert.ok(drop());
  const plan = (kind, ...ids) => ({ plan: { kind, assignments: ids.map((id) => ({ id })) } });
  for (const [what, over] of [
    ["another section", { target: { section: "active" } }],
    ["into a thread group", { group: { from: null, to: { id: "g1" } } }],
    ["out of a thread group", { group: { from: "g1", to: null } }],
    ["a pin", plan("pin", "a1")],
    ["an unpin", plan("move-active", "p1")],
    ["settling", { plan: { kind: "settle" } }],
    ["a reorder that would pin another thread", plan("reorder-pinned", "p1", "a1")],
    ["a reorder of a thread that is gone", plan("reorder-pinned", "p9")],
  ])
    assert.equal(drop(over), null, what);
  assert.equal(client().plan(true, fakeThreads(), () => null)("p1", "p1"), null);
});

test("pinned drag: the pointer must be on the pinned rows, and T3 picks among allowed places", () => {
  const asked = [];
  const accepts = (id) => (asked.push(id), id !== "p2");
  const detect = (args) => args.droppableContainers.map(({ id }) => ({ id }));
  const over = client().collision(true, fakeItems(), accepts, detect);
  const ids = (args) => over(args).map(({ id }) => id);
  assert.deepEqual(ids(fakeCollision(100)), ["p1", "g", "p3", "p4"], "the first pixel");
  assert.deepEqual(ids(fakeCollision(300)), ["p1", "g", "p3", "p4"], "the last one");
  assert.deepEqual(ids(fakeCollision(301)), ["p1"], "a folder");
  assert.deepEqual(ids(fakeCollision(99)), ["p1"], "above");
  assert.deepEqual(ids({ ...fakeCollision(150), pointerCoordinates: null }), ["p1"]);
  assert.equal(new Set(asked).size, asked.length, "each place is asked for once");
  assert.ok(!asked.includes("a1"), "never a folder's thread");
  assert.equal(client().collision(false, fakeItems(), accepts, detect), detect, "other drags: T3's own");
});

test("pinned drag: the switch turns all of it off", () => {
  const flags = createFeatureFlags();
  const drag = { activeSection: "pinned" };
  const pinned = { pinnedAt: "2026-01-01T00:00:00.000Z" };
  const c = client(flags);
  assert.equal(c.sorts([], drag), true);
  assert.equal(c.changesProject(pinned), false);
  flags.setEnabled("pinned-drag", false);
  assert.equal(c.sorts([], drag), false);
  assert.equal(c.changesProject(pinned), true, "T3's own drop on a folder is back");
});
