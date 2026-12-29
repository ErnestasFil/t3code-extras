// The choices of "Review reminders" (Settings > T3 Code Extras), shared by the sidebar and
// the Labs page. The on/off switch itself is the feature flag "review-reminders"
// (src/client/feature-flags.js); these are the rest.
//
// Runs inside T3 Code (injected with Function.prototype.toString), so it is self-contained. Kept in
// localStorage like the feature flags: every window shares it, a change is announced to the other
// patched chunks with a window event and reaches other windows through the "storage" event, and
// applies right away (no restart).
export function createReviewSettings() {
  const STORAGE_KEY = "t3code-extras:reviews:settings:v1";
  const CHANGE_EVENT = "t3code-extras:reviews:settings-changed";
  const DEFAULTS = {
    style: "stripe", // stripe | deadline | pill | bar
    team: "folded", // rows | folded | hide
    mine: true, // "My PRs" under Reviews
    mineWaiting: false, // also the user's pull requests that only wait for a review
    popups: true,
    popupsReviews: true,
    popupsMine: true,
    warnMinutes: 60, // the amber threshold
    // How often GitHub is checked, in whole minutes (1–120): projects with review time, the others.
    intervalMinutes: 5,
    otherIntervalMinutes: 15,
    others: true, // projects without a worky.json review time are included (each can be switched)
    // A repository's own settings, keyed "<owner/name>" (shared by every T3 project of it, worktree
    // projects included): { enabled?, intervalMinutes?, mine?, model?, seenAt }. `model`: the
    // provider of a thread made from one of its rows, as newThreadModel below, or "t3" for T3's default
    // (missing: newThreadModel). Missing keys follow the
    // defaults above; a repository not seen for 30 days loses its entry. Entries saved per project
    // ("<owner/name>|<root>", before) become the repository's: the newest wins.
    projects: {},
    // Working hours set in Labs: { timeZone, workingHours: { monday: "09:00-17:00", ... } } in
    // Worky's format, or null to use Worky's VS Code settings (or the default).
    hours: null,
    // The provider of a thread made from a row: { instanceId, model } of one of T3's provider
    // instances, with `options: [{ id, value }]` for a reasoning level (none: the model's default), or
    // null for T3's default (the sidebar checks it still exists). A repository's own `model` comes first.
    newThreadModel: null,
  };
  const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const cleanHours = (value) => {
    if (!value || typeof value !== "object" || typeof value.timeZone !== "string") return null;
    const days = value.workingHours;
    if (!days || typeof days !== "object" || !WEEK.every((day) => typeof days[day] === "string")) return null;
    return { timeZone: value.timeZone, workingHours: Object.fromEntries(WEEK.map((day) => [day, days[day]])) };
  };
  const CHOICES = {
    style: ["stripe", "deadline", "pill", "bar"],
    team: ["rows", "folded", "hide"],
    warnMinutes: [15, 30, 60, 120, 240],
  };
  const isName = (value) => typeof value === "string" && value.length > 0 && value.length <= 200;
  function cleanModel(value) {
    if (!isName(value?.instanceId) || !isName(value.model)) return null;
    const { id, value: level } = (Array.isArray(value.options) && value.options[0]) || {};
    const options = isName(id) && isName(level) ? { options: [{ id, value: level }] } : {};
    return { instanceId: value.instanceId, model: value.model, ...options };
  }
  const PROJECT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
  const isMinutes = (value) => Number.isInteger(value) && value >= 1 && value <= 120;
  // "" -> null (the default), "7" -> 7; anything else -> an error message. For the Labs fields.
  function parseMinutes(text) {
    const value = String(text ?? "").trim();
    if (value === "") return { value: null };
    if (!/^\d+$/.test(value)) return { error: "Whole minutes, like 5" };
    const n = Number(value);
    return isMinutes(n) ? { value: n } : { error: "From 1 to 120 minutes" };
  }
  const cleanProjects = (value) => {
    const out = {};
    if (!value || typeof value !== "object") return out;
    for (const [key, entry] of Object.entries(value).slice(0, 2000)) {
      const repo = /^([\w.-]+\/[\w.-]+)(?:\|\/.*)?$/.exec(key)?.[1];
      if (!repo || !entry || typeof entry !== "object") continue;
      const own = { seenAt: Number.isFinite(entry.seenAt) ? entry.seenAt : Date.now() };
      if (typeof entry.enabled === "boolean") own.enabled = entry.enabled;
      if (typeof entry.mine === "boolean") own.mine = entry.mine;
      if (isMinutes(entry.intervalMinutes)) own.intervalMinutes = entry.intervalMinutes;
      const model = entry.model === "t3" ? "t3" : cleanModel(entry.model);
      if (model) own.model = model;
      // One entry per repository, whatever the case: the newest.
      const same = Object.keys(out).find((k) => k.toLowerCase() === repo.toLowerCase());
      if (same && out[same].seenAt >= own.seenAt) continue;
      if (same) delete out[same];
      out[repo] = own;
    }
    // At most 200 repositories (merged first, so old per-folder entries count once): the newest.
    const kept = Object.entries(out).sort((a, b) => b[1].seenAt - a[1].seenAt);
    return kept.length > 200 ? Object.fromEntries(kept.slice(0, 200)) : out;
  };
  const listeners = new Set();
  let cached = null;

  // Only known keys with allowed values; anything else is the default.
  function clean(saved) {
    const out = { ...DEFAULTS };
    if (!saved || typeof saved !== "object") return out;
    for (const key of Object.keys(DEFAULTS)) {
      const value = saved[key];
      if (key === "hours") {
        out.hours = cleanHours(value);
        continue;
      }
      if (key === "newThreadModel") {
        out.newThreadModel = cleanModel(value);
        continue;
      }
      if (key === "projects") {
        out.projects = cleanProjects(value);
        continue;
      }
      if (key === "intervalMinutes" || key === "otherIntervalMinutes") {
        if (isMinutes(value)) out[key] = value;
        continue;
      }
      if (CHOICES[key] ? CHOICES[key].includes(value) : typeof value === typeof DEFAULTS[key]) out[key] = value;
    }
    return out;
  }

  function read() {
    if (cached === null) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
      } catch {
        // unreadable: the defaults
      }
      cached = clean(saved);
    }
    return cached;
  }

  function changed(next) {
    cached = next === null ? null : clean(next);
    for (const listener of [...listeners]) listener();
  }

  globalThis.window?.addEventListener(CHANGE_EVENT, (event) => changed(event.detail));
  globalThis.window?.addEventListener("storage", (event) => event.key === STORAGE_KEY && changed(null));

  function write(value) {
    const next = clean(value);
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage full or blocked: still applies until the app reloads
    }
    if (globalThis.window) globalThis.window.dispatchEvent(new globalThis.CustomEvent(CHANGE_EVENT, { detail: next }));
    else changed(next);
  }

  // One repository's settings: `changes` with undefined to go back to a default.
  function setProject(repo, changes) {
    const projects = { ...read().projects };
    const key = Object.keys(projects).find((k) => k.toLowerCase() === String(repo).toLowerCase()) ?? repo;
    const entry = { ...(projects[key] ?? {}), ...changes, seenAt: Date.now() };
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    if (Object.keys(entry).length === 1) delete projects[key];
    else projects[key] = entry;
    write({ ...read(), projects });
  }

  // The repositories T3 has projects of now: their entries are kept (seen at most once a day),
  // the others go after 30 days.
  function touchProjects(repos, now = Date.now()) {
    const present = new Set(repos.map((repo) => String(repo).toLowerCase()));
    const projects = { ...read().projects };
    let dirty = false;
    for (const [key, entry] of Object.entries(projects)) {
      if (present.has(key.toLowerCase())) {
        if (now - entry.seenAt > 24 * 60 * 60 * 1000) {
          projects[key] = { ...entry, seenAt: now };
          dirty = true;
        }
      } else if (now - entry.seenAt > PROJECT_KEEP_MS) {
        delete projects[key];
        dirty = true;
      }
    }
    if (dirty) write({ ...read(), projects });
  }

  // A repository's own entry (any case), or null.
  function projectOf(repo, prefs = read()) {
    const key = Object.keys(prefs.projects ?? {}).find((k) => k.toLowerCase() === String(repo ?? "").toLowerCase());
    return key ? prefs.projects[key] : null;
  }

  return {
    DEFAULTS,
    CHOICES,
    parseMinutes,
    cleanModel,
    projectOf,
    setProject,
    touchProjects,
    get: read,
    set(changes) {
      write({ ...read(), ...changes });
    },
    // For React's useSyncExternalStore (get() returns the same object until something changes).
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
