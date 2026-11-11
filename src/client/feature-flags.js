// On/off switches for the features, shared by every patched chunk of the app.
//
// This function runs inside T3 Code (its source is injected with Function.prototype.toString), so it
// must be self-contained: no imports, no references to anything outside it.
//
// The switches live in localStorage, which every window of the app shares and which survives app
// updates. A missing entry means "on". Each patched chunk has its own copy of this code; a change is
// announced to all of them with a window event that carries the new switches (so it applies even if
// saving failed), and arrives from other windows through the "storage" event.
export function createFeatureFlags() {
  const STORAGE_KEY = "t3code-extras:features:v1";
  const CHANGE_EVENT = "t3code-extras:features-changed";
  const listeners = new Set();
  let cached = null;

  function read() {
    if (cached === null) {
      let saved = null;
      try {
        saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
      } catch {
        // Unreadable value: treat every feature as on.
      }
      cached = saved !== null && typeof saved === "object" ? saved : {};
    }
    return cached;
  }

  function changed(next) {
    cached = next;
    for (const listener of [...listeners]) listener();
  }

  globalThis.window?.addEventListener(CHANGE_EVENT, (event) => changed(event.detail));
  globalThis.window?.addEventListener("storage", (event) => event.key === STORAGE_KEY && changed(null));

  return {
    isEnabled: (featureId) => read()[featureId] !== false,

    setEnabled(featureId, enabled) {
      const next = { ...read(), [featureId]: Boolean(enabled) };
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage full or blocked: the switch still applies until the app reloads.
      }
      if (globalThis.window)
        globalThis.window.dispatchEvent(new globalThis.CustomEvent(CHANGE_EVENT, { detail: next }));
      else changed(next);
    },

    // For React's useSyncExternalStore: subscribe(listener) -> unsubscribe.
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
