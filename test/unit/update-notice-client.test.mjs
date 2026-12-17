// The update notice's sidebar client (src/features/update-notice/client.js) with stand-ins for React
// and T3's components.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { REPOSITORY } from "../../src/repository.mjs";
import { createUpdateNoticeClient } from "../../src/features/update-notice/client.js";
import { elements, fakeReact } from "../../src/features/update-notice/selftest.mjs";

const jsx = (type, props) => ({ type, props });
const part = (name) => Object.defineProperty(function () {}, "name", { value: name });
const page = () => ({
  jsx,
  jsxs: jsx,
  React: fakeReact,
  Item: part("Item"),
  Icon: part("Icon"),
  Button: part("Button"),
  Dialog: Object.fromEntries(
    ["Root", "Popup", "Header", "Footer", "Title", "Description", "Close"].map((n) => [n, part(n)]),
  ),
  Tooltip: null,
});
const flags = { isEnabled: () => true, subscribe: () => () => {} };
const client = () => createUpdateNoticeClient(page, flags, { repository: REPOSITORY });

const savedFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = savedFetch));

test("one poll however many indicators are mounted; it stops with the last one", () => {
  globalThis.fetch = async () => new Response("", { status: 404 });
  const { start, stop, isPolling } = client().internals;
  start();
  start();
  stop();
  assert.equal(isPolling(), true, "one indicator is still mounted");
  stop();
  assert.equal(isPolling(), false);
  stop();
  start();
  assert.equal(isPolling(), true, "an extra stop doesn't break the next mount");
  stop();
});

test("only this repository's release pages are linked", () => {
  const { Dialog } = client().internals;
  const link = (url) => {
    const s = { status: "available", current: "1.0.0", latest: "1.1.0", machine: "Mac", url };
    return elements(Dialog({ open: true, onOpenChange: () => {}, s })).find((e) => e.type === "a")?.props.href ?? null;
  };
  const good = `https://github.com/${REPOSITORY}/releases/tag/v1.1.0`;
  assert.equal(link(good), good);
  for (const url of ["https://example.com/", `https://github.com/${REPOSITORY}-fake/x`, "javascript:alert(1)", null])
    assert.equal(link(url), null, String(url));
});
