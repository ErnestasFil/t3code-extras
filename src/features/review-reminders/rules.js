// The review-time rules of "Review reminders": working hours, the countdown and the urgency label,
// and how a pull request of the user's own is summed up. Reimplemented from the description of
// Worky's "Review time" (a VS Code extension), not from its code:
//
//   - A project counts only if its repository root has a worky.json with `reviewTimeHours`.
//     `reviewTimeLabels` ({ label: hours }) gives some labels their own limit; when several of a pull
//     request's labels match (ignoring case), the shortest limit wins.
//   - The clock starts at the latest request for the user's review, or when the pull request was
//     marked ready for review if that came later, and counts working hours only.
//   - Working hours: Monday to Friday 09:00-17:00 in the local time zone, or Worky's VS Code
//     settings (`worky.reviews.workingHours`: { monday: "09:00-12:00, 13:00-17:00", ..., sunday: "" },
//     an empty string being a day off; `worky.reviews.timeZone`). Public holidays are not skipped.
//
// Runs inside T3 Code (injected with Function.prototype.toString into the sidebar and Labs chunks),
// so it is self-contained. Pure: every function takes the time it should use.
export function createReviewRules() {
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const DEFAULT_HOURS = {
    monday: "09:00-17:00",
    tuesday: "09:00-17:00",
    wednesday: "09:00-17:00",
    thursday: "09:00-17:00",
    friday: "09:00-17:00",
    saturday: "",
    sunday: "",
  };
  const MINUTE = 60 * 1000;
  // How far the calendar is walked: a schedule with almost no working time can't hang the page.
  const MAX_DAYS = 3 * 366;

  const localTimeZone = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  };
  const validTimeZone = (zone) => {
    if (typeof zone !== "string" || zone.trim() === "") return false;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  };

  // "09:00-12:00, 13:00-17:00" -> [{ start: 540, end: 720 }, { start: 780, end: 1020 }] (minutes of
  // the day). "" is a day off. Throws on anything else.
  function parseRanges(text) {
    if (typeof text !== "string") throw new Error("must be a text like 09:00-17:00");
    if (text.trim() === "") return [];
    const ranges = text.split(",").map((part) => {
      const match = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(part);
      if (!match) throw new Error(`"${part.trim()}" is not a time range like 09:00-17:00`);
      const [start, end] = [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])];
      if (Number(match[2]) > 59 || Number(match[4]) > 59 || start > 24 * 60 || end > 24 * 60)
        throw new Error(`"${part.trim()}" is not a valid time`);
      if (end <= start) throw new Error(`"${part.trim()}" ends before it starts`);
      return { start, end };
    });
    ranges.sort((a, b) => a.start - b.start);
    for (let i = 1; i < ranges.length; i++)
      if (ranges[i].start < ranges[i - 1].end) throw new Error("time ranges overlap");
    return ranges;
  }

  // A schedule from Worky's settings (either may be missing). Never throws: anything unusable falls
  // back to the default, and `error` says what was wrong.
  //   { days: [ranges for sunday..saturday], timeZone, source: "vscode" | "default", error, text }
  function schedule({ workingHours, timeZone } = {}, source = "vscode") {
    let days = DAYS.map((day) => parseRanges(DEFAULT_HOURS[day]));
    let error = null;
    let from = "default";
    if (workingHours !== undefined && workingHours !== null) {
      try {
        if (typeof workingHours !== "object" || Array.isArray(workingHours))
          throw new Error("worky.reviews.workingHours must be an object with one entry per day");
        const unknown = Object.keys(workingHours).filter((key) => !DAYS.includes(key));
        if (unknown.length) throw new Error(`"${unknown[0]}" is not a day (use monday … sunday)`);
        // As in Worky, a day that isn't named is a day off.
        days = DAYS.map((day) => parseRanges(Object.hasOwn(workingHours, day) ? workingHours[day] : ""));
        if (days.every((ranges) => ranges.length === 0)) throw new Error("there are no working hours on any day");
        from = source;
      } catch (e) {
        error = `worky.reviews.workingHours: ${e.message}`;
        days = DAYS.map((day) => parseRanges(DEFAULT_HOURS[day]));
      }
    }
    let zone = localTimeZone();
    if (timeZone !== undefined && timeZone !== null && timeZone !== "") {
      if (validTimeZone(timeZone)) {
        zone = timeZone;
        from = source;
      } else error ??= `worky.reviews.timeZone: "${timeZone}" is not a time zone`;
    }
    const result = { days, timeZone: zone, source: from, error };
    result.text = describe(result);
    result.key = result.text;
    result.dayMinutes = dayMinutes(result);
    return result;
  }

  // The usual length of a working day: the most common non-empty one (the longest on a tie).
  function dayMinutes(s) {
    const counts = new Map();
    for (const ranges of s.days) {
      const total = ranges.reduce((sum, r) => sum + r.end - r.start, 0);
      if (total > 0) counts.set(total, (counts.get(total) ?? 0) + 1);
    }
    let best = 0;
    let bestCount = 0;
    for (const [total, count] of counts)
      if (count > bestCount || (count === bestCount && total > best)) [best, bestCount] = [total, count];
    return best;
  }

  const clock = (minutes) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const rangesText = (ranges) => ranges.map((r) => `${clock(r.start)}–${clock(r.end)}`).join(", ");
  const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // "Mon–Fri 09:00–17:00 · Europe/London": consecutive days with the same hours are joined.
  function describe(s) {
    const order = [1, 2, 3, 4, 5, 6, 0];
    const groups = [];
    for (const day of order) {
      const text = rangesText(s.days[day]);
      const last = groups.at(-1);
      if (last && last.text === text) last.to = day;
      else groups.push({ from: day, to: day, text });
    }
    const parts = groups
      .filter((g) => g.text !== "")
      .map((g) => `${SHORT[g.from]}${g.from === g.to ? "" : `–${SHORT[g.to]}`} ${g.text}`);
    return `${parts.length ? parts.join(", ") : "No working hours"} · ${s.timeZone}`;
  }

  // ---------------------------------------------------------------- time zones
  const formatters = new Map();
  function partsAt(time, zone) {
    let format = formatters.get(zone);
    if (!format) {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
        weekday: "short",
      });
      formatters.set(zone, format);
    }
    const parts = {};
    for (const part of format.formatToParts(new Date(time))) parts[part.type] = part.value;
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
      second: Number(parts.second),
      weekday: SHORT.indexOf(parts.weekday),
    };
  }
  // How far the zone's clock is ahead of UTC at `time`, in ms.
  function offsetAt(time, zone) {
    const p = partsAt(time, zone);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return wall - Math.floor(time / 1000) * 1000;
  }
  // The instant the zone's clock shows `minutes` after midnight on that date. Around a DST change the
  // offset is looked up twice; a time that doesn't exist (the hour skipped in spring) moves forward.
  function zonedTime(year, month, day, minutes, zone) {
    const wall = Date.UTC(year, month - 1, day, 0, minutes);
    const first = offsetAt(wall, zone);
    let time = wall - first;
    const second = offsetAt(time, zone);
    if (second !== first) time = wall - second;
    return time;
  }

  // The calendar is walked day by day only at the ends: in between, a whole week (local Monday
  // midnight to the next) has the schedule's week length, unless a DST change falls inside it (the
  // zone's offset differs at its two ends), and then that week is walked too. Week boundaries are
  // cached per zone, so a pull request requested years ago costs about one lookup per week.
  const DAY = 24 * 60 * MINUTE;
  const WEEK = 7 * DAY;
  const MAX_WEEKS = Math.ceil(MAX_DAYS / 7) + 1;
  const weekMinutes = (s) => s.days.reduce((sum, ranges) => sum + ranges.reduce((t, r) => t + r.end - r.start, 0), 0);

  // The instant of local midnight for a wall-clock date (ms of Date.UTC(y, m, d)), and the zone's
  // offset there. Cached: the same weeks come up for every pull request and on every render.
  const boundaries = new Map();
  function midnight(zone, wall) {
    const key = `${zone}|${wall}`;
    let hit = boundaries.get(key);
    if (!hit) {
      const date = new Date(wall);
      const time = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), 0, zone);
      hit = { time, offset: wall - time };
      if (boundaries.size > 20000) boundaries.clear();
      boundaries.set(key, hit);
    }
    return hit;
  }

  // The working intervals [[start, end]] (ms) of one local day. Cached per schedule: finding an
  // instant on the local clock is the slow part, and the same days come up on every render.
  const days = new Map();
  function dayIntervals(s, wall) {
    const key = `${s.key ?? describe(s)}|${wall}`;
    let hit = days.get(key);
    if (hit) return hit;
    const date = new Date(wall);
    const [y, m, d] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    hit = [];
    for (const range of s.days[date.getUTCDay()]) {
      const start = zonedTime(y, m, d, range.start, s.timeZone);
      const end = zonedTime(y, m, d, range.end, s.timeZone);
      if (end > start) hit.push([start, end]);
    }
    if (days.size > 20000) days.clear();
    days.set(key, hit);
    return hit;
  }

  // From the local day `from` falls on: single days up to the next Monday ({ day: wall }), then
  // whole weeks ({ week: wall, start, end, minutes }; minutes null when a DST change is inside).
  function* segments(s, from) {
    const p = partsAt(from, s.timeZone);
    let wall = Date.UTC(p.year, p.month - 1, p.day);
    do {
      yield { day: wall };
      wall += DAY;
    } while (new Date(wall).getUTCDay() !== 1);
    const length = weekMinutes(s) * MINUTE;
    for (let i = 0; i < MAX_WEEKS; i++, wall += WEEK) {
      const a = midnight(s.timeZone, wall);
      const b = midnight(s.timeZone, wall + WEEK);
      yield { week: wall, start: a.time, end: b.time, minutes: a.offset === b.offset ? length : null };
    }
  }
  function* daysOf(segment) {
    if (segment.day !== undefined) yield segment.day;
    else for (let i = 0; i < 7; i++) yield segment.week + i * DAY;
  }

  // Working minutes between two instants (0 when `to` is not after `from`).
  function workingMinutes(s, from, to) {
    if (!(to > from) || weekMinutes(s) === 0) return 0;
    let total = 0;
    for (const segment of segments(s, from)) {
      if (segment.start !== undefined && segment.start >= to) break;
      if (segment.minutes !== undefined && segment.minutes !== null && segment.start >= from && segment.end <= to) {
        total += segment.minutes;
        continue;
      }
      // Working ranges never cross midnight, so each local day holds its own.
      for (const wall of daysOf(segment))
        for (const [start, end] of dayIntervals(s, wall)) {
          if (start >= to) return total / MINUTE;
          const overlap = Math.min(end, to) - Math.max(start, from);
          if (overlap > 0) total += overlap;
        }
    }
    return total / MINUTE;
  }

  // The instant `minutes` of working time after `from`, or null when the schedule has none.
  // Memoised: the same due times are asked for on every render.
  const dues = new Map();
  function addWorkingMinutes(s, from, minutes) {
    if (weekMinutes(s) === 0) return null;
    const key = `${s.key ?? describe(s)}|${from}|${minutes}`;
    if (dues.has(key)) return dues.get(key);
    let left = minutes * MINUTE;
    let due = null;
    search: for (const segment of segments(s, from)) {
      if (
        segment.minutes !== undefined &&
        segment.minutes !== null &&
        segment.start >= from &&
        left > segment.minutes
      ) {
        left -= segment.minutes;
        continue;
      }
      for (const wall of daysOf(segment))
        for (const [start, end] of dayIntervals(s, wall)) {
          const begin = Math.max(start, from);
          if (begin >= end) continue;
          if (left <= end - begin) {
            due = begin + left;
            break search;
          }
          left -= end - begin;
        }
    }
    if (dues.size > 5000) dues.clear();
    dues.set(key, due);
    return due;
  }

  // ---------------------------------------------------------------- limits and the countdown
  const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

  // A worky.json's review settings, or null when the project doesn't use review time. Throws with a
  // message for settings that are there but unusable.
  function reviewConfig(json) {
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("worky.json must hold an object");
    if (json.reviewTimeHours === undefined) return null;
    if (!positive(json.reviewTimeHours)) throw new Error("reviewTimeHours must be a positive number of hours");
    const labels = {};
    if (json.reviewTimeLabels !== undefined) {
      if (!json.reviewTimeLabels || typeof json.reviewTimeLabels !== "object" || Array.isArray(json.reviewTimeLabels))
        throw new Error("reviewTimeLabels must be an object of label: hours");
      for (const [label, hours] of Object.entries(json.reviewTimeLabels)) {
        if (!positive(hours)) throw new Error(`reviewTimeLabels: "${label}" must be a positive number of hours`);
        labels[label] = hours;
      }
    }
    return { reviewTimeHours: json.reviewTimeHours, reviewTimeLabels: labels };
  }

  // { hours, label }: the limit for a pull request with these labels. `label` is the label (as the
  // pull request spells it) that set the limit, or null when the default applies.
  function limitFor(config, labels = []) {
    let best = { hours: config.reviewTimeHours, label: null };
    // Keys that differ only by case: the shortest limit of them.
    const byName = new Map();
    for (const [k, v] of Object.entries(config.reviewTimeLabels ?? {}))
      byName.set(k.toLowerCase(), Math.min(v, byName.get(k.toLowerCase()) ?? Infinity));
    for (const name of labels) {
      const hours = byName.get(String(name).toLowerCase());
      if (hours !== undefined && (best.label === null || hours < best.hours)) best = { hours, label: name };
    }
    return best;
  }

  const sameLogin = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  const timeOf = (iso) => {
    if (typeof iso === "number") return Number.isFinite(iso) ? iso : null;
    const t = Date.parse(iso ?? "");
    return Number.isFinite(t) ? t : null;
  };

  // When the clock starts for `login`'s review: the latest request for them, or the moment the pull
  // request was marked ready if that came later. `events`: [{ type: "requested", login, at } |
  // { type: "ready", at }]. Without a request event (older than the history fetched) it is the
  // pull request's creation.
  function requestStart(pr, login) {
    let requested = null;
    let ready = null;
    for (const event of pr.events ?? []) {
      const at = timeOf(event.at);
      if (at === null) continue;
      if (event.type === "requested" && sameLogin(event.login, login)) requested = Math.max(requested ?? at, at);
      if (event.type === "ready") ready = Math.max(ready ?? at, at);
    }
    const start = requested ?? timeOf(pr.createdAt) ?? 0;
    return ready !== null && ready > start ? ready : start;
  }

  // What asked for the review after `at` (when a thread's last turn started), or null when nothing
  // did or it isn't known: "again" (the same reviewer had been asked before `at` too), "requested"
  // (they had not) or "ready" (the pull request was only marked ready for review since).
  // `login`: the reviewer. Without one it's a team's request, which can be told only when a single
  // team is asked: with more, the events don't say which one is the user's.
  function askedSince(pr, login, at) {
    const since = timeOf(at);
    if (since === null) return null;
    const teams = pr.requestedTeams ?? [];
    const asks = (event) => (login ? sameLogin(event.login, login) : teams.length === 1 && event.team === teams[0]);
    const times = (type, wanted = () => true) =>
      (pr.events ?? []).flatMap((e) => (e.type === type && wanted(e) ? (timeOf(e.at) ?? []) : []));
    const requests = times("requested", asks);
    if (requests.some((t) => t > since)) return requests.some((t) => t <= since) ? "again" : "requested";
    return times("ready").some((t) => t > since) ? "ready" : null;
  }

  // { start, due, leftMinutes, overdueMinutes, fraction } for a review limit of `hours`.
  function countdown(s, start, hours, now) {
    const limit = hours * 60;
    const due = addWorkingMinutes(s, start, limit);
    if (due === null) return { start, due: null, leftMinutes: limit, overdueMinutes: 0, fraction: 0 };
    if (now < due) {
      const left = workingMinutes(s, now, due);
      return { start, due, leftMinutes: left, overdueMinutes: 0, fraction: Math.min(1, Math.max(0, 1 - left / limit)) };
    }
    return { start, due, leftMinutes: 0, overdueMinutes: workingMinutes(s, due, now), fraction: 1 };
  }

  // "48m", "5h 40m", "1h 05m", or in working days of the schedule when that is longer: "2d 6h".
  function duration(minutes, s) {
    const total = Math.max(0, Math.floor(minutes));
    const day = s?.dayMinutes ?? 0;
    if (day > 0 && total >= day) {
      const days = Math.floor(total / day);
      const hours = Math.floor((total % day) / 60);
      return hours ? `${days}d ${hours}h` : `${days}d`;
    }
    if (total < 60) return `${total}m`;
    return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, "0")}m`;
  }
  // "5:40", "0:48", "+1:05" (the Bar style); working days as in duration().
  function shortClock(minutes, s) {
    const total = Math.max(0, Math.floor(minutes));
    if (s?.dayMinutes > 0 && total >= s.dayMinutes) return duration(total, s);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }
  const hoursText = (hours) => (Number.isInteger(hours) ? `${hours}h` : `${Math.round(hours * 60)}m`);

  // ok (more than `warnMinutes` left), warn (that or less) or late (overdue).
  const urgency = (c, warnMinutes) =>
    c.due !== null && c.overdueMinutes > 0 ? "late" : c.leftMinutes <= warnMinutes && c.due !== null ? "warn" : "ok";

  // "11:15" today, "Thu 10:40" another day this week, "12 Mar 10:40" further away (the local clock).
  function dueText(due, now, zone) {
    if (due === null) return "";
    const d = partsAt(due, zone);
    const n = partsAt(now, zone);
    const time = clock(d.hour * 60 + d.minute);
    if (d.year === n.year && d.month === n.month && d.day === n.day) return time;
    if (Math.abs(due - now) < 6 * 24 * 60 * MINUTE) return `${SHORT[d.weekday]} ${time}`;
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${d.day} ${MONTHS[d.month - 1]} ${time}`;
  }

  // "12m ago", "2h ago", "yesterday", "3d ago" (wall time).
  function ago(iso, now) {
    const t = timeOf(iso);
    if (t === null) return "";
    const minutes = Math.max(0, Math.floor((now - t) / MINUTE));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
    if (minutes < 48 * 60) return "yesterday";
    return `${Math.floor(minutes / (24 * 60))}d ago`;
  }

  // ---------------------------------------------------------------- a pull request waiting for review
  // A review request as the list shows it. `pr`: a normalized pull request (src/features/review-
  // reminders/service.js); `config`: its project's review settings.
  // A project without review time (config null): no countdown, only how long ago it was requested.
  function review(pr, { config, viewer, schedule: s, now, warnMinutes, team = false }) {
    if (team)
      return { kind: "team", limit: config ? limitFor(config, pr.labels) : null, urgency: "team", countdown: null };
    const start = requestStart(pr, viewer);
    if (!config)
      return {
        kind: "untimed",
        limit: null,
        urgency: "none",
        countdown: null,
        start,
        ageMinutes: (now - start) / MINUTE,
      };
    const limit = limitFor(config, pr.labels);
    const c = countdown(s, start, limit.hours, now);
    return { kind: "review", limit, urgency: urgency(c, warnMinutes), countdown: c };
  }

  // Sort key: overdue longest first, then least time left; without review time, the oldest
  // request first, after them; team requests last.
  const UNTIMED = 1e12;
  const urgencyKey = (item) =>
    item.kind === "team"
      ? Number.MAX_SAFE_INTEGER
      : item.kind === "untimed"
        ? UNTIMED - item.ageMinutes
        : item.countdown.overdueMinutes > 0
          ? -item.countdown.overdueMinutes
          : item.countdown.leftMinutes;

  // The timer text of the Stripe/Pill styles and the words for hover and pop-ups.
  function timerText(item, s) {
    if (item.kind === "team") return { short: "team", long: "Team request", clock: "team" };
    if (item.kind === "untimed") {
      const age = ago(item.start, item.start + item.ageMinutes * MINUTE);
      return { short: age, long: `Requested ${age}`, clock: age };
    }
    const c = item.countdown;
    if (c.due === null) return { short: "—", long: "No working hours set", clock: "—" };
    if (c.overdueMinutes > 0)
      return {
        short: `+${duration(c.overdueMinutes, s)}`,
        long: `Overdue by ${duration(c.overdueMinutes, s)}`,
        clock: `+${shortClock(c.overdueMinutes, s)}`,
      };
    return {
      short: duration(c.leftMinutes, s),
      long: `${duration(c.leftMinutes, s)} left`,
      clock: shortClock(c.leftMinutes, s),
    };
  }

  // ---------------------------------------------------------------- the user's own pull requests
  // Comments by others since `seenAt` (ms): conversation comments, review comments and reviews with a
  // text. `pr.comments`: [{ author, at, body, url, path?, line? }].
  function unseenComments(pr, viewer, seenAt) {
    return (pr.comments ?? []).filter((c) => !sameLogin(c.author, viewer) && (timeOf(c.at) ?? 0) > seenAt);
  }

  // How the user's own pull request stands, for the "My PRs" list.
  //   status: changes | ci | conflict | comments | approved | waiting
  //   tone:   late (red) | info (blue) | ok (green) | wait (grey)
  //   attention: whether the user has something to do (all but waiting); the sidebar shows
  //   waiting ones only when asked to, and an approved one until it's been opened or seen.
  function mine(pr, { viewer, seenAt = 0, config, schedule: s, now, warnMinutes }) {
    const reviews = (pr.latestReviews ?? []).filter((r) => !sameLogin(r.author, viewer));
    const approvals = reviews.filter((r) => r.state === "APPROVED");
    const changes = reviews.filter((r) => r.state === "CHANGES_REQUESTED");
    const pending = (pr.requested ?? []).filter((r) => r.login && !sameLogin(r.login, viewer));
    const reviewers = new Set([
      ...reviews.map((r) => r.author.toLowerCase()),
      ...pending.map((r) => r.login.toLowerCase()),
    ]);
    const unseen = unseenComments(pr, viewer, seenAt);
    const ci = pr.ci ?? { state: null, failed: 0, total: 0 };
    const ciFailing = ci.state === "FAILURE" || ci.state === "ERROR";
    const ciText =
      ci.state === "SUCCESS"
        ? "CI passed"
        : ciFailing
          ? `${ci.failed || "some"} checks failed`
          : ci.state
            ? "CI running"
            : null;
    const latestComment =
      [...(pr.comments ?? [])]
        .filter((c) => !sameLogin(c.author, viewer))
        .sort((a, b) => (timeOf(b.at) ?? 0) - (timeOf(a.at) ?? 0))[0] ?? null;
    const base = {
      attention: true,
      unseen: unseen.length,
      latestComment,
      approvals: approvals.length,
      reviewers: reviewers.size,
      ci,
      ciText,
    };

    if (changes.length) {
      const latest = changes.sort((a, b) => (timeOf(b.at) ?? 0) - (timeOf(a.at) ?? 0))[0];
      // The open review threads (as polled), else that reviewer's review comments.
      const count =
        pr.openThreads || (pr.comments ?? []).filter((c) => sameLogin(c.author, latest.author) && c.review).length;
      return {
        ...base,
        status: "changes",
        tone: "late",
        label: "Changes requested",
        badge: count || null,
        detail: `${latest.author} · ${ago(latest.at, now)}`,
      };
    }
    if (ciFailing)
      return {
        ...base,
        status: "ci",
        tone: "late",
        label: "CI failing",
        badge: unseen.length || null,
        detail: [ciText, approvals.length ? `${approvals.length} approved` : "no reviews yet"].join(" · "),
      };
    if (pr.mergeable === "CONFLICTING")
      return {
        ...base,
        status: "conflict",
        tone: "late",
        label: "Merge conflict",
        badge: unseen.length || null,
        detail: ["needs a rebase or merge", approvals.length ? `${approvals.length} approved` : null]
          .filter(Boolean)
          .join(" · "),
      };
    if (unseen.length) {
      const last = unseen.sort((a, b) => (timeOf(b.at) ?? 0) - (timeOf(a.at) ?? 0))[0];
      return {
        ...base,
        status: "comments",
        tone: "info",
        label: "New comments",
        badge: unseen.length,
        detail: `${last.author} commented · ${ago(last.at, now)}`,
      };
    }
    const approved =
      pr.reviewDecision === "APPROVED" || (pr.reviewDecision == null && approvals.length > 0 && pending.length === 0);
    if (approved) {
      const ready = pr.mergeable === "MERGEABLE" && (ci.state === "SUCCESS" || ci.state === null);
      const approvedAt = Math.max(0, ...approvals.map((r) => timeOf(r.at) ?? 0)) || null;
      return {
        ...base,
        status: "approved",
        tone: "ok",
        label: "Approved",
        detail: [
          `${approvals.length} of ${Math.max(reviewers.size, approvals.length)}`,
          ciText,
          ready ? "ready to merge" : null,
        ]
          .filter(Boolean)
          .join(" · "),
        settledAt: approvedAt,
      };
    }
    // Waiting: the requested reviewer's countdown, under the project's rules (the most urgent one).
    let reviewer = null;
    if (config && s)
      for (const request of pending) {
        const limit = limitFor(config, pr.labels);
        const c = countdown(s, requestStart(pr, request.login), limit.hours, now);
        const item = { kind: "review", countdown: c, limit, urgency: urgency(c, warnMinutes), login: request.login };
        if (!reviewer || urgencyKey(item) < urgencyKey(reviewer)) reviewer = item;
      }
    const timer = reviewer ? timerText(reviewer, s) : null;
    return {
      ...base,
      status: "waiting",
      attention: false,
      tone: "wait",
      label: timer ? `Waiting · ${timer.short}` : "Waiting",
      badge: unseen.length || null,
      reviewer,
      detail: reviewer
        ? reviewer.countdown.overdueMinutes > 0
          ? `${reviewer.login} is ${timer.short.slice(1)} late (${hoursText(reviewer.limit.hours)})`
          : `${reviewer.login} has ${timer.short} left (${hoursText(reviewer.limit.hours)})`
        : pending.length || (pr.requestedTeams ?? []).length
          ? "waiting for a team review"
          : "no reviewer requested",
    };
  }

  return {
    DEFAULT_HOURS,
    parseRanges,
    schedule,
    workingMinutes,
    addWorkingMinutes,
    reviewConfig,
    limitFor,
    requestStart,
    askedSince,
    countdown,
    duration,
    shortClock,
    hoursText,
    urgency,
    dueText,
    ago,
    review,
    urgencyKey,
    timerText,
    unseenComments,
    mine,
    sameLogin,
    zonedTime,
  };
}
