// Every feature t3code-extras can apply. See src/patcher.mjs for the interface.
import {
  quickActionsFeature,
  quickActionsSectionFeature,
  quickActionsVisibilityFeature,
} from "./quick-actions/index.mjs";
import { updateNoticeFeature, updateServiceFeature } from "./update-notice/index.mjs";
import { reviewRemindersFeature, reviewServiceFeature } from "./review-reminders/index.mjs";
import { reviewSetupLockFeature } from "./review-reminders/setup-lock.mjs";
import { reviewDraftTitleFeature } from "./review-reminders/draft-title.mjs";
import { newBranchFeature, newBranchServiceFeature } from "./new-branch/index.mjs";
import { pinnedDragFeature } from "./pinned-drag/index.mjs";
import { settingsFeature, settingsNavigationFeature, settingsRouteFeature } from "./settings/index.mjs";
import { usageFeature } from "./usage/index.mjs";
import { usageProjectsFeature, usageProjectsServiceFeature } from "./usage-projects/index.mjs";

// Settings comes last: its switches show which of the others were applied. Before it, the settings
// route (main chunk) and then the Settings sidebar entry (layout chunk, only with the route): with
// both, the extras get a page of their own instead of a place on the Labs page. The Quick actions
// section comes before Quick actions, which gives the block that section when it was applied, and its
// item in the Show in thread details menu right after the section (same file). The
// setup lock patches the chat chunk after Quick actions; the draft title patches the chunk with
// T3's builder of a draft's thread (its chat header). New branch patches the main process and the sidebar's
// chunk after Review reminders, whose wait for a setup script it uses. Dragging pinned threads patches the sidebar's
// chunk after Review reminders. Usage by project patches the Usage page right after Usage.
export const features = [
  usageFeature,
  usageProjectsFeature,
  usageProjectsServiceFeature,
  quickActionsSectionFeature,
  quickActionsVisibilityFeature,
  quickActionsFeature,
  updateServiceFeature,
  updateNoticeFeature,
  reviewServiceFeature,
  reviewRemindersFeature,
  reviewSetupLockFeature,
  reviewDraftTitleFeature,
  newBranchServiceFeature,
  newBranchFeature,
  pinnedDragFeature,
  settingsRouteFeature,
  settingsNavigationFeature,
  settingsFeature,
];
