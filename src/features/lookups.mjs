// Shared lookups for places in T3 Code's compiled components, less strict than spelling out their exact
// shape: a small T3 change (a wrapper, a neighbour, another prop, another order, a value its compiler
// keeps in a variable or no longer does) must not lose a feature.
//
// Looser is not guessing. A lookup says what makes a place the right one, and `only` takes it when
// exactly one fits; none or several is a "locate: ..." error and the feature is skipped.
import { assignedValues, getProperty, isFunction, jsxCall, propertyKey, scopeNames, walk } from "../ast.mjs";

// The one distinct thing found; throws when there are none or several.
export function only(found, what) {
  const all = [...new Set(found)];
  if (all.length !== 1) throw new Error(`locate: ${what} found ${all.length}x (need 1)`);
  return all[0];
}

export const propsOf = (call) => call.arguments[1];
export const hasProps = (call, ...keys) => keys.every((key) => getProperty(propsOf(call), key));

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
