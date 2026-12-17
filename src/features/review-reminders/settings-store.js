// The choices of "Review reminders" (Settings > Labs > T3 Code Extras), shared by the sidebar and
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
    popups: true,
    popupsReviews: true,
    popupsMine: true,
    warnMinutes: 60, // the amber threshold
    intervalMinutes: 5, // how often GitHub is checked
  };
  const CHOICES = {
    style: ["stripe", "deadline", "pill", "bar"],
    team: ["rows", "folded", "hide"],
    warnMinutes: [15, 30, 60, 120, 240],
    intervalMinutes: [1, 2, 5],
  };
  const listeners = new Set();
  let cached = null;

  // Only known keys with allowed values; anything else is the default.
  function clean(saved) {
    const out = { ...DEFAULTS };
    if (!saved || typeof saved !== "object") return out;
    for (const key of Object.keys(DEFAULTS)) {
      const value = saved[key];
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

  return {
    DEFAULTS,
    CHOICES,
    get: read,
    set(changes) {
      const next = clean({ ...read(), ...changes });
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // storage full or blocked: still applies until the app reloads
      }
      if (globalThis.window)
        globalThis.window.dispatchEvent(new globalThis.CustomEvent(CHANGE_EVENT, { detail: next }));
      else changed(next);
    },
    // For React's useSyncExternalStore (get() returns the same object until something changes).
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
