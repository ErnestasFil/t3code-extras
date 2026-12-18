// Every feature t3code-extras can apply. See src/patcher.mjs for the interface.
import { quickActionsFeature, quickActionsSectionFeature } from "./quick-actions/index.mjs";
import { updateNoticeFeature, updateServiceFeature } from "./update-notice/index.mjs";
import { reviewRemindersFeature, reviewServiceFeature } from "./review-reminders/index.mjs";
import { reviewSetupLockFeature } from "./review-reminders/setup-lock.mjs";
import { reviewDraftTitleFeature } from "./review-reminders/draft-title.mjs";
import { settingsFeature } from "./settings/index.mjs";
import { usageFeature } from "./usage/index.mjs";

// Settings comes last: its switches show which of the others were applied. The Quick actions
// section comes before Quick actions, which gives the block that section when it was applied. The
// setup lock patches the chat chunk after Quick actions; the draft title patches the chunk with
// T3's builder of a draft's thread (its chat header).
export const features = [
  usageFeature,
  quickActionsSectionFeature,
  quickActionsFeature,
  updateServiceFeature,
  updateNoticeFeature,
  reviewServiceFeature,
  reviewRemindersFeature,
  reviewSetupLockFeature,
  reviewDraftTitleFeature,
  settingsFeature,
];
