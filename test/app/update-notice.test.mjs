// The update notice against the real T3 Code Nightly sidebar chunk and desktop main process
// (skipped without the app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildUpdateNoticePatch,
  buildUpdateServicePatch,
  updateNoticeFeature,
  updateServiceFeature,
} from "../../src/features/update-notice/index.mjs";
import { CLIENT, planUpdateNotice } from "../../src/features/update-notice/locate.mjs";
import { elements, pageStubs } from "../../src/features/update-notice/selftest.mjs";
import { evaluatePrelude } from "../../src/features/emitted-code.mjs";
import { CLIENT_ASSETS } from "../../src/features/assets.mjs";
import { REPOSITORY } from "../../src/repository.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const sidebar = archive ? archive.readText(updateNoticeFeature.findTarget(archive)) : "";
const mainProcess = archive ? archive.readText(updateServiceFeature.findTarget(archive)) : "";

test(
  "T3's update item, icon, tooltip, alert dialog and button are found; the self-test passes",
  skipWithoutApp,
  async () => {
    const { plan, report } = await buildUpdateNoticePatch(sidebar);
    assert.ok(plan.bindings.Tooltip, "T3's tooltip is reused");
    assert.equal(Object.keys(plan.bindings.Dialog).length, 7);
    assert.ok(report.includes("indicator and dialog: ok"), report.join("\n"));
    assert.ok(report.includes("opened from the extras settings: ok"), report.join("\n"));
  },
);

test("the indicator is the child right after T3's own update item", skipWithoutApp, async () => {
  const { code } = await buildUpdateNoticePatch(sidebar);
  assert.match(
    code,
    /\.Fragment,\{children:\[[\w$]+,[\w$]+,\(0,[\w$]+\.jsx\)\(__t3xUpdateNotice\.Indicator,\{\}\),[\w$]+\]\}/,
  );
});

test("the main process's app protocol handler is wrapped; the self-test passes", skipWithoutApp, async () => {
  assert.equal(updateServiceFeature.findTarget(archive), "apps/desktop/dist-electron/main.cjs");
  const { report } = await buildUpdateServicePatch(mainProcess, { version: "1.0.0" });
  assert.ok(report.includes("T3 Code's app protocol: ok"), report.join("\n"));
});

test("T3's way to its own update is found by every clue, in the sidebar and in its menu", skipWithoutApp, async () => {
  const notes = [];
  const { plan, report, warnings } = await buildUpdateNoticePatch(sidebar, { notes });
  assert.deepEqual([plan.t3UpdateOff, warnings, notes], [null, [], []]);
  assert.ok(plan.t3Update.install && plan.t3Update.confirm && plan.t3Update.toasts);
  assert.ok(report.includes("before a T3 Code update: ok"), report.join("\n"));
  const service = await buildUpdateServicePatch(mainProcess, { version: "1.0.0", notes });
  assert.deepEqual([service.plan.menuOff, service.warnings, notes], [null, [], []]);
  assert.match(service.code, /detail: ?__t3xUpdateService\.installDetail\(/);
});

test("every class of the question before a T3 Code update is in T3's stylesheet", skipWithoutApp, async () => {
  const css = archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => archive.readText(`${CLIENT_ASSETS}/${name}`))
    .join("\n");
  const { code, plan } = await buildUpdateNoticePatch(sidebar);
  const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
  const verdict = { state: "wait", build: "7140", installed: "2.4.0", lost: ["Quick actions"] };
  const classes = new Set(
    elements(client.internals.QuestionDialog({ verdict }))
      .flatMap((e) => (e.props.className ?? "").split(" "))
      .filter((name) => name && !name.startsWith("t3x-")),
  );
  assert.ok(classes.size > 3);
  for (const name of classes) assert.ok(css.includes(`.${name.replace(/[^\w-]/g, "\\$&")}`), name);
});

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const renamed = renameAll(sidebar);
  const { plan, warnings } = await buildUpdateNoticePatch(renamed);
  assert.deepEqual(warnings, []);
  assert.notEqual(plan.bindings.Icon, planUpdateNotice(sidebar).bindings.Icon);
});

test("every class of What's new and the tooltip's peek is in T3's stylesheet", skipWithoutApp, async () => {
  const css = archive
    .list(CLIENT_ASSETS)
    .filter((name) => name.endsWith(".css"))
    .map((name) => archive.readText(`${CLIENT_ASSETS}/${name}`))
    .join("\n");
  const { code, plan } = await buildUpdateNoticePatch(sidebar);
  const client = evaluatePrelude(code, CLIENT, pageStubs(plan.bindings));
  const notes = [
    {
      version: "9.1.0",
      url: `https://github.com/${REPOSITORY}/releases/tag/v9.1.0`,
      publishedAt: "2026-01-02T03:04:05Z",
      body: "## What's new\n\n- Demo: a made-up change with `code` and **bold** (#1)\n\n### Fixes\n\n- Demo fix\n\nA paragraph.",
    },
    { version: "9.0.1", url: `https://github.com/${REPOSITORY}/releases/tag/v9.0.1`, publishedAt: null, body: "" },
  ];
  const s = {
    status: "available",
    current: "9.0.0",
    latest: "9.1.0",
    machine: "Demo Mac",
    url: notes[0].url,
    releases: `https://github.com/${REPOSITORY}/releases/`,
    notes,
  };
  const { WhatsNew, Peek } = client.internals;
  const classes = new Set(
    elements([WhatsNew({ s }), Peek({ s, tooltip: "x" })]).flatMap((e) => String(e.props.className ?? "").split(/\s+/)),
  );
  classes.delete("");
  assert.ok(classes.has("list-disc") && classes.has("overflow-y-auto"), "the notes are rendered");
  const escape = (name) => name.replace(/[[\]/.:%()#,]/g, (c) => `\\${c}`);
  const missing = [...classes].filter((name) => !css.includes(`.${escape(name)}`));
  assert.deepEqual(missing, []);
});
