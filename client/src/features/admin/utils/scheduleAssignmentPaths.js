// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Admin → Scheduled Tasks. */
export const ADMIN_SCHEDULED_TASKS_PAGE = '/admin/scheduled-tasks';

/**
 * Admin page of a task set up for users.
 *
 * @param {string} [assignmentId] - Left out for a new one.
 * @returns {string}
 */
export function assignmentEditPath(assignmentId) {
  return `${ADMIN_SCHEDULED_TASKS_PAGE}/assigned/${encodeURIComponent(assignmentId || 'new')}`;
}
