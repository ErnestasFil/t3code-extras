// Every feature t3code-extras can apply. See src/patcher.mjs for the interface.
import { quickActionsFeature } from "./quick-actions/index.mjs";
import { updateNoticeFeature, updateServiceFeature } from "./update-notice/index.mjs";
import { usageFeature } from "./usage/index.mjs";

export const features = [usageFeature, quickActionsFeature, updateServiceFeature, updateNoticeFeature];
