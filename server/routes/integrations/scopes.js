// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Integration scopes for the chat input (#3050): where an integration of an
 * app searches (iFinder search profiles) and whom it asks (iAssistants), as
 * the user may pick them.
 *
 *   GET /api/integrations/scopes?appId=&modelId=&lang=
 *     every integration of the app that offers scopes
 *   GET /api/integrations/:integrationId/scopes?appId=&modelId=&lang=
 *     one of them
 *
 * The chat route checks the scope a turn sends against the same lists
 * (`services/integrations/scopes`), so this route only decides what the
 * picker shows.
 */
import express from 'express';
import { ServiceError } from '../../utils/ServiceError.js';
import { authRequired } from '../../middleware/authRequired.js';
import configCache from '../../configCache.js';
import { isStoreGrantedApp, resolveAppForChat } from '../../services/userApps/resolveApp.js';
import {
  appScopeSettings,
  applicableScopeProviders,
  getScopeProvider
} from '../../services/integrations/scopes/index.js';
import { isValidId, sanitizeLanguageCode } from '../../utils/pathSecurity.js';
import { findByIdCaseInsensitive, hasIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { requestSignal } from '../../utils/requestSignal.js';

const router = express.Router();

/** Whether the user's groups grant a resource (`apps`, `models`). */
function isPermitted(user, kind, id) {
  const allowed = user?.permissions?.[kind];
  if (!(allowed instanceof Set)) return false;
  return allowed.has('*') || hasIdCaseInsensitive(allowed, id);
}

/**
 * The app, model and user a scope request is about; throws a ServiceError for an invalid one.
 * @returns {Promise<{ app: Object, model: Object|undefined, user: Object, language: string }>}
 */
async function resolveContext(req) {
  const { appId, modelId } = req.query;
  if (!isValidId(appId)) {
    throw new ServiceError('BAD_REQUEST', 'A valid appId is required');
  }
  if (modelId !== undefined && !isValidId(modelId)) {
    throw new ServiceError('BAD_REQUEST', 'Invalid modelId');
  }

  // An app the user may not use answers like one that does not exist, so the
  // route cannot be used to probe app ids.
  // Published, or one a content admin is trying before publishing it. A
  // personal app is granted by its owner and its shares, not by groups.
  const found = await resolveAppForChat(appId, req.user, { req });
  const app = found?.app;
  if (!app || (!isStoreGrantedApp(found) && !isPermitted(req.user, 'apps', app.id))) {
    throw new ServiceError('NOT_FOUND', 'App not found');
  }

  const wantedModel = modelId || app.preferredModel;
  const model = findByIdCaseInsensitive(configCache.getModels()?.data || [], wantedModel);
  return {
    app,
    // A model the user may not use contributes nothing.
    model: model && isPermitted(req.user, 'models', model.id) ? model : undefined,
    user: req.user,
    language: sanitizeLanguageCode(
      req.query.lang || req.headers['accept-language']?.split(',')[0]?.split(';')[0],
      configCache.getPlatform()?.defaultLanguage || 'en'
    )
  };
}

/**
 * Answers with what `build` resolves to. Once the client has left, a failure
 * of `build` is dropped: the profile read ends with the client's signal
 * (`iFinderScopes.listScopes`), and there is nobody left to answer, so it is
 * not an error to log.
 *
 * @param {import('express').Response} res
 * @param {AbortSignal} signal - The client's {@link requestSignal}.
 * @param {() => Promise<object>} build
 * @returns {Promise<void>}
 */
async function answer(res, signal, build) {
  let body;
  try {
    body = await build();
  } catch (error) {
    if (signal.aborted) return;
    throw error;
  }
  res.json(body);
}

/** One integration's picker entry. */
async function describe(provider, { req, app, model, language, signal }) {
  const listing = await provider.listScopes({ user: req.user, app, model, language, signal });
  const { scopePicker } = appScopeSettings(app, provider.id);
  return {
    id: provider.id,
    name: provider.name,
    // `search` (where it searches) or `ask` (whom it asks), for the label.
    action: provider.action,
    // A fixed scope has nothing to pick; it is still shown so the user sees
    // where the next question goes.
    scopePicker,
    fixed: listing.fixed,
    defaultScope: listing.defaultScope,
    scopes: listing.scopes,
    source: listing.source,
    ...(listing.hint ? { hint: listing.hint } : {})
  };
}

/**
 * @swagger
 * /integrations/scopes:
 *   get:
 *     summary: Scopes the user can pick per integration of an app
 *     description: |
 *       Every integration the app uses that offers scopes (iFinder search
 *       profiles, iAssistants), with the scopes this user may pick, the
 *       default one, and where the chat input shows the picker. When an
 *       integration cannot be asked, its configured default is listed and
 *       `hint` says why.
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     parameters:
 *       - in: query
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: modelId
 *         schema:
 *           type: string
 *         description: The chat's model; defaults to the app's preferred model
 *       - in: query
 *         name: lang
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The integrations and their scopes
 *       400:
 *         description: Invalid appId or modelId
 *       401:
 *         description: Authentication required
 *       404:
 *         description: App not found or not available to the user
 */
router.get('/scopes', authRequired, async (req, res) => {
  const context = await resolveContext(req);
  const signal = requestSignal(res);
  await answer(res, signal, async () => ({
    items: await Promise.all(
      applicableScopeProviders(context).map(provider =>
        describe(provider, { req, ...context, signal })
      )
    )
  }));
});

/**
 * @swagger
 * /integrations/{integrationId}/scopes:
 *   get:
 *     summary: Scopes the user can pick for one integration of an app
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     parameters:
 *       - in: path
 *         name: integrationId
 *         required: true
 *         schema:
 *           type: string
 *           enum: [ifinder, iassistant]
 *       - in: query
 *         name: appId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: modelId
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The integration's scopes
 *       400:
 *         description: Invalid parameters
 *       401:
 *         description: Authentication required
 *       404:
 *         description: Unknown integration, or one the app does not use
 */
router.get('/:integrationId/scopes', authRequired, async (req, res) => {
  const provider = isValidId(req.params.integrationId)
    ? getScopeProvider(req.params.integrationId)
    : null;
  if (!provider) throw new ServiceError('NOT_FOUND', 'Integration not found');
  const context = await resolveContext(req);
  if (!applicableScopeProviders(context).includes(provider)) {
    throw new ServiceError('NOT_FOUND', 'Integration not found');
  }
  const signal = requestSignal(res);
  await answer(res, signal, () => describe(provider, { req, ...context, signal }));
});

export default router;
