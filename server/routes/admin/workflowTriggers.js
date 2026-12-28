// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin routes for the triggers that start workflows without a person:
 *
 *   GET  /api/admin/workflow-triggers                                 every schedule and webhook
 *   POST /api/admin/workflow-triggers/{workflowId}/{triggerId}/_pause  it starts nothing (audited)
 *   POST /api/admin/workflow-triggers/{workflowId}/{triggerId}/_resume it starts runs again (audited)
 *   POST /api/admin/workflows/{workflowId}/triggers/{triggerId}/_new-secret
 *                                                                      a webhook's new secret, once
 *
 * The list holds the triggers of the workflow files and of personal
 * workflows: whom each runs as, its kind, its next run, whether it is paused
 * and why, and what came of its last fire. Never a secret.
 *
 * @module routes/admin/workflowTriggers
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { requireFeature } from '../../featureRegistry.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import configStore from '../../services/config/ConfigStore.js';
import configCache from '../../configCache.js';
import { nextSlot, normalizeSchedule } from '../../services/scheduler/schedule.js';
import { getTriggerManager } from '../../services/workflow/triggers/TriggerManager.js';
import { sealWebhookSecret } from '../../services/workflow/triggers/webhookSecrets.js';
import { ownerRefOf, trustedOwnerOf } from '../../services/workflow/triggers/triggerRunner.js';
import {
  TRIGGER_KINDS,
  mintWebhookSecret
} from '../../services/workflow/triggers/workflowTriggers.js';
import { MANUAL_PAUSE_REASONS } from '../../services/workflow/triggers/triggerStore.js';
import {
  getUserWorkflowRepository,
  isUserWorkflowId
} from '../../services/userWorkflows/UserWorkflowRepository.js';
import { isUserWorkflowsEnabled } from '../../services/userWorkflows/userWorkflowSettings.js';
import { findWorkflowDocument, loadWorkflows } from '../workflow/workflowRoutes.js';

const checkWorkflowsFeature = requireFeature('workflows');

/** The next run of a schedule, or null. */
export function nextRunOf(trigger, now = Date.now()) {
  if (trigger?.type !== 'schedule' || !trigger.cron) return null;
  const schedule = normalizeSchedule(
    { type: 'cron', cron: trigger.cron, timezone: trigger.timezone || 'UTC' },
    { timezone: 'UTC', now }
  );
  const slot = nextSlot(schedule, { after: now });
  return slot ? slot.toISOString() : null;
}

/**
 * One row of the admin list.
 *
 * @param {Object} params
 * @param {Object} params.workflow - `{ id, name }`.
 * @param {Object} params.trigger - The trigger as configured.
 * @param {Object|null} params.state - Its document in the trigger store.
 * @param {Object|null} params.owner - `{ id, name }`, or null for a trigger without an owner.
 * @param {boolean} params.personal
 * @param {number} [params.now]
 * @returns {Object}
 */
export function triggerRowOf({ workflow, trigger, state, owner, personal, now = Date.now() }) {
  const paused = state?.paused || null;
  return {
    workflowId: workflow.id,
    workflowName: workflow.name ?? workflow.id,
    triggerId: trigger.id,
    kind: trigger.type,
    personal,
    owner: owner || null,
    cron: trigger.type === 'schedule' ? trigger.cron || null : null,
    timezone: trigger.type === 'schedule' ? trigger.timezone || 'UTC' : null,
    hasSecret: trigger.type === 'webhook' ? Boolean(trigger.secret) : undefined,
    ...(trigger.type === 'mail'
      ? { mailbox: trigger.mailbox || 'me', mailProblem: state?.mailCheck?.problem || null }
      : {}),
    enabled: workflow.enabled !== false,
    nextRun:
      MANUAL_PAUSE_REASONS.has(paused?.reason) || workflow.enabled === false
        ? null
        : nextRunOf(trigger, now),
    paused,
    lastFiredAt: state?.lastFiredAt || null,
    lastOutcome: state?.lastOutcome || null,
    lastRunId: state?.lastRunId || null
  };
}

/** Every trigger row: the workflow files' first, then the personal workflows'. */
async function listTriggerRows({ workflowId } = {}) {
  const manager = getTriggerManager();
  const store = manager.triggerStore();
  const states = await store.list(workflowId ? { workflowId } : {});
  const stateOf = new Map(states.map(state => [`${state.workflowId}/${state.triggerId}`, state]));
  const rows = [];
  for (const workflow of await loadWorkflows(true)) {
    if (workflowId && workflow.id !== workflowId) continue;
    for (const trigger of workflow.triggers || []) {
      if (!TRIGGER_KINDS.includes(trigger?.type)) continue;
      rows.push(
        triggerRowOf({
          workflow,
          trigger,
          state: stateOf.get(`${workflow.id}/${trigger.id}`) || null,
          owner: ownerRefOf(trustedOwnerOf(workflow.id, trigger)),
          personal: false
        })
      );
    }
  }
  if (isUserWorkflowsEnabled()) {
    const repo = getUserWorkflowRepository();
    const personalIds = [
      ...new Set(states.filter(state => state.personal).map(state => state.workflowId))
    ];
    for (const id of personalIds) {
      if (workflowId && id !== workflowId) continue;
      const record = await repo.get(id);
      if (!record) continue;
      const owner = {
        id: String(record.ownerId),
        name: String(record.ownerName || record.ownerId)
      };
      for (const trigger of record.triggers || []) {
        rows.push(
          triggerRowOf({
            workflow: { id: record.id, name: record.name },
            trigger,
            state: stateOf.get(`${record.id}/${trigger.id}`) || null,
            owner,
            personal: true
          })
        );
      }
    }
  }
  return rows;
}

/** The trigger a pause or resume names, as configured: 404 when there is none. */
async function findTrigger(workflowId, triggerId) {
  const rows = await listTriggerRows({ workflowId });
  const row = rows.find(item => item.triggerId === triggerId);
  if (!row) throw new ServiceError('NOT_FOUND', 'Workflow trigger not found');
  return row;
}

/**
 * @param {import('express').Express} app
 */
export default function registerAdminWorkflowTriggerRoutes(app) {
  /**
   * @swagger
   * /api/admin/workflow-triggers:
   *   get:
   *     summary: Every trigger that starts a workflow without a person
   *     description: |
   *       `{ items }`: one row per schedule and webhook of the workflow files and of
   *       personal workflows: `workflowId`, `workflowName`, `triggerId`, `kind`
   *       (`schedule` or `webhook`), `personal`, `owner` (`{ id, name }`, whom a run
   *       acts as; null for a trigger set before triggers had owners or not saved by
   *       an admin here, which runs as the system account), `cron` and `timezone`,
   *       `hasSecret`, `nextRun`, `paused` (`{ reason, at, by? }`: `admin`,
   *       `owner_inactive`, `owner_no_access`, `not_allowed`, `too_often`,
   *       `changed_by_editor`), `lastFiredAt`,
   *       `lastOutcome` and `lastRunId`. Never a secret. `?workflow=` keeps one workflow.
   *     tags: [Admin - Workflows]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: '`{ items }`'
   *       403:
   *         description: Admin access required
   */
  app.get(
    buildServerPath('/api/admin/workflow-triggers'),
    checkWorkflowsFeature,
    adminAuth,
    async (req, res) => {
      const workflowId = typeof req.query.workflow === 'string' ? req.query.workflow : '';
      if (workflowId) assertValidId(workflowId, 'workflow');
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ items: await listTriggerRows({ workflowId: workflowId || undefined }) });
    }
  );

  /**
   * @swagger
   * /api/admin/workflow-triggers/{workflowId}/{triggerId}/_pause:
   *   post:
   *     summary: Pause a workflow trigger
   *     description: |
   *       The trigger starts nothing until an admin resumes it: a schedule skips its
   *       runs, a webhook answers 409 `WORKFLOW_TRIGGER_PAUSED`. Works for the
   *       triggers of personal workflows too. Audited. Answers the trigger's row.
   *     tags: [Admin - Workflows]
   * /api/admin/workflow-triggers/{workflowId}/{triggerId}/_resume:
   *   post:
   *     summary: Resume a workflow trigger an admin paused
   *     description: Audited. Answers the trigger's row.
   *     tags: [Admin - Workflows]
   */
  for (const [action, paused] of [
    ['_pause', true],
    ['_resume', false]
  ]) {
    app.post(
      buildServerPath(`/api/admin/workflow-triggers/:workflowId/:triggerId/${action}`),
      checkWorkflowsFeature,
      adminAuth,
      async (req, res) => {
        assertValidId(req.params.workflowId, 'workflow');
        assertValidId(req.params.triggerId, 'trigger');
        const row = await findTrigger(req.params.workflowId, req.params.triggerId);
        const store = getTriggerManager().triggerStore();
        if (!store.isAvailable()) {
          throw new ServiceError('SERVICE_UNAVAILABLE', 'Trigger states cannot be stored');
        }
        await store.setPaused(row.workflowId, row.triggerId, paused, {
          actor: { id: req.user.id, name: req.user.name || req.user.username || req.user.id },
          base: {
            kind: row.kind,
            personal: row.personal,
            ownerId: row.owner?.id,
            ownerName: row.owner?.name
          }
        });
        logAudit({
          req,
          action: 'update',
          resource: 'workflowTrigger',
          resourceId: `${row.workflowId}/${row.triggerId}`,
          summary: `${paused ? 'Paused' : 'Resumed'} the ${row.kind} trigger ${row.triggerId} of workflow ${row.workflowId}`
        });
        res.json(await findTrigger(row.workflowId, row.triggerId));
      }
    );
  }

  /**
   * @swagger
   * /api/admin/workflows/{workflowId}/triggers/{triggerId}/_new-secret:
   *   post:
   *     summary: Make a new secret for a webhook of a workflow file
   *     description: |
   *       Answers `{ secret }` once: it is never shown again. The old secret stops
   *       working at once. The webhook must be saved first. Audited.
   *     tags: [Admin - Workflows]
   */
  app.post(
    buildServerPath('/api/admin/workflows/:workflowId/triggers/:triggerId/_new-secret'),
    checkWorkflowsFeature,
    adminAuth,
    async (req, res) => {
      const { workflowId, triggerId } = req.params;
      assertValidId(workflowId, 'workflow');
      assertValidId(triggerId, 'trigger');
      if (isUserWorkflowId(workflowId)) {
        throw new ServiceError('NOT_FOUND', 'Webhook trigger not found');
      }
      const stored = await findWorkflowDocument(workflowId);
      const target = (stored?.data?.triggers || []).find(
        trigger => trigger?.id === triggerId && trigger.type === 'webhook'
      );
      if (!stored?.path || !target) {
        throw new ServiceError('NOT_FOUND', 'Webhook trigger not found');
      }
      const secret = mintWebhookSecret();
      const next = {
        ...stored.data,
        triggers: stored.data.triggers.map(trigger =>
          trigger === target ? { ...trigger, secret: sealWebhookSecret(secret) } : trigger
        )
      };
      await configStore.writeJson(stored.path, next);
      configCache.refreshWorkflowsCache?.();
      logAudit({
        req,
        action: 'update',
        resource: 'workflowTrigger',
        resourceId: `${workflowId}/${triggerId}`,
        summary: `Made a new secret for the webhook ${triggerId} of workflow ${workflowId}`
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ secret });
    }
  );
}
