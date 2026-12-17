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
