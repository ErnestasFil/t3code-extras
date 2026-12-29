// Hiding a quick action in one project, on T3 Code's real chunks in headless Chrome: what needs a real page,
// such as hovering, the focus, touch and widths (skipped without the app or Chrome). Only copies are read.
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
const SHOW = `document.querySelector("[data-t3code-extras-show-hidden]")`;
const opacity = (id) => `getComputedStyle(${eye(id)}).opacity`;
const focused = "document.activeElement";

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
        await until(SHOW);
        assert.deepEqual(await ids(), ["long", "review", "own"], "a double click hides one");
        assert.deepEqual(await ids(1), ["implement", "long", "review"]);
        assert.deepEqual((await saved()).actions[0].except, [WEB]);
        assert.equal(await evaluate(`${focused} === ${SHOW}`), false, "a click leaves the focus alone");
      },
    ),
  );

  test(
    "by keyboard: the eye is seen, hiding leads to Show, and showing again keeps the focus",
    on({}, async ({ evaluate, press, until, ids, saved }) => {
      await press("Tab");
      await press("Tab");
      assert.equal(await evaluate(`${focused} === ${eye("implement")}`), true);
      await until(`${opacity("implement")} === "1"`);
      await press("Enter");
      await until(`${SHOW} && ${focused} === ${SHOW}`);
      assert.deepEqual(await ids(), ["long", "review", "own"]);
      await press("Enter");
      await until(`${SHOW}.innerText === "Done"`);
      assert.equal(await evaluate(`${focused} === ${SHOW}`), true);
      assert.deepEqual(await ids(), ["implement", "long", "review", "own"]);
      assert.equal(await evaluate(opacity("implement")), "1", "the way back is always seen");
      await evaluate(`${eye("implement")}.focus()`);
      await press("Enter");
      await until(`!${SHOW}`);
      assert.equal(await evaluate(`${focused} === ${eye("implement")}`), true);
      assert.equal("except" in (await saved()).actions[0], false);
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
    "in Settings: the row says where it is hidden, and Except in changes it",
    on(
      {
        settings: true,
        stored: { "t3code-extras:labs:tab": "quick-actions" },
        actions: [action("implement", "Implement", { except: [WEB] }), action("review", "Review")],
      },
      async ({ evaluate, click, until, saved }) => {
        const mark = `document.querySelector("[data-t3code-extras-action-except]")`;
        assert.equal(await evaluate(`${mark}.innerText.trim()`), "Not in acme/web ·");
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
        assert.equal(await evaluate(`${mark}.innerText.trim()`), "Not in 3 projects ·");
        assert.equal(await evaluate(`${mark}.title`), "Not in acme/web, acme/docs, acme/mobile");
      },
    ),
  );
});
