// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the scheduled-work API lives. One constant per API, so the routes, the
 * rate limiter and every link the server writes into a response or a log use
 * the same path.
 *
 * `/api/scheduled-tasks` and `/api/admin/scheduled-tasks` were removed without a
 * redirect; see docs/releases/next/breaking-changes.md.
 *
 * @module services/scheduler/tasks/paths
 */

/** The caller's own schedules. */
export const SCHEDULES_API_PATH = '/api/schedules';

/** Every user's schedules, for admins. */
export const ADMIN_SCHEDULES_API_PATH = '/api/admin/schedules';

/** Schedules an administrator sets up for one or many users. */
export const ADMIN_SCHEDULE_ASSIGNMENTS_API_PATH = '/api/admin/schedule-assignments';
