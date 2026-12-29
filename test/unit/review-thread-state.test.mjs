// What a pull request's thread is doing, on its row in Reviews and My PRs. All data is made up.
// How T3 Code itself decides the states is tested on its real code in test/app/review-reminders.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFeatureFlags } from "../../src/client/feature-flags.js";
import { createReviewRemindersClient } from "../../src/features/review-reminders/client.js";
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
import { createSetupLockStore } from "../../src/features/review-reminders/setup-lock-store.js";
import { createReviewViews } from "../../src/features/review-reminders/views.js";
import { createProviderChoices } from "../../src/features/settings/provider-choices.js";

const jsx = (type, props, key) => ({ type, props, key });
const H = { jsx, jsxs: jsx };
const STATES = { working: "working", done: "done", needs: "needs you", failed: "failed", again: "requested again" };

// A client whose React only records who subscribed. T3's status is what the made-up thread says.
function makeClient(page = {}) {
  const client = createReviewRemindersClient(
    () => ({
      ...H,
      Fragment: "Fragment",
      React: fakeReact,
      useNewThread: () => ({ handleNewThread: () => new Promise(() => {}) }),
      useRouter: () => ({ navigate: () => {} }),
      threadStatus: (thread) => thread.status,
      ...page,
    }),
    createFeatureFlags(),
    createReviewSettings(),
    createReviewRules(),
    createReviewViews(),
    { route: "/__t3code-extras/reviews/" },
    createSetupLockStore,
    createProviderChoices(),
  );
  client.internals.setState({ answer: fakeAnswer() });
  return client;
}
// A node's text in the order it is on the page (and read out).
const said = (node) =>
  Array.isArray(node)
    ? node.map(said).join("")
    : typeof node === "string"
      ? node
      : node
        ? said(node.props?.children)
        : "";
const rowOf = (section, number) =>
  elements(section).find((e) => e.props?.["data-t3x-review"]?.endsWith(`/pull/${number}`));
const thread = (status, run, more = {}) => ({
  ...fakeSidebar().threads[0],
  status,
  latestRun: run && { status: run },
  ...more,
});

test("thread state: T3's status and the last run's, as the row's state", () =>
  withPage(() => {
    const { threadStateOf } = makeClient().internals;
    for (const [status, run, state] of [
      ["preparing", null, "working"],
      ["working", "queued", "working"],
      ["working", "running", "working"],
      ["waiting", "completed", "working"], // background work or subagents after the turn
      ["approval", "running", "needs"],
      ["input", "running", "needs"],
      ["action", "completed", "needs"],
      ["request", "completed", "needs"],
      ["failed", "failed", "failed"],
      ["limited", "failed", "failed"],
      ["ready", "completed", "done"],
      ["ready", "failed", "failed"],
      ["ready", "interrupted", null],
      ["ready", "cancelled", null],
      ["ready", "rolled_back", null],
      ["ready", null, null],
      ["offline", "running", null],
      ["reconnecting", "running", null],
      ["a new one", "completed", null],
      ["constructor", "completed", null],
    ])
      assert.equal(threadStateOf(thread(status, run)).state, state, `${status}, last run ${run}`);
    assert.deepEqual(threadStateOf(null), { state: null, note: null });
  }));

test("thread state: a failure counts until the next turn, also after a visit", () =>
  withPage(() => {
    const asked = [];
    const client = makeClient({ threadStatus: (t) => (asked.push(t), t.lastVisitedAt ? "ready" : "failed") });
    const visited = thread("", "failed", { lastVisitedAt: "2026-12-01T10:00:00Z" });
    assert.equal(client.internals.threadStateOf(visited).state, "failed");
    assert.equal(asked[0].lastVisitedAt, undefined);
    assert.equal(visited.lastVisitedAt, "2026-12-01T10:00:00Z", "T3's thread isn't changed");
  }));

// Pull request 418 with these requests for the user, as hours after its first one.
const HOUR = 3600e3;
function askedAt(...hours) {
  const answer = fakeAnswer();
  const pr = answer.byRepo[REPO].requests.find((p) => p.number === 418);
  const [first] = pr.events;
  const at = (n) => new Date(Date.parse(first.at) + n * HOUR).toISOString();
  pr.events = hours.map((n) => ({ ...first, at: at(n) }));
  return { answer, pr, at };
}

test("thread state: the review asked for again after the last turn started, until a new turn", () =>
  withPage(() => {
    const client = makeClient();
    const { answer, at } = askedAt(0, 2);
    client.internals.setState({ answer });
    const text = (status, run, times) => {
      client.sync([thread(status, run, { latestRun: { status: run, ...times } })]);
      return said(rowOf(client.internals.Reviews(fakeSidebar()), 418));
    };
    const old = { startedAt: at(1), completedAt: at(1.5) };
    // Results of the turn before the request, also when it finished after it.
    for (const [status, run] of [
      ["ready", "completed"],
      ["ready", "failed"],
      ["failed", "failed"],
      ["limited", "failed"],
      ["ready", "interrupted"],
      ["ready", "cancelled"],
    ])
      for (const times of [old, { ...old, completedAt: at(3) }, { startedAt: null, requestedAt: at(1) }])
        assert.match(text(status, run, times), / · review requested again$/, `${status}, last run ${run}`);
    // What is going on now always shows, whenever its turn started.
    assert.match(text("working", "running", old), /thread working$/);
    assert.match(text("waiting", "completed", old), /thread working$/);
    assert.match(text("input", "running", old), /thread needs you$/);
    assert.match(text("action", "completed", old), /thread needs you$/);
    assert.match(text("offline", "running", old), / · thread$/);
    // A message in the thread: working, then the new turn's own result.
    assert.match(text("working", "queued", { requestedAt: at(3), startedAt: null }), /thread working$/);
    assert.match(text("ready", "completed", { startedAt: at(3) }), /thread done$/);
    assert.match(text("failed", "failed", { startedAt: at(3) }), /thread failed$/);
    // Without the turn's time nothing changes.
    assert.match(text("ready", "completed", {}), /thread done$/);
  }));

test("thread state: a first request, or ready for review, after the last turn isn't called again", () =>
  withPage(() => {
    const client = makeClient();
    const show = ({ answer, at }) => {
      client.internals.setState({ answer });
      client.sync([thread("ready", "completed", { latestRun: { status: "completed", startedAt: at(1) } })]);
      const row = said(rowOf(client.internals.Reviews(fakeSidebar()), 418));
      const model = client.internals.build(
        answer,
        client.internals.latest.projects,
        client.internals.latest.threads,
        client.internals.settings.get(),
        client.internals.getLocal(),
        Date.now(),
      );
      const entry = model.items.find((e) => e.pr.number === 418);
      return [row, client.internals.hoverLines(entry, model.schedule, Date.now()).at(-1), entry, model];
    };
    const [againRow, again, entry, model] = show(askedAt(0, 2));
    assert.match(againRow, /requested again$/);
    assert.deepEqual(again, { state: "again", tone: "info", text: "Requested again after this thread's last turn" });
    // My PRs has the thread's own result, whatever was requested.
    assert.equal(
      client.internals.mineHoverLines({ pr: entry.pr, thread: entry.thread, status: {} }, model.viewer, 0).at(-1).state,
      "done",
    );
    const [firstRow, first] = show(askedAt(2));
    assert.match(firstRow, / · thread$/);
    assert.equal(first.text, "The review was requested after this thread's last turn");
    const marked = askedAt(0);
    marked.pr.events.push({ type: "ready", at: marked.at(2) });
    const [readyRow, ready] = show(marked);
    assert.match(readyRow, / · thread$/);
    assert.equal(ready.text, "Marked ready for review after this thread's last turn");
    // The request isn't in the history GitHub sent: as before.
    assert.match(show(askedAt())[0], /thread done$/);
  }));

test("thread state: requested again changes nothing but the mark; the row opens its thread", () =>
  withPage(() => {
    const navigations = [];
    const client = makeClient({ useRouter: () => ({ navigate: (to) => void navigations.push(to) }) });
    const { answer, at } = askedAt(0, 2);
    client.internals.setState({ answer });
    const draw = (startedAt) => {
      client.sync([thread("ready", "completed", { latestRun: { status: "completed", startedAt } })]);
      return client.internals.Reviews(fakeSidebar());
    };
    const [again, done] = [draw(at(1)), draw(at(3))];
    assert.equal(said(again).replace("review requested again", "thread done"), said(done));
    rowOf(again, 418).props.onClick({});
    assert.equal(navigations.at(-1).params.threadId, fakeSidebar().threads[0].id);
  }));

test("thread state: a T3 build without its status, or without its fields, leaves the plain thread mark", () =>
  withPage(() => {
    const broken = () => {
      throw new TypeError("no runtime");
    };
    for (const threadStatus of [null, undefined, broken, () => undefined, () => ({}), () => "ready"]) {
      const client = makeClient({ threadStatus });
      const threads = [{ ...fakeSidebar().threads[0] }]; // no latestRun, no runtime
      const row = rowOf(client.internals.Reviews({ ...fakeSidebar(), threads }), 418);
      assert.match(said(row), / · thread$/);
      assert.ok(elements(row).some((e) => e.props.className === "t3x-rr-thr"));
    }
  }));

test("thread state: a change of only a thread redraws the row, though the section's element stays", async () =>
  withPage(async () => {
    // T3's sidebar keeps our element: Reviews always gets the first props. Its subscriptions redraw it.
    const subscribed = new Set();
    let drawn = 0;
    const React = {
      ...fakeReact,
      useSyncExternalStore: (subscribe, get) => {
        if (!subscribed.has(subscribe)) {
          subscribed.add(subscribe);
          subscribe(() => (drawn += 1));
        }
        return get();
      },
    };
    const client = makeClient({ React });
    const old = { ...fakeSidebar(), threads: [thread("ready", null)] };
    const text = () => said(rowOf(client.internals.Reviews(old), 418));
    assert.match(text(), / · thread$/);
    // A message, its answer, another message that fails, one that asks, one the user stops.
    for (const [next, shown] of [
      [thread("working", "running"), /thread working$/],
      [thread("ready", "completed"), /thread done$/],
      [thread("working", "queued"), /thread working$/],
      [thread("failed", "failed"), /thread failed$/],
      [thread("working", "running"), /thread working$/],
      [thread("approval", "running"), /thread needs you$/],
      [thread("working", "running"), /thread working$/],
      [thread("ready", "interrupted"), / · thread$/],
    ]) {
      const before = drawn;
      client.sync([next]);
      assert.equal(drawn, before, "not while T3's sidebar renders");
      await null;
      assert.equal(drawn, before + 1);
      assert.match(text(), shown);
      // T3's sidebar renders often: the same threads in a new list are no change.
      client.sync([next]);
      await null;
      assert.equal(drawn, before + 1);
    }
    client.sync(undefined);
    assert.match(text(), / · thread$/);
  }));

test("thread state: with several threads, the one the row opens", () =>
  withPage(() => {
    const navigations = [];
    const client = makeClient({ useRouter: () => ({ navigate: (to) => void navigations.push(to) }) });
    const older = thread("working", "running", { id: "old", updatedAt: "2026-12-01T10:00:00Z" });
    const newer = thread("ready", "completed", { id: "new", updatedAt: "2026-12-01T11:00:00Z" });
    for (const [threads, id, shown] of [
      [[older, newer], "new", /done$/],
      [[{ ...older, updatedAt: "2026-12-01T12:00:00Z" }, newer], "old", /working$/],
      [[older, { ...newer, archivedAt: "2026-12-01T12:00:00Z" }], "old", /working$/],
    ]) {
      client.sync(threads);
      const row = rowOf(client.internals.Reviews(fakeSidebar()), 418);
      assert.match(said(row), shown);
      row.props.onClick({});
      assert.equal(navigations.at(-1).params.threadId, id);
    }
  }));

test("thread state: Preparing… goes first; a row without a thread says nothing", () =>
  withPage(() => {
    const client = makeClient();
    const { internals } = client;
    client.sync([thread("ready", "completed")]);
    const section = internals.Reviews(fakeSidebar());
    assert.doesNotMatch(said(rowOf(section, 412)), /thread|done/);
    const { pr } = internals
      .build(
        internals.getState().answer,
        internals.latest.projects,
        internals.latest.threads,
        internals.settings.get(),
        internals.getLocal(),
        Date.now(),
      )
      .items.find((e) => e.pr.number === 418);
    void internals.newThread({ repo: REPO, roots: ["/work/storefront"], t3: fakeSidebar().projects[0] }, pr);
    assert.ok(internals.isPending(pr));
    const text = said(rowOf(internals.Reviews(fakeSidebar()), 418));
    assert.match(text, /Preparing…$/);
    assert.doesNotMatch(text, /done/);
  }));

test("thread state: the hover card says it's the thread, not the pull request", () =>
  withPage(() => {
    const client = makeClient();
    const { internals } = client;
    const entry = (t) => {
      client.sync([t]);
      internals.Reviews(fakeSidebar());
      const model = internals.build(
        internals.getState().answer,
        internals.latest.projects,
        internals.latest.threads,
        internals.settings.get(),
        internals.getLocal(),
        Date.now(),
      );
      return [
        internals.hoverLines(
          model.items.find((e) => e.pr.number === 418),
          model.schedule,
          Date.now(),
        ),
        model,
      ];
    };
    const [lines] = entry(thread("ready", "completed"));
    assert.deepEqual(lines.at(-1), {
      state: "done",
      tone: "ok",
      text: "Done: the thread's last turn finished. It says nothing about the pull request",
    });
    assert.deepEqual(entry(thread("ready", "interrupted"))[0].at(-1), {
      state: null,
      tone: undefined,
      text: "The last turn was stopped",
    });
    // My PRs' card names the thread too.
    const [, model] = entry(thread("input", "running"));
    const mine = { ...model.items.find((e) => e.pr.number === 418), status: {} };
    assert.deepEqual(internals.mineHoverLines(mine, "dev-sam", Date.now()).slice(-2), [
      { parts: [["Thread", " Search filters"]] },
      { state: "needs", tone: "warn", text: "Needs you: it has a question for you" },
    ]);
  }));

test("views: every state in every row style, as text and an icon, outside the part that is cut off", () => {
  const views = createReviewViews();
  const base = { ...views.SAMPLES[0], author: "a-very-long-made-up-author-name", thread: true };
  const models = [
    ...views.STYLES.map((s) => [s.id, base]),
    ["stripe", { ...base, tone: "team", teams: "@web" }],
    ["stripe", { ...base, tone: "none" }],
    ["stripe", { ...base, status: "CI failing", detail: "2 checks" }],
    ["stripe", { ...base, status: "Approved", detail: "" }],
  ];
  for (const [style, model] of models)
    for (const [threadState, word] of [...Object.entries(STATES), [null, "thread"]]) {
      const all = elements(views.row(H, { ...model, threadState }, style));
      const what = `${style}, ${model.status ?? model.tone}, ${threadState}`;
      const ends = all.filter((e) => e.props.className === "t3x-rr-end");
      assert.equal(ends.length, 1, what);
      assert.match(said(ends[0]), new RegExp(`${word}$`), what);
      const cut = all.filter((e) => e.props.className === "t3x-rr-rest");
      assert.ok(!cut.some((e) => elements(e).includes(ends[0])), what);
      assert.doesNotMatch(cut.map(said).join(), /working|done|needs you|failed$|thread/, what);
      if (word === "thread") continue;
      // Not by color alone, and read out as the thread's (or, asked for again, the review's).
      assert.match(said(ends[0]), threadState === "again" ? /review / : /thread /, what);
      const icons = elements(ends[0]).filter((e) => e.type === "svg" || e.props.className === "t3x-rr-spin");
      assert.equal(icons.length, 1, what);
      assert.equal(icons[0].props["aria-hidden"], true, what);
      const pending = views.row(H, { ...model, threadState, pending: "Running setup…" }, style);
      assert.match(said(pending), /Running setup…/, what);
      assert.ok(!elements(pending).some((e) => /t3x-rr-ts/.test(e.props.className ?? "")), what);
    }
  assert.match(views.CSS, /prefers-reduced-motion:reduce\)\{\.t3x-rr-spin\{animation:none/);
});

// ---- the locator
const CHUNK = `import{j as Q,R as Z}from"./vendor.js";import{gs as G1,hs as Z1}from"./status.js";
function eu(){}function r2(){}function uue(){}function qle(){}function XS(){}function ZS(){}function nle(){}
function nY(e,t){let i=Z1({...e,lastVisitedAt:t}),a=G1({...e,lastVisitedAt:t});return{status:a,topStatus:a,isWoke:!1,isUnread:i}}
function hue(){let{projects:o}=uue(),{handleNewThread:G}=r2(),h=eu(),Re=Z.useState(null),Vt=[],ls;
qle({threads:Vt,activeThreads:[]});const go=()=>h.navigate({to:\`/projects\`});
ls=(0,Q.jsx)(XS,{fixedHeader:(0,Q.jsx)(ZS,{children:(0,Q.jsx)(nle,{searchInputRef:Re,onNewThread:G})}),children:null});
return ls}export{hue,nY};`;

test("locate: T3's thread status, and the threads handed over before the sidebar's return", () => {
  const plan = planReviewReminders(CHUNK);
  assert.equal(plan.bindings.threadStatus, "G1");
  assert.equal(plan.live, true);
  const sync = plan.edits.find((e) => e.text.includes(".sync("));
  assert.equal(sync.text, "__t3xReviews.sync(Vt);");
  assert.ok(CHUNK.slice(sync.start).startsWith("return ls}"));
});

test("locate: without them the feature still builds", () => {
  assert.equal(planReviewReminders(CHUNK.replace("isUnread:i", "unread:i")).bindings.threadStatus, null);
  const two = CHUNK.replace(
    "export{",
    "function n2(e,t){let a=Z1({...e,lastVisitedAt:t});return{status:a,topStatus:a,isWoke:0,isUnread:0}}export{",
  );
  assert.equal(planReviewReminders(two).bindings.threadStatus, null, "two different ones: neither");
  const plan = planReviewReminders(CHUNK.replace("return ls}", "if(ls)return ls}"));
  assert.equal(plan.live, false);
  assert.ok(!plan.edits.some((e) => e.text.includes(".sync(")));
});
