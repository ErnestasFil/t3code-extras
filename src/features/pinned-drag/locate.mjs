// Where T3 Code's sidebar (main chunk) switches its drag to reorder off in folder view, found by structure
// (see src/ast.mjs). Names below are examples.
//
//   component   the one drawing the drag context (sensors, collisionDetection, onDragEnd, ...) around the
//               list of rows (settledOrder, settledExpanded, ...), which takes `projectFolders` from the
//               hook that makes its sections
//   folders     `Tr`, null in the flat view
//   drag        `Ot`, T3's state of the drag: { activeKey, activeSection, targetSection, contextDrag, ... }
//   lock        `Ba = Tr !== null || Ot?.contextDrag === true || Ot?.activeSection === "working"`: no
//               reordering. The folders lock it only for drags that aren't ours.
//   drop        `as = (e) => { if (Tr !== null) return; ... }`, onDragEnd: the same
//   planner     `ns = (key, over) => plan or null`, which both the drop and the collision detection ask:
//               only plans that reorder pinned threads
//   collision   `rs`, collisionDetection: only places in the pinned section
//   items       `items: Ao` of the list: what T3 moves aside, only the pinned rows
//   labels      `n = Ba || group ? null : Ot?.activeSection`, for the section names and "drop here to
//               settle" T3 shows during a drag: not in folder view, where only the pinned rows take a drop
//   start       onDragStart's function: `top.current = ... + (group ? 0 : labelHeight)`, how far up a row
//               goes, and `reach`, the room below the list for those labels: neither without the labels
//   project     (optional) `target ? { row, thread, projectId } : null`: the folder under the pointer whose
//               project T3 offers to move the thread to, in a dialog. Not for a pinned thread.
//
// All of the others or none: with one missing the drag would work by halves. Throws "locate: ...", also when T3
// no longer locks its drag in folder view, as the feature isn't needed then.
import {
  getProperty,
  isFunction,
  isIdentifier,
  isMember,
  jsxCall,
  parseModule,
  propertyKey,
  walk,
} from "../../ast.mjs";
import { agree, hasMost, only, propsOf } from "../lookups.mjs";

export const CLIENT = "__t3xPinnedDrag";
export const T3_DOES_IT = "not needed: this T3 Code version lets you drag pinned threads in folder view by itself";

const DRAG_CONTEXT = ["sensors", "collisionDetection", "modifiers", "onDragStart", "onDragOver", "onDragEnd"];
const ROW_LIST = ["settledOrder", "settledExpanded", "settledVisibleCount", "routeThreadKey", "snoozedThreadCount"];
const DRAG_STATE = ["activeKey", "activeSection", "targetSection", "targetGroup", "contextDrag"];

const isNull = (node) => node?.type === "Literal" && node.value === null;
const unchained = (node) => (node?.type === "ChainExpression" ? node.expression : node);
const parts = (node, operator) =>
  node.type === "LogicalExpression" && node.operator === operator
    ? [...parts(node.left, operator), ...parts(node.right, operator)]
    : [node];

// x !== null -> "x"
const notNull = (node) =>
  node?.type === "BinaryExpression" && node.operator === "!==" && isNull(node.right) && isIdentifier(node.left)
    ? node.left.name
    : null;
// x?.property -> "x"
const readsFrom = (node, property) => {
  const member = unchained(node);
  return isMember(member, property) && isIdentifier(member.object) ? member.object.name : null;
};
// x?.property === ... -> "x"
const compares = (node, property) =>
  node.type === "BinaryExpression" && node.operator === "===" ? readsFrom(node.left, property) : null;

const all = (root, test) => {
  const found = [];
  walk.full(root, (node) => test(node) && found.push(node));
  return found;
};
const names = (nodes) => nodes.filter((node) => isIdentifier(node)).map((node) => node.name);
const propValue = (call, key) => getProperty(propsOf(call), key)?.value;

export function planPinnedDrag(source, { notes = [] } = {}) {
  const ast = parseModule(source);

  // ---- the component, its drag context and its list
  const contexts = [];
  const lists = [];
  const takers = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    const owner = () => ancestors.slice(0, -1).findLast((n) => n.type === "FunctionDeclaration");
    if (jsxCall(node) && hasMost(propsOf(node), DRAG_CONTEXT)) contexts.push({ call: node, owner: owner() });
    if (jsxCall(node) && hasMost(propsOf(node), ROW_LIST)) lists.push({ call: node, owner: owner() });
    if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern" && node.init?.type === "CallExpression")
      if (hasMost(node.id, ["projectFolders", "pinnedKeys", "activeKeys", "sectionByThreadKey", "threadByKey"]))
        takers.push({ pattern: node.id, owner: owner() });
  });
  const owners = (sites) => sites.flatMap((site) => site.owner ?? []);
  const withList = contexts.filter(({ owner }) => lists.some((list) => list.owner === owner));
  const component = agree(
    "the sidebar with its drag",
    { "a drag context around its list": owners(withList), "the sections of its hook": owners(takers) },
    notes,
  );
  const inComponent = (sites) => sites.filter((site) => site.owner === component);
  const context = only(
    inComponent(withList).map((site) => site.call),
    "the sidebar's drag context",
  );
  const list = only(
    inComponent(lists).map((site) => site.call),
    "the sidebar's list of rows",
  );
  const patterns = inComponent(takers).map((site) => site.pattern);
  const taken = (key) =>
    names(patterns.flatMap((p) => p.properties.find((property) => propertyKey(property) === key)?.value ?? []));

  const declarators = all(component.body, (node) => node.type === "VariableDeclarator" && node.init);
  const valueOf = (node, what) =>
    isIdentifier(node)
      ? only(
          declarators.filter((d) => isIdentifier(d.id, node.name)),
          what,
        ).init
      : node;
  const required = (node, what) => node ?? only([], what);

  // ---- the drag's state, the lock and the drop
  // A lock names both ways out of a sort: into the chat, and from the Working shelf.
  const locks = declarators.filter(({ id, init }) => {
    const terms = parts(init, "||");
    return (
      isIdentifier(id) &&
      terms.some((term) => compares(term, "contextDrag")) &&
      terms.some((term) => compares(term, "activeSection"))
    );
  });
  const lockName = agree(
    "what stops T3's reordering",
    {
      "the drag into the chat": names(locks.map((d) => d.id)),
      "its autoscroll": names(
        all(propValue(context, "autoScroll") ?? context.callee, (n) => n.type === "UnaryExpression").map(
          (n) => n.argument,
        ),
      ),
      "the list's enabled": names([propValue(list, "enabled")?.argument]),
    },
    notes,
  );
  const lock = only(
    declarators.filter((d) => isIdentifier(d.id, lockName)),
    "T3's lock of its reordering",
  ).init;
  const lockTerms = parts(lock, "||");
  const drag = agree(
    "T3's state of the drag",
    {
      "the lock": lockTerms.flatMap((term) => compares(term, "contextDrag") ?? compares(term, "activeSection") ?? []),
      "the list's dragging": [notNull(propValue(list, "dragging"))].filter(Boolean),
    },
    notes,
  );
  const drop = valueOf(required(propValue(context, "onDragEnd"), "T3's drop handler"), "T3's drop handler");
  if (!isFunction(drop) || drop.body.type !== "BlockStatement") only([], "T3's drop handler");
  const returns = (node) => (node?.type === "BlockStatement" && node.body.length === 1 ? node.body[0] : node);
  const guards = drop.body.body.filter(
    (s) => s.type === "IfStatement" && notNull(s.test) && returns(s.consequent)?.type === "ReturnStatement",
  );
  const lockedBy = lockTerms.filter((term) => notNull(term) && notNull(term) !== drag);
  const foldersTaken = taken("projectFolders");
  // Neither the lock nor the drop looks at the folders any more: T3 sorts there itself.
  const looksAtFolders = (node) => all(node, (n) => foldersTaken.includes(n.name) && isIdentifier(n)).length > 0;
  if (foldersTaken.length === 1 && !looksAtFolders(lock) && !looksAtFolders(drop)) throw new Error(T3_DOES_IT);
  const folders = agree(
    "T3's project folders",
    {
      "the hook's projectFolders": foldersTaken,
      "the lock": lockedBy.map(notNull),
      "the drop handler": guards.map((s) => notNull(s.test)),
    },
    notes,
  );
  const lockTerm = only(
    lockedBy.filter((term) => notNull(term) === folders),
    "the folders in T3's lock",
  );
  const guard = only(
    guards.filter((s) => notNull(s.test) === folders),
    "the folders in T3's drop handler",
  ).test;

  // ---- the planner, the collision detection and the rows
  const collision = valueOf(
    required(propValue(context, "collisionDetection"), "T3's collision detection"),
    "T3's collision detection",
  );
  const plannedDrops = all(collision, (n) => n.type === "BinaryExpression" && n.operator === "!==" && isNull(n.right))
    .map((n) => n.left)
    .filter((n) => n.type === "CallExpression" && n.arguments.length === 2);
  const asksWithIds = (n) =>
    n.type === "CallExpression" &&
    n.arguments.length === 2 &&
    n.arguments.every((a) => a.type === "CallExpression" && isIdentifier(a.callee, "String"));
  const plannerName = agree(
    "T3's plan of a drop",
    {
      "the collision detection": names(plannedDrops.map((n) => n.callee)),
      "the drop handler": names(all(drop, asksWithIds).map((n) => n.callee)),
    },
    notes,
  );
  const planner = valueOf({ type: "Identifier", name: plannerName }, "T3's plan of a drop");
  if (!isFunction(planner) || planner.params.length !== 2) only([], "T3's plan of a drop");
  const threads = agree(
    "T3's threads by key",
    {
      "the hook's threadByKey": taken("threadByKey"),
      "the drop handler": names(
        all(
          drop,
          (n) => n.type === "CallExpression" && isMember(n.callee, "get") && isMember(n.arguments[0], "id"),
        ).map((n) => n.callee.object),
      ),
    },
    notes,
  );
  const items = required(propValue(list, "items"), "the rows of T3's list");
  if (!isIdentifier(items)) only([], "the rows of T3's list");

  // ---- the labels during a drag
  const labels = only(
    declarators
      .map((d) => d.init)
      .filter(
        (init) =>
          init.type === "ConditionalExpression" &&
          isNull(init.consequent) &&
          parts(init.test, "||").some((term) => isIdentifier(term, lockName)) &&
          all(init.alternate, (n) => readsFrom(n, "activeSection") === drag).length > 0,
      ),
    "T3's section names during a drag",
  );

  // ---- the start of a drag
  const starts = [];
  for (const fn of ast.body) {
    if (fn.type !== "FunctionDeclaration") continue;
    const states = all(fn, (n) => n.type === "ObjectExpression" && hasMost(n, DRAG_STATE) && getProperty(n, "reach"));
    if (states.length === 1) starts.push({ fn, reach: getProperty(states[0], "reach").value });
  }
  const start = only(starts, "the start of T3's drag");
  const calls = all(component.body, (n) => n.type === "CallExpression" && isIdentifier(n.callee, start.fn.id.name));
  const at = only(calls, "the call making T3's start of a drag").arguments.findIndex((a) => isIdentifier(a, folders));
  const startFolders = start.fn.params[at];
  if (!isIdentifier(startFolders)) only([], "the folders at the start of T3's drag");
  const tops = all(start.fn, (n) => n.type === "AssignmentExpression" && isMember(n.left, "current"))
    .flatMap((n) => all(n.right, (c) => c.type === "ConditionalExpression"))
    .filter(
      (c) => c.consequent.type === "Literal" && c.consequent.value === 0 && c.alternate.type === "BinaryExpression",
    )
    .filter((c) => c.alternate.operator === "*");
  const top = only(tops, "how far up T3's drag goes");

  // ---- a drop on another project's folder
  const moves = [];
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "ConditionalExpression" || !hasMost(node.consequent, ["row", "thread", "projectId"])) return;
    const fn = ancestors.findLast(isFunction);
    const thread = getProperty(node.consequent, "thread")?.value;
    const atPointer = fn && all(fn, (n) => isMember(n, "elementFromPoint")).length > 0;
    if (atPointer && isIdentifier(thread) && isNull(node.alternate))
      moves.push({ test: node.test, thread: thread.name });
  });
  if (moves.length > 1) only(moves, "T3's move to another project");
  const move = moves[0];
  if (!move) notes.push("project: T3's own drop on a folder is as it was (not found)");

  const text = (node) => source.slice(node.start, node.end);
  const on = `${CLIENT}.sorts(${folders},${drag})`;
  const wrap = (node, before, after) => [
    { start: node.start, end: node.start, text: before },
    { start: node.end, end: node.end, text: after },
  ];
  const active = only(
    plannedDrops.filter((n) => isIdentifier(n.callee, plannerName)).map((n) => text(n.arguments[0])),
    "the dragged row in T3's collision detection",
  );
  return {
    edits: [
      ...wrap(lockTerm, "", `&&!${on}`),
      ...wrap(guard, "", `&&!${on}`),
      ...wrap(planner, `${CLIENT}.plan(${on},${threads},`, ")"),
      ...wrap(
        collision,
        `${CLIENT}.collision(${on},${items.name},__t3xOver=>${plannerName}(${active},__t3xOver)!==null,`,
        ")",
      ),
      ...wrap(items, `${CLIENT}.items(${on},`, ")"),
      ...wrap(labels.test, `${folders}!==null||`, ""),
      ...wrap(top.test, `${startFolders.name}!==null||`, ""),
      ...(move ? wrap(move.test, `${CLIENT}.changesProject(${move.thread})&&(`, ")") : []),
      ...wrap(start.reach, `${startFolders.name}!==null?0:(`, ")"),
    ],
    move: Boolean(move),
    names: { folders, drag, lock: lockName, planner: plannerName, threads, items: items.name },
  };
}

export const clientPrelude = ({ clientSource, featureFlagsSource }) =>
  `\nvar ${CLIENT}=(${clientSource})((${featureFlagsSource})());\n`;
