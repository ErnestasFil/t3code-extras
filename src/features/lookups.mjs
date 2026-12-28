// Shared lookups for places in T3 Code's compiled components, less strict than spelling out their exact
// shape: a small T3 change (a wrapper, a neighbour, another prop, another order, a value its compiler
// keeps in a variable or no longer does) must not lose a feature.
//
// Looser is not guessing. A lookup says what makes a place the right one, and `only` takes it when
// exactly one fits; none or several is a "locate: ..." error and the feature is skipped. A place that one
// small T3 change could take from us is looked up by several clues instead (`agree`).
import { assignedValues, getProperty, isFunction, jsxCall, propertyKey, scopeNames, walk } from "../ast.mjs";

// The one distinct thing found; throws when there are none or several.
export function only(found, what) {
  const all = [...new Set(found)];
  if (all.length !== 1) throw new Error(`locate: ${what} found ${all.length}x (need 1)`);
  return all[0];
}

// The one place several independent clues point at. `clues`: { "the clue, in words": the places it finds };
// a place is a syntax node or a name.
//
// The rule: the place must be among those of every clue that finds any, and be the only such place.
//   - A clue that finds nothing has no say: T3 may have changed just what it looks for. Then `notes` gets a
//     line, shown by `plan` and in apply.log, so the drift is seen while the feature still works.
//   - A clue that finds several places narrows the choice but doesn't make it: another must single one out.
//   - Clues that name different places, or leave several: a "locate: ..." error, and the feature is skipped.
//     Never a vote: two clues against one don't say which of two real places is the right one.
// So the last clue left is enough. Each must be right by itself, and one that can't tell two places apart
// must return both.
export function agree(what, clues, notes = []) {
  const found = Object.entries(clues).map(([clue, places]) => ({ clue, places: [...new Set(places)] }));
  const telling = found.filter(({ places }) => places.length > 0);
  const all = [...new Set(telling.flatMap(({ places }) => places))];
  const agreed = all.filter((place) => telling.every(({ places }) => places.includes(place)));
  if (agreed.length !== 1) {
    const nameOf = (place) => (typeof place === "string" ? place : `at ${place.start}`);
    const said = found.map(({ clue, places }) => `${clue}: ${places.map(nameOf).join(", ") || "nothing"}`).join("; ");
    throw new Error(`locate: ${what} found ${agreed.length || all.length}x (need 1). By clue: ${said}`);
  }
  if (telling.length < found.length) {
    const missing = found.filter(({ places }) => places.length === 0).map(({ clue }) => clue);
    notes.push(`clues: ${what} found by ${telling.length} of ${found.length} clues; missing: ${missing.join(", ")}`);
  }
  return agreed[0];
}

export const propsOf = (call) => call.arguments[1];
export const hasProps = (call, ...keys) => keys.every((key) => getProperty(propsOf(call), key));

// More than half of `keys` are in the object literal or pattern, so T3 can rename one of them.
export const hasMost = (object, keys) =>
  keys.filter((key) => object?.properties?.some((p) => propertyKey(p) === key)).length > keys.length / 2;

// Every element (JSX call) that `node` can draw, at any depth: [{ call, ancestors }]. Followed are the
// props of elements (`children`, slots such as `banner`), lists, both sides of a condition, callbacks
// (`list.map(...)`) and locals, by the scope they are declared in. Not followed: event handlers
// (`onClick`), what a condition tests, and the inside of other components.
// `ancestors` are those of `node`, from the Program down.
export function drawnElements(node, ancestors) {
  const found = [];
  const seen = new Set();
  const visitors = {
    CallExpression(call, scope, visit) {
      if (jsxCall(call)) {
        found.push({ call, ancestors: [...scope, call] });
        for (const argument of call.arguments.slice(1)) visit(argument, scope);
        return;
      }
      if (call.callee.type === "MemberExpression") visit(call.callee.object, scope);
      for (const argument of call.arguments) visit(argument, scope);
    },
    Property(property, scope, visit) {
      if (!/^on[A-Z]/.test(propertyKey(property) ?? "")) visit(property.value, scope);
    },
    ConditionalExpression(condition, scope, visit) {
      visit(condition.consequent, scope);
      visit(condition.alternate, scope);
    },
    LogicalExpression(logical, scope, visit) {
      if (logical.operator !== "&&") visit(logical.left, scope);
      visit(logical.right, scope);
    },
    SequenceExpression: (sequence, scope, visit) => visit(sequence.expressions.at(-1), scope),
    AssignmentExpression: (assignment, scope, visit) => visit(assignment.right, scope),
    MemberExpression() {},
    Function: (fn, scope, visit) => visit(fn.body, [...scope, fn]),
    BlockStatement(block, scope, visit) {
      for (const statement of block.body) visit(statement, [...scope, block]);
    },
    Identifier({ name }, scope, visit) {
      const at = scope.findLastIndex((node) => scopeNames(node).includes(name));
      const inside = scope.slice(0, at + 1);
      const fn = inside.findLast(isFunction);
      if (!fn) return;
      for (const value of assignedValues(name, [fn])) {
        if (isFunction(value) || seen.has(value)) continue;
        seen.add(value);
        visit(value, inside);
      }
    },
  };
  if (node) walk.recursive(node, ancestors, visitors);
  return found;
}

export const draws = (node, ancestors, test) => drawnElements(node, ancestors).some(({ call }) => test(call));

// Of elements that hold the same thing ([{ call, ancestors }]), those with none of the others in their
// children: the ones right around it.
export const innermost = (sites) =>
  sites.filter(({ call, ancestors }) => {
    const inside = new Set(drawnElements(getProperty(propsOf(call), "children")?.value, ancestors).map((e) => e.call));
    return !sites.some((other) => inside.has(other.call));
  });
