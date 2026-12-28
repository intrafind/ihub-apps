// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scheduled task routes — the caller's own tasks.
 *
 *   GET    /api/schedules                                  the caller's tasks (+ limits); `?agentId=` filter
 *   POST   /api/schedules                                  create
 *   POST   /api/schedules/_preview                         validate a schedule, describe it, next runs
 *   GET    /api/schedules/_notifications                   runs the caller has not seen
 *   POST   /api/schedules/_notifications/_mark-seen        mark them seen
 *   GET    /api/schedules/_apps/:appId/tools               tools a task of this app may use
 *                                                          (`?select=` resolves a chat's tool references)
 *   GET    /api/schedules/:taskId                          one task
 *   PUT    /api/schedules/:taskId                          edit (absent fields keep their value)
 *   PATCH  /api/schedules/:taskId                          same as PUT
 *   DELETE /api/schedules/:taskId?deleteChats=1            delete (optionally with the run chats)
 *   POST   /api/schedules/:taskId/_run                     run now
 *   POST   /api/schedules/:taskId/_pause                   pause
 *   POST   /api/schedules/:taskId/_resume                  resume
 *   POST   /api/schedules/:taskId/_duplicate               copy
 *   GET    /api/schedules/:taskId/memory                   the notes the task keeps between runs
 *   PUT    /api/schedules/:taskId/memory                   replace them { content, expectedVersion }
 *   DELETE /api/schedules/:taskId/memory                   clear them
 *   GET    /api/schedules/:taskId/runs                     run history, newest first (cursor-paged)
 *   GET    /api/schedules/:taskId/runs/:runId              one run
 *   DELETE /api/schedules/:taskId/runs/:runId              delete one finished run (and its chat)
 *   DELETE /api/schedules/:taskId/runs                     delete all finished runs
 *   POST   /api/schedules/:taskId/runs/:runId/_cancel      stop a run
 *   POST   /api/schedules/:taskId/runs/:runId/approval     { decision, alwaysAllow }
 *   GET    /api/schedules/:taskId/files                    files attached to the task (kept until the task is deleted)
 *   POST   /api/schedules/:taskId/files                    attach a file (multipart `file`, or JSON `text` / `data` / `source`)
 *   GET    /api/schedules/:taskId/files/:fileId            one file (`?format=text` extracted text, `?download=1` original)
 *   DELETE /api/schedules/:taskId/files/:fileId            remove it
 *   DELETE /api/schedules/:taskId/allowed-tools/:toolId    revoke "always allow"
 *   POST   /api/schedules/:taskId/webhooks                 add the task's webhook (admins; a task that
 *                                                          runs as an agent with its own identity)
 *   POST   /api/schedules/:taskId/webhooks/:webhookId/_rotate-secret   replace its secret
 *   DELETE /api/schedules/:taskId/webhooks/:webhookId      remove it
 *   POST   /api/schedules/:taskId/webhooks/:webhookId      a signed call: starts a run (no sign-in)
 *
 * Every list is `{ items, nextCursor }`. The task list and the file list are
 * small and bounded by platform limits, so they come in one page and
 * `nextCursor` is always `null`; the run history is cursor-paged.
 *
 * `authenticatedOnly`: tasks are owned resources, and an id that is not the
 * caller's is a 404, never a 403. Creating, editing, running and resuming
 * also need the `scheduledTasks` group permission and an interactive
 * session; reading, pausing and deleting what one already owns do not, so a
 * user whose permission was withdrawn can still clean up.
 *
 * @module routes/scheduledTasks
 */
import express from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { createTaskWebhookLimiter } from '../middleware/rateLimiting.js';
import { recordTaskWebhookCall } from '../telemetry/metrics.js';
import { WEBHOOK_MAX_BYTES, WEBHOOK_RATE_LIMIT } from '../services/scheduler/tasks/taskWebhooks.js';
import { taskAppId } from '../services/scheduler/tasks/taskModel.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import { requireFeature } from '../featureRegistry.js';
import { buildServerPath } from '../utils/basePath.js';
import { assertValidId, invalidIdMessage } from '../utils/pathSecurity.js';
import { ServiceError } from '../utils/ServiceError.js';
import { buildContentDisposition } from '../utils/safeContentDisposition.js';
import { servedMediaType } from '../services/artifacts/artifactPolicy.js';
import { setUserFileContentType } from '../utils/activeContentHeaders.js';
import { chatFilePolicy } from '../services/chatFiles/chatFilePolicy.js';
import { withUserFileLimit } from '../services/quota/quotaService.js';
import { getChatFileRepository } from '../services/chatFiles/ChatFileRepository.js';
import {
  ingestRequestFile,
  isMultipartRequest,
  parseChatFileMultipart
} from '../services/chatFiles/fileUploadRequest.js';
import { findByIdCaseInsensitive } from '../utils/resourceLookup.js';
import { canUserAccessResource } from '../utils/authorization.js';
import configCache from '../configCache.js';
import { logAudit } from '../services/AuditLogService.js';
import {
  SCHEDULED_TASKS_FEATURE,
  checkTaskPrincipal
} from '../services/scheduler/tasks/taskPolicy.js';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { markSourceSeen } from '../services/notifications/notify.js';
import { sendCreated, segment } from '../utils/created.js';
import { SCHEDULES_API_PATH } from '../services/scheduler/tasks/paths.js';

const checkFeature = requireFeature(SCHEDULED_TASKS_FEATURE);

function userKey(req) {
  // Anonymous callers share one principal id, so they are keyed by IP.
  return req.user?.id && req.user.id !== 'anonymous'
    ? `user:${req.user.id}`
    : ipKeyGenerator(req.ip || '');
}

/** Creating tasks: generous for a person, a wall for a script. */
const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: {
    error: 'Too many scheduled tasks created, please try again later',
    code: 'RATE_LIMITED'
  }
});

/** Editing the notes of a task: a person typing, not a script. */
const memoryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: { error: 'Too many memory edits, please try again later', code: 'RATE_LIMITED' }
});

/** Attaching files to a task: a person picking documents, not a script. */
const fileLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: { error: 'Too many file uploads, please try again later', code: 'RATE_LIMITED' }
});

/** Starting runs by hand. */
const runLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userKey,
  message: { error: 'Too many runs started, please try again later', code: 'RATE_LIMITED' }
});

export function requestLanguage(req) {
  const query = typeof req.query?.lang === 'string' ? req.query.lang : '';
  const header = req.headers['accept-language']?.split(',')[0] || '';
  return (query || header || configCache.getPlatform()?.defaultLanguage || 'en').slice(0, 10);
}

/** The file store for a request; throws a 503 while it is down. */
/**
 * `DELETE …/runs` removes every finished run of the task; one run is `DELETE …/runs/:runId`.
 * Chats of the deleted runs go too unless the caller sends `?deleteChats=0`.
 */
export function runDeletionFromQuery(query = {}) {
  return { all: true, deleteChats: query.deleteChats !== '0' };
}

function taskFileStore() {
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

/**
 * The `agentId` list filter: absent, or one valid id.
 *
 * @param {import('express').Request} req
 * @returns {string|undefined}
 */
export function agentFilter(req) {
  const value = req.query?.agentId;
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new ServiceError('BAD_REQUEST', invalidIdMessage('agent'));
  assertValidId(value, 'agent');
  return value;
}

function audit(req, action, taskId, summary) {
  logAudit({ req, action, resource: 'scheduledTask', resourceId: taskId, summary });
}

/** The notes themselves are never part of an audit entry. */
function auditMemory(req, action, taskId, summary) {
  logAudit({ req, action, resource: 'scheduledTaskMemory', resourceId: taskId, summary });
}

export default function registerScheduledTaskRoutes(app) {
  const base = buildServerPath(SCHEDULES_API_PATH);
  const guard = [checkFeature, authenticatedOnly];

  /**
   * @swagger
   * /schedules:
   *   get:
   *     summary: List your scheduled tasks
   *     description: The caller's scheduled tasks, newest first, with the platform limits.
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: query
   *         name: agentId
   *         description: Only schedules that run this agent
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor, limits, canCreate }`; `nextCursor` is always null"
   *       401:
   *         description: Authentication required
   *       503:
   *         description: Scheduled tasks are not available
   *   post:
   *     summary: Create a scheduled task
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [name, instructions, schedule]
   *             properties:
   *               name: { type: string }
   *               description: { type: string }
   *               instructions: { type: string }
   *               appId:
   *                 type: string
   *                 nullable: true
   *                 description: The app the task runs. Give either appId or agentId.
   *               modelId: { type: string, nullable: true }
   *               agentId:
   *                 type: string
   *                 nullable: true
   *                 description: >
   *                   The agent the task runs (one you own or that is shared with you), instead of an
   *                   app. The agent brings its own model, tools and settings, so appId, modelId,
   *                   variables, enabledTools, integrationScopes and websearchEnabled are refused.
   *                   A task keeps its kind: an update may name another agent, not turn a task of an
   *                   app into one of an agent or back.
   *               variables: { type: object }
   *               enabledTools: { type: array, items: { type: string }, nullable: true }
   *               websearchEnabled: { type: boolean, nullable: true }
   *               projectIds:
   *                 type: array
   *                 items: { type: string }
   *                 nullable: true
   *                 description: Projects every run works with (at most 10), checked again before each run
   *               notify: { type: string, enum: [always, failure, never] }
   *               schedule:
   *                 type: object
   *                 description: "`{ type: manual|once|interval|daily|weekdays|weekly|monthly|cron, ... }`"
   *               timezone: { type: string, description: Default timezone for the schedule }
   *               proposalId: { type: string, description: Confirmation card the task came from }
   *     responses:
   *       201:
   *         description: The task
   *       400:
   *         description: Invalid task (`details` lists every problem)
   *       403:
   *         description: Not allowed to use scheduled tasks
   *       409:
   *         description: Task limit reached, or the proposal was already saved
   */
  app.get(base, ...guard, async (req, res) => {
    const language = requestLanguage(req);
    const agentId = agentFilter(req);
    const items = await tasks.listTasks(req.user, { language, agentId });
    const { settings } = tasks.currentPolicy();
    res.json({
      items,
      nextCursor: null,
      limits: {
        maxTasksPerUser: settings.maxTasksPerUser,
        minIntervalMinutes: settings.minIntervalMinutes,
        staggerMinutes: settings.staggerMinutes,
        maxInstructionLength: settings.maxInstructionLength,
        maxRunChatsPerTask: settings.maxRunChatsPerTask,
        maxRunsPerTask: settings.maxRunsPerTask,
        runRetentionDays: settings.runRetentionDays
      },
      canCreate: checkTaskPrincipal(req.user).ok
    });
  });

  app.post(base, ...guard, createLimiter, async (req, res) => {
    const body = req.body || {};
    const task = await tasks.createTask(req.user, body, {
      language: requestLanguage(req),
      timezone: requestTimezone(req),
      createdVia: body.proposalId ? 'tool' : 'ui',
      proposalId: body.proposalId,
      sourceChatId: body.sourceChatId
    });
    audit(req, 'create', task.id, `Created scheduled task "${task.name}" (${task.schedule.type})`);
    sendCreated(
      res,
      `${SCHEDULES_API_PATH}/${segment(task.id)}`,
      await tasks.toPublicTaskFor(task, req.user, { language: requestLanguage(req) })
    );
  });

  /**
   * @swagger
   * /schedules/_preview:
   *   post:
   *     summary: Preview a schedule
   *     description: Validates a schedule and returns what it means and when it runs next.
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               schedule: { type: object }
   *               timezone: { type: string }
   *               count: { type: integer, minimum: 1, maximum: 10 }
   *     responses:
   *       200:
   *         description: "`{ schedule, valid, errors, description, nextRuns, nextRunsLocal }`"
   */
  app.post(`${base}/_preview`, ...guard, (req, res) => {
    tasks.assertAvailable();
    const count = Math.max(1, Math.min(10, Number(req.body?.count) || 5));
    res.json(
      tasks.previewTaskSchedule(req.body?.schedule || {}, {
        language: requestLanguage(req),
        timezone: requestTimezone(req),
        count
      })
    );
  });

  app.get(`${base}/_notifications`, ...guard, async (req, res) => {
    res.json({ items: await tasks.listNotifications(req.user), nextCursor: null });
  });

  app.post(`${base}/_notifications/_mark-seen`, ...guard, async (req, res) => {
    const runIds = Array.isArray(req.body?.runIds)
      ? req.body.runIds.filter(id => typeof id === 'string').slice(0, 200)
      : undefined;
    const cleared = await tasks.markNotificationsSeen(req.user, { runIds });
    res.json({ cleared });
  });

  app.get(`${base}/_apps/:appId/tools`, ...guard, async (req, res) => {
    assertValidId(req.params.appId, 'app');
    tasks.assertAvailable();
    const { data: apps = [] } = configCache.getApps() || {};
    const appConfig = findByIdCaseInsensitive(apps, req.params.appId);
    if (!appConfig || !canUserAccessResource(req.user, 'apps', appConfig.id)) {
      throw new ServiceError('NOT_FOUND', 'App not found');
    }
    const language = requestLanguage(req);
    // `select`: a chat's `enabledTools` (references such as `ifinder` or an
    // MCP server id); each item then says whether that chat runs with it. A
    // bare `select=` is a chat with every tool switched off.
    const rawSelect = req.query.select;
    const select =
      rawSelect === undefined
        ? undefined
        : (Array.isArray(rawSelect) ? rawSelect : [rawSelect])
            .filter(ref => typeof ref === 'string' && ref !== '')
            .slice(0, 200);
    // One row per integration (the chat picker's rows) with its tools, web
    // search, and what a new task starts with: the user's own default for the
    // app, else the app's. `requiresApproval` is the resolved policy of the
    // tool as this app offers it (platform default, tool or installation,
    // action, app; #2945).
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await tasks.taskToolOptions({ app: appConfig, user: req.user, language, select }));
  });

  app.get(`${base}/:taskId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const task = await tasks.getTask(req.user, req.params.taskId, {
      language: requestLanguage(req)
    });
    // Opening the task reads the caller's notifications about it; not awaited.
    void markSourceSeen(req.user?.id, { type: 'task', id: req.params.taskId });
    res.json(task);
  });

  const agentChangeNote = (before, after) => {
    if ((before.agentId || null) === (after.agentId || null)) return '';
    return `; now runs agent ${after.agentId}`;
  };
  const update = async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const before = await tasks.getTask(req.user, req.params.taskId, {
      language: requestLanguage(req)
    });
    const task = await tasks.updateTask(req.user, req.params.taskId, req.body || {}, {
      language: requestLanguage(req),
      timezone: requestTimezone(req)
    });
    audit(
      req,
      'update',
      task.id,
      `Updated scheduled task "${task.name}"${tasks.toolChangeNote(before, task)}${agentChangeNote(before, task)}`
    );
    res.json(await tasks.toPublicTaskFor(task, req.user, { language: requestLanguage(req) }));
  };
  app.put(`${base}/:taskId`, ...guard, update);
  app.patch(`${base}/:taskId`, ...guard, update);

  app.delete(`${base}/:taskId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const deleteChats = ['1', 'true'].includes(String(req.query.deleteChats || ''));
    const before = await tasks.getTask(req.user, req.params.taskId);
    const result = await tasks.deleteTask(req.user, req.params.taskId, { deleteChats });
    // Deleting a schedule an administrator set up is how its owner opts out;
    // the entry says so, so the administrator can tell why it is gone.
    audit(
      req,
      'delete',
      req.params.taskId,
      `Deleted ${before.managed ? 'a scheduled task an administrator set up' : 'scheduled task'}${deleteChats ? ` and ${result.chatsDeleted} run chats` : ''}`
    );
    res.json(result);
  });

  // ── the webhook of a task that runs as an agent with its own identity ──

  /**
   * @swagger
   * /schedules/{taskId}/webhooks:
   *   post:
   *     summary: Add a webhook to your task
   *     description: >
   *       Administrators only, for a task that runs as a provided agent with its own identity.
   *       Returns 201 with `{ webhook, secret }`; the secret is shown only here and when it is
   *       replaced. A task has at most one webhook.
   *     tags:
   *       - Scheduled Tasks
   *     responses:
   *       201: { description: "`{ webhook: { id, createdAt, createdBy, rotatedAt }, secret }`" }
   *       400: { description: "`TRIGGER_NEEDS_OWN_IDENTITY`" }
   *       403: { description: "`AGENT_IDENTITY_ADMIN_ONLY`" }
   *       409: { description: "`WEBHOOK_EXISTS`" }
   */
  app.post(`${base}/:taskId/webhooks`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const created = await tasks.createTaskWebhook(req.user, req.params.taskId);
    audit(req, 'create', req.params.taskId, 'Added a webhook to the scheduled task');
    sendCreated(
      res,
      `${SCHEDULES_API_PATH}/${segment(req.params.taskId)}/webhooks/${segment(created.webhook.id)}`,
      created
    );
  });

  app.post(`${base}/:taskId/webhooks/:webhookId/_rotate-secret`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const rotated = await tasks.rotateTaskWebhookSecret(
      req.user,
      req.params.taskId,
      req.params.webhookId
    );
    audit(req, 'update', req.params.taskId, 'Replaced the secret of the scheduled task webhook');
    res.setHeader('Cache-Control', 'no-store');
    res.json(rotated);
  });

  app.delete(`${base}/:taskId/webhooks/:webhookId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    await tasks.deleteTaskWebhook(req.user, req.params.taskId, req.params.webhookId);
    audit(req, 'delete', req.params.taskId, 'Removed the webhook of the scheduled task');
    res.status(204).end();
  });

  /**
   * @swagger
   * /schedules/{taskId}/webhooks/{webhookId}:
   *   post:
   *     summary: Call a task webhook
   *     description: >
   *       No sign-in: the call is signed. Headers `X-iHub-Timestamp` (Unix seconds),
   *       `X-iHub-Nonce` (32 characters of A-Z, a-z, 0-9, `_` and `-`, new for each call) and
   *       `X-iHub-Signature` (`sha256=` and the hex HMAC-SHA256 of `<timestamp>.<nonce>.<raw body>`
   *       with the webhook's secret). The body (at most 1 MB) enters the run as data. Returns 202
   *       with the queued run; the same call delivered again returns 202 until it was taken, then
   *       409 `WEBHOOK_REPLAYED`.
   *     tags:
   *       - Scheduled Tasks
   *     responses:
   *       202: { description: The run the call queued }
   *       401: { description: "`WEBHOOK_SIGNATURE_INVALID`: headers missing or malformed, too old, or a wrong signature" }
   *       404: { description: "`WEBHOOK_NOT_FOUND`" }
   *       409: { description: "`WEBHOOK_REPLAYED`, `RUN_IN_PROGRESS`, `TASK_PAUSED`, `TASK_DISABLED`" }
   *       413: { description: The body is larger than 1 MB }
   *       429: { description: More than 60 calls of this webhook in a minute }
   */
  const rawWebhookBody = express.raw({ type: () => true, limit: WEBHOOK_MAX_BYTES });
  app.post(
    `${base}/:taskId/webhooks/:webhookId`,
    checkFeature,
    // A call the limiter refuses never reaches the handler: counted here.
    (req, res, next) => {
      res.on('finish', () => {
        if (res.statusCode === 429 && !res.locals.webhookOutcome) {
          recordTaskWebhookCall('rate_limited');
        }
      });
      next();
    },
    createTaskWebhookLimiter(WEBHOOK_RATE_LIMIT),
    (req, res, next) =>
      rawWebhookBody(req, res, error => {
        if (!error) return next();
        res.locals.webhookOutcome = error.type === 'entity.too.large' ? 'too_large' : 'malformed';
        recordTaskWebhookCall(res.locals.webhookOutcome);
        return next(
          error.type === 'entity.too.large'
            ? new ServiceError('PAYLOAD_TOO_LARGE', 'The body of a webhook call is at most 1 MB')
            : new ServiceError('BAD_REQUEST', 'The body could not be read')
        );
      }),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const { run, outcome } = await tasks.acceptWebhookCall({
          taskId: req.params.taskId,
          webhookId: req.params.webhookId,
          headers: req.headers,
          rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          contentType: req.headers['content-type'] || null
        });
        res.locals.webhookOutcome = outcome;
        recordTaskWebhookCall(outcome);
        if (outcome === 'accepted') {
          logAudit({
            req,
            action: 'execute',
            resource: 'scheduledTask',
            resourceId: req.params.taskId,
            summary: 'A webhook call started a scheduled task run'
          });
        }
        res.status(202).json(run);
      } catch (error) {
        res.locals.webhookOutcome = error?.webhookOutcome || 'other';
        recordTaskWebhookCall(res.locals.webhookOutcome);
        throw error;
      }
    }
  );

  app.post(`${base}/:taskId/_run`, ...guard, runLimiter, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const run = await tasks.requestRun(req.user, req.params.taskId);
    audit(req, 'execute', req.params.taskId, 'Started a scheduled task run manually');
    res.status(202).json(run);
  });

  for (const [action, status] of [
    ['pause', 'paused'],
    ['resume', 'active']
  ]) {
    app.post(`${base}/:taskId/_${action}`, ...guard, async (req, res) => {
      assertValidId(req.params.taskId, 'task');
      if (status === 'active') tasks.assertPrincipal(req.user);
      const task = await tasks.setTaskStatus(req.user, req.params.taskId, status);
      audit(req, 'toggle', task.id, `${action === 'pause' ? 'Paused' : 'Resumed'} scheduled task`);
      res.json(await tasks.toPublicTaskFor(task, req.user, { language: requestLanguage(req) }));
    });
  }

  app.post(`${base}/:taskId/_duplicate`, ...guard, createLimiter, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const task = await tasks.duplicateTask(req.user, req.params.taskId, {
      language: requestLanguage(req)
    });
    audit(req, 'create', task.id, `Duplicated scheduled task ${req.params.taskId}`);
    sendCreated(
      res,
      `${SCHEDULES_API_PATH}/${segment(task.id)}`,
      await tasks.toPublicTaskFor(task, req.user, { language: requestLanguage(req) })
    );
  });

  /**
   * @swagger
   * /schedules/{taskId}/memory:
   *   get:
   *     summary: Read the notes a task keeps between runs
   *     description: >
   *       The owner's view of the task's memory: the markdown notes with their version, size
   *       and last writer. Readable while memory is switched off (the notes are kept).
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: taskId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: "`{ enabled, platformEnabled, body, version, chars, maxChars, updatedAt, updatedBy }`"
   *       404:
   *         description: Not found, or not yours
   *   put:
   *     summary: Replace the notes of a task
   *     description: >
   *       Replaces the notes. With `expectedVersion` the write fails with 409 `VERSION_CONFLICT`
   *       (and `details.currentVersion`) when the notes changed since they were read, for
   *       example because a run updated them.
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: taskId
   *         required: true
   *         schema: { type: string }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [content]
   *             properties:
   *               content: { type: string }
   *               expectedVersion: { type: integer, minimum: 0 }
   *     responses:
   *       200:
   *         description: "`{ version, chars, updatedAt }`"
   *       400:
   *         description: Invalid body, or `MEMORY_TOO_LONG` (`details.maxChars`)
   *       409:
   *         description: "`VERSION_CONFLICT`"
   *   delete:
   *     summary: Clear the notes of a task
   *     tags:
   *       - Scheduled Tasks
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: path
   *         name: taskId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: "`{ version }`"
   */
  app.get(`${base}/:taskId/memory`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    res.json(await tasks.getTaskMemory(req.user, req.params.taskId));
  });

  app.put(`${base}/:taskId/memory`, ...guard, memoryLimiter, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const result = await tasks.setTaskMemory(req.user, req.params.taskId, {
      content: req.body?.content,
      expectedVersion: req.body?.expectedVersion
    });
    auditMemory(req, 'update', req.params.taskId, 'Edited the notes of a scheduled task');
    res.json(result);
  });

  app.delete(`${base}/:taskId/memory`, ...guard, memoryLimiter, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const result = await tasks.deleteTaskMemory(req.user, req.params.taskId);
    auditMemory(req, 'delete', req.params.taskId, 'Cleared the notes of a scheduled task');
    res.json(result);
  });

  // ── attached files ─────────────────────────────────────────────────────────
  // Files of the task definition, in the `task` scope of the chat-file store:
  // they stay until the task (or the file) is deleted and every run sees them.

  app.get(`${base}/:taskId/files`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const { scope } = await tasks.authorizeTaskFiles(req.user, req.params.taskId);
    const store = taskFileStore();
    res.json({ items: await store.list(scope), nextCursor: null });
  });

  app.post(`${base}/:taskId/files`, ...guard, fileLimiter, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    tasks.assertPrincipal(req.user);
    const { task, ownerId, scope } = await tasks.authorizeTaskFiles(req.user, req.params.taskId);
    // The files are part of what the task does, which an administrator sets.
    tasks.assertNotManaged(task);
    const store = taskFileStore();
    const taskApp = findByIdCaseInsensitive(configCache.getApps()?.data || [], taskAppId(task));
    const policy = withUserFileLimit(chatFilePolicy(taskApp), req.user);
    if (!policy.enabled) {
      throw new ServiceError('UPLOADS_DISABLED', 'File uploads are disabled');
    }
    if (isMultipartRequest(req)) {
      await parseChatFileMultipart(req, res, policy.quotas?.maxFileBytes);
    }
    const file = await ingestRequestFile({
      req,
      scope,
      ownerId,
      appConfig: taskApp,
      policy,
      store,
      user: req.user
    });
    audit(req, 'file-add', task.id, `Attached "${file.name}" to scheduled task`);
    sendCreated(res, `${SCHEDULES_API_PATH}/${segment(task.id)}/files/${segment(file.id)}`, file);
  });

  app.get(`${base}/:taskId/files/:fileId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.fileId, 'file');
    const { scope } = await tasks.authorizeTaskFiles(req.user, req.params.taskId);
    const store = taskFileStore();
    const { fileId } = req.params;
    if (req.query.format === 'text') {
      const text = await store.getText(scope, fileId);
      if (!text) throw new ServiceError('NOT_FOUND', 'File not found');
      return res.json(text);
    }
    const original = await store.getOriginal(scope, fileId);
    if (!original) throw new ServiceError('NOT_FOUND', 'File not found');
    if (original.discarded) {
      throw new ServiceError(
        'ORIGINAL_DISCARDED',
        'The original file is not stored; its extracted text is'
      );
    }
    const download = req.query.download === '1' || req.query.download === 'true';
    // The original is what the user uploaded, under the type they declared: an
    // HTML or SVG file must not run when this URL is opened on its own.
    setUserFileContentType(res, servedMediaType(original.mimeType));
    res.setHeader('Content-Length', String(original.data.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      download ? buildContentDisposition(original.name) : 'inline'
    );
    res.send(original.data);
  });

  app.delete(`${base}/:taskId/files/:fileId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.fileId, 'file');
    const { task, scope } = await tasks.authorizeTaskFiles(req.user, req.params.taskId);
    tasks.assertNotManaged(task);
    const store = taskFileStore();
    const deleted = await store.delete(scope, req.params.fileId);
    if (!deleted) throw new ServiceError('NOT_FOUND', 'File not found');
    audit(req, 'file-remove', task.id, 'Removed a file from scheduled task');
    res.status(204).end();
  });

  app.get(`${base}/:taskId/runs`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const page = await tasks.listRuns(req.user, req.params.taskId, {
      limit: req.query.limit,
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : null
    });
    res.json(page);
  });

  app.get(`${base}/:taskId/runs/:runId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.runId, 'run');
    res.json(await tasks.getRun(req.user, req.params.taskId, req.params.runId));
  });

  app.delete(`${base}/:taskId/runs/:runId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.runId, 'run');
    const result = await tasks.deleteRuns(req.user, req.params.taskId, {
      runIds: [req.params.runId],
      deleteChats: req.query.deleteChats !== '0'
    });
    audit(req, 'delete', req.params.taskId, `Deleted run ${req.params.runId}`);
    res.json(result);
  });

  app.delete(`${base}/:taskId/runs`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    const result = await tasks.deleteRuns(req.user, req.params.taskId, {
      ...runDeletionFromQuery(req.query)
    });
    audit(
      req,
      'delete',
      req.params.taskId,
      `Deleted ${result.deleted} run${result.deleted === 1 ? '' : 's'}`
    );
    res.json(result);
  });

  app.post(`${base}/:taskId/runs/:runId/_cancel`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.runId, 'run');
    const run = await tasks.cancelRun(req.user, req.params.taskId, req.params.runId);
    audit(req, 'update', req.params.taskId, `Cancelled run ${req.params.runId}`);
    res.json(run);
  });

  app.post(`${base}/:taskId/runs/:runId/approval`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.runId, 'run');
    const decision = req.body?.decision;
    const run = await tasks.answerApproval(req.user, req.params.taskId, req.params.runId, {
      decision,
      alwaysAllow: req.body?.alwaysAllow === true
    });
    audit(
      req,
      'update',
      req.params.taskId,
      `${decision === 'approve' ? 'Approved' : 'Rejected'} a tool call in run ${req.params.runId}${
        req.body?.alwaysAllow === true && decision === 'approve' ? ' (always allow)' : ''
      }`
    );
    res.json(run);
  });

  app.delete(`${base}/:taskId/allowed-tools/:toolId`, ...guard, async (req, res) => {
    assertValidId(req.params.taskId, 'task');
    assertValidId(req.params.toolId, 'tool');
    const task = await tasks.revokeAllowedTool(req.user, req.params.taskId, req.params.toolId);
    audit(req, 'update', req.params.taskId, `Revoked "always allow" for ${req.params.toolId}`);
    res.json(await tasks.toPublicTaskFor(task, req.user, { language: requestLanguage(req) }));
  });
}
