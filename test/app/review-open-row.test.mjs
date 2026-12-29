// T3 Code's own scrolling to the open thread, with and without a click on a row in Reviews: its real
// functions, copied out of the sidebar chunk (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReviewRemindersPatch, reviewRemindersFeature } from "../../src/features/review-reminders/index.mjs";
import {
  elements,
  fakeAnswer,
  fakeSidebar,
  pageStubs,
  withPage,
} from "../../src/features/review-reminders/selftest.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { declarationClosure, parseModule, topLevelDeclarations } from "../../src/ast.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const sidebar = archive ? archive.readText(reviewRemindersFeature.findTarget(archive)) : "";

// From the patched chunk: what T3 does with { reveal, routeKey, routeKeyInPlace } on a render (`track`),
// the hook that gives the open thread's row its ref (`useReveal`), and how it writes a thread's key.
// `React` and the memo cache of T3's compiler are stand-ins; the rest is T3's code as it is.
function t3Reveal(code, reactName) {
  const ast = parseModule(code);
  const declarations = topLevelDeclarations(ast, code);
  const one = (what, test) => {
    const found = [...declarations].filter(([, d]) => d.node.type === "FunctionDeclaration" && test(d.code));
    assert.equal(found.length, 1, what);
    return found[0][0];
  };
  const track = one("T3's reveal state", (c) => c.includes("routeKeyInPlace)") && c.includes("hiddenThread:"));
  const reveal = one(
    "T3's reveal",
    (c) => c.length < 3000 && c.includes("pendingInPlace===!0") && c.includes("scrollIntoView({block:`nearest`})"),
  );
  const keyOf = [...declarations].find(([, d]) =>
    /^function [\w$]+\((\w)\)\{return [\w$]+\([\w$]+\(\1\.environmentId,\1\.id\)\)\}$/.test(d.code.trim()),
  );
  const [, cacheName] = /([\w$]+)\.c\)?\(\d+\)/.exec(declarations.get(reveal).code);
  const stubs = {
    [reactName]: { useRef: (value) => ({ current: value }) },
    [cacheName]: { c: (size) => new Array(size).fill(Symbol.for("react.memo_cache_sentinel")) },
  };
  const { names } = declarationClosure(ast, declarations, [track, reveal]);
  const body = names.flatMap((name) => (name in stubs ? [] : [declarations.get(name).code])).join("\n");
  const make = new Function(...Object.keys(stubs), `${body}\nreturn{track:${track},useReveal:${reveal}};`);
  return { ...make(...Object.values(stubs)), keyOf: keyOf?.[1].code };
}

// The sidebar's render when `routeKey` is open and T3's row for it is drawn: was it scrolled to?
function sidebarOf({ track, useReveal }, client) {
  const reveal = { observedKey: null, pendingKey: null };
  let rowRef = null;
  return (routeKey, { stays = false, hovered = false } = {}) => {
    const seen = track({
      reveal,
      routeKey,
      routeKeyInPlace: client ? client.inPlace(routeKey, stays) : stays,
      isSearching: false,
      scopedProjectKeys: null,
      findThread: () => undefined,
    });
    // T3 keeps one ref for the sidebar's life.
    rowRef ??= useReveal(reveal, routeKey, stays);
    let scrolls = 0;
    const row = {
      isConnected: true,
      matches: (selector) => selector === ":hover" && hovered,
      getClientRects: () => [{}],
      closest: () => null,
      scrollIntoView: () => scrolls++,
    };
    rowRef(row, routeKey);
    return { scrolls, pending: seen.pendingKey };
  };
}

test("T3's own code: no scroll after a click on a row, its own scrolling for all else", skipWithoutApp, async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  globalThis.requestAnimationFrame = (run) => (run(), 1);
  try {
    const renamed = renameAll(sidebar);
    for (const source of [sidebar, renamed]) {
      const { code, plan, report } = await buildReviewRemindersPatch(source, { archive });
      assert.ok(plan.inPlace, report.join("\n"));
      assert.ok(report.includes("scroll: T3's list stays where it is after a click on a row"), report.join("\n"));
      assert.equal(code.match(/routeKeyInPlace:__t3xReviews\.inPlace\([\p{ID_Continue}$]+,/gu)?.length, 1);
      if (source === renamed) continue;
      const t3 = t3Reveal(code, plan.bindings.React);
      assert.ok(t3.keyOf, "T3's key of a thread is still made of its environment and id");
      assert.match(source, /`draft:\$\{[\w$]+\.draftId\}`/, "T3's key of a draft");

      await withPage(async () => {
        const client = evaluatePrelude(code, "__t3xReviews", pageStubs(plan.bindings, { navigations: [], toasts: [] }));
        client.internals.setState({ answer: fakeAnswer() });
        const click = () =>
          elements(client.internals.Reviews(fakeSidebar()))
            .find((e) => e.props?.["data-t3x-review"]?.endsWith("/pull/418"))
            .props.onClick({});
        const before = sidebarOf(t3, null);
        assert.equal(before("local:t9").scrolls, 1, "the first load");
        assert.equal(before("local:t1").scrolls, 1, "what the click did before");

        const show = sidebarOf(t3, client);
        assert.equal(show("local:t9").scrolls, 1, "the first load");
        assert.equal(show("local:t9").scrolls, 0, "a later render");
        click();
        assert.equal(show("local:t9").scrolls, 0);
        assert.deepEqual(show("local:t1"), { scrolls: 0, pending: "local:t1" }, "T3 still knows it as just opened");
        assert.equal(show("local:t1").scrolls, 0, "nor on a later render");
        assert.equal(show("local:t2").scrolls, 1, "the keyboard, search, a notification or a link");
        assert.equal(show("local:t1").scrolls, 1, "the same thread, not from its row");
        assert.equal(show("local:t3", { hovered: true }).scrolls, 0, "a click in T3's list");
        assert.equal(show("local:t4", { stays: true }).scrolls, 0, "a draft that became a thread");
      });
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, "requestAnimationFrame", saved);
    else delete globalThis.requestAnimationFrame;
  }
});
