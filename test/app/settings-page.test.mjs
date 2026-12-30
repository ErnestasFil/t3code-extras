// The extras' entry in the Settings sidebar, their page and the row on the Labs page, in T3 Code's real app in
// headless Chrome: what is drawn and what a click does, whatever T3's own things there are called, how many
// there are and in which order (skipped without the app or Chrome). Only copies are read.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ENTRY, openSettings, patchedSettings } from "../helpers/settings-app.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { hasChrome } from "../helpers/t3-page.mjs";

const OWN = "/settings/t3code-extras";
const LABS = "/settings/labs";
const LABS_ENTRY = `document.querySelector('[data-settings-section="${LABS}"]')`;
const ROW = `document.querySelector("[data-t3code-extras-page-link]")`;
const ROW_LINK = `${ROW}.querySelector("a, button")`;
const PAGE = `document.querySelector("[data-t3code-extras-version]")`;

// What the page shows. `rest`: the text around our row, up to what scrolls: T3's page.
const look = () => {
  const seen = (e) => {
    const { width, height } = e?.getBoundingClientRect() ?? {};
    return width > 0 && height > 0 && getComputedStyle(e).visibility === "visible";
  };
  const all = (selector) => [...document.querySelectorAll(selector)].filter(seen);
  const color = (e) => getComputedStyle(e).backgroundColor;
  const items = all("[data-settings-section]");
  const at = (path) => items.find((e) => e.dataset.settingsSection === path);
  const [own, labs] = [at("/settings/t3code-extras"), at("/settings/labs")];
  const others = items.filter((e) => e !== own && e !== labs);
  const rows = all("[data-t3code-extras-page-link]");
  const section = rows[0]?.closest("section");
  let page = section;
  while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
  const versions = all("[data-t3code-extras-version]");
  const title = all("h2").find((e) => e.innerText.includes("T3 Code Extras"));
  const middle = (e) => e.getBoundingClientRect().y + e.getBoundingClientRect().height / 2;
  return {
    address: location.hash ? location.hash.slice(1) : location.pathname,
    entries: items.map((e) => e.dataset.settingsSection),
    label: own?.innerText.trim(),
    icon: seen(own?.querySelector("svg")),
    ownMarked: Boolean(own) && others.every((e) => color(e) !== color(own)),
    labsMarked: others.every((e) => color(e) !== color(labs)),
    rows: rows.length,
    nested: Boolean(section?.parentElement.closest("section")),
    rest: page ? page.innerText.split(section.innerText).map((text) => text.trim()) : null,
    switches: all('[role="switch"]').length,
    versions: versions.length,
    besideTitle: Boolean(versions[0] && title) && Math.abs(middle(versions[0]) - middle(title)) < 12,
    tabs: all('[role="tab"]').length,
  };
};

const onLabs = async ({ evaluate, until }) => {
  await until(`(${look})().labsMarked`, "the sidebar marks Labs");
  const now = await evaluate(`(${look})()`);
  assert.equal(now.address, LABS);
  assert.equal(now.entries.filter((path) => path === OWN).length, 1, "one entry in the sidebar");
  assert.equal(now.entries[now.entries.indexOf(LABS) + 1], OWN, "the entry is right under Labs");
  assert.equal(now.label, "T3 Code Extras");
  assert.ok(now.icon, "the entry has an icon");
  assert.equal(now.rows, 1, "one row on the Labs page");
  assert.equal(now.nested, false, "the row isn't inside a section of T3's");
  assert.equal(now.rest.length, 2, "our section's text once");
  assert.ok(now.rest[0] && !now.rest[1], "the row is below everything of T3's on the page");
  assert.ok(now.switches > 0, "T3's own switches are there");
  assert.equal(now.versions, 0, "our page isn't drawn on T3's");
};
const onOwnPage = async ({ evaluate, until }) => {
  await until(PAGE, "our page opens");
  await until(`(${look})().ownMarked`, "the sidebar marks our entry");
  const now = await evaluate(`(${look})()`);
  assert.equal(now.address, OWN);
  assert.equal(now.versions, 1, "our page is drawn once");
  assert.ok(now.besideTitle, "the version is next to the title");
  assert.ok(now.tabs > 1 && now.switches > 1, "our tabs and switches are there");
  assert.equal(now.rows, 0, "T3's Labs page is gone");
};
const works = async (it) => {
  await onLabs(it);
  await it.click(ROW_LINK);
  await onOwnPage(it);
  await it.click(LABS_ENTRY);
  await it.until(ROW, "back on the Labs page");
  await onLabs(it);
  await it.click(ENTRY);
  await onOwnPage(it);
};

const skip = archive ? (hasChrome() ? {} : { skip: "no Chrome (set CHROME)" }) : skipWithoutApp;
describe("the extras in T3's own Settings", { ...skip, concurrency: 2 }, () => {
  let patched;
  before(async () => {
    if (!skip.skip) patched = await patchedSettings(archive);
  });
  const on = async (options, fn) => {
    const it = await openSettings(archive, { patched, ...options });
    try {
      await fn(it);
      // T3's sign-in service can't be reached from here.
      assert.deepEqual(
        it.errors.filter((e) => !/Clerk/.test(e)),
        [],
      );
    } finally {
      await it.close();
    }
  };

  for (const desktop of [true, false])
    test(`the row and the entry lead to our page, ${desktop ? "in the desktop app" : "in a browser"}`, () =>
      on({ desktop }, works));

  test("the page opens by its address, a switch on it is saved, and Quick actions gets T3's projects", async () => {
    const { file, code } = patched.settings;
    // What T3's own list of projects answers in its app, seen on its way to the tab.
    const watched = code.replace(
      /get useProjects\(\)\{return ([\w$]+)\}/,
      "get useProjects(){return ()=>globalThis.__projects=$1()}",
    );
    assert.notEqual(watched, code, "changed");
    await on({ at: OWN, patched: { ...patched, settings: { file, code: watched } } }, async (it) => {
      await onOwnPage(it);
      const first = `[...document.querySelectorAll('[role="switch"]')][0]`;
      const state = await it.evaluate(`${first}.getAttribute("aria-checked")`);
      await it.click(first);
      await it.until(`${first}.getAttribute("aria-checked") !== "${state}"`);
      assert.match(await it.evaluate(`localStorage.getItem("t3code-extras:features:v1")`), /false/);
      await it.click(`[...document.querySelectorAll('[role="tab"]')].find((e) => e.innerText === "Quick actions")`);
      await it.until(`document.querySelector("[data-t3code-extras-action]")`);
      assert.deepEqual(await it.evaluate("globalThis.__projects"), [], "T3's list, which is empty here");
    });
  });

  // The check itself: what must not pass. Each change is to our own part of the patched code.
  const SECTION = /,(\(0,[\w$]+\.jsx\)\(__t3xSettings\.Section,\{\}\))/;
  const LIST = "Fragment,{children:[";
  const above = (code) => {
    const { index, 0: text, 1: ours } = code.match(SECTION);
    const top = code.lastIndexOf(LIST, index) + LIST.length;
    return `${code.slice(0, top)}${ours},${code.slice(top, index)}${code.slice(index + text.length)}`;
  };
  const listed = (change) => (code) => code.replace("__t3xSettingsNav.paths(", `(${change})(__t3xSettingsNav.paths)(`);
  for (const [what, id, change, problem] of [
    ["the row is missing", "settings", (code) => code.replace(SECTION, ""), /one row on the Labs page/],
    ["the row is there twice", "settings", (code) => code.replace(SECTION, ",$1,$1"), /one row on the Labs page/],
    ["the row is above T3's switches", "settings", above, /below everything of T3's/],
    [
      "the row leads to another page",
      "settings",
      (code) =>
        code
          .replace("navigate({ to: config.page.path })", 'navigate({ to: "/settings/about" })')
          .replace("to: config.page.path, ...look", 'to: "/settings/about", ...look')
          .replace("href: pageAddress()", 'href: "#/settings/about"'),
      /our page opens/,
    ],
    [
      "our page isn't drawn",
      "settings",
      (code) =>
        code.replace(
          "return __t3xSettings.Route(",
          `return location.href.endsWith("${OWN}")?null:__t3xSettings.Route(`,
        ),
      /our page opens/,
    ],
    [
      "the page is drawn twice",
      "settings",
      (code) =>
        code.replace(
          'children: safely(Page, {}, "t3code-extras")',
          'children: [safely(Page, {}, "a"), safely(Page, {}, "b")]',
        ),
      /our page is drawn once/,
    ],
    [
      "the route is missing",
      "settings-route",
      (code) => code.replace(",ChatSettingsT3codeExtrasRoute:__t3xExtrasRoute", ""),
      /our page opens/,
    ],
    ["the entry is missing", "settings-nav", listed("() => (list) => list"), /one entry in the sidebar/],
    [
      "the entry is there twice",
      "settings-nav",
      listed(`(f) => (list) => f(list).flatMap((p) => (p === "${OWN}" ? [p, p] : [p]))`),
      /one entry in the sidebar/,
    ],
    ["the entry is above Labs", "settings-nav", listed("(f) => (list) => [...f(list)].reverse()"), /right under Labs/],
    [
      "the entry has no icon",
      "settings-nav",
      (code) => code.replace(":__t3xSettingsNav.Icon", ":()=>null"),
      /has an icon/,
    ],
  ])
    test(`it is noticed when ${what}`, async () => {
      const { file, code } = patched[id];
      const broken = change(code);
      assert.notEqual(broken, code, "changed");
      const pages = { ...patched, [id]: { file, code: broken } };
      await assert.rejects(on({ patched: pages, patience: 2500 }, works), problem);
    });
});
