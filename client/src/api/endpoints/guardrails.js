// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';

/**
 * The guardrails the browser checks a message against while it is typed
 * (`GET /api/guardrails/client-config`, #4432). Per person, app and model,
 * so never cached.
 *
 * @param {{appId?: string|null, modelId?: string|null, language?: string|null}} params
 * @returns {Promise<{guardrails: Object[], browserModel: Object|null, etag: string|null}>}
 *   `browserModel`: the entity model to run here (#4437), when a guardrail uses it
 */
export async function fetchGuardrailClientConfig({ appId, modelId, language } = {}) {
  const params = {};
  if (appId) params.appId = appId;
  if (modelId) params.modelId = modelId;
  if (language) params.language = language;
  const response = await apiClient.get('/guardrails/client-config', {
    params,
    // A 401 only means "nothing to check here", not an expired session.
    _suppressAuthExpired: true
  });
  return {
    guardrails: Array.isArray(response.data?.guardrails) ? response.data.guardrails : [],
    browserModel: response.data?.browserModel || null,
    etag: response.data?.etag || null
  };
}

/**
 * Report what the browser check found and what the person did about it
 * (`POST /api/guardrails/browser-events`): kinds and counts, never text.
 *
 * @param {Array<{guardrailId: string, type: string, kinds: Object, appId?: string, modelId?: string}>} items
 */
export async function reportGuardrailBrowserEvents(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  await apiClient.post('/guardrails/browser-events', { items: items.slice(0, 20) });
}

/** How long one file of the model may take to download. */
const MODEL_FILE_TIMEOUT_MS = 10 * 60_000;

/**
 * A file of the entity model the browser check runs (#4437). Its address
 * holds its SHA-256, so the browser's own cache keeps it for later visits.
 *
 * @param {{name: string, sha256: string}} file - From `browserModel.files`
 * @param {AbortSignal} [signal]
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchGuardrailModelFile({ name, sha256 }, signal, { reload = false } = {}) {
  const response = await apiClient.get(
    `/guardrails/browser-model/files/${encodeURIComponent(sha256)}/${encodeURIComponent(name)}`,
    {
      responseType: 'arraybuffer',
      timeout: MODEL_FILE_TIMEOUT_MS,
      signal,
      ...(reload ? { headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' } } : {}),
      _suppressAuthExpired: true
    }
  );
  return response.data;
}

/**
 * Report whether the entity model ran in this browser (#4437), never text.
 *
 * @param {{outcome: string, reason?: string, durationMs?: number}} model
 */
export async function reportGuardrailBrowserModel(model) {
  await apiClient.post('/guardrails/browser-events', { model });
}
