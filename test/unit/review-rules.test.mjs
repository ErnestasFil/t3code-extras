// Worky's review-time rules (src/features/review-reminders/rules.js), reimplemented from its README.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createReviewRules } from "../../src/features/review-reminders/rules.js";

const rules = createReviewRules();
const london = rules.schedule({ timeZone: "Europe/London" }, "default");
const at = (iso) => Date.parse(iso);
const ALL_DAY = Object.fromEntries(
  ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, "00:00-24:00"]),
);

test("the default schedule is Mon–Fri 09:00–17:00", () => {
  assert.equal(london.source, "default");
  assert.equal(london.text, "Mon–Fri 09:00–17:00 · Europe/London");
  assert.equal(london.dayMinutes, 480);
});

test("Worky's working hours: several ranges a day, days off, bad values", () => {
  const s = rules.schedule({
    workingHours: { monday: "09:00-12:00, 13:00-17:00", tuesday: "", wednesday: "10:00-14:00" },
    timeZone: "Europe/Vilnius",
  });
  assert.equal(s.source, "vscode");
  assert.equal(s.error, null);
  assert.deepEqual(rules.parseRanges("09:00-12:00, 13:00-17:00"), [
    { start: 540, end: 720 },
    { start: 780, end: 1020 },
  ]);
  assert.throws(() => rules.parseRanges("09:00-12:00, 11:00-13:00"), /overlap/i);
  assert.throws(() => rules.parseRanges("9am-5pm"));
  assert.ok(rules.schedule({ workingHours: { monday: "nonsense" } }).error, "a bad value is reported");
});

test("working time skips nights and weekends", () => {
  // Friday 16:00 + 2h of work = Monday 10:00 (London, GMT in January).
  assert.equal(rules.addWorkingMinutes(london, at("2026-01-09T16:00:00Z"), 120), at("2026-01-12T10:00:00Z"));
  assert.equal(rules.workingMinutes(london, at("2026-01-09T16:00:00Z"), at("2026-01-12T10:00:00Z")), 120);
  // Started outside working hours: the clock starts at 09:00.
  assert.equal(rules.addWorkingMinutes(london, at("2026-01-12T07:00:00Z"), 60), at("2026-01-12T10:00:00Z"));
});

test("daylight saving time: the short and long days are counted as they are", () => {
  const s = rules.schedule({ workingHours: ALL_DAY, timeZone: "Europe/London" });
  // 29 March 2026: clocks go forward, so that Sunday has 23 hours.
  assert.equal(rules.workingMinutes(s, at("2026-03-29T00:00:00Z"), at("2026-03-30T03:00:00Z")), 27 * 60);
  // Working hours stay on the local clock across the change: Fri 16:30 GMT + 1h is Mon 09:30 BST,
  // which is 08:30 UTC; in October Fri 16:30 BST + 1h is Mon 09:30 GMT.
  assert.equal(rules.addWorkingMinutes(london, at("2026-03-27T16:30:00Z"), 60), at("2026-03-30T08:30:00Z"));
  assert.equal(rules.addWorkingMinutes(london, at("2026-10-23T15:30:00Z"), 60), at("2026-10-26T09:30:00Z"));
});

test("worky.json: reviewTimeHours is needed; bad values are errors", () => {
  assert.equal(rules.reviewConfig({ name: "x" }), null, "no review time");
  assert.deepEqual(rules.reviewConfig({ reviewTimeHours: 8 }), { reviewTimeHours: 8, reviewTimeLabels: {} });
  assert.throws(() => rules.reviewConfig({ reviewTimeHours: "8" }), /reviewTimeHours/);
  assert.throws(() => rules.reviewConfig({ reviewTimeHours: 8, reviewTimeLabels: { P0: -1 } }), /P0/);
  assert.throws(() => rules.reviewConfig([]), /object/);
});

test("labels: case is ignored and the shortest limit wins", () => {
  const config = { reviewTimeHours: 8, reviewTimeLabels: { "P0 Critical": 1, Hotfix: 2 } };
  assert.deepEqual(rules.limitFor(config, []), { hours: 8, label: null });
  assert.deepEqual(rules.limitFor(config, ["hotfix"]), { hours: 2, label: "hotfix" });
  assert.deepEqual(rules.limitFor(config, ["HOTFIX", "p0 critical", "docs"]), { hours: 1, label: "p0 critical" });
});

test("the clock starts at the latest request for you, or at ready-for-review if later", () => {
  const pr = {
    createdAt: "2026-01-05T08:00:00Z",
    events: [
      { type: "requested", login: "dev-sam", at: "2026-01-05T09:00:00Z" },
      { type: "requested", login: "dev-kim", at: "2026-01-05T12:00:00Z" },
      { type: "requested", login: "Dev-Sam", at: "2026-01-05T10:00:00Z" },
    ],
  };
  assert.equal(rules.requestStart(pr, "dev-sam"), at("2026-01-05T10:00:00Z"));
  pr.events.push({ type: "ready", at: "2026-01-05T11:00:00Z" });
  assert.equal(rules.requestStart(pr, "dev-sam"), at("2026-01-05T11:00:00Z"));
  assert.equal(
    rules.requestStart({ createdAt: "2026-01-05T08:00:00Z", events: [] }, "dev-sam"),
    at("2026-01-05T08:00:00Z"),
  );
});

test("what asked for the review since a thread's last turn: again, a first request, ready, or not known", () => {
  const [before, turn, after, later] = [9, 10, 11, 12].map((h) => `2026-01-05T${String(h).padStart(2, "0")}:00:00Z`);
  const me = (at) => ({ type: "requested", login: "Dev-Sam", at });
  const other = (at) => ({ type: "requested", login: "dev-kim", at });
  const team = (at, name = "web") => ({ type: "requested", team: name, at });
  const ready = (at) => ({ type: "ready", at });
  const direct = "dev-sam";
  for (const [what, login, events, expected, requestedTeams] of [
    ["one request, then the turn", direct, [me(before)], null],
    ["asked again after it", direct, [me(before), me(after)], "again"],
    ["events in any order", direct, [me(after), me(before)], "again"],
    ["asked again before it", direct, [me(before), me(before)], null],
    ["asked the moment it started", direct, [me(before), me(turn)], null],
    ["the first request came after it", direct, [me(after)], "requested"],
    ["both requests came after it", direct, [me(after), me(later)], "requested"],
    ["only someone else was asked again", direct, [me(before), other(before), other(after)], null],
    ["a team first, then the user", direct, [team(before), me(after)], "requested"],
    ["marked ready after it", direct, [me(before), ready(after)], "ready"],
    ["marked ready, then asked again", direct, [me(before), ready(after), me(later)], "again"],
    ["marked ready before it", direct, [me(before), ready(before)], null],
    ["the request is older than the history", direct, [other(after)], null],
    ["no history", direct, undefined, null],
    ["a request without a time", direct, [me(before), me(null), me("made up")], null],
    ["the team asked again", null, [team(before), team(after)], "again", ["web"]],
    ["the team's first request", null, [team(after)], "requested", ["web"]],
    ["another team, not asked now", null, [team(before), team(after, "docs")], null, ["web"]],
    ["two teams: which is the user's isn't known", null, [team(before), team(after)], null, ["web", "docs"]],
    ["a team that isn't named", null, [{ type: "requested", at: after }], null, []],
  ])
    assert.equal(rules.askedSince({ events, requestedTeams }, login, turn), expected, what);
  for (const unknown of [null, undefined, "", "made up"])
    assert.equal(rules.askedSince({ events: [me(before), me(after)] }, direct, unknown), null, "the turn's time");
});

test("countdown, urgency and how the time reads", () => {
  const start = at("2026-01-12T10:15:00Z");
  const c = rules.countdown(london, start, 1, at("2026-01-12T12:20:00Z"));
  assert.equal(c.overdueMinutes, 65);
  assert.equal(rules.urgency(c, 60), "late");
  const left = rules.countdown(london, start, 8, at("2026-01-12T12:15:00Z"));
  assert.equal(left.leftMinutes, 360);
  assert.equal(rules.urgency(left, 60), "ok");
  assert.equal(rules.urgency(rules.countdown(london, start, 8, at("2026-01-13T09:30:00Z")), 60), "warn");
  assert.equal(rules.duration(48, london), "48m");
  assert.equal(rules.duration(65, london), "1h 05m");
  assert.equal(rules.duration(1320, london), "2d 6h", "long limits in working days");
  assert.equal(rules.hoursText(8), "8h");
});

test("review(): direct requests get a countdown, team requests don't", () => {
  const config = { reviewTimeHours: 8, reviewTimeLabels: { hotfix: 2 } };
  const pr = {
    labels: ["Hotfix"],
    createdAt: "2026-01-12T09:00:00Z",
    events: [{ type: "requested", login: "dev-sam", at: "2026-01-12T09:00:00Z" }],
  };
  const now = at("2026-01-12T10:30:00Z");
  const item = rules.review(pr, { config, viewer: "dev-sam", schedule: london, now, warnMinutes: 60 });
  assert.equal(item.kind, "review");
  assert.deepEqual(item.limit, { hours: 2, label: "Hotfix" });
  assert.equal(item.urgency, "warn");
  assert.equal(rules.timerText(item, london).short, "30m");
  const team = rules.review(pr, { config, viewer: "dev-sam", schedule: london, now, warnMinutes: 60, team: true });
  assert.equal(team.kind, "team");
  assert.equal(team.countdown, null);
});

test("my PRs: changes requested, comments, approved, CI failing, waiting", () => {
  const now = at("2026-01-12T12:00:00Z");
  const base = {
    url: "https://github.com/acme/storefront/pull/7",
    labels: [],
    requested: [],
    latestReviews: [],
    comments: [],
    ci: { state: "SUCCESS", failed: 0, total: 2 },
    mergeable: "MERGEABLE",
    events: [],
    createdAt: "2026-01-12T09:00:00Z",
  };
  const opts = { viewer: "dev-sam", seenAt: 0, config: { reviewTimeHours: 8 }, schedule: london, now, warnMinutes: 60 };
  const changes = rules.mine(
    {
      ...base,
      latestReviews: [{ author: "dev-kim", state: "CHANGES_REQUESTED", at: "2026-01-12T11:00:00Z" }],
      comments: [
        { author: "dev-kim", at: "2026-01-12T11:00:00Z", body: "rename", review: true },
        { author: "dev-kim", at: "2026-01-12T11:01:00Z", body: "and this", review: true },
      ],
    },
    opts,
  );
  assert.equal(changes.status, "changes");
  assert.equal(changes.tone, "late");
  assert.equal(changes.badge, 2);
  const comments = rules.mine(
    { ...base, comments: [{ author: "dev-kim", at: "2026-01-12T11:00:00Z", body: "?" }] },
    opts,
  );
  assert.equal(comments.status, "comments");
  assert.equal(comments.badge, 1);
  assert.equal(
    rules.mine({ ...base, comments: comments.latestComment ? [comments.latestComment] : [] }, { ...opts, seenAt: now })
      .status,
    "waiting",
  );
  const approved = rules.mine(
    {
      ...base,
      reviewDecision: "APPROVED",
      latestReviews: [
        { author: "dev-kim", state: "APPROVED", at: "2026-01-12T11:00:00Z" },
        { author: "dev-lee", state: "APPROVED", at: "2026-01-12T11:30:00Z" },
      ],
    },
    opts,
  );
  assert.equal(approved.status, "approved");
  assert.equal(approved.detail, "2 of 2 · CI passed · ready to merge");
  assert.equal(approved.settledAt, at("2026-01-12T11:30:00Z"));
  assert.equal(rules.mine({ ...base, ci: { state: "FAILURE", failed: 1, total: 2 } }, opts).status, "ci");
  const waiting = rules.mine(
    {
      ...base,
      requested: [{ login: "dev-kim" }],
      events: [{ type: "requested", login: "dev-kim", at: "2026-01-12T09:00:00Z" }],
    },
    opts,
  );
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.label, "Waiting · 5h 00m");
  assert.match(waiting.detail, /dev-kim has 5h 00m left \(8h\)/);
});

test("Worky's working hours: a day not named is a day off; unknown days and no hours at all are errors", () => {
  const s = rules.schedule({ workingHours: { monday: "09:00-17:00" }, timeZone: "UTC" });
  assert.equal(s.error, null);
  assert.equal(s.text, "Mon 09:00–17:00 · UTC");
  // Monday 16:00 + 2h of work: Tuesday to Sunday are off, so the next Monday at 10:00.
  assert.equal(rules.addWorkingMinutes(s, at("2026-01-12T16:00:00Z"), 120), at("2026-01-19T10:00:00Z"));
  const unknown = rules.schedule({ workingHours: { funday: "09:00-10:00" }, timeZone: "UTC" });
  assert.match(unknown.error, /"funday" is not a day/);
  assert.equal(unknown.text, "Mon–Fri 09:00–17:00 · UTC", "an error: the default hours");
  const empty = rules.schedule({ workingHours: { monday: "", tuesday: "" }, timeZone: "UTC" });
  assert.match(empty.error, /no working hours on any day/);
});

test("labels that differ only by case: the shortest limit wins", () => {
  const config = { reviewTimeHours: 8, reviewTimeLabels: { Hotfix: 3, hotfix: 2, HOTFIX: 4 } };
  assert.equal(rules.reviewConfig(config).reviewTimeHours, 8);
  assert.equal(rules.limitFor(config, ["HotFix"]).hours, 2);
});

test("a project without review time: no countdown, how long ago it was asked", () => {
  const s = rules.schedule({ workingHours: ALL_DAY, timeZone: "UTC" });
  const pr = {
    labels: [],
    createdAt: "2026-01-12T09:00:00Z",
    events: [{ type: "requested", login: "dev-sam", at: "2026-01-12T09:00:00Z" }],
  };
  const item = rules.review(pr, {
    config: null,
    viewer: "dev-sam",
    schedule: s,
    now: at("2026-01-12T11:05:00Z"),
    warnMinutes: 60,
  });
  assert.equal(item.kind, "untimed");
  assert.equal(item.urgency, "none", "never amber or overdue");
  assert.equal(item.countdown, null);
  assert.equal(rules.timerText(item, s).short, "2h ago");
  // Ordered after every timed one, the oldest first.
  const late = rules.review(pr, {
    config: { reviewTimeHours: 1 },
    viewer: "dev-sam",
    schedule: s,
    now: at("2026-01-12T11:05:00Z"),
    warnMinutes: 60,
  });
  assert.ok(rules.urgencyKey(item) > rules.urgencyKey(late));
});

test("long waits stay fast: 30 pull requests asked 900 days ago", () => {
  const now = at("2026-12-17T12:00:00Z");
  const prs = Array.from({ length: 30 }, (_, i) => {
    const asked = new Date(now - (900 * 24 + i * 7) * 3600e3).toISOString();
    return { labels: [], createdAt: asked, events: [{ type: "requested", login: "dev-sam", at: asked }] };
  });
  const timed = (fn) => {
    const t0 = performance.now();
    const result = fn();
    return [performance.now() - t0, result];
  };
  // The best of three (the other tests run alongside): a first render with nothing cached, and the
  // next minute's.
  let cold = Infinity;
  let warm = Infinity;
  let first = null;
  for (let run = 0; run < 3; run++) {
    const fresh = createReviewRules();
    const s = fresh.schedule({ timeZone: "Europe/London" }, "default");
    const render = (time) =>
      prs.map((pr) =>
        fresh.review(pr, {
          config: { reviewTimeHours: 8 },
          viewer: "dev-sam",
          schedule: s,
          now: time,
          warnMinutes: 60,
        }),
      );
    const [c, items] = timed(() => render(now));
    const [w] = timed(() => render(now + 60e3));
    [cold, warm, first] = [Math.min(cold, c), Math.min(warm, w), items];
  }
  assert.ok(first.every((item) => item.urgency === "late"));
  // About 640 working days each: whole weeks are counted at once, not minute by minute.
  assert.ok(first[0].countdown.overdueMinutes > 600 * 480);
  assert.ok(cold < 30, `first render took ${cold.toFixed(1)} ms`);
  assert.ok(warm < 10, `the next minute took ${warm.toFixed(1)} ms`);
});

test("my PRs: a merge conflict needs you; waiting ones don't; merged is no status", () => {
  const now = at("2026-01-12T12:00:00Z");
  const base = {
    url: "https://github.com/acme/storefront/pull/7",
    labels: [],
    requested: [],
    latestReviews: [],
    comments: [],
    ci: { state: "SUCCESS", failed: 0, total: 2 },
    mergeable: "CONFLICTING",
    events: [],
    createdAt: "2026-01-12T09:00:00Z",
  };
  const opts = { viewer: "dev-sam", seenAt: 0, config: { reviewTimeHours: 8 }, schedule: london, now, warnMinutes: 60 };
  const conflict = rules.mine(base, opts);
  assert.deepEqual(
    [conflict.status, conflict.tone, conflict.label, conflict.attention],
    ["conflict", "late", "Merge conflict", true],
  );
  const waiting = rules.mine({ ...base, mergeable: "MERGEABLE" }, opts);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.attention, false);
  assert.equal(
    rules.mine({ ...base, mergeable: "MERGEABLE", merged: true }, opts).status,
    "waiting",
    "no merged status",
  );
});
