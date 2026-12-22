// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids of planned mode (feature `agentPlannedMode`), in a module of their
 * own: the tool loader and the tool runner read them without loading the
 * workflow engine.
 *
 * @module services/agents/planToolIds
 */

/** The feature that turns planned mode on. */
export const PLANNED_MODE_FEATURE = 'agentPlannedMode';

/** Writes the whole plan: the first time in the chat, again to revise it in a step. */
export const PLAN_SET_TOOL_ID = 'plan_set';

/** Closes a step of the plan that is no longer needed. */
export const PLAN_CLOSE_STEP_TOOL_ID = 'plan_close_step';

/** Every tool of planned mode. */
export const PLAN_TOOL_IDS = Object.freeze([PLAN_SET_TOOL_ID, PLAN_CLOSE_STEP_TOOL_ID]);

/**
 * Whether the app is the chat of an agent whose owner approves each plan
 * before it runs (`fromAgent.js` sets it).
 *
 * @param {Object|null|undefined} app
 * @returns {boolean}
 */
export function waitsForPlanApproval(app) {
  return app?.plannedMode?.approvalRequired === true;
}
