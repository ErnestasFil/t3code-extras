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

test("Restart T3 Code: a primary button with a warning, then the main process is asked", async () => {
  const c = client();
  const { Dialog, setState, getState } = c.internals;
  const waiting = { status: "restart", current: "1.0.0", latest: "1.1.0", machine: "Mac", url: null };
  setState(waiting);
  const dialog = Dialog({ open: true, onOpenChange: () => {}, s: waiting });
  const buttons = elements(dialog).filter((e) => e.type?.name === "Button");
  assert.deepEqual(
    buttons.map((b) => b.props.children ?? b.props.variant),
    ["outline", "Restart T3 Code"],
    "Close stays as the secondary button",
  );
  assert.ok(
    elements(dialog).some((e) => /stops running agents/.test(e.props.children)),
    "warns first",
  );

  // Refused: the reason is shown and the button stays.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "there is no installed update waiting for a restart" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  await buttons[1].props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(getState().status, "restart");
  const refused = elements(Dialog({ open: true, onOpenChange: () => {}, s: getState() }));
  assert.ok(refused.some((e) => /Could not restart: there is no installed update/.test(e.props.children)));

  // Accepted: restarting, both buttons disabled until the app goes away.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ t3codeExtrasUpdate: 1, ...waiting, status: "restarting" }), {
      headers: { "content-type": "application/json" },
    });
  await c.internals.restartApp();
  assert.equal(getState().status, "restarting");
  const restarting = elements(Dialog({ open: true, onOpenChange: () => {}, s: getState() }));
  assert.ok(restarting.some((e) => e.props.children === "Restarting T3 Code…"));
  assert.ok(restarting.filter((e) => e.type?.name === "Button").every((b) => b.props.disabled));
});
