import { defineSnapshot } from "stitchkit/realtime";
import { activitySnapshot } from "./activity";

export const ACTIVITY_LIVE_ENTRIES = 60;
export const ACTIVITY_LIVE_CHANGES = 20;
/** Current service state and the newest entries, pushed after each change. */
export const activityLive = defineSnapshot("/ws/activity", activitySnapshot, 512 * 1024);
