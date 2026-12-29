// Hiding and sorting quick actions, on T3 Code's real chunks in headless Chrome: what needs a real page,
// such as hovering, dragging, the focus, touch and widths (skipped without the app or Chrome). Only copies are read.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { openQuickActionsPage, panelPage, settingsPage } from "../helpers/quick-actions-page.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { hasChrome } from "../helpers/t3-page.mjs";

const WEB = { key: "repo:github.com/acme/web", name: "acme/web" };
const LONG = "Go through every open review comment and answer each one of them";
const action = (id, label, more = {}) => ({ id, label, prompt: `${label}, please.`, ...more });
const ACTIONS = [
  action("implement", "Implement"),
  action("long", LONG),
  action("review", "Review"),
  action("own", "Implement", { projects: [WEB] }),
];
const row = (id, panel = 0) => `document.querySelector('[data-panel="${panel}"] [data-t3code-extras-action="${id}"]')`;
const eye = (id, panel) => `${row(id, panel)}.querySelector(".t3x-qa-eye")`;
const UNDO = `document.querySelector("[data-t3code-extras-undo]")`;
const ADD = `document.querySelector("[data-t3code-extras-add-action]")`;
const SAID = `document.querySelector("[data-t3code-extras-said]").innerText`;
const opacity = (id) => `getComputedStyle(${eye(id)}).opacity`;
const focused = "document.activeElement";
const name = (id, panel) => `${row(id, panel)}.querySelector("button")`;
const lines = `JSON.stringify([...document.querySelectorAll("[data-t3code-extras-drop]")].map((e) => [e.dataset.t3codeExtrasAction, e.dataset.t3codeExtrasDrop]))`;
const dragged = `document.querySelector("[data-t3code-extras-dragged]")`;
// What a click on an action leads to: without a composer here, it says that it was not sent.
const RAN = `/Sending|sent/.test(document.body.innerText)`;
// Long enough for a click that comes late to be seen.
const settle = () => new Promise((done) => setTimeout(done, 120));
// Another window saves a changed list. `change`: the body of a function of the list.
const elsewhere = (change) => `(() => {
  const key = "t3code-extras:quick-actions:v1";
  const { actions } = JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key, JSON.stringify({ actions: ((list) => ${change})(actions) }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
})()`;

const skip = archive ? (hasChrome() ? {} : { skip: "no Chrome (set CHROME)" }) : skipWithoutApp;
describe("quick actions in T3's own page", { ...skip, concurrency: 2 }, () => {
  let panel;
  let settings;
  before(async () => {
    if (!skip.skip) [panel, settings] = [await panelPage(archive), await settingsPage(archive)];
  });
  const on = (options, fn) => async () => {
    const page = options.settings ? settings : panel;
    const panels = options.settings ? undefined : [{ projectId: "web", width: 290 }];
    const it = await openQuickActionsPage(archive, { page, actions: ACTIONS, panels, height: 900, ...options });
    try {
      await fn({ ...it, ids: (at = 0) => it.evaluate(IDS(at)) });
      assert.deepEqual(it.errors, []);
    } finally {
      await it.close();
    }
  };
  const IDS = (at) =>
    `[...document.querySelectorAll('[data-panel="${at}"] [data-t3code-extras-action]')].map((e) => e.dataset.t3codeExtrasAction)`;

  test(
    "the eye is seen on hover, no row changes its size, and one click hides in this project only",
    on(
      {
        panels: [
          { projectId: "web", width: 290 },
          { projectId: "mobile", width: 180 },
        ],
      },
      async ({ evaluate, move, click, until, ids, saved }) => {
        const sizes = `JSON.stringify([...document.querySelectorAll("[data-t3code-extras-action] > *")].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }))`;
        const before = await evaluate(sizes);
        assert.equal(await evaluate(opacity("implement")), "0");
        await move(row("implement"));
        await until(`${opacity("implement")} === "1"`);
        assert.equal(await evaluate(opacity("review")), "0");
        assert.equal(await evaluate(sizes), before);
        const inside = await evaluate(
          `[...document.querySelectorAll("[data-panel]")].every((p) => [...p.querySelectorAll("button")].every((b) => b.getBoundingClientRect().right <= p.getBoundingClientRect().right))`,
        );
        assert.ok(inside, "also with a long name in a narrow panel");
        await click(eye("implement"), { times: 2 });
        await until(UNDO);
        assert.deepEqual(await ids(), ["long", "review", "own"], "a double click hides one");
        assert.deepEqual(await ids(1), ["implement", "long", "review"]);
        assert.deepEqual((await saved()).actions[0].except, [WEB]);
        assert.equal(await evaluate(`${focused} === ${UNDO}`), false, "a click leaves the focus alone");
        await click(UNDO);
        await until(`!${UNDO}`);
        assert.deepEqual(await ids(), ["implement", "long", "review", "own"], "back in its old place");
        assert.equal("except" in (await saved()).actions[0], false);
      },
    ),
  );

  test(
    "by keyboard: the eye is seen, hiding leads to Undo, and Undo back to the eye",
    on({}, async ({ evaluate, press, until, ids, saved }) => {
      await press("Tab");
      await press("Tab");
      assert.equal(await evaluate(`${focused} === ${eye("implement")}`), true);
      await until(`${opacity("implement")} === "1"`);
      await press("Enter");
      await until(`${UNDO} && ${focused} === ${UNDO}`);
      assert.equal(await evaluate(SAID), '"Implement" is hidden in acme/web');
      assert.deepEqual(await ids(), ["long", "review", "own"]);
      await press("Enter");
      await until(`${focused} === ${eye("implement")}`);
      assert.equal(await evaluate(SAID), '"Implement" shows in acme/web again');
      assert.equal(await evaluate(`Boolean(${UNDO})`), false);
      assert.deepEqual(await ids(), ["implement", "long", "review", "own"]);
      assert.equal("except" in (await saved()).actions[0], false);
      // Gone while it has the focus, without the action being back.
      await press("Enter");
      await until(`${focused} === ${UNDO}`);
      await evaluate(elsewhere(`list.filter((a) => a.id !== "implement")`));
      await until(`${focused} === ${ADD}`);
    }),
  );

  const LINE = `document.querySelector("[data-t3code-extras-undo-line]")`;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  test(
    "Undo goes away after 8 seconds, but not under the mouse or with the focus; hiding another one starts anew",
    on({}, async ({ evaluate, click, move, press, until, ids }) => {
      // Its 8 seconds are 1.5 here.
      await evaluate(
        `{ const wait = window.setTimeout; window.setTimeout = (fn, ms) => wait(fn, ms === 8000 ? 1500 : ms); }`,
      );
      await click(eye("implement"));
      await until(LINE);
      await wait(900);
      await click(eye("long"));
      await until(`${UNDO}.getAttribute("aria-label").includes("Go through")`);
      assert.equal(await evaluate(`document.querySelectorAll("[data-t3code-extras-undo-line]").length`), 1);
      await wait(900);
      assert.ok(await evaluate(`Boolean(${LINE})`), "the first one's time doesn't end the second");
      await move(LINE);
      await wait(2000);
      assert.ok(await evaluate(`Boolean(${LINE})`), "under the mouse");
      await evaluate(`${UNDO}.focus()`);
      await move(row("review"));
      await wait(2000);
      assert.ok(await evaluate(`Boolean(${LINE})`), "with the focus");
      await press("Tab");
      await wait(900);
      assert.ok(await evaluate(`Boolean(${LINE})`), "the time starts again");
      await until(`!${LINE}`);
      assert.deepEqual(await ids(), ["review", "own"], "still hidden");
    }),
  );

  test(
    "with every action hidden: a hint where they are, + Add action, and no group label",
    on({ actions: ACTIONS.slice(0, 3).map((a) => ({ ...a, except: [WEB] })) }, async ({ evaluate, ids }) => {
      assert.deepEqual(await ids(), []);
      assert.match(
        await evaluate(`document.querySelector("[data-panel]").innerText`),
        /^Quick actions\s+All actions are hidden in acme\/web\. Show them again in Settings, .*\s+\+ Add action$/,
      );
    }),
  );

  test(
    "the block's spacing is that of T3's sections with low rows",
    on({}, async ({ evaluate }) => {
      const at = JSON.parse(
        await evaluate(`(() => {
          const box = (e) => e.getBoundingClientRect();
          const section = document.querySelector("section");
          const title = [...section.querySelectorAll("h3")].filter((e) => box(e).height);
          const group = section.querySelector("[data-t3code-extras-action-group]");
          return JSON.stringify({
            titles: title.length,
            title: [box(title[0]).top - box(section).top, box(title[0]).height],
            group: box(group).top - box(title[0]).bottom,
            end: box(section).bottom - box(${ADD}).bottom,
          });
        })()`),
      );
      assert.deepEqual(at, { titles: 1, title: [8, 24], group: 0, end: 10 });
    }),
  );

  test(
    "with touch the eye is always seen",
    on({}, async ({ evaluate, send, until }) => {
      await send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await send("Emulation.setEmulatedMedia", {
        features: [
          { name: "hover", value: "none" },
          { name: "any-pointer", value: "coarse" },
        ],
      });
      await until(`matchMedia("(hover:none)").matches || matchMedia("(any-pointer:coarse)").matches`);
      await until(`${opacity("implement")} === "1"`);
      assert.equal(await evaluate(opacity("review")), "1");
    }),
  );

  test(
    "in Settings: the projects an action is hidden in, each shown again with one click, and Except in",
    on(
      {
        settings: true,
        stored: { "t3code-extras:labs:tab": "quick-actions" },
        actions: [
          action("implement", "Implement", { except: [WEB] }),
          action("review", "Review", { except: [WEB, { key: "repo:github.com/acme/old", name: "acme/old" }] }),
        ],
      },
      async ({ evaluate, click, press, until, saved }) => {
        const again = (label, project) =>
          `document.querySelector('[aria-label="Show \\\\"${label}\\\\" in ${project} again"]')`;
        const hiddenIn = (id) => `document.querySelector('[data-t3code-extras-hidden-in="${id}"]')`;
        assert.match(
          await evaluate(`${hiddenIn("review")}.innerText`),
          /^Hidden in\s+acme\/web\s+acme\/old \(not in T3 Code\)$/,
        );
        await click(again("Review", "acme/web"));
        await until(`!${again("Review", "acme/web")}`);
        await until(`${focused} === ${again("Review", "acme/old")}`);
        await press("Enter");
        await until(`!${hiddenIn("review")}`);
        await until(`${focused}.getAttribute("aria-label") === 'Edit "Review"'`);
        assert.equal("except" in (await saved()).actions[1], false);
        await click(`document.querySelector('[aria-label="Edit \\\\"Implement\\\\""]')`);
        const except = `document.querySelector("[data-t3code-extras-except]")`;
        await until(except);
        const note = `document.querySelector("[data-t3code-extras-scope-note]").innerText`;
        assert.match(await evaluate(note), /^Shows in all projects except acme\/web\./);
        await click(`${except}.querySelector('[aria-haspopup="listbox"]')`);
        const option = `[...document.querySelectorAll('[role="option"]')].find((o) => o.innerText === "acme/mobile")`;
        await until(option);
        await click(option);
        await until(`${note}.includes("except acme/web and acme/mobile.")`);
        // Hidden in one more project by another window, while the dialog is open.
        await evaluate(`(() => {
          const key = "t3code-extras:quick-actions:v1";
          const list = JSON.parse(localStorage.getItem(key));
          list.actions[0].except.push({ key: "repo:github.com/acme/docs", name: "acme/docs" });
          localStorage.setItem(key, JSON.stringify(list));
          window.dispatchEvent(new StorageEvent("storage", { key }));
        })()`);
        await until(`${except}.querySelectorAll("[data-t3code-extras-chosen-project]").length === 3`);
        await click(`[...document.querySelectorAll("dialog button")].find((b) => b.innerText === "Save")`);
        await until(`!document.querySelector("dialog")`);
        assert.deepEqual(
          (await saved()).actions[0].except.map((p) => p.name),
          ["acme/web", "acme/docs", "acme/mobile"],
        );
        assert.equal(await evaluate(`${hiddenIn("implement")}.querySelectorAll("button").length`), 3);
      },
    ),
  );

  const TWO = {
    panels: [
      { projectId: "web", width: 290 },
      { projectId: "mobile", width: 290 },
    ],
  };
  const savedIds = async (saved) => (await saved()).actions.map((a) => a.id);

  test(
    "dragging a row: a line shows the place, nothing jumps, the drop saves it everywhere and sends nothing",
    on(TWO, async ({ evaluate, drag, until, ids, saved }) => {
      const boxes = `JSON.stringify([...document.querySelectorAll("[data-t3code-extras-action] > *")].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }))`;
      const before = await evaluate(boxes);
      const held = await drag(name("implement"));
      await held.to({ y: 4 });
      assert.equal(await evaluate(`Boolean(${dragged})`), false, "4px are still a click");
      await held.over(row("review"));
      await until(dragged);
      assert.equal(await evaluate(lines), '[["review","after"]]', "one line, in this panel only");
      assert.equal(await evaluate(boxes), before, "no layout jump");
      await held.over(row("own"));
      assert.equal(await evaluate(lines), '[["review","after"]]', "not into the other group");
      await held.to({ y: 600 });
      assert.equal(await evaluate(lines), "[]", "far away it stays where it was");
      await held.over(row("long"));
      assert.equal(await evaluate(lines), '[["long","after"]]');
      assert.deepEqual(await savedIds(saved), ["implement", "long", "review", "own"], "saved on the drop only");
      await held.drop();
      await until(`!${dragged}`);
      assert.deepEqual(await savedIds(saved), ["long", "implement", "review", "own"]);
      assert.deepEqual(
        [await ids(), await ids(1)],
        [
          ["long", "implement", "review", "own"],
          ["long", "implement", "review"],
        ],
      );
      await settle();
      assert.equal(await evaluate(RAN), false, "a drag never sends");
      assert.equal(await evaluate("getSelection().toString()"), "");

      const up = await drag(name("review"));
      await up.over(row("long"));
      assert.equal(await evaluate(lines), '[["long","before"]]');
      await up.over(row("review"));
      assert.equal(await evaluate(lines), "[]");
      await up.drop();
      await settle();
      assert.equal(await evaluate(RAN), false, "nor does one that ends on its own row");
      assert.deepEqual(await ids(), ["long", "implement", "review", "own"]);
    }),
  );

  test(
    "a click still runs the action, also when the mouse moves a little, and right after a drag",
    on({}, async ({ evaluate, drag, click, until }) => {
      const held = await drag(name("review"));
      await held.over(row("long"));
      await held.drop();
      await settle();
      assert.equal(await evaluate(RAN), false);
      await click(name("review"));
      await until(RAN);
      await until(`document.body.innerText.includes("Review not sent")`);
      const small = await drag(name("implement"));
      await small.to({ x: 2, y: 2 });
      await small.drop();
      await until(`document.body.innerText.includes("Sending Implement")`);
    }),
  );

  test(
    "Escape cancels a drag, T3 doesn't hear it, and the release sends nothing",
    on({}, async ({ evaluate, drag, press, ids }) => {
      await evaluate(`window.addEventListener("keydown", (e) => { window.heard = e.key; })`);
      const held = await drag(name("implement"));
      await held.over(row("review"));
      assert.equal(await evaluate(`Boolean(${dragged})`), true);
      await press("Escape");
      assert.equal(await evaluate(`Boolean(${dragged})`), false);
      assert.equal(await evaluate("window.heard"), undefined);
      // Released on the row it was pressed on: without more, that is a click.
      await held.to({ y: 1 });
      await held.drop();
      await settle();
      assert.equal(await evaluate(RAN), false);
      assert.deepEqual(await ids(), ["implement", "long", "review", "own"]);
      await press("Escape");
      assert.equal(await evaluate("window.heard"), "Escape", "without a drag, Escape is T3's");
    }),
  );

  test(
    "the list changes in another window during a drag: nothing is lost, doubled or sent",
    on({}, async ({ evaluate, drag, saved }) => {
      const sorted = async () => (await savedIds(saved)).sort();
      const during = async (change) => {
        const held = await drag(name("implement"));
        await held.over(row("review"));
        await evaluate(elsewhere(change));
        await settle();
        await held.over(row("review"));
        await held.drop();
        await settle();
        assert.equal(await evaluate(RAN), false, change);
        assert.equal(await evaluate(`Boolean(${dragged})`), false, change);
      };
      await during(`[...list, { id: "new", label: "New", prompt: "n" }]`);
      assert.deepEqual(await sorted(), ["implement", "long", "new", "own", "review"]);
      await during(`[...list].reverse()`);
      assert.deepEqual(await sorted(), ["implement", "long", "new", "own", "review"]);
      await during(`list.filter((a) => a.id !== "implement")`);
      assert.deepEqual(await sorted(), ["long", "new", "own", "review"]);
    }),
  );

  test(
    "while nothing can be sent the rows can be sorted, but not by the eye or the pencil",
    on({}, async ({ evaluate, drag, click, until, ids }) => {
      await evaluate(
        `globalThis.__t3xSetupLockStore = { get: () => true, version: () => 1, subscribe: () => () => {} }`,
      );
      await evaluate(elsewhere("list")); // drawn again
      await until(`${name("implement")}.getAttribute("aria-disabled") === "true"`);
      await click(name("implement"));
      for (const [from, over, expected] of [
        ["implement", "review", ["long", "review", "implement", "own"]],
        ["long", "review", ["review", "long", "implement", "own"]],
      ]) {
        const held = await drag(name(from));
        await held.over(row(over));
        await held.drop();
        await settle();
        assert.deepEqual(await ids(), expected);
      }
      assert.equal(await evaluate(RAN), false);
      for (const button of [eye("implement"), `${row("implement")}.lastElementChild`]) {
        const held = await drag(button);
        await held.over(row("review"));
        assert.equal(await evaluate(`Boolean(${dragged})`), false);
        await held.drop();
      }
      assert.deepEqual(await ids(), ["review", "long", "implement", "own"]);
    }),
  );

  test(
    "by keyboard: Alt with an arrow moves the row, which keeps the focus, and says its place",
    on({}, async ({ evaluate, press, until, ids }) => {
      await press("Tab");
      for (const [key, place] of [
        ["ArrowDown", 2],
        ["ArrowDown", 3],
        ["ArrowUp", 2],
      ]) {
        await press(key, { alt: true });
        await until(`document.querySelector("[data-t3code-extras-said]").innerText === "Implement: ${place} of 3"`);
        assert.equal(await evaluate(`${focused} === ${name("implement")}`), true);
      }
      assert.deepEqual(await ids(), ["long", "implement", "review", "own"]);
      await press("Tab");
      await press("ArrowUp", { alt: true });
      assert.deepEqual(await ids(), ["implement", "long", "review", "own"]);
      assert.equal(await evaluate(`${focused} === ${eye("implement")}`), true, "also from the row's other buttons");
      assert.equal(await evaluate(RAN), false);
    }),
  );

  test(
    "in a panel that scrolls: a drag past its edge goes on, and a finger scrolls instead of dragging",
    on(
      {
        panels: [{ projectId: "docs", width: 290, height: 150 }],
        actions: Array.from({ length: 12 }, (_, i) => action(`a${i}`, `Action ${i}`)),
      },
      async ({ evaluate, drag, send, until, ids }) => {
        const top = `document.querySelector("[data-panel]").scrollTop`;
        const held = await drag(name("a0"));
        for (let i = 0; i < 20; i++) await held.to({ x: i, y: 110 });
        assert.ok((await evaluate(top)) > 0);
        const at = JSON.parse(await evaluate(lines))[0][0];
        await held.drop();
        await settle();
        const now = await ids();
        assert.equal(now.indexOf("a0"), Number(at.slice(1)));
        assert.equal(now.length, 12);
        const box = `(() => { const b = document.querySelector("[data-panel]"); b.scrollTop = 0; const r = b.getBoundingClientRect(); return { x: r.x + 80, y: r.y + 110 }; })()`;
        const finger = await evaluate(box);
        await send("Emulation.setTouchEmulationEnabled", { enabled: true });
        await send("Input.synthesizeScrollGesture", {
          ...finger,
          yDistance: -80,
          gestureSourceType: "touch",
          speed: 400,
        });
        await until(`${top} > 0`);
        await settle();
        assert.deepEqual(await ids(), now);
        assert.equal(await evaluate(RAN), false);
      },
    ),
  );
});
