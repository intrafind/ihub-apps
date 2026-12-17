// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The id of the `delegate` tool and its row in the activity list, in a module
 * of their own: the tool loader and the activity display read them while the
 * config cache is still loading, and the tool's module reaches the run
 * service, which must not join that import graph.
 *
 * @module services/delegation/delegateToolIds
 */

/** The id of the tool. */
export const DELEGATE_TOOL_ID = 'delegate';

/** The row a `delegate` call makes in the chat's activity list (`tool/started.activityKind`). */
export const DELEGATE_ACTIVITY_KIND = 'delegate';

/**
 * Whether a tool definition is the shipped `delegate` tool (read in place,
 * `_shipped`), not a tool an admin named the same.
 *
 * @param {Object|null|undefined} toolDef
 * @returns {boolean}
 */
export function isDelegateTool(toolDef) {
  return Boolean(toolDef) && toolDef.id === DELEGATE_TOOL_ID && toolDef._shipped === true;
}
