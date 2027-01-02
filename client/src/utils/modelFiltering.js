// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  matchesModelFilter,
  modelSupportsTools,
  webSearchNeedsToolModel
} from '../../../shared/modelCapabilities.js';
import { appHasToolBindings } from '../shared/utils/boundIntegrationRefs.js';

/** A transcription model: answers audio with its transcript, never a prompt. */
export const isTranscriptionModel = model => model?.modelType === 'transcription';

/** The router ("Automatisch", automatic model routing), as `fetchModels({ withRouters })` lists it. */
export const isRouterEntry = model => model?.router === true;

/**
 * Whether the router can be chosen in an app: the app's own rollout mode, else
 * the default (`availability` from `GET /api/models?include=routers`).
 *
 * @param {Object} router
 * @param {string} [appId]
 * @returns {boolean}
 */
export function routerAvailableFor(router, appId) {
  const apps = router?.availability?.apps || {};
  if (appId && typeof apps[appId] === 'boolean') return apps[appId];
  return router?.availability?.default === true;
}

/**
 * Filter models based on app requirements.
 * Mirrors the server-side filterModelsForApp logic in
 * server/services/chat/RequestBuilder.js so client and server agree on
 * which models are valid for a given app.
 *
 * Applies, in order:
 *   1. app.allowedModels — restrict to listed model IDs
 *   2. a bound integration / app.websearch.enabled — require model.supportsTools (not of a
 *      transcription model: it never answers a prompt, so it uses no tools), unless the web search
 *      allows models without tools
 *   3. app.settings.model.filter — match arbitrary model properties
 *
 * @param {Array<Object>} models - Full list of available models
 * @param {Object} app - App configuration
 * @returns {Array<Object>} Filtered models compatible with the app
 */
export function filterModelsForApp(models, app) {
  if (!Array.isArray(models)) return [];
  // The router only where its rollout mode lets it be chosen.
  let filtered = models.filter(
    model => !isRouterEntry(model) || routerAvailableFor(model, app?.id)
  );

  if (app?.allowedModels && app.allowedModels.length > 0) {
    filtered = filtered.filter(model => app.allowedModels.includes(model.id));
  }

  if (appHasToolBindings(app) || webSearchNeedsToolModel(app)) {
    filtered = filtered.filter(model => isTranscriptionModel(model) || modelSupportsTools(model));
  }

  if (app?.settings?.model?.filter) {
    const filter = app.settings.model.filter;
    filtered = filtered.filter(model => matchesModelFilter(model, filter));
  }

  return filtered;
}

/**
 * Pick the initial model ID for an app from a list of available models.
 * Prefers, in order: app.preferredModel (if compatible, the router included), a compatible model
 * flagged default, then the first compatible model. Transcription models are
 * only picked as the app's preferred model: a chat opens on a chat model. Falls back to the full
 * list's default or first entry when no compatible model exists, to avoid
 * leaving the chat without any selection.
 *
 * @param {Array<Object>} models - Full list of available models
 * @param {Object} app - App configuration
 * @returns {string|null} Initial model ID, or null if no models exist
 */
export function pickInitialModelForApp(models, app) {
  if (!Array.isArray(models) || models.length === 0) return null;

  const compatible = filterModelsForApp(models, app);
  const pool = compatible.length > 0 ? compatible : models;

  if (app?.preferredModel && pool.some(m => m.id === app.preferredModel)) {
    return app.preferredModel;
  }

  // Nothing is preselected for the person: the router only as the app's
  // preferred model (above), never as the fallback.
  const chatPool = pool.filter(m => !isTranscriptionModel(m) && !isRouterEntry(m));
  const candidates = chatPool.length > 0 ? chatPool : pool;
  const defaultModel = candidates.find(m => m.default);
  if (defaultModel) return defaultModel.id;

  return candidates[0]?.id || null;
}
