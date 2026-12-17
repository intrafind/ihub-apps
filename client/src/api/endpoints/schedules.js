// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the scheduled-work API lives, relative to the API base (`/api`). Every
 * call to it starts from one of these, so a later move touches one line.
 */

/** The caller's own schedules: `/api/schedules`. */
export const SCHEDULES_PATH = '/schedules';

/** Every user's schedules, for admins: `/api/admin/schedules`. */
export const ADMIN_SCHEDULES_PATH = '/admin/schedules';

/** Schedules an administrator sets up for users: `/api/admin/schedule-assignments`. */
export const ADMIN_SCHEDULE_ASSIGNMENTS_PATH = '/admin/schedule-assignments';
