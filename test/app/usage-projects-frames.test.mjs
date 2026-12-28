// Usage by project on T3 Code's real Usage page in headless Chrome, frame by frame: after another time
// range is chosen everything changes together and once (skipped without the app or Chrome).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { hasChrome, openUsagePage, patchedPage } from "../helpers/usage-page.mjs";

const skip = archive ? (hasChrome() ? {} : { skip: "no Chrome (set CHROME)" }) : skipWithoutApp;
const stored = {
  "t3code:usage-page-preferences:v1": JSON.stringify({ metric: "cost", windowDays: 30, hiddenProviders: [] }),
  "t3code-extras:usage-projects:chart:v1": '"project"',
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const two = (second) => [
  { id: "one", label: "Studio", own: 80, marked: 220 },
  { id: "two", label: "Laptop", size: 0.4, own: 200, marked: 400, ...second },
];

async function until(test) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(50)) if (await test()) return;
}

// What is on the page, without how much it is dimmed.
const CONTENT = ["total", "dates", "chartTitle", "legend", "lines", "counts", "list", "notice", "menu", "height"];
const contentOf = (frame) => JSON.stringify(CONTENT.map((key) => frame[key]));
const steps = (frames) => frames.filter((frame, at) => at > 0 && contentOf(frame) !== contentOf(frames[at - 1]));

describe("frame by frame", { ...skip, concurrency: 3 }, () => {
  let page;
  before(() => {
    if (!skip.skip) page = patchedPage(archive);
  });
  after(() => (page = null));

  async function record(machines, act, { first = async () => {}, wait = 900 } = {}) {
    const usage = await openUsagePage(archive, { page, stored });
    try {
      await usage.call("setMachines", machines);
      await sleep(900);
      await until(async () => (await usage.call("state")).list !== null);
      await first(usage);
      await usage.call("record");
      await act(usage);
      await sleep(wait);
      // On a busy computer: until the page has changed, then time to see whether it does again.
      if (!(await usage.call("hasChanged"))) {
        await until(() => usage.call("hasChanged"));
        await sleep(wait);
      }
      const frames = await usage.call("stop");
      assert.deepEqual(usage.errors, []);
      return frames;
    } finally {
      await usage.close();
    }
  }
  const choose = (range) => (usage) => usage.call("click", range);
  function changedOnce(frames, dates) {
    assert.deepEqual(
      steps(frames).map((frame) => [frame.total, frame.dates]),
      [[frames.at(-1).total, frames.at(-1).dates]],
      "one change",
    );
    assert.notEqual(frames.at(-1).total, frames[0].total);
    if (dates) assert.match(frames.at(-1).dates, dates);
    assert.ok(!frames.some((frame) => frame.spinner), "no spinner");
    assert.ok(
      frames.every((f) => f.totalOpacity === f.listOpacity && (f.countsOpacity ?? 1) === (f.listOpacity ?? 1)),
      "dimmed together",
    );
    // Down once at most, then up.
    const dims = frames.map((f) => f.totalOpacity);
    const turns = dims.filter((v, i) => i > 0 && v < dims[i - 1] && dims.slice(0, i).some((u) => u < 1 && u < v));
    assert.deepEqual(turns, [], "no flicker");
    assert.equal(dims.at(-1), 1);
  }

  test("the projects are after T3's Breakdown, with the same gap", async () => {
    const usage = await openUsagePage(archive, { page, stored });
    try {
      await sleep(500);
      const { sections } = await usage.call("state");
      assert.deepEqual(sections.slice(-3), ["Totals", "Breakdown", "Projects"]);
      const gaps = await usage.evaluate(`(() => {
        const parts = [...document.querySelectorAll("h2")].at(-1).closest("section").parentElement.children;
        const boxes = [...parts].map((part) => part.getBoundingClientRect());
        return boxes.slice(1).map((box, at) => Math.round(box.top - boxes[at].bottom));
      })()`);
      assert.equal(new Set(gaps).size, 1, gaps.join());
      // T3 keeps the elements around it: it must still follow a change.
      const before = await usage.call("state");
      await usage.call("click", "Tokens");
      await sleep(200);
      assert.notEqual((await usage.call("state")).list, before.list);
    } finally {
      await usage.close();
    }
  });

  // Where the counts and the chart's column are, in whole pixels.
  const placeOf = (usage) =>
    usage.evaluate(`(() => {
      const box = (element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const row = document.querySelector('[data-t3code-extras="usage-counts"]');
      if (!row) return null;
      const items = [...row.querySelectorAll("dl > div")].map(box);
      const totals = [...document.querySelectorAll("h2")].find((h) => h.innerText === "Totals");
      const look = (e) => (({ fontSize, fontWeight, color, lineHeight }) =>
        [fontSize, fontWeight, color, lineHeight].join())(getComputedStyle(e));
      return {
        row: box(row),
        chart: box(row.previousElementSibling),
        column: box(row.parentElement),
        accounts: box(row.parentElement.previousElementSibling),
        isLast: row === row.parentElement.lastElementChild,
        columns: new Set(items.map((item) => item.left)).size,
        fits: [...row.querySelectorAll("dt, dd")].every((e) => e.scrollWidth <= e.clientWidth),
        looks: [row, totals.parentElement].map((e) => ["dt", "dd"].map((tag) => look(e.querySelector(tag))).join(" ")),
        next: box(totals.closest("section")).top - box(row.closest("section")).bottom,
      };
    })()`);
  for (const [name, options, columns] of [
    ["wide", { width: 1280 }, 4],
    ["one column", { width: 800 }, 4],
    ["narrow", { width: 420 }, 2],
  ])
    test(`the counts are right under the chart: ${name}`, async () => {
      const usage = await openUsagePage(archive, { page, stored, ...options });
      try {
        for (const accounts of ["one", "many"]) {
          await usage.call("setMachines", [{ id: accounts, accounts }]);
          await until(async () => /^Threads \d/.test((await usage.call("state")).counts ?? ""));
          const place = await placeOf(usage);
          assert.ok(place.isLast && place.fits, accounts);
          assert.equal(place.columns, columns);
          assert.equal(place.looks[0], place.looks[1], "T3's Totals");
          assert.deepEqual([place.row.left, place.row.right], [place.column.left, place.column.right]);
          assert.ok(place.row.top >= place.chart.bottom && place.row.top - place.chart.bottom <= 12);
          assert.equal(place.accounts.right <= place.row.left, options.width >= 1024, "beside or below the accounts");
          assert.equal(place.next, 24, "T3's own gap to its Totals");
        }
        assert.deepEqual(usage.errors, []);
      } finally {
        await usage.close();
      }
    });

  test("the counts follow the metric and the range, and take no place when there are none", async () => {
    const usage = await openUsagePage(archive, { page, stored });
    const counts = async () => (await usage.call("state")).counts;
    try {
      await until(async () => /^Threads \d/.test((await counts()) ?? ""));
      const cost = await counts();
      assert.match(cost, /^Threads \S+ Pull requests \S+ Per thread \$\S+ Per day \$\S+$/);
      await usage.call("click", "Tokens");
      await until(async () => (await counts()) !== cost);
      assert.match(await counts(), /Per thread [^$]\S* Per day [^$]\S*$/);
      await usage.call("click", "Past 24h");
      await until(async () => /Per hour/.test(await counts()));
      assert.match(await counts(), /Per hour [^$]\S*$/);
      await usage.call("setMachines", [{ id: "other", split: "unsupported" }]);
      await until(async () => (await counts()) === null);
      assert.equal(await counts(), null);
      const gap = await usage.evaluate(`(() => {
        const chart = [...document.querySelectorAll("h2")].find((h) => /^(Daily|Hourly) /.test(h.innerText));
        const column = chart.closest(".flex-col.gap-3");
        return column.getBoundingClientRect().bottom - column.lastElementChild.getBoundingClientRect().bottom;
      })()`);
      assert.equal(gap, 0);
      assert.deepEqual(usage.errors, []);
    } finally {
      await usage.close();
    }
  });

  test("a page just opened: the counts have their place before their numbers", async () => {
    // By account: the chart has no legend of ours, which comes with the split.
    const byAccount = { ...stored, "t3code-extras:usage-projects:chart:v1": '"account"' };
    const usage = await openUsagePage(archive, {
      page,
      stored: byAccount,
      machines: [{ own: 20, marked: 2500 }],
    });
    try {
      const counts = async () => (await usage.call("state")).counts ?? "";
      await until(async () => /^Threads –/.test(await counts()));
      assert.equal(await counts(), "Threads – Pull requests – Per thread – Per day –");
      const before = await placeOf(usage);
      await until(async () => /^Threads \d/.test(await counts()));
      assert.match(await counts(), /^Threads \d/);
      const after = await placeOf(usage);
      assert.deepEqual([after.row, after.column], [before.row, before.column]);
    } finally {
      await usage.close();
    }
  });

  const slow = [{ own: 150, marked: 250 }];
  test("30 to 90 days, slow answers", async () => changedOnce(await record(slow, choose("90 days"))));
  test("7 days, quick answers", async () => changedOnce(await record([{ own: 15, marked: 30 }], choose("7 days"))));
  test("past 24 hours", async () => changedOnce(await record(slow, choose("Past 24h")), /AM|PM/));
  test("all time", async () => changedOnce(await record(slow, choose("All time"))));
  test("a first answer that isn't complete", async () =>
    changedOnce(await record([{ early: 80, own: 300, marked: 200 }], choose("90 days"))));
  test("one project open", async () =>
    changedOnce(await record(slow, choose("90 days"), { first: (usage) => usage.call("openRow", "Acme Shop") })));
  test("two machines", async () => changedOnce(await record(two({}), choose("90 days"))));
  test("two machines, one can't split", async () =>
    changedOnce(await record(two({ split: "unsupported" }), choose("90 days"))));

  test("quick clicks: the last range wins, the others are never shown", async () => {
    // In the page, so that a busy computer doesn't make them slow clicks.
    const act = (usage) =>
      usage.evaluate(`(async () => {
        for (const range of ["7 days", "90 days", "All time", "7 days", "90 days"]) {
          __madeUp.click(range);
          await new Promise((done) => setTimeout(done, 40));
        }
      })()`);
    const frames = await record([{ own: 300, marked: 400 }], act, { wait: 1200 });
    changedOnce(frames);
    const alone = await record([{ own: 15, marked: 30 }], choose("90 days"));
    assert.equal(contentOf(frames.at(-1)), contentOf(alone.at(-1)), "the 90 days");
  });

  test("a range seen before shows at once, is not dimmed, and is counted again quietly", async () => {
    const first = async (usage) => {
      await usage.call("click", "90 days");
      await sleep(700);
      await usage.call("age", 5);
      await sleep(500);
    };
    const frames = await record(slow, choose("30 days"), { first });
    const [back, ...more] = steps(frames);
    assert.ok(back.at < 100, `after ${back.at} ms`);
    assert.equal(back.list.includes("Acme Shop"), true);
    assert.notEqual(back.list, frames[0].list, "its own list, with its own total");
    assert.ok(more.length <= 1, "then only the newer numbers");
    assert.ok(frames.every((frame) => (frame.listOpacity ?? 1) === 1 && !frame.spinner));
  });

  test("a failed answer: Try again keeps the numbers until the new ones are there", async () => {
    const act = async (usage) => {
      await usage.call("setMachines", two({}));
      await usage.call("click", "Try again");
    };
    const frames = await record(two({ split: "failed" }), act);
    assert.match(frames[0].notice, /Laptop could not split its usage\. Try again$/);
    assert.deepEqual(
      steps(frames).map((frame) => frame.notice),
      ["Laptop could not split its usage. Trying again…", null],
    );
    assert.ok(frames.every((frame) => frame.listOpacity === 1 && !frame.spinner));
  });

  test("cost or tokens, by account or by project: at once", async () => {
    const act = async (usage) => {
      for (const button of ["Tokens", "By account", "By project", "Cost"]) {
        await usage.call("click", button);
        await sleep(150);
      }
    };
    const frames = await record(slow, act, { wait: 300 });
    assert.equal(steps(frames).length, 4);
    assert.equal(contentOf(frames.at(-1)), contentOf(frames[0]));
    assert.ok(frames.every((frame) => frame.lines !== "none"));
  });
});
