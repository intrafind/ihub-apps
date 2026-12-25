// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser check of the content guardrails (#4432, level 1).
 *
 * - `GET  /api/guardrails/client-config?appId=&modelId=&language=`: the
 *   guardrails the browser checks a message against while it is typed
 *   (`services/guardrails/clientConfig.js`).
 * - `POST /api/guardrails/browser-events`: what the person did after the
 *   browser warned, or what the browser would have warned about in test mode.
 *   Counts by kind only, never text. Recorded like the server's guardrail
 *   events (`src: "browser"`) while usage tracking is on, and counted in
 *   `ihub.guardrail.browser.events`.
 *
 * - `GET  /api/guardrails/browser-model/files/{sha256}/{fileName}`: a file of
 *   the entity model the browser check runs (#4437,
 *   `services/guardrails/browserModel.js`). The client config names the files.
 *
 * The browser check is a convenience for the person; the server check always
 * runs and never trusts what the browser says.
 */
import path from 'node:path';
import { z } from 'zod';
import { authRequired } from '../middleware/authRequired.js';
import { canUserAccessResource } from '../utils/authorization.js';
import {
  createGuardrailBrowserEventsLimiter,
  createGuardrailModelFilesLimiter
} from '../middleware/rateLimiting.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import validate from '../validators/validate.js';
import { buildClientConfig } from '../services/guardrails/clientConfig.js';
import { getBrowserModel } from '../services/guardrails/browserModel.js';
import { requireFeature } from '../featureRegistry.js';
import {
  appendGuardrailEvent,
  GUARDRAIL_EVENT_VERSION
} from '../services/guardrails/guardrailEvents.js';
import { getCompiledGuardrails } from '../services/guardrails/guardrailConfig.js';
import {
  getUsageTrackingMode,
  isUsageTrackingEnabled,
  resolveIdentity
} from '../services/usage/usageRecorder.js';
import {
  GUARDRAIL_BROWSER_EVENTS,
  GUARDRAIL_BROWSER_MODEL_OUTCOMES,
  GUARDRAIL_BROWSER_MODEL_REASONS,
  recordGuardrailBrowserEvent,
  recordGuardrailBrowserModel
} from '../telemetry/metrics.js';
import { ENTITY_KINDS, FINDING_KINDS, SERVER_ONLY_KINDS } from '../../shared/guardrails/kinds.js';
import { ENTITY_MODEL_FILES } from '../../shared/guardrails/entityModels.js';
import { LANGUAGE_CODE_PATTERN } from '../../shared/validationPatterns.js';
import logger from '../utils/logger.js';

/** Most events of one report. */
export const MAX_BROWSER_EVENTS = 20;

/** The longest load of the browser's model a report may name. */
const MAX_MODEL_LOAD_MS = 600_000;

const BROWSER_KINDS = FINDING_KINDS.filter(kind => !SERVER_ONLY_KINDS.includes(kind));

const configId = z.string().trim().min(1).max(200);

const clientConfigSchema = {
  query: z
    .object({
      appId: configId.optional(),
      modelId: configId.optional(),
      language: z.string().regex(LANGUAGE_CODE_PATTERN).optional()
    })
    .strict()
};

const browserEventsSchema = {
  body: z
    .object({
      items: z
        .array(
          z
            .object({
              guardrailId: z.string().min(1).max(100),
              type: z.enum(GUARDRAIL_BROWSER_EVENTS),
              kinds: z
                .partialRecord(z.enum(BROWSER_KINDS), z.number().int().min(1).max(1000))
                .refine(kinds => Object.keys(kinds).length > 0, { message: 'Name what was found' }),
              appId: configId.optional(),
              modelId: configId.optional()
            })
            .strict()
        )
        .max(MAX_BROWSER_EVENTS)
        .default([]),
      // Whether the entity model ran in this browser (#4437).
      model: z
        .object({
          outcome: z.enum(GUARDRAIL_BROWSER_MODEL_OUTCOMES),
          reason: z.enum(GUARDRAIL_BROWSER_MODEL_REASONS).optional(),
          durationMs: z.number().int().min(0).max(MAX_MODEL_LOAD_MS).optional()
        })
        .strict()
        .optional()
    })
    .strict()
    .refine(body => body.items.length > 0 || body.model, {
      path: ['items'],
      message: 'Report at least one event'
    })
};

const modelFileSchema = {
  params: z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    fileName: z.enum(ENTITY_MODEL_FILES)
  })
};

function detectorOfKind(kind) {
  if (kind === 'word') return 'wordlist';
  if (kind === 'custom') return 'regex';
  return ENTITY_KINDS.includes(kind) ? 'entities' : 'builtin';
}

/** The detector label of an event from the kinds the browser found. */
function detectorOf(kinds) {
  const types = new Set(Object.keys(kinds).map(detectorOfKind));
  return types.size === 1 ? [...types][0] : 'mixed';
}

/**
 * The action an event counts as: what the browser would have done in test
 * mode is observed (`would` keeps it); a masked or edited message was warned
 * about (or blocked).
 */
function actionOf(type, guardrail) {
  return type === 'browser_would_warn' ? 'observe' : guardrail.action;
}

/**
 * An app or model id the person may use, else `null`: the guardrails of an
 * app they cannot open (and its word lists) are not theirs to read.
 */
function usable(user, type, id) {
  return id && canUserAccessResource(user, type, id) ? id : null;
}

/** The browser config of one request's person, app and model. */
function configFor(user, { appId, modelId, language = null }, browserModel, guardrails) {
  return buildClientConfig({
    user,
    appId: usable(user, 'apps', appId),
    modelId: usable(user, 'models', modelId),
    language,
    browserModel,
    ...(guardrails ? { guardrails } : {})
  });
}

export default function registerGuardrailRoutes(app) {
  /**
   * @swagger
   * /api/guardrails/client-config:
   *   get:
   *     summary: The guardrails the browser checks a message against
   *     tags: [Guardrails]
   *     parameters:
   *       - { in: query, name: appId, schema: { type: string } }
   *       - { in: query, name: modelId, schema: { type: string } }
   *       - { in: query, name: language, schema: { type: string } }
   *     responses:
   *       200:
   *         description: >-
   *           guardrails (id, name, message, mode test or active, action, choices,
   *           reasonRequired, detectors, entities), browserModel and etag. Only guardrails whose
   *           browser check is on; never secrets of the installation. `browserModel` (id, version,
   *           settings, files with name, size and sha256) is the entity model the browser runs for
   *           the guardrails with `entities`, or null.
   */
  app.get(
    buildServerPath('/api/guardrails/client-config'),
    authRequired,
    validate(clientConfigSchema),
    async (req, res) => {
      const browserModel = await getBrowserModel();
      res.set('Cache-Control', 'private, no-store');
      res.json(configFor(req.user || null, req.query, browserModel));
    }
  );

  /**
   * @swagger
   * /api/guardrails/browser-model/files/{sha256}/{fileName}:
   *   get:
   *     summary: A file of the entity model the browser check runs
   *     description: >-
   *       The client config names the files. The address holds the file's SHA-256, so a browser may
   *       keep a file for good.
   *     tags: [Guardrails]
   *     parameters:
   *       - { in: path, name: sha256, required: true, schema: { type: string } }
   *       - { in: path, name: fileName, required: true, schema: { type: string, enum: [config.json, tokenizer.json, tokenizer_config.json, model.onnx] } }
   *     responses:
   *       200: { description: The file }
   *       403: { description: "`FEATURE_DISABLED`: the feature is off" }
   *       404: { description: Not a file of the model browsers run now }
   *       429: { description: Too many downloads }
   */
  app.get(
    buildServerPath('/api/guardrails/browser-model/files/:sha256/:fileName'),
    authRequired,
    createGuardrailModelFilesLimiter(),
    requireFeature('guardrailBrowserModel'),
    validate(modelFileSchema),
    async (req, res, next) => {
      const { sha256, fileName } = req.params;
      const model = await getBrowserModel();
      const file = model?.files.find(each => each.name === fileName && each.sha256 === sha256);
      if (!file) throw new ServiceError('NOT_FOUND', 'No such file of the browser model');
      res.sendFile(
        path.basename(file.name),
        {
          root: model.dir,
          dotfiles: 'allow',
          lastModified: false,
          cacheControl: false,
          headers: {
            'Cache-Control': 'private, max-age=31536000, immutable',
            ETag: `"${sha256}"`,
            'Content-Type': fileName.endsWith('.json')
              ? 'application/json'
              : 'application/octet-stream'
          }
        },
        error => {
          // A browser that left the page is no failure.
          if (error && !res.headersSent) next(error);
        }
      );
    }
  );

  const limiter = createGuardrailBrowserEventsLimiter();

  /**
   * @swagger
   * /api/guardrails/browser-events:
   *   post:
   *     summary: Report what the person did after the browser check warned
   *     tags: [Guardrails]
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               items:
   *                 type: array
   *                 maxItems: 20
   *                 items:
   *                   type: object
   *                   properties:
   *                     guardrailId: { type: string }
   *                     type: { type: string, enum: [browser_would_warn, masked_in_browser, edited] }
   *                     kinds: { type: object, additionalProperties: { type: integer } }
   *                     appId: { type: string }
   *                     modelId: { type: string }
   *               model:
   *                 type: object
   *                 description: Whether the entity model ran in this browser
   *                 properties:
   *                   outcome: { type: string, enum: [loaded, failed, skipped, late] }
   *                   reason: { type: string, enum: [none, unsupported, device, save_data, network, integrity, runtime] }
   *                   durationMs: { type: integer }
   *     responses:
   *       202: { description: Accepted }
   *       400: { description: A guardrail without a browser check here, or a malformed report }
   *       429: { description: Too many reports }
   */
  app.post(
    buildServerPath('/api/guardrails/browser-events'),
    authRequired,
    limiter,
    validate(browserEventsSchema),
    async (req, res) => {
      const user = req.user || null;
      const all = getCompiledGuardrails();
      const browserModel = await getBrowserModel();
      const accepted = [];
      for (const [index, item] of req.body.items.entries()) {
        // Only a guardrail this person's browser was given for that app and model.
        const offered = configFor(user, item, browserModel, all).guardrails.find(
          entry => entry.id === item.guardrailId
        );
        if (!offered) {
          throw new ServiceError(
            'VALIDATION_FAILED',
            'The browser check of this guardrail is not on here',
            { details: [{ path: ['items', index, 'guardrailId'], message: 'Unknown guardrail' }] }
          );
        }
        if (item.type !== 'browser_would_warn' && offered.mode !== 'active') {
          throw new ServiceError(
            'VALIDATION_FAILED',
            'This guardrail only observes in the browser',
            { details: [{ path: ['items', index, 'type'], message: 'Only in test mode' }] }
          );
        }
        const entityKinds = offered.entities?.kinds || [];
        if (
          Object.keys(item.kinds).some(
            kind => ENTITY_KINDS.includes(kind) && !entityKinds.includes(kind)
          )
        ) {
          throw new ServiceError(
            'VALIDATION_FAILED',
            'This guardrail does not look for these kinds in the browser',
            { details: [{ path: ['items', index, 'kinds'], message: 'Unknown kind' }] }
          );
        }
        accepted.push({ item, guardrail: offered });
      }

      for (const { item, guardrail } of accepted) {
        recordGuardrailBrowserEvent(item.type, actionOf(item.type, guardrail));
      }
      // A report that crossed with the switch-off of the model counts nothing.
      const model = browserModel ? req.body.model : null;
      if (model) {
        recordGuardrailBrowserModel({
          outcome: model.outcome,
          reason: model.reason,
          ...(model.durationMs !== undefined ? { seconds: model.durationMs / 1000 } : {})
        });
      }
      if (isUsageTrackingEnabled()) await recordBrowserEvents(user, accepted, model);
      res.status(202).end();
    }
  );
}

/** Append the events of an accepted report; a failure is logged, not answered. */
async function recordBrowserEvents(user, accepted, model) {
  try {
    const mode = getUsageTrackingMode();
    const identity = await resolveIdentity({ user, conversationId: null, mode });
    const ts = new Date().toISOString();
    if (model) {
      appendGuardrailEvent({
        v: GUARDRAIL_EVENT_VERSION,
        ts,
        type: 'browser_model',
        src: 'browser',
        cid: identity.cid,
        uid: identity.uid,
        outcome: model.outcome,
        ...(model.reason ? { reason: model.reason } : {})
      });
    }
    for (const { item, guardrail } of accepted) {
      appendGuardrailEvent({
        v: GUARDRAIL_EVENT_VERSION,
        ts,
        type: item.type,
        rid: null,
        run: null,
        cid: identity.cid,
        uid: identity.uid,
        ...(mode !== 'anonymous' && Array.isArray(user?.groups)
          ? { grp: user.groups.slice(0, 20) }
          : {}),
        surf: 'chat',
        app: usable(user, 'apps', item.appId),
        model: usable(user, 'models', item.modelId),
        stage: 'input',
        parts: ['userMessage'],
        src: 'browser',
        gid: guardrail.id,
        det: detectorOf(item.kinds),
        kinds: item.kinds,
        mode: guardrail.action,
        act: actionOf(item.type, guardrail),
        ...(item.type === 'browser_would_warn' ? { would: guardrail.action } : {}),
        ms: 0
      });
    }
  } catch (error) {
    logger.warn('Could not record browser guardrail events', {
      component: 'GuardrailRoutes',
      error: error?.message
    });
  }
}
