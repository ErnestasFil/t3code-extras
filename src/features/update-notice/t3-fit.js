// Whether the T3 Code Extras installed here works with the T3 Code build that T3's updater offers, in words.
// Shared by the sidebar (client.js) and the extras settings, so both always say the same.
//
// Runs inside T3 Code (injected with Function.prototype.toString), so it must stay self-contained.
//
// The facts come from the main process (`t3Check` in service.js), read from the public record of the T3
// nightly check. How a result is matched:
//   - The exact pair counts: the T3 build offered, and the Extras release installed on this Mac. That is the
//     tool in ~/.t3code-extras, not the one the running T3 Code was patched with: after T3's update the
//     background job applies the installed one. A development build counts as the release it is based on,
//     the version in its package.json.
//   - A result for another T3 build or another Extras release says nothing about this pair: "not tested".
//     Another release only matters as a way out, when it is newer, works, and the installed one doesn't.
//   - Of a result with problems, only features that are here now count: applied to the running T3 Code
//     (service.js leaves the others out) and switched on (checked here, as the switches live in the page).
// Texts of the record are never shown: a feature is named by its id in FEATURES, anything else (like
// "app-tests", when only tests failed) is "something in Extras".
//
// Anything missing or odd gives null, and T3 Code's update button then works as without the extras.
export function createT3Fit(flags) {
  // switches: the feature counts while one of them is on (none: always). `name` is the tooltip's, `lost`
  // the dialog's; `one`: the name is singular.
  const REVIEWS = { switches: ["review-reminders"], name: "Reviews", lost: "Reviews and My PRs in the sidebar" };
  const QUICK = { switches: ["quick-actions"], name: "Quick actions", lost: "Quick actions" };
  const NOTICE = {
    switches: ["update-notice"],
    name: "the update notice",
    lost: "The notice about new T3 Code Extras releases",
    one: true,
  };
  const SETTINGS = { switches: [], name: "the extras settings", lost: "The T3 Code Extras settings" };
  const USAGE = {
    switches: ["usage-accounts", "usage-ranges"],
    name: "the Usage extras",
    lost: "Usage per account and custom time ranges",
  };
  const PROJECTS = { switches: ["usage-projects"], name: "usage by project", lost: "Usage by project", one: true };
  const FEATURES = {
    usage: USAGE,
    "usage-projects": PROJECTS,
    "usage-projects-service": PROJECTS,
    "quick-actions": QUICK,
    "quick-actions-section": QUICK,
    "quick-actions-visibility": QUICK,
    "update-service": NOTICE,
    "update-notice": NOTICE,
    "review-service": REVIEWS,
    "review-reminders": REVIEWS,
    "review-setup-lock": REVIEWS,
    "review-draft-title": REVIEWS,
    "settings-route": SETTINGS,
    "settings-nav": SETTINGS,
    settings: SETTINGS,
  };
  const T3_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}-nightly\.\d{8}\.(\d{1,8})$/;
  const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

  // "0.1.18-nightly.20261223.6656" -> "6656", or null for another channel's version.
  const buildOf = (version) => (typeof version === "string" ? (T3_VERSION.exec(version)?.[1] ?? null) : null);

  // What is missing for this user in a result { ok, broken: [feature id] }: { features, vague }, or null when
  // nothing is. vague: something without a name of its own.
  function missing(result) {
    if (result.ok) return null;
    const known = result.broken.filter((id) => Object.hasOwn(FEATURES, id));
    const on = ({ switches }) => switches.length === 0 || switches.some((id) => flags.isEnabled(id));
    const features = [...new Set(known.map((id) => FEATURES[id]))].filter(on);
    const vague = known.length < result.broken.length;
    return features.length || vague ? { features, vague } : null;
  }

  const isResult = (result) =>
    typeof result?.ok === "boolean" &&
    Array.isArray(result.broken) &&
    result.broken.every((id) => typeof id === "string");

  // `check`: the main process's t3Check. -> null, or
  //   { state, t3, build, installed, asks, tone, line, lost }
  // state: works | wait | extras-first | untested; asks: whether an install is asked about first;
  // tone: ok | warn | muted; line: the tooltip's; lost: what the dialog lists (empty: nothing has a name).
  function verdict(check) {
    const build = buildOf(check?.offered);
    if (!build || !VERSION.test(String(check.installed))) return null;
    const about = { t3: check.offered, build, installed: check.installed, asks: false, lost: [] };
    const newer = (Array.isArray(check.newer) ? check.newer : []).find(
      (result) => isResult(result) && VERSION.test(String(result.version)) && !missing(result),
    );
    if (check.current === null) {
      const line =
        check.soon === true
          ? "Not tested with T3 Code Extras yet, usually within 35 min"
          : newer
            ? `Not tested with your T3 Code Extras. v${newer.version} works with it`
            : "Not tested with your T3 Code Extras";
      return { ...about, state: "untested", tone: "muted", line };
    }
    if (!isResult(check.current)) return null;
    const gone = missing(check.current);
    if (!gone) return { ...about, state: "works", tone: "ok", line: "Works with your T3 Code Extras" };
    const lost = gone.features.map((feature) => feature.lost);
    if (gone.vague && lost.length) lost.push("Maybe something else in Extras");
    const asking = { ...about, asks: true, tone: "warn", lost };
    if (newer)
      return {
        ...asking,
        state: "extras-first",
        newer: newer.version,
        line: `Update T3 Code Extras to v${newer.version} first, then this`,
      };
    const names = gone.features.map((feature) => feature.name);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    const verb = names.length === 1 && gone.features[0].one ? "doesn't" : "don't";
    return {
      ...asking,
      state: "wait",
      line: list
        ? `Wait with this update: ${list} ${verb} work on it yet`
        : "Wait with this update: something in Extras may not work on it yet",
    };
  }

  // The sign in front of the line, 12px: a check, an exclamation mark, a clock (docs/design.md, Icons).
  const COLORS = { ok: "var(--success)", warn: "var(--warning)", muted: "var(--muted-foreground)" };
  function icon({ jsx, jsxs }, tone) {
    const cut = { fill: "none", stroke: "var(--popover)", strokeWidth: 1.8, strokeLinecap: "round" };
    const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" };
    const disc = jsx("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }, "disc");
    const drawing = {
      ok: [disc, jsx("path", { d: "M4.8 8.2l2.2 2.2 4.2-4.6", strokeLinejoin: "round", ...cut }, "sign")],
      warn: [disc, jsx("path", { d: "M8 4.4v4.2M8 11.3v.2", ...cut }, "sign")],
      muted: [
        jsx("circle", { cx: 8, cy: 8, r: 6.5, ...line }, "ring"),
        jsx("path", { d: "M8 4.6V8l2.2 1.4", strokeLinejoin: "round", ...line }, "sign"),
      ],
    };
    return jsxs("svg", {
      viewBox: "0 0 16 16",
      width: 12,
      height: 12,
      "aria-hidden": true,
      style: { color: COLORS[tone], flex: "none", marginTop: 2 },
      children: drawing[tone],
    });
  }

  return { verdict, buildOf, icon };
}
