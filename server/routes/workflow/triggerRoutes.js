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
 * The webhook endpoint is intentionally public (no authRequired): each call is
 * signed with the trigger's secret (`services/workflow/triggers/webhookCalls.js`).
 *
 * @module routes/workflow/triggerRoutes
 */

import express from 'express';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { acceptWorkflowWebhookCall } from '../../services/workflow/triggers/webhookCalls.js';
import {
  WEBHOOK_MAX_BYTES,
  WEBHOOK_RATE_LIMIT
} from '../../services/scheduler/tasks/taskWebhooks.js';
import { createWorkflowWebhookLimiter } from '../../middleware/rateLimiting.js';
import { logAudit } from '../../services/AuditLogService.js';
import { segment } from '../../utils/created.js';
import { authRequired } from '../../middleware/authRequired.js';
import { listMailSources } from '../../services/workflow/triggers/mailSources.js';
import { requireFeature } from '../../featureRegistry.js';
import { recordWorkflowWebhookRejection } from '../../telemetry/metrics.js';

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
   * @swagger
   * /api/workflows/{workflowId}/webhooks/{triggerId}:
   *   post:
   *     summary: Call the webhook of a workflow
   *     description: |
   *       No sign-in: the call is signed with the webhook's secret. Headers
   *       `X-iHub-Timestamp` (Unix seconds), `X-iHub-Nonce` (32 characters of A-Z, a-z,
   *       0-9, `_` and `-`, new for each call) and `X-iHub-Signature` (`sha256=` and the
   *       hex HMAC-SHA256 of `<timestamp>.<nonce>.<raw body>`). A sender that can sign
   *       only the body, such as GitHub, sends `X-Hub-Signature-256` instead; the same
   *       body then starts one run in 30 days.
   *
   *       The JSON body (at most 1 MB) becomes the input of the run, which acts as the
   *       trigger's owner. Returns 202 with `executionId`, `workflowId`, `status` and
   *       `startedAt`; `Location` names the run. The same call sent again starts no
   *       second run: 409 `WEBHOOK_REPLAYED`, with the run in `details.executionId`.
   *     tags:
   *       - Workflows
   *     responses:
   *       202: { description: The run the call started }
   *       400: { description: The body is not JSON }
   *       401: { description: "`WEBHOOK_SIGNATURE_INVALID`; `AUTH_REQUIRED` while the webhook has no secret" }
   *       404: { description: No such webhook }
   *       409: { description: "`WEBHOOK_REPLAYED`, `RUN_IN_PROGRESS`, `WORKFLOW_TRIGGER_PAUSED`" }
   *       413: { description: The body is larger than 1 MB }
   *       429: { description: "More than 60 calls of this webhook in a minute, or the hourly limit of a personal workflow" }
   *       503: { description: "`UNATTENDED_RUNS_PAUSED`: send it again later" }
   */
  // The raw bytes are what was signed: this route bypasses the global parser.
  const rawBody = express.raw({ type: () => true, limit: WEBHOOK_MAX_BYTES });
  app.post(
    buildServerPath('/api/workflows/:workflowId/webhooks/:triggerId'),
    checkWorkflowsFeature,
    // A call the limiter refuses never reaches the handler: counted here.
    (req, res, next) => {
      res.on('finish', () => {
        if (res.statusCode === 429 && !res.locals.webhookOutcome) {
          recordWorkflowWebhookRejection('rate_limited');
        }
      });
      next();
    },
    createWorkflowWebhookLimiter(WEBHOOK_RATE_LIMIT),
    (req, res, next) =>
      rawBody(req, res, error => {
        if (!error) return next();
        const tooLarge = error.type === 'entity.too.large';
        res.locals.webhookOutcome = tooLarge ? 'too_large' : 'bad_body';
        recordWorkflowWebhookRejection(res.locals.webhookOutcome);
        return next(
          tooLarge
            ? new ServiceError('PAYLOAD_TOO_LARGE', 'The body of a webhook call is at most 1 MB')
            : new ServiceError('BAD_REQUEST', 'The body could not be read')
        );
      }),
    async (req, res) => {
      assertValidId(req.params.workflowId, 'workflow');
      assertValidId(req.params.triggerId, 'trigger');
      res.setHeader('Cache-Control', 'no-store');
      try {
        const { run, outcome } = await acceptWorkflowWebhookCall({
          workflowId: req.params.workflowId,
          triggerId: req.params.triggerId,
          headers: req.headers,
          rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
        });
        res.locals.webhookOutcome = outcome;
        if (outcome === 'accepted') {
          logAudit({
            req,
            action: 'execute',
            resource: 'workflowTrigger',
            resourceId: `${run.workflowId}/${req.params.triggerId}`,
            summary: `A webhook call started a run of workflow ${run.workflowId}`
          });
        }
        res.setHeader(
          'Location',
          buildServerPath(`/api/workflows/executions/${segment(run.executionId)}`)
        );
        res.status(202).json(run);
      } catch (error) {
        res.locals.webhookOutcome = error?.webhookOutcome || 'other';
        recordWorkflowWebhookRejection(res.locals.webhookOutcome);
        if (error?.retryAfterSeconds) {
          res.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        throw error;
      }
    }
  );
}

export default registerTriggerRoutes;
