// Every feature t3code-extras can apply. See src/patcher.mjs for the interface.
import { quickActionsFeature } from "./quick-actions/index.mjs";
import { updateNoticeFeature, updateServiceFeature } from "./update-notice/index.mjs";
import { reviewRemindersFeature, reviewServiceFeature } from "./review-reminders/index.mjs";
import { settingsFeature } from "./settings/index.mjs";
import { usageFeature } from "./usage/index.mjs";

// Settings comes last: its switches show which of the others were applied.
export const features = [
  usageFeature,
  quickActionsFeature,
  updateServiceFeature,
  updateNoticeFeature,
  reviewServiceFeature,
  reviewRemindersFeature,
  settingsFeature,
];
