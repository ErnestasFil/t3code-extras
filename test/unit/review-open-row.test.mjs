// The open thread's row in Reviews and My PRs, and T3's list staying where it is after a click on a
// row. All data is made up. T3's own scrolling is tested on its real code in test/app/review-open-row.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { createReviewRemindersClient } from "../../src/features/review-reminders/client.js";
import { buildReviewRemindersPatch } from "../../src/features/review-reminders/index.mjs";
import { planReviewReminders } from "../../src/features/review-reminders/locate.mjs";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";
import {
  REPO,
  elements,
  fakeAnswer,
  fakeReact,
  fakeSidebar,
  withPage,
} from "../../src/features/review-reminders/selftest.mjs";
import { createReviewSettings } from "../../src/features/review-reminders/settings-store.js";
import { createReviewViews } from "../../src/features/review-reminders/views.js";
import { createProviderChoices } from "../../src/features/settings/provider-choices.js";

const jsx = (type, props, key) => ({ type, props, key });
const url = (number) => `https://github.com/${REPO}/pull/${number}`;

// A client on a made-up router. t3.open: the params of T3's innermost route; t3.session: its draft.
function makeClient(t3 = {}, page = {}) {
  const listeners = new Set();
  t3.navigations = [];
  t3.goTo = (params) => {
    t3.open = params;
    for (const listener of [...listeners]) listener();
  };
  const router = {
    navigate: (to) => void t3.navigations.push(to),
    state: {
      get matches() {
        return [{ params: {} }, { params: t3.open ?? {} }];
      },
    },
    subscribe: (event, listener) => {
      assert.equal(event, "onResolved");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const client = createReviewRemindersClient(
    () => ({
      jsx,
      jsxs: jsx,
      Fragment: "Fragment",
      React: fakeReact,
      useNewThread: () => ({ handleNewThread: () => new Promise(() => {}) }),
      useRouter: () => router,
      draftStore: { getState: () => ({ getDraftSession: () => t3.session ?? null }) },
      ...page,
    }),
    createFeatureFlags(),
    createReviewSettings(),
    createReviewRules(),
    createReviewViews(),
    { route: "/__t3code-extras/reviews/" },
    null,
    createProviderChoices(),
  );
  const answer = fakeAnswer();
  const [pr] = answer.byRepo[REPO].requests.splice(1, 1);
  answer.byRepo[REPO].requests.push(pr);
  answer.byRepo[REPO].mine = [
    { ...pr, number: 500, url: url(500), headRefName: "feat/my-own", author: answer.viewer, requested: [], events: [] },
  ].map((own) => ({ ...own, latestReviews: [{ author: "dev-kim", state: "CHANGES_REQUESTED", at: own.createdAt }] }));
  client.internals.setState({ answer });
  t3.listeners = listeners;
  return client;
}
const sidebar = fakeSidebar();
sidebar.threads.push({ ...sidebar.threads[0], id: "t5", branch: "feat/my-own" });
const rows = (client) => elements(client.internals.Reviews(sidebar)).filter((e) => e.props?.["data-t3x-review"]);
const row = (client, number) => rows(client).find((e) => e.props["data-t3x-review"] === url(number));
const marked = (client) =>
  rows(client).flatMap((e) => (e.props["aria-current"] ? [Number(e.props["data-t3x-review"].split("/").at(-1))] : []));

test("open row: the open thread's row is marked, in Reviews and My PRs, and no other", () =>
  withPage(() => {
    const t3 = {};
    const client = makeClient(t3);
    assert.equal(rows(client).length, 3);
    for (const [what, open, expected] of [
      ["another page", {}, []],
      ["a review's thread", { environmentId: "local", threadId: "t1" }, [418]],
      ["the thread of one's own", { environmentId: "local", threadId: "t5" }, [500]],
      ["another thread", { environmentId: "local", threadId: "t2" }, []],
      ["the same id on another machine", { environmentId: "remote", threadId: "t1" }, []],
      ["another draft", { draftId: "d9" }, []],
    ]) {
      t3.open = open;
      assert.deepEqual(marked(client), expected, what);
    }
  }));

test("open row: follows T3's router, whoever navigated, and stops listening with the section", () =>
  withPage(() => {
    const subscribed = [];
    const React = {
      ...fakeReact,
      useSyncExternalStore: (subscribe, get) => (subscribed.push({ subscribe, get }), get()),
    };
    const t3 = {};
    const client = makeClient(t3, { React });
    client.internals.Reviews(sidebar);
    let heard = 0;
    const stops = subscribed.map(({ subscribe }) => subscribe(() => heard++));
    assert.equal(t3.listeners.size, 1);
    t3.goTo({ environmentId: "local", threadId: "t1" });
    assert.equal(heard, 1);
    assert.deepEqual(marked(client), [418]);
    // The same subscription on every render, or React would subscribe again each time.
    const routes = subscribed.map((s) => s.subscribe);
    subscribed.length = 0;
    client.internals.Reviews(sidebar);
    assert.deepEqual(
      subscribed.map((s) => s.subscribe),
      routes.slice(0, subscribed.length),
    );
    for (const stop of stops) stop();
    assert.equal(t3.listeners.size, 0);
  }));

test("open row: a router of another shape marks nothing and breaks nothing", () =>
  withPage(() => {
    for (const router of [{ navigate() {} }, { navigate() {}, state: {} }, { navigate() {}, state: { matches: [] } }])
      assert.deepEqual(marked(makeClient({}, { useRouter: () => router })), []);
  }));

test("open row: the draft a click made is marked while it is the pull request's", () =>
  withPage(() => {
    const t3 = {
      open: { draftId: "d1" },
      session: { environmentId: "local", threadId: "new", worktreePath: "/w/412" },
    };
    const client = makeClient(t3);
    const made = (draftId) => ({ environmentId: "local", threadId: "new", draftId, checkedOut: true, at: Date.now() });
    client.internals.setLocal((s) => void (s.made = { [url(412)]: made("d1") }));
    assert.deepEqual(marked(client), [412]);
    t3.open = { draftId: "d2" };
    assert.deepEqual(marked(client), []);
  }));

test("open row: the look is on top of the urgency's, in every timer style", () => {
  const { STYLES, CSS, SAMPLES, row: draw } = createReviewViews();
  const h = { jsx, jsxs: jsx };
  for (const { id } of STYLES)
    for (const tone of ["ok", "warn", "late", "team", "none"]) {
      const model = { ...SAMPLES[0], tone };
      const plain = draw(h, model, id).props;
      const open = draw(h, { ...model, open: true }, id).props;
      assert.ok(!("aria-current" in plain) && !plain.className.includes("t3x-rr-open"), `${id}, ${tone}`);
      assert.equal(open["aria-current"], "page");
      assert.deepEqual(
        open.className.split(" ").filter((c) => c !== "t3x-rr-open"),
        plain.className.split(" "),
      );
    }
  // Only the color under the stripe's own tint; `background` would take the tint away.
  const rule = CSS.match(/\.t3x-rr-row\.t3x-rr-open\{([^}]*)\}/)[1];
  assert.match(rule, /background-color:var\(--contrast-sidebar-row-active,/);
  assert.doesNotMatch(rule, /(^|;)(background|color|border[\w-]*):/);
});

// ---- T3's list stays where it is
const openedBy = {
  click: (client) => row(client, 418).props.onClick({}),
  Enter: (client) => row(client, 418).props.onKeyDown({ key: "Enter", preventDefault() {} }),
};
for (const [how, open] of Object.entries(openedBy))
  test(`in place: ${how} on a row, for the thread it opens and only once`, () =>
    withPage(() => {
      const t3 = {};
      const client = makeClient(t3);
      const { inPlace } = client;
      assert.equal(inPlace("local:t2", false), false);
      open(client);
      assert.equal(t3.navigations.length, 1);
      assert.equal(inPlace("local:t2", false), false, "a render before the thread is open");
      assert.equal(inPlace("local:t1", false), true);
      assert.equal(inPlace("local:t2", false), false);
      assert.equal(inPlace("local:t1", false), false, "opened again, by T3 itself");
    }));

test("in place: T3's own answer in every other case", (t) =>
  withPage(() => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const client = makeClient();
    const { inPlace } = client;
    // No click on a row: T3's list, the keyboard, search, a notification, a link, the first load.
    for (const key of ["local:t1", "local:t2", "draft:d1", "page:/usage", null])
      for (const own of [false, true]) assert.equal(inPlace(key, own), own, `${key}`);
    // Something else opened after the click: that, and the row's thread later, are T3's.
    row(client, 418).props.onClick({});
    assert.equal(inPlace("local:t3", false), false);
    assert.equal(inPlace("local:t1", false), false);
    // The row's thread was open already.
    row(client, 418).props.onClick({});
    assert.equal(inPlace("local:t1", false), false);
    assert.equal(inPlace("local:t2", false), false);
    assert.equal(inPlace("local:t1", false), false);
    // Not opened in time.
    inPlace("local:t2", false);
    row(client, 418).props.onClick({});
    t.mock.timers.tick(6000);
    assert.equal(inPlace("local:t1", false), false);
    // From a pop-up, not from the sidebar.
    inPlace("local:t2", false);
    client.internals.openThread(sidebar.threads[0]);
    assert.equal(inPlace("local:t1", false), false);
  }));

test("in place: a row that makes a new thread waits for its draft", () =>
  withPage(() => {
    const client = makeClient();
    const { inPlace } = client;
    inPlace("local:t2", false);
    row(client, 412).props.onClick({});
    assert.equal(inPlace("local:t2", false), false);
    assert.equal(inPlace("draft:d1", false), true);
    assert.equal(inPlace("draft:d2", false), false);
  }));

// ---- where T3 decides it: a small chunk shaped like its sidebar
const REVEAL = "let sc=re({reveal:e.reveal,routeKey:un,routeKeyInPlace:ln,isSearching:!1});";
const chunk = (reveal = REVEAL) => `import{j as Q,R as Z}from"./vendor.js";
function eu(){}function r2(){}function uue(){}function qle(){}function XS(){}function ZS(){}function nle(){}function re(){}
function hue(e){let{projects:o}=uue(),ge=r2(),{handleNewThread:G}=ge,h=eu(),Re=Z.useState(null),Vt=[],un=e.key,ln=e.promoted!=null;
qle({enabled:!0,threads:Vt,activeThreads:[]});${reveal}const go=()=>h.navigate({to:\`/projects/$projectKey\`});
return(0,Q.jsx)(XS,{fixedHeader:(0,Q.jsx)(ZS,{children:(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G})}),children:o})}
export{hue};`;
const STAYS = "scroll: T3's list stays where it is after a click on a row";

test("locate: T3's reveal of the open thread asks the client", async () => {
  const { code, plan, report } = await buildReviewRemindersPatch(chunk());
  assert.equal(plan.inPlace, true);
  assert.ok(code.includes("routeKey:un,routeKeyInPlace:__t3xReviews.inPlace(un,ln),isSearching"));
  assert.ok(report.includes(STAYS), report.join("\n"));
  // Its value written on the spot, and the props in another order.
  const moved = chunk("re({routeKeyInPlace:e.promoted!=null||!1,more:1,routeKey:un});");
  assert.match(
    (await buildReviewRemindersPatch(moved)).code,
    /routeKeyInPlace:__t3xReviews\.inPlace\(un,e\.promoted!=null\|\|!1\)/,
  );
});

test("locate: without that place, or with two, Reviews works and only the scroll stays T3's", async () => {
  for (const [what, reveal, found] of [
    ["gone", "", 0],
    ["renamed", REVEAL.replace("routeKeyInPlace", "stay"), 0],
    ["two", REVEAL + REVEAL.replace("let sc=", ""), 2],
  ]) {
    const source = chunk(reveal);
    assert.equal(planReviewReminders(source).inPlace, false, what);
    const { code, report, warnings } = await buildReviewRemindersPatch(source);
    assert.ok(!code.includes("__t3xReviews.inPlace("), what);
    for (const line of ["section: ok", "open and new thread: ok", "open thread's row: marked"])
      assert.ok(report.includes(line), `${what}: ${report.join("\n")}`);
    assert.ok(!report.includes(STAYS), what);
    const note = report.find((line) => line.startsWith("scroll: "));
    assert.match(note, new RegExp(`scrolls to a thread opened from a row .*found ${found}x`), what);
    assert.ok(!warnings.some((line) => line.includes("scroll")), what);
  }
});
