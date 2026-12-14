// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids and title of a sub-agent, derived from the call that starts it, in
 * a module without iHub imports: the chat's seams name the sub-agent on
 * `tool/started` before it starts (`chat/chatSeams.js`), and the call itself
 * (`childRun.js`) gives it the same ids.
 *
 * @module services/delegation/childRunIds
 */

import { createHash } from 'node:crypto';

/**
 * The run id of the child of one call: the same for every attempt of the call.
 *
 * @param {string} parentRunId
 * @param {string} callId
 * @returns {string}
 */
export function childRunIdOf(parentRunId, callId) {
  const digest = createHash('sha256')
    .update(`${parentRunId}\u0000${callId}`)
    .digest('hex')
    .slice(0, 32);
  return `subagent-${digest}`;
}

/** The chat id of a child's hidden chat. */
export function childChatIdOf(childRunId) {
  return `sub-${String(childRunId).replace(/^subagent-/, '')}`;
}

/** A task as compared with earlier ones: lower case, white space collapsed. */
export function normalizedTask(task) {
  return String(task ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A short title of a task, for the activity list and the hidden chat. */
export function titleOfTask(task) {
  const line = String(task ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
