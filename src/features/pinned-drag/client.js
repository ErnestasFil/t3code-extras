// Dragging pinned threads while T3's sidebar is grouped into project folders.
//
// T3 can already reorder pinned threads: its own drag, movement, drop and save. In folder view it switches
// all of that off. The patch (locate.mjs) lets it run there for a drag that started on a pinned row, and
// this code keeps such a drag to the one thing it is for: another place among the pinned threads.
//
// This function runs inside T3 Code (its source is injected with Function.prototype.toString), so it must
// be self-contained: no imports, no references to anything outside it.
export function createPinnedDrag(flags) {
  const FEATURE = "pinned-drag";
  const pinnedItems = new WeakMap();

  // T3's list of rows and section markers up to the end of the pinned section: [marker, ...rows, marker].
  // The same array for the same list, as T3 compares it.
  function pinnedPart(items) {
    let part = pinnedItems.get(items);
    if (!part) {
      const last = items.findLastIndex((item) => item.kind !== "marker" && item.section === "pinned");
      const closed = items[last + 1]?.kind === "marker";
      part = items.slice(0, last + (closed ? 2 : 1));
      pinnedItems.set(items, part);
    }
    return part;
  }

  // Is this drag one of ours? `folders`: T3's project folders, null in the flat view. `drag`: T3's state of
  // the drag, null when nothing is dragged.
  const sorts = (folders, drag) => folders !== null && drag?.activeSection === "pinned" && flags.isEnabled(FEATURE);

  return {
    sorts,

    // May T3 offer to move this thread to the project whose folder is under the pointer? Not a pinned one:
    // it is dragged to sort, and its row under the pointer would let that happen only now and then.
    changesProject: (thread) => thread?.pinnedAt == null || !flags.isEnabled(FEATURE),

    // What T3 moves aside. Only the pinned rows: it places the others as if there were no folders between them.
    items: (on, items) => (on ? pinnedPart(items) : items),

    // T3's plan for a drop of `key` on `over` ({ target, plan, group, ... } or null), only when it does
    // nothing but reorder pinned threads: no pin, unpin, settle or wake, and no other thread group.
    plan: (on, threads, planDrop) => (key, over) => {
      const drop = planDrop(key, over);
      if (!on || !drop) return drop;
      const reorders =
        drop.target?.section === "pinned" &&
        drop.group === undefined &&
        drop.plan?.kind === "reorder-pinned" &&
        drop.plan.assignments.every(({ id }) => threads.get(id)?.pinnedAt != null);
      return reorders ? drop : null;
    },

    // T3's collision detection, among the places a drop may go to. With the pointer outside the pinned
    // rows (on a folder, another section, above the list) the row is over its own place: nothing changes.
    collision(on, items, accepts, detect) {
      if (!on) return detect;
      const accepted = new Map();
      const isPlace = (id) => {
        if (!accepted.has(id)) accepted.set(id, accepts(id));
        return accepted.get(id);
      };
      const rows = pinnedPart(items).filter((item) => item.kind !== "marker");
      const keys = new Set(rows.map((item) => item.key));
      return (args) => {
        const { active, pointerCoordinates: pointer, droppableRects: rects } = args;
        const own = [{ id: active.id }];
        const boxes = rows.flatMap((item) => rects.get(item.key) ?? []).filter((box) => box.height > 0);
        const inside =
          pointer &&
          boxes.length > 0 &&
          pointer.y >= Math.min(...boxes.map((box) => box.top)) &&
          pointer.y <= Math.max(...boxes.map((box) => box.bottom));
        if (!inside) return own;
        return detect({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            ({ id }) => id === active.id || (keys.has(id) && isPlace(id)),
          ),
        });
      };
    },
  };
}
