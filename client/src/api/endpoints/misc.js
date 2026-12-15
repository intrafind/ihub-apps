// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import cache, { CACHE_KEYS, DEFAULT_CACHE_TTL, buildCacheKey } from '../../utils/cache';

// Styles
export const fetchStyles = async (options = {}) => {
  const { skipCache = false } = options;
  const cacheKey = skipCache ? null : CACHE_KEYS.STYLES;

  return handleApiResponse(() => apiClient.get('/styles'), cacheKey, DEFAULT_CACHE_TTL.LONG);
};

// Send message feedback (thumbs up/down with optional comments)
export const sendMessageFeedback = async feedbackData => {
  return handleApiResponse(
    () => apiClient.post('/feedback', feedbackData),
    null, // No caching for feedback
    null,
    false // Don't deduplicate feedback requests
  );
};

// Translations
export const fetchTranslations = async (language, options = {}) => {
  const { skipCache = false } = options;
  const cacheKey = skipCache ? null : buildCacheKey(CACHE_KEYS.TRANSLATIONS, { language });

  return handleApiResponse(
    () => apiClient.get(`/translations/${language}`),
    cacheKey,
    DEFAULT_CACHE_TTL.LONG
  );
};

// Pages
export const fetchPageContent = async (pageId, options = {}) => {
  const { skipCache = false, language = null } = options;
  const cacheKey = skipCache
    ? null
    : buildCacheKey(CACHE_KEYS.PAGE_CONTENT, { id: pageId, language });

  return handleApiResponse(
    () => apiClient.get(`/pages/${pageId}`, { params: { lang: language } }),
    cacheKey,
    DEFAULT_CACHE_TTL.MEDIUM
  );
};

// Short links
export const createShortLink = async data => {
  return handleApiResponse(() => apiClient.post('/shortlinks', data), null, null, false);
};

export const getShortLink = async code => {
  return handleApiResponse(() => apiClient.get(`/shortlinks/${code}`), null, null, false);
};

// Session management
export const sendSessionStart = async sessionData => {
  return handleApiResponse(
    () => apiClient.post('/session/start', sessionData),
    null, // No caching
    null,
    false // Don't deduplicate
  );
};

// The scopes the user can pick per integration of an app (iFinder search
// profiles, iAssistants). Not cached: the list is per user, and the server
// keeps its own short cache of what iFinder answers.
export const fetchIntegrationScopes = async ({ appId, modelId, language } = {}) => {
  return handleApiResponse(
    () =>
      apiClient.get('/integrations/scopes', {
        params: {
          appId,
          ...(modelId ? { modelId } : {}),
          ...(language ? { lang: language } : {})
        }
      }),
    null
  );
};

// Authentication status
export const fetchAuthStatus = async (options = {}) => {
  const { skipCache = false } = options;
  const cacheKey = skipCache ? null : CACHE_KEYS.AUTH_STATUS;

  return handleApiResponse(() => apiClient.get('/auth/status'), cacheKey, DEFAULT_CACHE_TTL.MEDIUM);
};

/**
 * Drop the cached auth-status response so the next fetch reaches the server
 * and repopulates the cache for every other consumer.
 *
 * @returns {number} How many cache entries were dropped
 */
export const invalidateAuthStatusCache = () => cache.invalidateByPattern(CACHE_KEYS.AUTH_STATUS);

/**
 * Change the signed-in local user's own password. Resolves with nothing (204);
 * the server sets a new session cookie, since the change ends every older session.
 * Rejects with the axios error; read it with `apiErrorMessage`.
 *
 * @param {{currentPassword: string, newPassword: string}} passwords
 * @returns {Promise<void>}
 */
export const changeOwnPassword = async ({ currentPassword, newPassword }) => {
  await apiClient.post('/auth/user/_change-password', { currentPassword, newPassword });
};
