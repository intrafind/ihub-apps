// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import { createFileApi } from '../utils/fileApi';
import { ADMIN_SCHEDULE_ASSIGNMENTS_PATH, SCHEDULES_PATH } from './schedules';

/**
 * Scheduled tasks (`/api/schedules/*`) — the caller's own tasks, their
 * runs, the schedule preview and the unseen-run notifications.
 *
 * Nothing here is cached: a task list changes whenever a run finishes, and a
 * stale one would show a run as still going. The routes answer `503
 * SCHEDULED_TASKS_UNAVAILABLE` when the feature is off, so callers gate on
 * `platformConfig.scheduledTasks.enabled` rather than probing.
 */

const base = SCHEDULES_PATH;
const task = id => `${base}/${encodeURIComponent(id)}`;
const call = fn => handleApiResponse(fn, null, null);

/** The browser's IANA timezone, the default for a new schedule. */
export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** @returns {Promise<{items: Object[], nextCursor: null, limits: Object, canCreate: boolean}>} */
export const fetchScheduledTasks = () => call(() => apiClient.get(base));

/** The caller's tasks that run as one agent. @returns {Promise<{items: Object[]}>} */
export const fetchScheduledTasksOfAgent = agentId =>
  call(() => apiClient.get(base, { params: { agentId } }));

/** @returns {Promise<Object>} */
export const fetchScheduledTask = taskId => call(() => apiClient.get(task(taskId)));

/**
 * Create a task.
 *
 * @param {Object} body - Task fields; `proposalId` when it came from a chat card.
 * @returns {Promise<Object>}
 */
export const createScheduledTask = body =>
  call(() => apiClient.post(base, { timezone: browserTimezone(), ...body }));

/** Edit a task (absent fields keep their value). */
export const updateScheduledTask = (taskId, body) =>
  call(() => apiClient.put(task(taskId), { timezone: browserTimezone(), ...body }));

/** Delete a task, optionally with its run chats. */
export const deleteScheduledTask = (taskId, { deleteChats = false } = {}) =>
  call(() => apiClient.delete(task(taskId), { params: deleteChats ? { deleteChats: 1 } : {} }));

export const runScheduledTaskNow = taskId => call(() => apiClient.post(`${task(taskId)}/_run`));
export const pauseScheduledTask = taskId => call(() => apiClient.post(`${task(taskId)}/_pause`));
export const resumeScheduledTask = taskId => call(() => apiClient.post(`${task(taskId)}/_resume`));
export const duplicateScheduledTask = taskId =>
  call(() => apiClient.post(`${task(taskId)}/_duplicate`));

/** A page of runs, newest first. */
export const fetchScheduledTaskRuns = (taskId, { limit = 20, cursor = null } = {}) =>
  call(() =>
    apiClient.get(`${task(taskId)}/runs`, { params: { limit, ...(cursor ? { cursor } : {}) } })
  );

export const fetchScheduledTaskRun = (taskId, runId) =>
  call(() => apiClient.get(`${task(taskId)}/runs/${encodeURIComponent(runId)}`));

/**
 * Delete finished runs (and by default their chats): the listed runs one by one
 * (`DELETE …/runs/:runId`), or every finished run (`DELETE …/runs`) with `all`.
 *
 * @param {string} taskId
 * @param {{runIds?: string[], all?: boolean, deleteChats?: boolean}} selection
 * @returns {Promise<{deleted: number, chatsDeleted: number, skipped: number}>}
 */
export const deleteScheduledTaskRuns = (taskId, selection) =>
  call(async () => {
    const params = selection?.deleteChats === false ? { deleteChats: 0 } : {};
    if (selection?.all) return apiClient.delete(`${task(taskId)}/runs`, { params });
    const total = { deleted: 0, chatsDeleted: 0, skipped: 0 };
    for (const runId of selection?.runIds || []) {
      const { data } = await apiClient.delete(`${task(taskId)}/runs/${encodeURIComponent(runId)}`, {
        params
      });
      for (const key of Object.keys(total)) total[key] += data?.[key] || 0;
    }
    return { data: total };
  });

export const cancelScheduledTaskRun = (taskId, runId) =>
  call(() => apiClient.post(`${task(taskId)}/runs/${encodeURIComponent(runId)}/_cancel`));

/**
 * The notes a task keeps between runs, with their version and the limits.
 * Readable while memory is switched off: the notes are kept.
 *
 * @param {string} taskId
 * @returns {Promise<{enabled: boolean, platformEnabled: boolean, body: string, version: number,
 *   chars: number, maxChars: number, updatedAt: string|null, updatedBy: string|null}>}
 */
export const fetchScheduledTaskMemory = taskId =>
  call(() => apiClient.get(`${task(taskId)}/memory`));

/**
 * Replace a task's notes. A stale `expectedVersion` is a 409 `VERSION_CONFLICT`,
 * notes over the limit a 400 `MEMORY_TOO_LONG`.
 *
 * @param {string} taskId
 * @param {{content: string, expectedVersion?: number}} payload
 * @returns {Promise<{version: number, chars: number, updatedAt: string}>}
 */
export const writeScheduledTaskMemory = (taskId, { content, expectedVersion }) =>
  call(() => apiClient.put(`${task(taskId)}/memory`, { content, expectedVersion }));

/**
 * Clear a task's notes.
 *
 * @param {string} taskId
 * @returns {Promise<{version: number}>}
 */
export const deleteScheduledTaskMemory = taskId =>
  call(() => apiClient.delete(`${task(taskId)}/memory`));

/**
 * Answer the approval a run waits for.
 *
 * @param {string} taskId
 * @param {string} runId
 * @param {{decision: 'approve'|'reject', alwaysAllow?: boolean}} answer
 */
export const answerScheduledTaskApproval = (taskId, runId, answer) =>
  call(() => apiClient.post(`${task(taskId)}/runs/${encodeURIComponent(runId)}/approval`, answer));

/**
 * Add a webhook to a task that runs as an agent with its own identity
 * (admins only). The secret is in this answer and never again.
 *
 * @param {string} taskId
 * @returns {Promise<{webhook: {id: string, createdAt: string}, secret: string}>}
 */
export const createScheduledTaskWebhook = taskId =>
  call(() => apiClient.post(`${task(taskId)}/webhooks`));

/**
 * Replace the secret of a task's webhook; calls signed with the old one are refused.
 *
 * @param {string} taskId
 * @param {string} webhookId
 * @returns {Promise<{webhook: Object, secret: string}>}
 */
export const rotateScheduledTaskWebhookSecret = (taskId, webhookId) =>
  call(() =>
    apiClient.post(`${task(taskId)}/webhooks/${encodeURIComponent(webhookId)}/_rotate-secret`)
  );

/**
 * Remove a task's webhook.
 *
 * @param {string} taskId
 * @param {string} webhookId
 */
export const deleteScheduledTaskWebhook = (taskId, webhookId) =>
  call(() => apiClient.delete(`${task(taskId)}/webhooks/${encodeURIComponent(webhookId)}`));

export const revokeScheduledTaskTool = (taskId, toolId) =>
  call(() => apiClient.delete(`${task(taskId)}/allowed-tools/${encodeURIComponent(toolId)}`));

/**
 * Validate a schedule and get its description and next runs.
 *
 * @param {Object} schedule
 * @param {Object} [options]
 * @param {number} [options.count=5]
 * @returns {Promise<{schedule: Object, valid: boolean, errors: Object[], description: string,
 *   nextRuns: string[], nextRunsLocal: string[]}>}
 */
export const previewSchedule = (schedule, { count = 5 } = {}) =>
  call(() => apiClient.post(`${base}/_preview`, { schedule, count, timezone: browserTimezone() }));

/**
 * Tools a task of this app may use. With `select` (a chat's `enabledTools`:
 * tool references such as `ifinder` or an MCP server id), each item also says
 * whether that chat runs with it (`selected`).
 *
 * @param {string} appId
 * @param {Object} [options]
 * @param {string[]} [options.select]
 */
export const fetchScheduledTaskAppTools = (appId, { select } = {}) =>
  call(() =>
    apiClient.get(`${base}/_apps/${encodeURIComponent(appId)}/tools`, {
      // `select=a&select=b`: the server's query parser reads no `select[]`. An
      // empty list is a bare `select=`: a chat with every tool off.
      ...(Array.isArray(select)
        ? {
            params: { select: select.length > 0 ? select : [''] },
            paramsSerializer: { indexes: null }
          }
        : {})
    })
  );

/** Runs the caller has not seen yet. */
export const fetchScheduledTaskNotifications = () =>
  call(() => apiClient.get(`${base}/_notifications`));

/** Mark runs seen (all of them without `runIds`). */
export const markScheduledTaskNotificationsSeen = runIds =>
  call(() => apiClient.post(`${base}/_notifications/_mark-seen`, runIds ? { runIds } : {}));

/**
 * Files attached to a task (`/api/schedules/:taskId/files`): reference
 * documents and templates every run sees, kept until the task is deleted.
 */
const taskFiles = createFileApi(base);

export const uploadScheduledTaskFile = (taskId, payload, options) =>
  taskFiles.upload(taskId, payload, options);
export const fetchScheduledTaskFiles = taskId => taskFiles.list(taskId);
export const fetchScheduledTaskFileText = (taskId, fileId) => taskFiles.text(taskId, fileId);
export const fetchScheduledTaskFileBlob = (taskId, fileId) => taskFiles.blob(taskId, fileId);
export const deleteScheduledTaskFile = (taskId, fileId) => taskFiles.remove(taskId, fileId);

/**
 * Files of a task an administrator set up for users
 * (`/api/admin/schedule-assignments/:assignmentId/files`): one upload reaches
 * every user's copy. The same shape as {@link scheduledTaskFilesApi}, for
 * `TaskFilesSection`'s `api`.
 */
const assignmentFiles = createFileApi(ADMIN_SCHEDULE_ASSIGNMENTS_PATH);

/** The files of a user's own task, for `TaskFilesSection`'s `api`. */
export const scheduledTaskFilesApi = Object.freeze({
  list: taskId => taskFiles.list(taskId),
  upload: (taskId, file) => taskFiles.upload(taskId, file),
  remove: (taskId, fileId) => taskFiles.remove(taskId, fileId)
});

export const scheduleAssignmentFilesApi = Object.freeze({
  list: assignmentId => assignmentFiles.list(assignmentId),
  upload: (assignmentId, file) => assignmentFiles.upload(assignmentId, file),
  remove: (assignmentId, fileId) => assignmentFiles.remove(assignmentId, fileId)
});
