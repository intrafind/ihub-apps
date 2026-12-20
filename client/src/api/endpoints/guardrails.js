// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';

/**
 * The guardrails the browser checks a message against while it is typed
 * (`GET /api/guardrails/client-config`, #4432). Per person, app and model,
 * so never cached.
 *
 * @param {{appId?: string|null, modelId?: string|null, language?: string|null}} params
 * @returns {Promise<{guardrails: Object[], etag: string|null}>}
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
