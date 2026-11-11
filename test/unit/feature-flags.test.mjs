import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createFeatureFlags } from "../../src/client/feature-flags.js";

const saved = { localStorage: globalThis.localStorage, window: globalThis.window };
afterEach(() => Object.assign(globalThis, saved));

function memoryStorage({ failWrites = false } = {}) {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (failWrites) throw new Error("quota exceeded");
      data.set(key, String(value));
    },
  };
}

// A window whose events reach every listener, like the app's window shared by all chunks.
function fakeWindow() {
  const listeners = new Map();
  return {
    addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    dispatchEvent: (event) => (listeners.get(event.type) ?? []).forEach((fn) => fn(event)),
  };
}

test("features are on by default; a switch persists and reaches every chunk", () => {
  globalThis.localStorage = memoryStorage();
  globalThis.window = fakeWindow();
  const usageChunk = createFeatureFlags();
  const settingsChunk = createFeatureFlags();
  let notified = 0;
  usageChunk.subscribe(() => notified++);
  assert.equal(usageChunk.isEnabled("usage-accounts"), true);
  settingsChunk.setEnabled("usage-accounts", false);
  assert.equal(usageChunk.isEnabled("usage-accounts"), false, "the other chunk sees it");
  assert.equal(notified, 1);
  assert.equal(createFeatureFlags().isEnabled("usage-accounts"), false, "saved for the next start");
});

test("a switch still applies when it cannot be saved", () => {
  globalThis.localStorage = memoryStorage({ failWrites: true });
  globalThis.window = fakeWindow();
  const flags = createFeatureFlags();
  flags.setEnabled("usage-ranges", false);
  assert.equal(flags.isEnabled("usage-ranges"), false);
});

test("an unreadable saved value means every feature is on", () => {
  globalThis.localStorage = { getItem: () => "{not json", setItem() {} };
  globalThis.window = undefined;
  assert.equal(createFeatureFlags().isEnabled("anything"), true);
});
