// Self-test of a patched sidebar chunk: the emitted code in place, and the inserted client run as it is on
// made-up rows, with stand-ins for T3's planner and collision detection.
import assert from "node:assert/strict";
import { evaluatePrelude } from "../emitted-code.mjs";
import { CLIENT } from "./locate.mjs";

// T3's list: two pinned threads, a pinned group of two, then a folder's thread and the settled shelf.
export const fakeItems = () => [
  { kind: "marker", marker: "pinned-header" },
  { kind: "thread", key: "p1", section: "pinned" },
  { kind: "thread", key: "p2", section: "pinned" },
  { kind: "group", key: "g", section: "pinned", group: "g1" },
  { kind: "thread", key: "p3", section: "pinned", group: "g1" },
  { kind: "thread", key: "p4", section: "pinned", group: "g1" },
  { kind: "marker", marker: "pinned-divider" },
  { kind: "marker", marker: "active-placeholder" },
  { kind: "thread", key: "a1", section: "active" },
  { kind: "marker", marker: "settled-header" },
];

const pinned = (id) => [id, { pinnedAt: "2026-01-01T00:00:00.000Z" }];
export const fakeThreads = () => new Map([...["p1", "p2", "p3", "p4"].map(pinned), ["a1", { pinnedAt: null }]]);

// A plan of T3's for a drop, by where it goes.
export const fakePlan = (over = {}) => ({
  target: { section: "pinned" },
  group: undefined,
  plan: { kind: "reorder-pinned", order: [], assignments: [{ id: "p1", orderKey: "a5" }] },
  ...over,
});

// Rows of 40 px from 100 down; the markers have no height.
export function fakeRects(items = fakeItems()) {
  let top = 100;
  return new Map(
    items.map((item) => {
      const height = item.kind === "marker" ? 0 : 40;
      const rect = { top, height, bottom: top + height };
      top += height;
      return [item.key ?? item.marker, rect];
    }),
  );
}

// What T3 gives its collision detection with the pointer at `y`.
export const fakeCollision = (y, active = "p1", items = fakeItems()) => ({
  active: { id: active },
  pointerCoordinates: { x: 20, y },
  droppableRects: fakeRects(items),
  droppableContainers: items.map((item) => ({ id: item.key ?? item.marker })),
});

export function selfTestPinnedDrag(code, plan) {
  for (const [call, count] of [
    ["sorts", 5],
    ["plan", 1],
    ["collision", 1],
    ["items", 1],
    ["changesProject", plan.move ? 1 : 0],
  ])
    assert.equal(code.split(`${CLIENT}.${call}(`).length - 1, count, `self-test: ${call} is called ${count}x`);

  const client = evaluatePrelude(code, CLIENT, new Map());
  const { folders, drag } = plan.names;
  const sorts = new Function(CLIENT, folders, drag, `return ${CLIENT}.sorts(${folders},${drag})`);
  assert.equal(sorts(client, [], { activeSection: "pinned" }), true, "a pinned row in folder view");
  assert.equal(sorts(client, [], { activeSection: "active" }), false, "a folder's thread: as T3 has it");
  assert.equal(sorts(client, [], null), false, "no drag");
  assert.equal(sorts(client, null, { activeSection: "pinned" }), false, "the flat view: as T3 has it");

  const items = fakeItems();
  assert.equal(client.items(false, items), items);
  assert.deepEqual(client.items(true, items), items.slice(0, 7), "only the pinned rows move aside");

  const planned = (drop, on = true) => client.plan(on, fakeThreads(), () => drop)("p1", "p2");
  assert.ok(planned(fakePlan()), "a new place among the pinned threads");
  const unpin = fakePlan({ target: { section: "active" }, plan: { kind: "move-active", assignments: [] } });
  assert.equal(planned(unpin), null, "nothing else");
  assert.equal(planned(unpin, false), unpin, "the flat view: T3's plan");

  assert.equal(client.changesProject({ pinnedAt: "2026-01-01T00:00:00.000Z" }), false, "a pinned thread stays");
  assert.equal(client.changesProject({ pinnedAt: null }), true, "a folder's thread: as T3 has it");

  const over = client.collision(
    true,
    items,
    (id) => id !== "p3",
    (args) => args.droppableContainers.map(({ id }) => ({ id })),
  );
  const ids = (y) => over(fakeCollision(y)).map(({ id }) => id);
  assert.deepEqual(ids(150), ["p1", "p2", "g", "p4"], "over the pinned rows: the places it may go to");
  assert.deepEqual(ids(310), ["p1"], "over a folder: its own place");
  assert.deepEqual(ids(90), ["p1"], "above the list: its own place");
  return ["drag: pinned threads sort in folder view"];
}
