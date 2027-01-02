// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createHash } from 'node:crypto';
import configCache from '../configCache.js';
import {
  canUserAccessResource,
  isAnonymousAccessAllowed,
  enhanceUserWithPermissions
} from '../utils/authorization.js';
import { authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { etagWithSuffix, responseEtag } from '../utils/etag.js';
import { ServiceError } from '../utils/ServiceError.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { findByIdCaseInsensitive } from '../utils/resourceLookup.js';
import { getTranscriptionProvider } from '../transcription/index.js';
import { publicRouterEntry } from '../services/routing/routeTurn.js';

// Fields of `contentMarking.text` that stay on the server.
const PRIVATE_TEXT_MARKING_FIELDS = ['statementRef', 'detectorUrl'];

/**
 * Strip server-side secrets before a model is sent to the browser.
 * - `apiKey` (an encrypted ciphertext blob) is removed for EVERY model.
 * - `dataHandling` keeps only `maxSensitivity`: the approver, date,
 *   reference and hosting of a clearance are the operator's own records.
 * - `failover` (the models that take over) and `endpoints` (servers and
 *   their keys) are removed.
 * - `url` is removed for transcription and text-to-speech models so a
 *   self-hosted endpoint never reaches the browser (the acceptance criterion
 *   for issue #1927). Chat models keep their `url` (the client shows/uses it
 *   as today).
 */
function sanitizeModelForPublic(model) {
  const clean = { ...model };
  delete clean.apiKey;
  // The marking statement and the detector address are the operator's own (document names, internal hostnames); the public list
  // keeps `by` and `scheme` only.
  if (clean.contentMarking?.text) {
    const text = { ...clean.contentMarking.text };
    for (const field of PRIVATE_TEXT_MARKING_FIELDS) delete text[field];
    clean.contentMarking = { ...clean.contentMarking, text };
  }
  // Who approved a model's clearance and against which document stays on the
  // server; the level (`maxSensitivity`) may reach the chat.
  if (clean.dataHandling) {
    const { maxSensitivity } = clean.dataHandling;
    if (maxSensitivity) clean.dataHandling = { maxSensitivity };
    else delete clean.dataHandling;
  }
  // Which models take over when this one is busy or down is the operator's
  // setup; the chat learns the one model it may offer when it needs it.
  delete clean.failover;
  // The servers of a model and their keys are the operator's setup too.
  delete clean.endpoints;
  if (clean.modelType === 'transcription' || clean.modelType === 'tts') {
    delete clean.url;
  }
  // A transcription model selected in a chat answers live while the audio
  // arrives (`stream`) or once it is all there (`batch`); the chat shows which.
  if (clean.modelType === 'transcription') {
    const mode = getTranscriptionProvider(clean.provider)?.mode;
    if (mode) clean.transcriptionMode = mode;
  }
  return clean;
}

/** A short, stable digest of a value for an ETag part (not a secret). */
function shortHash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** Whether `?include=` asks for the router entries. */
function wantsRouters(include) {
  return String(include ?? '')
    .split(',')
    .map(entry => entry.trim())
    .includes('routers');
}

/** The router entries for a chat model list (`include=routers`), possibly none. */
function routersFor(requestedTypes, models) {
  if (!requestedTypes.includes('chat')) return [];
  const router = publicRouterEntry(configCache.getModelRouting(), models);
  return router ? [router] : [];
}

/** Model types `GET /api/models?type=` lists. */
const MODEL_TYPES = new Set(['chat', 'transcription', 'tts']);

export default function registerModelRoutes(app, { getLocalizedError }) {
  /**
   * @swagger
   * /models:
   *   get:
   *     summary: Get available models
   *     description: |
   *       Retrieves a list of all available AI models that the user has access to.
   *       Supports conditional requests using ETag for efficient caching.
   *       Include 'If-None-Match' header with previously received ETag to get 304 Not Modified
   *       response if the models list hasn't changed.
   *     tags:
   *       - Models
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: header
   *         name: If-None-Match
   *         required: false
   *         schema:
   *           type: string
   *         description: Client ETag for conditional requests (304 response if unchanged)
   *     responses:
   *       200:
   *         description: List of available models
   *         headers:
   *           ETag:
   *             description: Entity tag for cache validation
   *             schema:
   *               type: string
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 models:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       id:
   *                         type: string
   *                         description: Unique model identifier
   *                       name:
   *                         type: string
   *                         description: Human-readable model name
   *                       description:
   *                         type: string
   *                         description: Model description
   *                       provider:
   *                         type: string
   *                         description: AI provider (openai, anthropic, google, etc.)
   *                       enabled:
   *                         type: boolean
   *                         description: Whether the model is enabled
   *       304:
   *         description: Not Modified - content hasn't changed (ETag match)
   *       401:
   *         description: Authentication required
   *       500:
   *         description: Internal server error
   */
  app.get(buildServerPath('/api/models'), authRequired, async (req, res) => {
    const platformConfig = configCache.getPlatform() || {};
    const authConfig = platformConfig.auth || {};

    // Force permission enhancement if not already done
    if (req.user && !req.user.permissions) {
      req.user = enhanceUserWithPermissions(req.user, authConfig, platformConfig);
    }

    // Create anonymous user if none exists and anonymous access is allowed
    if (!req.user && isAnonymousAccessAllowed(platformConfig)) {
      req.user = enhanceUserWithPermissions(null, authConfig, platformConfig);
    }

    // Use centralized method to get filtered models with user-specific ETag
    const { data: models, etag: userSpecificEtag } = await configCache.getModelsForUser(
      req.user,
      platformConfig
    );

    if (!models) {
      throw new ServiceError('INTERNAL_ERROR', 'Failed to load models configuration');
    }

    // Filter by model type. Default to chat models so transcription models
    // never leak into the chat model selector, magic prompt, compare mode,
    // workflows, or the default-model fallback (G9). `?type=transcription`
    // returns the permitted transcription models,
    // `?type=tts` the permitted text-to-speech models (read aloud).
    // Unknown types are a 400, not a silent fallback to chat — otherwise a
    // future model type would silently return the wrong list. A
    // comma-separated list asks for several: the chat's model selector asks
    // for `chat,transcription`, since a transcription model can be selected
    // there to transcribe an audio or video file.
    const requestedTypes = [
      ...new Set(
        String(req.query.type ?? 'chat')
          .split(',')
          .map(type => type.trim())
      )
    ].sort((a, b) => a.localeCompare(b));
    const unknownType = requestedTypes.find(type => !MODEL_TYPES.has(type));
    if (unknownType !== undefined) {
      throw new ServiceError('BAD_REQUEST', `Unknown model type: ${unknownType}`);
    }
    const typedModels = models.filter(m => requestedTypes.includes(m.modelType || 'chat'));

    // Strip server-side secrets (encrypted apiKey for all; url for
    // transcription and TTS models) so they never reach the browser (G2).
    const sanitizedModels = typedModels.map(sanitizeModelForPublic);

    // `include=routers`: the router ("Automatisch") too, when it can be chosen
    // (automatic model routing in route mode). A list of its own, so every
    // caller that reads `items` keeps getting models only.
    const includeRouters = wantsRouters(req.query.include);
    const body = includeRouters
      ? { items: sanitizedModels, routers: routersFor(requestedTypes, models) }
      : { items: sanitizedModels };
    // The router follows `modelRouting.json`, which the models' ETag does not.
    const etagParts = [
      requestedTypes.join('+'),
      ...(includeRouters ? [`r${shortHash(JSON.stringify(body.routers))}`] : [])
    ];

    // Discriminate the ETag by type so the chat and transcription lists don't
    // collide in the shared conditional-request cache. The type goes inside the
    // quotes, so the ETag stays one well-formed entity tag, and without a comma,
    // which separates the tags of an If-None-Match list.
    const typedEtag = userSpecificEtag
      ? responseEtag(etagWithSuffix(userSpecificEtag, etagParts.join('+')))
      : null;

    // Handle conditional requests with ETag
    if (typedEtag) {
      res.setHeader('ETag', typedEtag);
      const clientETag = req.headers['if-none-match'];
      if (clientETag && clientETag === typedEtag) {
        return res.status(304).end();
      }
    }

    res.json(body);
  });

  // No modelAccessRequired here: it answers 403, while this route gives one
  // answer (404) for a model that does not exist and one the caller may not use.
  app.get(buildServerPath('/api/models/:modelId'), authRequired, async (req, res) => {
    const { modelId } = req.params;

    // Validate modelId to prevent injection
    assertValidId(modelId, 'model');

    const platform = configCache.getPlatform() || {};
    const defaultLang = platform?.defaultLanguage || 'en';
    const language = req.headers['accept-language']?.split(',')[0] || defaultLang;

    // Try to get models from cache first
    const { data: models } = configCache.getModels();

    if (!models) {
      throw new ServiceError('INTERNAL_ERROR', 'Failed to load models configuration');
    }
    const model = findByIdCaseInsensitive(models, modelId);
    // Transcription and TTS models are not exposed through this public
    // chat-model route (G9); their internal url / apiKey must never reach
    // the browser. Treat them as not-found here.
    if (!model || (model.modelType || 'chat') !== 'chat') {
      const errorMessage = await getLocalizedError('modelNotFound', {}, language);
      throw new ServiceError('NOT_FOUND', `${errorMessage} not found`);
    }

    // Fails closed: without a principal carrying permissions nothing is granted.
    if (!canUserAccessResource(req.user, 'models', model.id)) {
      const errorMessage = await getLocalizedError('modelNotFound', {}, language);
      throw new ServiceError('NOT_FOUND', `${errorMessage} not found`);
    }

    // Strip server-side secrets (encrypted apiKey) before returning.
    res.json(sanitizeModelForPublic(model));
  });
}
