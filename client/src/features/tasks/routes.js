// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pages of scheduled work. They moved from `/tasks` to `/scheduled`; the
 * old paths redirect (see LegacyTasksRedirect), so bookmarks and links in old
 * chats keep working.
 */

/** The list of the viewer's scheduled tasks. */
export const SCHEDULED_PATH = '/scheduled';

/** Where a new scheduled task is created. */
export const NEW_SCHEDULED_TASK_PATH = `${SCHEDULED_PATH}/new`;

/**
 * Where a scheduled task that runs an agent is created.
 *
 * @param {string} agentId
 */
export const newAgentTaskPath = agentId =>
  `${NEW_SCHEDULED_TASK_PATH}?agent=${encodeURIComponent(agentId)}`;

/** The pages lived here before; every path below it redirects. */
export const LEGACY_TASKS_PATH = '/tasks';

/** @param {string} taskId */
export const scheduledTaskPath = taskId => `${SCHEDULED_PATH}/${encodeURIComponent(taskId)}`;

/** @param {string} taskId */
export const scheduledTaskEditPath = taskId => `${scheduledTaskPath(taskId)}/edit`;

/**
 * Where an old `/tasks...` path lives now, with its query and hash kept.
 *
 * @param {string} pathname - Router pathname, e.g. `/tasks/abc/edit`.
 * @param {string} [search]
 * @param {string} [hash]
 * @returns {string}
 */
export function scheduledPathFromLegacy(pathname, search = '', hash = '') {
  const rest = pathname.startsWith(LEGACY_TASKS_PATH)
    ? pathname.slice(LEGACY_TASKS_PATH.length)
    : '';
  return `${SCHEDULED_PATH}${rest.startsWith('/') || rest === '' ? rest : ''}${search}${hash}`;
}
