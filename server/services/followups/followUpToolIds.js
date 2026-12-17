// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids of the follow-up tools, in a module of their own: the tool loader
 * and the taint gate read them, and the tools' module reaches the chat
 * repository and the event queue, which must not join their import graphs.
 *
 * @module services/followups/followUpToolIds
 */

/** Schedules a follow-up in the chat. */
export const SCHEDULE_FOLLOWUP_TOOL_ID = 'schedule_followup';

/** Cancels a pending follow-up of the chat. */
export const CANCEL_FOLLOWUP_TOOL_ID = 'cancel_followup';

/** Tells the user something, from a run a follow-up woke. */
export const NOTIFY_USER_TOOL_ID = 'notify_user';

/** Every follow-up tool. */
export const FOLLOWUP_TOOL_IDS = Object.freeze([
  SCHEDULE_FOLLOWUP_TOOL_ID,
  CANCEL_FOLLOWUP_TOOL_ID,
  NOTIFY_USER_TOOL_ID
]);

/**
 * Whether a tool definition is one of the shipped follow-up tools (read in
 * place, `_shipped`), not a tool an admin named the same.
 *
 * @param {Object|null|undefined} toolDef
 * @returns {boolean}
 */
export function isFollowUpTool(toolDef) {
  return Boolean(toolDef) && FOLLOWUP_TOOL_IDS.includes(toolDef.id) && toolDef._shipped === true;
}

/**
 * Whether a tool definition schedules work that wakes the chat later without
 * a person: a call of it in a tainted run needs a person's approval
 * (`run/seams/taintGate.js`).
 *
 * @param {Object|null|undefined} toolDef
 * @returns {boolean}
 */
export function wakesChatLater(toolDef) {
  return isFollowUpTool(toolDef) && toolDef.wakesChat === true;
}
