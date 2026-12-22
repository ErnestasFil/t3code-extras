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
import { buildSetupLockPatch, reviewSetupLockFeature } from "../../src/features/review-reminders/setup-lock.mjs";
import { buildQuickActionsPatch, quickActionsFeature } from "../../src/features/quick-actions/index.mjs";
import {
  buildDraftHeaderTitlePatch,
  reviewDraftTitleFeature,
} from "../../src/features/review-reminders/draft-title.mjs";

const sidebar = archive ? archive.readText(reviewRemindersFeature.findTarget(archive)) : "";
const mainProcess = archive ? archive.readText(reviewServiceFeature.findTarget(archive)) : "";

test("the sidebar's anchors are found and the self-test passes", skipWithoutApp, async () => {
  const { plan, report, warnings } = await buildReviewRemindersPatch(sidebar, { archive });
  assert.deepEqual(warnings, []);
  for (const key of ["useNewThread", "useRouter", "draftStore", "toasts", "ProjectIcon", "ReactDOM"])
    assert.ok(plan.bindings[key], `${key} found`);
  assert.ok(plan.bindings.mutation, "T3's pull request checkout (preparePullRequestThread) can be made");
  for (const line of ["section: ok", "open and new thread: ok", "pop-ups: ok", "states and switch: ok"])
    assert.ok(report.includes(line), report.join("\n"));
  assert.ok(!report.some((line) => line.startsWith("without")), report.join("\n"));
});

test("the section goes under Search, before the thread list", skipWithoutApp, async () => {
  const { code } = await buildReviewRemindersPatch(sidebar);
  // The sidebar's scroll area: T3's search header as its fixed header (inline in older builds,
  // a memoised variable from 0.1.17 build 6399 on), and the section first in its children.
  const area =
    /fixedHeader:(?:\(0,[\w$]+\.jsx\)\([\w$]+,\{className:`z-\[1\]`,children:[\s\S]{0,4000}?|([\w$]+),)children:\(0,([\w$]+)\.jsxs\)\(\2\.Fragment,\{children:\[\(0,\2\.jsx\)\(__t3xReviews\.Section,\{projects:[\w$]+,threads:[\w$]+\}\),[\w$]+\]\}\)/;
  const found = code.match(area);
  assert.ok(found, "the section is the first child of the scroll area with the fixed header");
  // A header kept in a variable is still T3's fixed header container (z-[1]; its children are
  // the search bar, itself a variable in build 6399).
  if (found[1]) {
    const name = found[1].replace(/\$/g, "\\$");
    const header = new RegExp(`[,;\\s(]${name}=\\(0,[\\w$]+\\.jsx\\)\\([\\w$]+,\\{className:\`z-\\[1\\]\``);
    assert.match(code, header, `fixedHeader ${found[1]} is T3's fixed header`);
  }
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
  const { plan } = await buildReviewRemindersPatch(renamed, { archive });
  assert.notEqual(plan.bindings.useNewThread, planReviewReminders(sidebar).bindings.useNewThread);
  assert.ok(plan.bindings.mutation);
});

test(
  "T3's checkout options, terminal metadata and rename are found; the thread is locked during setup",
  skipWithoutApp,
  async () => {
    const { plan, report, code } = await buildReviewRemindersPatch(sidebar, { archive });
    assert.ok(plan.bindings.checkout, report.join("\n"));
    assert.ok(plan.bindings.setupWatch, report.join("\n"));
    assert.ok(plan.bindings.threadCommands, "T3's Rename thread (X.updateMetadata) found");
    for (const line of [
      "checkout: T3's scheduler, concurrency and onSettled",
      "setup: the new thread is locked until its setup script is done",
      "title: a new thread is named after the pull request",
    ])
      assert.ok(report.includes(line), report.join("\n"));
    assert.match(code, /[\w$]+ as __t3xRrRegistry[,}]/);
    assert.match(code, /[\w$]+ as __t3xRrTerminals[,}]/);
  },
);

test(
  "the composer's setup lock: T3's worktree-setup hook, the banners and the voice state, also after Quick actions",
  skipWithoutApp,
  async () => {
    const target = reviewSetupLockFeature.findTarget(archive);
    assert.equal(target, quickActionsFeature.findTarget(archive), "the chat chunk, which Quick actions patches too");
    const chat = archive.readText(target);
    for (const source of [chat, (await buildQuickActionsPatch(chat)).code, renameAll(chat)]) {
      const { plan, report, code } = await buildSetupLockPatch(source);
      assert.ok(plan.voice, report.join("\n"));
      assert.deepEqual(report, ["emitted code: 3 call sites wrapped", "lock: ok"]);
      assert.match(code, /bannerItems:__t3xSetupLock\.banners\(/);
    }
  },
);

test(
  "a draft made from a row shows the pull request's title (draft row, chat header) and gets the provider chosen in Labs",
  skipWithoutApp,
  async () => {
    for (const source of [sidebar, renameAll(sidebar)]) {
      const { plan, report, code } = await buildReviewRemindersPatch(source, { archive });
      assert.ok(plan.draftRow, report.join("\n"));
      assert.ok(report.includes("draft: shows the pull request's title"), report.join("\n"));
      assert.ok(plan.bindings.providers, "T3's provider instances (for the new thread's provider)");
      assert.ok(report.includes("provider: a new thread gets the one chosen in Labs"), report.join("\n"));
      assert.match(code, /=__t3xReviews\.useDraftTitle\([\p{ID_Continue}$]+,[\p{ID_Continue}$]+\)/u);
      assert.match(code, /globalThis\.__t3xReviewDraftTitle=__t3xReviews\.draftTitle;/);
    }
    const builder = archive.readText(reviewDraftTitleFeature.findTarget(archive));
    for (const source of [builder, renameAll(builder)]) {
      const { report, code } = await buildDraftHeaderTitlePatch(source);
      assert.deepEqual(report, ["header: a draft from a row shows the pull request's title"]);
      assert.match(
        code,
        /title:\(globalThis\.__t3xReviewDraftTitle\?\.\([\p{ID_Continue}$]+\.environmentId,[\p{ID_Continue}$]+\)\?\?/u,
      );
    }
  },
);
