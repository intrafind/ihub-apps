// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Assigned schedules — schedules an administrator sets up for one or many users.
 *
 *   GET    /api/admin/schedule-assignments                          every assignment
 *   POST   /api/admin/schedule-assignments                          create { ...task fields, userIds }
 *   GET    /api/admin/schedule-assignments/:assignmentId            one assignment
 *   PATCH  /api/admin/schedule-assignments/:assignmentId            change fields and/or the users
 *   DELETE /api/admin/schedule-assignments/:assignmentId            delete every user's task (?deleteChats=1)
 *   POST   /api/admin/schedule-assignments/:assignmentId/_pause     pause every active task
 *   POST   /api/admin/schedule-assignments/:assignmentId/_resume    resume the tasks an admin paused
 *   GET    /api/admin/schedule-assignments/:assignmentId/files      files every user's task holds
 *   POST   /api/admin/schedule-assignments/:assignmentId/files      attach a file to every user's task
 *   DELETE /api/admin/schedule-assignments/:assignmentId/files/:fileId   remove it from every task
 *
 * Each user gets a task of their own that runs as them, never as the
 * administrator; see `services/scheduler/tasks/assignments.js`. Every change
 * is written to the audit log with the acting administrator.
 *
 * @module routes/admin/scheduleAssignments
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import { sendCreated, segment } from '../../utils/created.js';
import * as assignments from '../../services/scheduler/tasks/assignments.js';
import { ADMIN_SCHEDULE_ASSIGNMENTS_API_PATH } from '../../services/scheduler/tasks/paths.js';
import { requestLanguage } from '../scheduledTasks.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { chatFilePolicy } from '../../services/chatFiles/chatFilePolicy.js';
import { withUserFileLimit } from '../../services/quota/quotaService.js';
import { getChatFileRepository } from '../../services/chatFiles/ChatFileRepository.js';
import {
  ingestRequestFile,
  isMultipartRequest,
  parseChatFileMultipart
} from '../../services/chatFiles/fileUploadRequest.js';
import { taskFileScope } from '../../services/chatFiles/taskFiles.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import configCache from '../../configCache.js';

function fileStore() {
  const store = getChatFileRepository();
  if (!store.isAvailable()) {
    throw new ServiceError('STORAGE_UNAVAILABLE', 'File storage is unavailable');
  }
  return store;
}

function requestTimezone(req) {
  const value = req.body?.timezone ?? req.query?.timezone;
  return typeof value === 'string' ? value.slice(0, 64) : undefined;
}

function assignmentIdOf(req) {
  const id = req.params.assignmentId;
  if (!assignments.isAssignmentId(id)) {
    throw new ServiceError('ASSIGNMENT_NOT_FOUND', 'Assigned schedule not found');
  }
  return id;
}

function audit(req, action, assignmentId, summary) {
  logAudit({ req, action, resource: 'scheduleAssignment', resourceId: assignmentId, summary });
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function registerAdminScheduleAssignmentRoutes(app) {
  const base = buildServerPath(ADMIN_SCHEDULE_ASSIGNMENTS_API_PATH);

  /**
   * @swagger
   * /api/admin/schedule-assignments:
   *   get:
   *     summary: List assigned schedules
   *     description: >
   *       Schedules an administrator set up for users. Each lists its definition, who
   *       created and last changed it, and one entry per user with the state of their task.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor }`; `nextCursor` is always null"
   *       403:
   *         description: Admin access required
   *   post:
   *     summary: Set up a schedule for one or many users
   *     description: >
   *       Creates one scheduled task per user. Each task runs as its user, with their
   *       permissions, and its runs are theirs. Every field is checked as each user; when
   *       any user fails a check, nothing is created and `details.issues` names the user.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [userIds, name, instructions, appId, schedule]
   *             properties:
   *               userIds: { type: array, items: { type: string } }
   *               name: { type: string }
   *               description: { type: string }
   *               instructions: { type: string }
   *               appId: { type: string }
   *               modelId: { type: string, nullable: true }
   *               variables: { type: object }
   *               enabledTools: { type: array, items: { type: string }, nullable: true }
   *               websearchEnabled: { type: boolean, nullable: true }
   *               integrationScopes: { type: object, nullable: true, description: "`{ [integrationId]: scopeId }`, checked as each user" }
   *               projectIds: { type: array, items: { type: string }, nullable: true, description: "Projects every run works with, checked as each user" }
   *               memory: { type: object }
   *               retention: { type: object, properties: { maxRuns: { type: integer, nullable: true }, maxAgeDays: { type: integer, nullable: true } } }
   *               notify: { type: string, enum: [always, failure, never, changes] }
   *               schedule: { type: object }
   *               timezone: { type: string }
   *     responses:
   *       201:
   *         description: The assignment
   *       400:
   *         description: Invalid fields or users (`details.issues`, each with `userId` when it is about one user)
   */
  app.get(base, adminAuth, async (req, res) => {
    const items = await assignments.listAssignments({ language: requestLanguage(req) });
    res.json({ items, nextCursor: null });
  });

  app.post(base, adminAuth, async (req, res) => {
    const assignment = await assignments.createAssignment(req.user, req.body || {}, {
      language: requestLanguage(req),
      timezone: requestTimezone(req)
    });
    audit(
      req,
      'create',
      assignment.id,
      `Set up scheduled task "${assignment.name}" (${assignment.schedule?.type}) for ${plural(assignment.users.length, 'user')}`
    );
    sendCreated(
      res,
      `${ADMIN_SCHEDULE_ASSIGNMENTS_API_PATH}/${segment(assignment.id)}`,
      assignment
    );
  });

  /**
   * @swagger
   * /api/admin/schedule-assignments/{assignmentId}:
   *   get:
   *     summary: One assigned schedule
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: The assignment
   *       404:
   *         description: Not found
   *   patch:
   *     summary: Change an assigned schedule
   *     description: >
   *       Fields left out keep their values. `userIds`, when sent, is the new set of users:
   *       an added user gets a task, a user left out loses theirs. Each task keeps its runs,
   *       notes and a pause its owner chose.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: The assignment
   *       400:
   *         description: Invalid fields or users
   *       404:
   *         description: Not found
   *   delete:
   *     summary: Delete an assigned schedule
   *     description: Deletes every user's task. Run chats stay unless `deleteChats` is set.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *       - in: query
   *         name: deleteChats
   *         schema: { type: boolean }
   *     responses:
   *       204:
   *         description: Deleted
   *       404:
   *         description: Not found
   */
  app.get(`${base}/:assignmentId`, adminAuth, async (req, res) => {
    res.json(
      await assignments.getAssignment(assignmentIdOf(req), { language: requestLanguage(req) })
    );
  });

  app.patch(`${base}/:assignmentId`, adminAuth, async (req, res) => {
    const result = await assignments.updateAssignment(
      req.user,
      assignmentIdOf(req),
      req.body || {},
      { language: requestLanguage(req), timezone: requestTimezone(req) }
    );
    audit(
      req,
      'update',
      result.assignment.id,
      `Changed assigned scheduled task "${result.assignment.name}": ${plural(result.updated, 'user')} updated, ${result.added} added, ${result.removed} removed`
    );
    res.json(result.assignment);
  });

  app.delete(`${base}/:assignmentId`, adminAuth, async (req, res) => {
    const id = assignmentIdOf(req);
    const deleteChats = ['1', 'true'].includes(String(req.query.deleteChats || ''));
    const result = await assignments.deleteAssignment(id, { deleteChats });
    audit(
      req,
      'delete',
      id,
      `Deleted assigned scheduled task "${result.name}" for ${plural(result.deleted, 'user')}${deleteChats ? ` and ${result.chatsDeleted} run chats` : ''}`
    );
    res.status(204).end();
  });

  /**
   * @swagger
   * /api/admin/schedule-assignments/{assignmentId}/_pause:
   *   post:
   *     summary: Pause every user's task of an assigned schedule
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: The assignment
   * /api/admin/schedule-assignments/{assignmentId}/_resume:
   *   post:
   *     summary: Resume the tasks of an assigned schedule that an administrator paused
   *     description: A task its owner paused stays paused.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: The assignment
   */
  for (const [action, status] of [
    ['pause', 'paused'],
    ['resume', 'active']
  ]) {
    app.post(`${base}/:assignmentId/_${action}`, adminAuth, async (req, res) => {
      const id = assignmentIdOf(req);
      const result = await assignments.setAssignmentStatus(req.user, id, status, {
        language: requestLanguage(req)
      });
      audit(
        req,
        'toggle',
        id,
        `${action === 'pause' ? 'Paused' : 'Resumed'} assigned scheduled task "${result.assignment.name}" for ${plural(result.changed, 'user')}`
      );
      res.json(result.assignment);
    });
  }

  /**
   * @swagger
   * /api/admin/schedule-assignments/{assignmentId}/files:
   *   get:
   *     summary: List the files of an assigned schedule
   *     description: Reference documents and templates every user's task holds and every run sees.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor }`; `nextCursor` is always null"
   *   post:
   *     summary: Attach a file to every user's task of an assigned schedule
   *     description: >
   *       Multipart `file`, or JSON `{ name, mimeType, text }` or `{ name, source: { kind, ref,
   *       refreshOnRun } }` (as on `/api/schedules/{taskId}/files`). The file is stored in each
   *       user's task under the same id; when it cannot be stored for one user (a quota),
   *       it is stored for none.
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       201:
   *         description: The file
   * /api/admin/schedule-assignments/{assignmentId}/files/{fileId}:
   *   delete:
   *     summary: Remove a file from every user's task of an assigned schedule
   *     tags:
   *       - Admin - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: assignmentId
   *         required: true
   *         schema: { type: string }
   *       - in: path
   *         name: fileId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       204:
   *         description: Removed
   */
  app.get(`${base}/:assignmentId/files`, adminAuth, async (req, res) => {
    const members = await assignments.assignmentTasks(assignmentIdOf(req));
    const items = await fileStore().list(taskFileScope(members[0].id));
    res.json({ items, nextCursor: null });
  });

  app.post(`${base}/:assignmentId/files`, adminAuth, async (req, res) => {
    const id = assignmentIdOf(req);
    const members = await assignments.assignmentTasks(id);
    const first = members[0];
    const store = fileStore();
    const taskApp = findByIdCaseInsensitive(configCache.getApps()?.data || [], first.appId);
    const policy = withUserFileLimit(chatFilePolicy(taskApp), req.user);
    if (!policy.enabled) {
      throw new ServiceError('UPLOADS_DISABLED', 'File uploads are disabled');
    }
    if (isMultipartRequest(req)) {
      await parseChatFileMultipart(req, res, policy.quotas?.maxFileBytes);
    }
    const file = await ingestRequestFile({
      req,
      scope: taskFileScope(first.id),
      ownerId: first.ownerId,
      appConfig: taskApp,
      policy,
      store,
      user: req.user
    });
    const holders = await assignments.shareAssignmentFile(members, file.id, { repository: store });
    audit(
      req,
      'file-add',
      id,
      `Attached "${file.name}" to an assigned scheduled task for ${plural(holders, 'user')}`
    );
    sendCreated(
      res,
      `${ADMIN_SCHEDULE_ASSIGNMENTS_API_PATH}/${segment(id)}/files/${segment(file.id)}`,
      file
    );
  });

  app.delete(`${base}/:assignmentId/files/:fileId`, adminAuth, async (req, res) => {
    const id = assignmentIdOf(req);
    assertValidId(req.params.fileId, 'file');
    const members = await assignments.assignmentTasks(id);
    const removed = await assignments.deleteAssignmentFile(members, req.params.fileId, {
      repository: fileStore()
    });
    if (removed === 0) throw new ServiceError('NOT_FOUND', 'File not found');
    audit(
      req,
      'file-remove',
      id,
      `Removed a file from an assigned scheduled task for ${plural(removed, 'user')}`
    );
    res.status(204).end();
  });
}
