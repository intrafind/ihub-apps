// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import cache, { CACHE_KEYS, DEFAULT_CACHE_TTL, buildCacheKey } from '../../utils/cache';

// Models. Chat models only, unless `withTranscription`: the chat's model
// selector also offers transcription models, which answer an audio or video
// file with its transcript.
//
// `withRouters`: the router ("Automatisch", automatic model routing) comes
// first in the list when it can be chosen, marked `router: true`. Only the
// chat's model selector asks for it; every other list holds models only.
export const fetchModels = async (options = {}) => {
  const { skipCache = false, withTranscription = false, withRouters = false } = options;
  const type = withTranscription ? 'chat,transcription' : null;
  const include = withRouters ? 'routers' : null;
  const params = { ...(type ? { type } : {}), ...(include ? { include } : {}) };
  const hasParams = Object.keys(params).length > 0;
  let cacheKey = null;
  if (!skipCache) {
    cacheKey = hasParams ? buildCacheKey(CACHE_KEYS.MODELS_LIST, params) : CACHE_KEYS.MODELS_LIST;
  }

  const data = await handleApiResponse(
    () => {
      const headers = {};

      // Add ETag header if we have cached data
      if (cacheKey) {
        const cachedData = cache.get(cacheKey);
        if (cachedData && cachedData.etag) {
          headers['If-None-Match'] = cachedData.etag;
        }
      }

      return apiClient.get('/models', { headers, ...(hasParams ? { params } : {}) });
    },
    cacheKey,
    DEFAULT_CACHE_TTL.MEDIUM,
    true,
    true // Enable ETag handling
  );
  const items = data?.items ?? [];
  return withRouters && Array.isArray(data?.routers) ? [...data.routers, ...items] : items;
};

// Fetch text-to-speech models (modelType: 'tts') this user may use, for read
// aloud. Same sanitized shape as the transcription list; not cached under the
// chat models key.
export const fetchTtsModels = async () => {
  const data = await handleApiResponse(
    () => apiClient.get('/models', { params: { type: 'tts' } }),
    null,
    null,
    false
  );
  return data?.items ?? [];
};

export const fetchModelDetails = async (modelId, options = {}) => {
  const { skipCache = false } = options;
  const cacheKey = skipCache ? null : buildCacheKey(CACHE_KEYS.MODEL_DETAILS, { id: modelId });

  return handleApiResponse(
    () => apiClient.get(`/models/${modelId}`),
    cacheKey,
    DEFAULT_CACHE_TTL.MEDIUM
  );
};

export const testModel = async modelId => {
  return handleApiResponse(
    () => apiClient.get(`/models/${modelId}/chat/test`),
    null, // No caching for test calls
    null,
    false // Don't deduplicate test requests
  );
};
