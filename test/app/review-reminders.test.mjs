// Review reminders against the real T3 Code Nightly sidebar chunk and desktop main process
// (skipped without the app). Only copies are read; nothing is written to an installed app.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReviewRemindersPatch,
  buildReviewServicePatch,
  reviewRemindersFeature,
  reviewServiceFeature,
} from "../../src/features/review-reminders/index.mjs";
import { buildUpdateNoticePatch, buildUpdateServicePatch } from "../../src/features/update-notice/index.mjs";
import { planReviewReminders } from "../../src/features/review-reminders/locate.mjs";
import { archive, skipWithoutApp } from "../helpers/t3-app.mjs";
import { renameAll } from "../helpers/rename.mjs";

const sidebar = archive ? archive.readText(reviewRemindersFeature.findTarget(archive)) : "";
const mainProcess = archive ? archive.readText(reviewServiceFeature.findTarget(archive)) : "";

test("the sidebar's anchors are found and the self-test passes", skipWithoutApp, async () => {
  const { plan, report } = await buildReviewRemindersPatch(sidebar);
  for (const key of ["useNewThread", "useRouter", "draftStore", "toasts", "ProjectIcon", "ReactDOM"])
    assert.ok(plan.bindings[key], `${key} found`);
  assert.ok(plan.bindings.mutation, "T3's pull request checkout (preparePullRequestThread) can be made");
  for (const line of ["section: ok", "open and new thread: ok", "pop-ups: ok", "states and switch: ok"])
    assert.ok(report.includes(line), report.join("\n"));
  assert.ok(!report.some((line) => line.startsWith("without")), report.join("\n"));
});

test("the section goes under Search, before the thread list", skipWithoutApp, async () => {
  const { code } = await buildReviewRemindersPatch(sidebar);
  assert.match(
    code,
    /fixedHeader:\(0,[\w$]+\.jsx\)\([\w$]+,\{className:`z-\[1\]`,children:[\s\S]{0,4000}?children:\(0,([\w$]+)\.jsxs\)\(\1\.Fragment,\{children:\[\(0,\1\.jsx\)\(__t3xReviews\.Section,\{projects:[\w$]+,threads:[\w$]+\}\),[\w$]+\]\}\)/,
  );
});

test("the same chunk also takes the update notice, in either order", skipWithoutApp, async () => {
  const notice = await buildUpdateNoticePatch(sidebar);
  const both = await buildReviewRemindersPatch(notice.code);
  assert.ok(both.code.includes("__t3xUpdateNotice") && both.code.includes("__t3xReviews"));
});

test(
  "the main process's handler is wrapped, also over the update service; the self-test passes",
  skipWithoutApp,
  async () => {
    assert.equal(reviewServiceFeature.findTarget(archive), "apps/desktop/dist-electron/main.cjs");
    const { report } = await buildReviewServicePatch(mainProcess);
    assert.ok(report.includes("check: ok") && report.includes("rate limit: ok"), report.join("\n"));
    const updated = await buildUpdateServicePatch(mainProcess, { version: "1.0.0" });
    const both = await buildReviewServicePatch(updated.code);
    assert.match(both.code, /__t3xReviewService\.protocolHandler\(__t3xUpdateService\.protocolHandler\(/);
  },
);

test("a future build with every identifier renamed is still patched", skipWithoutApp, async () => {
  const renamed = renameAll(sidebar);
  const { plan } = await buildReviewRemindersPatch(renamed);
  assert.notEqual(plan.bindings.useNewThread, planReviewReminders(sidebar).bindings.useNewThread);
  assert.ok(plan.bindings.mutation);
});

test(
  "T3's checkout options, terminal metadata and rename are found; the thread waits for setup",
  skipWithoutApp,
  async () => {
    const { plan, report, code } = await buildReviewRemindersPatch(sidebar, { archive });
    assert.ok(plan.bindings.checkout, report.join("\n"));
    assert.ok(plan.bindings.setupWatch, report.join("\n"));
    assert.ok(plan.bindings.threadCommands, "T3's Rename thread (X.updateMetadata) found");
    for (const line of [
      "checkout: T3's scheduler, concurrency and onSettled",
      "setup: the thread opens when its setup script is done",
      "title: a new thread is named after the pull request",
    ])
      assert.ok(report.includes(line), report.join("\n"));
    assert.match(code, /[\w$]+ as __t3xRrRegistry[,}]/);
    assert.match(code, /[\w$]+ as __t3xRrTerminals[,}]/);
  },
);
