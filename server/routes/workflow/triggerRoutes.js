// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflow Trigger Routes
 *
 * Provides the public webhook endpoint for workflow triggers:
 * - POST /api/workflows/:workflowId/webhooks/:triggerId
 * and, for the editors, the mailboxes a mail trigger can look into:
 * - GET /api/workflow-mail-sources
 *
 * The webhook endpoint is intentionally public (no authRequired) but uses
 * HMAC-SHA256 signature verification when a secret is configured on the trigger.
 *
 * @module routes/workflow/triggerRoutes
 */

import express from 'express';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { getTriggerManager } from '../../services/workflow/triggers/TriggerManager.js';
import { authRequired } from '../../middleware/authRequired.js';
import { listMailSources } from '../../services/workflow/triggers/mailSources.js';
import { requireFeature } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { recordWorkflowWebhookRejection } from '../../telemetry/metrics.js';
import { currentUserWorkflowSettings } from '../../services/userWorkflows/userWorkflowSettings.js';

/** Middleware that gates requests behind the 'workflows' feature flag */
const checkWorkflowsFeature = requireFeature('workflows');

/**
 * Registers all trigger-related routes on the Express app.
 *
 * @param {import('express').Express} app - The Express application
 */
export function registerTriggerRoutes(app) {
  /**
   * @swagger
   * /api/workflow-mail-sources:
   *   get:
   *     summary: The mailboxes a workflow of the caller can look into for new mail
   *     description: |
   *       `{ items }`: one entry per Outlook Mail installation the caller's groups
   *       grant, with `id`, `name` (localized), `mailboxes` (`me` for the caller's own
   *       mailbox, else the address of a shared one) and `connected`, whether the
   *       caller has connected their Microsoft account.
   *     tags:
   *       - Workflows
   *     responses:
   *       200:
   *         description: The mail sources
   *       401:
   *         description: Authentication required
   */
  app.get(
    buildServerPath('/api/workflow-mail-sources'),
    checkWorkflowsFeature,
    authRequired,
    async (req, res) => {
      res.json({ items: await listMailSources(req.user) });
    }
  );

  /**
   * POST /api/workflows/:workflowId/webhooks/:triggerId
   *
   * Public webhook endpoint. External systems (e.g. GitHub, CI pipelines)
   * call this URL to trigger a workflow execution.
   *
   * Authentication is enforced via HMAC-SHA256 signature verification
   * (headers: x-hub-signature-256 or x-signature). The trigger MUST have
   * a `secret` configured -- requests to a trigger without a secret are
   * rejected with 401, because otherwise anyone on the network could
   * fire workflows.
   *
   * The raw request body is captured for HMAC verification (parsing
   * + re-stringifying would change byte order and break valid
   * signatures from third-party services like GitHub).
   *
   * The parsed body is passed as initialData to the workflow.
   *
   * While an admin has paused unattended runs the webhook starts nothing and
   * answers 503 `UNATTENDED_RUNS_PAUSED`; the payload is not kept. A paused
   * trigger answers 409 `WORKFLOW_TRIGGER_PAUSED`. A personal workflow's
   * webhook starts at most `platform.userWorkflows.triggers.webhookRunsPerHour`
   * runs an hour (429 `RATE_LIMITED`, `Retry-After`). The run acts as the
   * trigger's owner.
   */
  app.post(
    buildServerPath('/api/workflows/:workflowId/webhooks/:triggerId'),
    // Capture the raw body for HMAC verification BEFORE JSON parsing.
    // This route bypasses the global body parser to keep byte fidelity.
    express.raw({ type: '*/*', limit: '1mb' }),
    checkWorkflowsFeature,
    async (req, res) => {
      assertValidId(req.params.workflowId, 'workflow');
      assertValidId(req.params.triggerId, 'trigger');
      const reject = (reason, code, message) => {
        recordWorkflowWebhookRejection(reason);
        return new ServiceError(code, message);
      };

      const triggerManager = getTriggerManager();
      const webhookRef = await triggerManager.resolveWebhook(
        req.params.workflowId,
        req.params.triggerId
      );

      if (!webhookRef) {
        throw reject('not_found', 'NOT_FOUND', 'Webhook trigger not found');
      }

      // Require a configured secret to prevent anonymous workflow execution
      if (!webhookRef.trigger.config.secret) {
        logger.warn({
          component: 'triggerRoutes',
          message: 'Webhook trigger has no secret configured; rejecting request',
          workflowId: req.params.workflowId,
          triggerId: req.params.triggerId
        });
        throw reject(
          'no_secret',
          'AUTH_REQUIRED',
          'Webhook trigger requires a secret. Create one in the workflow editor to enable it.'
        );
      }

      // Verify HMAC over the raw body bytes (not re-stringified JSON)
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      const signature = req.headers['x-hub-signature-256'] || req.headers['x-signature'];
      if (!webhookRef.trigger.verifyRawSignature(rawBody, signature)) {
        throw reject('bad_signature', 'AUTH_REQUIRED', 'Invalid signature');
      }

      // Parse JSON now that the signature is verified
      let initialData = {};
      if (rawBody.length > 0) {
        try {
          initialData = JSON.parse(rawBody.toString('utf8'));
        } catch {
          throw reject('bad_body', 'BAD_REQUEST', 'Invalid JSON body');
        }
      }
      initialData = withoutReservedKeys(initialData);

      // A personal workflow's webhook starts at most the runs per hour an admin
      // allows. A call that starts no run gives its count back below, so a
      // sender retrying through a pause does not use up the hour.
      const store = webhookRef.personal ? triggerManager.triggerStore() : null;
      let counted = null;
      if (store) {
        const limit = currentUserWorkflowSettings().triggers.webhookRunsPerHour;
        counted = await store.countWebhookCall(webhookRef.workflowId, webhookRef.triggerId, limit);
        if (!counted.allowed) {
          res.setHeader('Retry-After', String(counted.retryAfterSeconds || 3600));
          throw reject(
            'rate_limited',
            'RATE_LIMITED',
            `This webhook may start at most ${limit} runs an hour`
          );
        }
      }

      // The registered ID, which can differ in case from the URL's.
      const fired = await triggerManager.fireTrigger(webhookRef.workflowId, {
        id: webhookRef.triggerId,
        type: 'webhook',
        initialData
      });
      if (store && counted && !fired?.fired) {
        await store.releaseWebhookCall(webhookRef.workflowId, webhookRef.triggerId);
      }
      // An admin paused unattended runs: nothing starts, and nothing is kept.
      // A sender that retries on 503 sends it again later; one that does not
      // loses the event (holding webhooks instead is open with the product
      // owner).
      if (fired?.held) {
        throw reject(
          'paused',
          'UNATTENDED_RUNS_PAUSED',
          'Unattended runs are paused by an administrator; send the webhook again later'
        );
      }
      // The trigger itself is paused: by an admin, or because its owner may
      // no longer run the workflow. Nothing is kept.
      if (fired?.paused) {
        throw reject('paused', 'WORKFLOW_TRIGGER_PAUSED', 'This webhook is paused');
      }
      if (!fired?.fired) {
        throw reject('other', 'INTERNAL_ERROR', 'The workflow could not be started');
      }

      res.status(204).end();
    }
  );
}

export default registerTriggerRoutes;

/**
 * The webhook body without its top-level keys that start with `_`. The
 * engine keeps its own fields under such names (`_workflow`,
 * `_workflowDefinition`), so a sender cannot set them. A body that is not an
 * object is passed as it is.
 *
 * @param {unknown} body
 * @returns {unknown}
 */
export function withoutReservedKeys(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).filter(([key]) => !key.startsWith('_')));
}
