// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Models → Routing: the model routing policy of
 * `config/modelRouting.json` (#2900, step 5).
 *
 *   GET  /api/admin/model-routing        the policy, which models each level can use, warnings
 *   PUT  /api/admin/model-routing        replace the policy; 400 when it fails the schema
 *   POST /api/admin/model-routing/_try   what a sample message would do (saved policy or a draft)
 *
 * Reads answer the revision of the stored file as `ETag`; a write with an
 * `If-Match` that no longer names it is refused with 412 and writes nothing.
 * The file reloads through the config cache: a change applies to the next turn.
 *
 * A change of the rollout mode (`mode` or an app's `appModes` entry) is an
 * audit entry of its own. `_try` never calls a model and never writes its
 * text anywhere: not to the audit log, not to a metric, not to a log line.
 *
 * @module routes/admin/modelRouting
 */
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertIfMatch, revisionOf, setRevisionHeaders } from '../../utils/configRevision.js';
import configStore from '../../services/config/ConfigStore.js';
import {
  describeRoutingIssue,
  MODEL_ROUTING_OFF,
  modelRoutingConfigSchema
} from '../../validators/modelRoutingConfigSchema.js';
import { routingCoverage, routingWarnings, tryRoute } from '../../services/routing/routingAdmin.js';

const FILE = 'config/modelRouting.json';
const RESOURCE = 'model routing policy';
/** Longest sample text `_try` checks. */
export const MAX_TRY_TEXT_CHARS = 20000;

/** A failed schema check, by place and code: Zod's messages can quote what was entered. */
function validationError(error) {
  return new ServiceError(
    'VALIDATION_FAILED',
    `Invalid model routing policy: ${error.issues.slice(0, 10).map(describeRoutingIssue).join('; ')}`,
    {
      details: {
        issues: error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code }))
      }
    }
  );
}

function modelsNow() {
  return configCache.getModels?.()?.data || [];
}

/** The policy with what the page shows beside it. */
function view(policy) {
  const models = modelsNow();
  return {
    config: policy,
    coverage: routingCoverage(policy, models),
    warnings: routingWarnings(policy, models)
  };
}

/** The rollout of each app that differs between two policies, and the global mode. */
function rolloutChanges(before, after) {
  const changes = [];
  if ((before?.mode || 'off') !== after.mode) {
    changes.push({ scope: 'global', from: before?.mode || 'off', to: after.mode });
  }
  const apps = new Set([
    ...Object.keys(before?.appModes || {}),
    ...Object.keys(after.appModes || {})
  ]);
  for (const appId of apps) {
    const from = before?.appModes?.[appId] ?? null;
    const to = after.appModes?.[appId] ?? null;
    if (from !== to) changes.push({ scope: 'app', appId, from, to });
  }
  return changes;
}

export default function registerAdminModelRoutingRoutes(app) {
  /**
   * @swagger
   * /api/admin/model-routing:
   *   get:
   *     summary: Read the model routing policy
   *     description: "The policy of modelRouting.json (routing off when there is none), the models each level can use (`coverage`) and what disagrees in it (`warnings`). `ETag` carries the revision of the stored file, for `If-Match` on writes."
   *     tags: [Admin - Model routing]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: The policy
   *       401:
   *         description: Not signed in as an admin
   */
  app.get(buildServerPath('/api/admin/model-routing'), adminAuth, async (req, res) => {
    const stored = await configStore.readJson(FILE);
    // A file that exists but is not JSON (edited by hand): the page shows the
    // policy in force and lets a save replace the file. Its revision is the
    // one of a missing file, which the repairing PUT checks against.
    const unparseable = stored === null && (await configStore.exists(FILE));
    const parsed = stored ? modelRoutingConfigSchema.safeParse(stored) : null;
    setRevisionHeaders(res, revisionOf(stored));
    // A stored file that fails the schema is shown as the policy in force:
    // the cache kept the last good copy, or routing off.
    const policy = parsed?.success
      ? parsed.data
      : configCache.getModelRouting() || MODEL_ROUTING_OFF;
    res.json({
      ...view(policy),
      stored: stored !== null || unparseable,
      valid: unparseable ? false : !stored || parsed.success
    });
  });

  /**
   * @swagger
   * /api/admin/model-routing:
   *   put:
   *     summary: Replace the model routing policy
   *     description: "Checks the policy against the schema and writes modelRouting.json. Applies to the next turn. Answers the saved policy with `coverage` and `warnings`. With `If-Match`, a policy changed since it was read is refused with 412."
   *     tags: [Admin - Model routing]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: The saved policy
   *       400:
   *         description: The policy fails the schema
   *       412:
   *         description: The policy was changed since it was read
   */
  app.put(buildServerPath('/api/admin/model-routing'), adminAuth, async (req, res) => {
    const parsed = modelRoutingConfigSchema.safeParse(req.body || {});
    if (!parsed.success) throw validationError(parsed.error);
    let before = null;
    const { data } = await configStore.updateJson(
      FILE,
      (current, { unparseable } = {}) => {
        // A file that is not JSON is replaced by a full save: the admin's way
        // to repair it. The read answered the revision of a missing file.
        assertIfMatch(req, unparseable ? null : current, RESOURCE);
        before = unparseable ? null : current;
        return parsed.data;
      },
      { replaceUnparseable: true }
    );
    await configCache.refreshCacheEntry(FILE);
    req._auditLogged = true;
    logAudit({
      req,
      action: 'update',
      resource: 'model-routing',
      resourceId: 'modelRouting',
      summary: 'Updated the model routing policy'
    });
    const changes = rolloutChanges(before, parsed.data);
    if (changes.length > 0) {
      logAudit({
        req,
        action: 'update',
        resource: 'model-routing',
        resourceId: 'modelRouting',
        summary: 'Changed the rollout of model routing',
        details: { changes }
      });
    }
    setRevisionHeaders(res, revisionOf(data));
    res.json(view(parsed.data));
  });

  /**
   * @swagger
   * /api/admin/model-routing/_try:
   *   post:
   *     summary: Show what a sample message would do
   *     description: "The sample's level and why, the route a pattern picks (the judge is not asked), the model Automatic would pick and why each other model was left out. Uses `config` when given (a draft), otherwise the saved policy. Calls no model and keeps nothing of the text."
   *     tags: [Admin - Model routing]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: What the router would do
   *       400:
   *         description: No text, a text that is too long, or a draft that fails the schema
   */
  app.post(buildServerPath('/api/admin/model-routing/_try'), adminAuth, (req, res) => {
    // The audit middleware would copy the body, with the sample text, into the audit log.
    req._auditLogged = true;
    const { text, appId, config, groups } = req.body || {};
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TRY_TEXT_CHARS) {
      throw new ServiceError(
        'VALIDATION_FAILED',
        `text must be a string of 1 to ${MAX_TRY_TEXT_CHARS} characters`,
        { details: { field: 'text', max: MAX_TRY_TEXT_CHARS } }
      );
    }
    let policy = configCache.getModelRouting() || MODEL_ROUTING_OFF;
    if (config !== undefined) {
      const parsed = modelRoutingConfigSchema.safeParse(config);
      if (!parsed.success) throw validationError(parsed.error);
      policy = parsed.data;
    }
    const apps = configCache.getApps?.(true)?.data || [];
    const chosenApp =
      typeof appId === 'string' && appId ? apps.find(entry => entry.id === appId) || null : null;
    if (appId && !chosenApp) {
      throw new ServiceError('NOT_FOUND', `App not found: ${appId}`, { details: { appId } });
    }
    res.json(
      tryRoute({
        policy,
        models: modelsNow(),
        app: chosenApp,
        groups: Array.isArray(groups) ? groups.filter(group => typeof group === 'string') : [],
        text
      })
    );
  });
}
