// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails: the content guardrails of `config/guardrails.json`
 * (concept `concepts/guardrails-and-ai-monitoring/`, #4432).
 *
 *   GET    /api/admin/guardrails            every guardrail, `{ items, nextCursor }`
 *   GET    /api/admin/guardrails/{id}       one guardrail
 *   POST   /api/admin/guardrails            create; 201 + Location; 409 on a taken id
 *   PUT    /api/admin/guardrails/{id}       replace; the id in the path wins
 *   DELETE /api/admin/guardrails/{id}       204; its events stay
 *   POST   /api/admin/guardrails/_test      run a guardrail (saved or not) over a sample text
 *   GET    /api/admin/guardrail-templates   starting points for a new guardrail
 *
 * Reads answer the revision of the stored file as `ETag`; a write with an
 * `If-Match` that no longer names it is refused with 412 and writes nothing
 * (`utils/configRevision.js`). The file reloads through the config cache, so a
 * change applies to the next model call without a restart.
 *
 * A switch from observing to acting (warn or block), on or off, is an audit
 * entry of its own and the security event `guardrail_mode_change`.
 *
 * `_test` never writes its text anywhere: not to the audit log (the request
 * is marked as audited so the middleware does not copy the body), not to the
 * guardrail events, not to a log line.
 *
 * @module routes/admin/guardrails
 */
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertIfMatch, revisionOf, setRevisionHeaders } from '../../utils/configRevision.js';
import configStore from '../../services/config/ConfigStore.js';
import { sendCreated, segment } from '../../utils/created.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';
import {
  RESERVED_GUARDRAIL_IDS,
  guardrailSchema,
  guardrailsConfigSchema
} from '../../validators/guardrailsConfigSchema.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { checkTextWithEntities } from '../../services/guardrails/GuardrailChain.js';
import { addRemoteFindings } from '../../services/guardrails/remoteDetectors.js';
import { TOOL_STAGES } from '../../../shared/guardrails/kinds.js';
import { GUARDRAIL_TEMPLATES } from '../../services/guardrails/templates.js';
import { resolveCheckModel } from '../../services/guardrails/detectors/modelCheck.js';

const FILE = 'config/guardrails.json';

/** The part a Try-it sample stands for, by the first stage the guardrail checks. */
const PART_OF_STAGE = Object.freeze({
  input: 'userMessage',
  output: 'answer',
  toolArguments: 'toolArguments',
  toolResult: 'toolResult'
});
const RESOURCE = 'guardrails';
/** Longest sample text `_test` checks. */
export const MAX_TEST_TEXT_CHARS = 20000;

function validationError(error, what = 'guardrail') {
  return new ServiceError(
    'VALIDATION_FAILED',
    `Invalid ${what}: ${error.issues
      .slice(0, 10)
      .map(issue => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ')}`,
    {
      details: {
        issues: error.issues.map(issue => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message
        }))
      }
    }
  );
}

/**
 * Refuse a model check (#4435) whose model is missing, switched off, not a
 * chat model or unable to answer in JSON. Checked on save and in Try it, not
 * in the schema: a model removed later must not invalidate the whole file
 * (the check then fails, and the guardrail's `onError` applies).
 *
 * @param {Object} guardrail - Validated
 */
function assertModelCheckModels(guardrail) {
  const issues = [];
  guardrail.detectors.forEach((detector, index) => {
    if (detector.type !== 'modelCheck') return;
    try {
      resolveCheckModel(detector.model);
    } catch (error) {
      issues.push({
        path: `detectors.${index}.model`,
        code: 'custom',
        message:
          error.code === 'MODEL_CHECK_UNSUPPORTED'
            ? 'This model cannot answer in JSON: pick another'
            : 'Pick a chat model that is switched on'
      });
    }
  });
  if (issues.length === 0) return;
  throw new ServiceError(
    'VALIDATION_FAILED',
    `Invalid guardrail: ${issues.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`,
    { details: { issues } }
  );
}

function notFound(id) {
  return new ServiceError('NOT_FOUND', `Guardrail not found: ${id}`, { details: { id } });
}

/** The stored file; `null` when there is none. Strict: an unreadable file is an error. */
function readStored() {
  return configStore.readJsonStrict(FILE);
}

function guardrailsOf(stored) {
  return Array.isArray(stored?.guardrails) ? stored.guardrails : [];
}

function acting(guardrail) {
  return Boolean(guardrail && guardrail.enabled !== false && guardrail.action !== 'observe');
}

/**
 * Write the file through a mutator that gets the stored body, checks
 * `If-Match` inside the store's lock and returns the new body.
 */
async function update(req, mutate) {
  const { data } = await configStore.updateJson(FILE, current => {
    assertIfMatch(req, current, RESOURCE);
    const body = current && typeof current === 'object' ? current : { version: 1, guardrails: [] };
    const next = mutate({ version: 1, guardrails: [...guardrailsOf(body)] });
    const parsed = guardrailsConfigSchema.safeParse(next);
    if (!parsed.success) throw validationError(parsed.error, 'guardrails configuration');
    return parsed.data;
  });
  await configCache.refreshCacheEntry(FILE);
  return data;
}

/** The host of an address, for the audit log: no path, no query. */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** Audit a change, and a switch between observing and acting on its own. */
function auditChange(req, { action, before, after, id }) {
  logAudit({
    req,
    action,
    resource: 'guardrail',
    resourceId: id,
    summary: `${action} guardrail ${id}`
  });
  if (acting(before) !== acting(after)) {
    logAudit({
      req,
      action: 'update',
      resource: 'guardrail',
      resourceId: id,
      summary: `Guardrail ${id} switched from ${acting(before) ? 'acting' : 'observing'} to ${
        acting(after) ? 'acting' : 'observing'
      }`,
      details: {
        from: before ? { action: before.action, enabled: before.enabled !== false } : null,
        to: after ? { action: after.action, enabled: after.enabled !== false } : null
      }
    });
    recordSecurityEvent('guardrail_mode_change');
  }
}

export default function registerAdminGuardrailRoutes(app) {
  /**
   * @swagger
   * /api/admin/guardrails:
   *   get:
   *     summary: List the content guardrails
   *     description: "`{ items, nextCursor }` with every guardrail of guardrails.json, enabled or not. `ETag` carries the revision of the stored file, for `If-Match` on writes."
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The guardrails
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/guardrails'), adminAuth, async (req, res) => {
    const stored = await readStored();
    setRevisionHeaders(res, revisionOf(stored));
    res.json({ items: guardrailsOf(stored), nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/guardrail-templates:
   *   get:
   *     summary: Starting points for a new guardrail
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ items }`: templates, each a guardrail without an id"
   */
  app.get(buildServerPath('/api/admin/guardrail-templates'), adminAuth, (req, res) => {
    res.json({ items: GUARDRAIL_TEMPLATES });
  });

  /**
   * @swagger
   * /api/admin/guardrails/_test:
   *   post:
   *     summary: Run a guardrail over a sample text
   *     description: |
   *       Body `{ guardrail, text }`: a guardrail as it would be saved (it need not
   *       be saved) and a text of at most 20,000 characters. Answers the findings
   *       with their offsets in `text`, the verdict and the time it took. Nothing
   *       is stored: no event, no audit entry with the text, no log line.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ findings: [{ kind, label, detector, start, end }], verdict, durationMs }`; a model check adds `modelCheck: { verdict, categories, confidence, latencyMs, structured, truncated }`, or `serviceError` with a closed code such as `MODEL_CHECK_TIMEOUT`"
   *       400:
   *         description: "`VALIDATION_FAILED`: an invalid guardrail, a model check whose model is missing or cannot answer in JSON, or a text that is too long"
   */
  app.post(buildServerPath('/api/admin/guardrails/_test'), adminAuth, async (req, res) => {
    // The audit middleware would copy the body, with the sample text, into the
    // audit log at verbosity `request` or `full`.
    req._auditLogged = true;
    const { guardrail, text } = req.body || {};
    if (typeof text !== 'string' || text.length > MAX_TEST_TEXT_CHARS) {
      throw new ServiceError(
        'VALIDATION_FAILED',
        `text must be a string of at most ${MAX_TEST_TEXT_CHARS} characters`,
        { details: { field: 'text', max: MAX_TEST_TEXT_CHARS } }
      );
    }
    const parsed = guardrailSchema.safeParse({ id: 'try-it', ...(guardrail || {}) });
    if (!parsed.success) throw validationError(parsed.error);
    assertModelCheckModels(parsed.data);
    const compiled = compileGuardrail({ ...parsed.data, enabled: true });
    const stage = ['input', 'output', ...TOOL_STAGES].find(each => compiled.stages.includes(each));
    const parts = [{ part: PART_OF_STAGE[stage], text }];
    // The sample stands for the person's own message, whatever the scope.
    const guardrails = [{ ...compiled, scope: ['userMessage'] }];
    const started = performance.now();
    // An entity model reads the sample first (#4434): a model that is not
    // installed or too slow shows as the guardrail's failure.
    const local = await checkTextWithEntities({ stage, parts, guardrails });
    // A check service is asked too (#4434), with the address being edited,
    // even when a pattern of the draft already refuses the sample: the admin
    // tests the service with realistic text.
    const services = compiled.detectors.filter(detector => detector.type === 'webhook');
    const credentialRefs = [
      ...new Set(
        services.flatMap(detector =>
          [detector.credentialRef, detector.signingCredentialRef].filter(Boolean)
        )
      )
    ];
    if (credentialRefs.length > 0) {
      // A credential sent to an address being edited: who, which and where to,
      // never the sample.
      logAudit({
        req,
        action: 'execute',
        resource: 'guardrail',
        resourceId: typeof guardrail?.id === 'string' ? guardrail.id.slice(0, 64) : 'try-it',
        summary: 'Guardrail Try it sent credentials to a check service',
        details: {
          credentialRefs,
          hosts: [...new Set(services.map(detector => hostOf(detector.url)))]
        }
      });
    }
    const { verdict, results } = await addRemoteFindings(local, {
      guardrails,
      parts,
      stage,
      exhaustive: true,
      context: { requestId: 'try-it', appId: null, modelId: null, user: null },
      // Never an answer kept from before: the admin may just have fixed the service.
      fresh: true,
      // A model check runs too (#4435), whatever its share of runs.
      modelChecks: true,
      sample: false
    });
    const durationMs = performance.now() - started;
    const result = results[0];
    res.json({
      findings: (result?.findings || []).map(({ kind, label, detector, start, end }) => ({
        kind,
        ...(label ? { label } : {}),
        detector,
        start,
        end
      })),
      kinds: result?.kinds || {},
      verdict,
      failure: result?.failure || null,
      // Why a check service failed: a closed code such as WEBHOOK_TIMEOUT.
      ...(result?.serviceErrors?.length ? { serviceError: result.serviceErrors[0] } : {}),
      // What a model check answered (#4435): never the model's own words.
      ...(result?.modelCheck ? { modelCheck: result.modelCheck } : {}),
      durationMs: Math.round(durationMs * 100) / 100
    });
  });

  /**
   * @swagger
   * /api/admin/guardrails/{id}:
   *   get:
   *     summary: Get one guardrail
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: The guardrail; `ETag` carries the revision of the stored file
   *       404:
   *         description: No guardrail with this id
   */
  app.get(buildServerPath('/api/admin/guardrails/:id'), adminAuth, async (req, res) => {
    const stored = await readStored();
    const found = guardrailsOf(stored).find(guardrail => guardrail.id === req.params.id);
    if (!found) throw notFound(req.params.id);
    setRevisionHeaders(res, revisionOf(stored));
    res.json(found);
  });

  /**
   * @swagger
   * /api/admin/guardrails:
   *   post:
   *     summary: Create a guardrail
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       201:
   *         description: Created; `Location` names the guardrail
   *       400:
   *         description: "`VALIDATION_FAILED`"
   *       409:
   *         description: "`CONFLICT`: a guardrail with this id exists"
   *       412:
   *         description: "`PRECONDITION_FAILED`: the file changed since the read `If-Match` names"
   */
  app.post(buildServerPath('/api/admin/guardrails'), adminAuth, async (req, res) => {
    const parsed = guardrailSchema.safeParse(req.body || {});
    if (!parsed.success) throw validationError(parsed.error);
    assertModelCheckModels(parsed.data);
    const created = parsed.data;
    if (RESERVED_GUARDRAIL_IDS.includes(created.id)) {
      throw new ServiceError(
        'VALIDATION_FAILED',
        `The id ${created.id} is reserved for an admin page`,
        {
          details: { id: created.id }
        }
      );
    }
    const saved = await update(req, config => {
      if (config.guardrails.some(guardrail => guardrail.id === created.id)) {
        throw new ServiceError('CONFLICT', `A guardrail with the id ${created.id} exists`, {
          details: { id: created.id }
        });
      }
      config.guardrails.push(created);
      return config;
    });
    req._auditLogged = true;
    auditChange(req, { action: 'create', before: null, after: created, id: created.id });
    setRevisionHeaders(res, revisionOf(saved));
    sendCreated(res, `/api/admin/guardrails/${segment(created.id)}`, created);
  });

  /**
   * @swagger
   * /api/admin/guardrails/{id}:
   *   put:
   *     summary: Replace a guardrail
   *     description: The whole guardrail; the id in the path wins over one in the body.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Saved; `ETag` carries the new revision
   *       400:
   *         description: "`VALIDATION_FAILED`"
   *       404:
   *         description: No guardrail with this id
   *       412:
   *         description: "`PRECONDITION_FAILED`"
   */
  app.put(buildServerPath('/api/admin/guardrails/:id'), adminAuth, async (req, res) => {
    const { id } = req.params;
    const parsed = guardrailSchema.safeParse({ ...(req.body || {}), id });
    if (!parsed.success) throw validationError(parsed.error);
    assertModelCheckModels(parsed.data);
    let before = null;
    const saved = await update(req, config => {
      const index = config.guardrails.findIndex(guardrail => guardrail.id === id);
      if (index === -1) throw notFound(id);
      before = config.guardrails[index];
      config.guardrails[index] = parsed.data;
      return config;
    });
    req._auditLogged = true;
    auditChange(req, { action: 'update', before, after: parsed.data, id });
    setRevisionHeaders(res, revisionOf(saved));
    res.json(parsed.data);
  });

  /**
   * @swagger
   * /api/admin/guardrails/{id}:
   *   delete:
   *     summary: Delete a guardrail
   *     description: Its events stay in the Safety tab until their retention ends.
   *     tags: [Admin - Guardrails]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       204:
   *         description: Deleted
   *       404:
   *         description: No guardrail with this id
   *       412:
   *         description: "`PRECONDITION_FAILED`"
   */
  app.delete(buildServerPath('/api/admin/guardrails/:id'), adminAuth, async (req, res) => {
    const { id } = req.params;
    let before = null;
    await update(req, config => {
      const index = config.guardrails.findIndex(guardrail => guardrail.id === id);
      if (index === -1) throw notFound(id);
      before = config.guardrails[index];
      config.guardrails.splice(index, 1);
      return config;
    });
    req._auditLogged = true;
    auditChange(req, { action: 'delete', before, after: null, id });
    res.status(204).end();
  });
}
