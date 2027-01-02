// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Model Discovery Service
 *
 * Automatically discovers available models from OpenAI-compatible endpoints.
 * Used primarily for local LLM providers (vLLM, LM Studio, Jan.ai) where the
 * active model can change dynamically.
 *
 * Features:
 * - Discovers models via /v1/models endpoint
 * - Caches discovery results to minimize API calls
 * - Configurable cache TTL per model
 * - Falls back to configured modelId if discovery fails
 */

import { hasEndpoints } from '../../shared/modelEndpoints.js';
import logger from '../utils/logger.js';
import { throttledFetch } from '../requestThrottler.js';

/**
 * Wait for `promise`, but give up as soon as `signal` aborts (rejecting with
 * an AbortError). The promise itself keeps running for its other waiters.
 */
function raceSignal(promise, signal) {
  if (!signal) return promise;
  const abortError = () =>
    Object.assign(new Error('Model discovery abandoned: request aborted'), { name: 'AbortError' });
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

class ModelDiscoveryService {
  constructor() {
    /**
     * Cache structure: Map<modelConfigId, {modelId: string, timestamp: number}>
     * @type {Map<string, {modelId: string, timestamp: number}>}
     */
    this.cache = new Map();

    /**
     * Default cache TTL: 5 minutes (300,000 ms)
     * Prevents excessive API calls while allowing timely model updates
     */
    this.DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

    /**
     * How long a failed discovery is remembered. Without this every message to
     * an unreachable endpoint paid the discovery timeout again — and each
     * attempt queued another blocking DNS lookup on the shared threadpool.
     */
    this.FAILURE_CACHE_TTL_MS = 60 * 1000;

    /**
     * Track ongoing discovery requests to prevent duplicate simultaneous calls
     * @type {Map<string, Promise>}
     */
    this.pendingRequests = new Map();

    /**
     * Context length each endpoint of a model reported last, by model and address.
     * Without expiry: a chat may reach a server nobody asked for a while. The next call
     * to that server asks again once its discovery result is too old, and corrects this.
     * @type {Map<string, number|null>}
     */
    this.endpointWindows = new Map();
  }

  /**
   * Discover available models from an OpenAI-compatible endpoint
   * @param {Object} model - Model configuration object
   * @param {string} apiKey - API key for authentication (may be placeholder for local)
   * @param {number} cacheTtlMs - Cache TTL in milliseconds (default: 5 minutes)
   * @returns {Promise<string|null>} - Discovered model ID or null if discovery fails
   */
  async discoverModel(model, apiKey, cacheTtlMs = this.DEFAULT_CACHE_TTL_MS) {
    // Each endpoint of a model is asked and remembered on its own: one that is
    // down must not hide the name another one serves.
    const cacheKey = this._cacheKey(model);
    // Return cached result if still valid
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < (cached.ttlMs ?? cacheTtlMs)) {
      logger.debug('Using cached model discovery result', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        discoveredModelId: cached.modelId,
        cacheAge: Math.floor((Date.now() - cached.timestamp) / 1000) + 's'
      });
      return cached.modelId;
    }

    // Check if there's already a pending request for this model
    if (this.pendingRequests.has(cacheKey)) {
      logger.debug('Waiting for pending model discovery request', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id
      });
      return await this.pendingRequests.get(cacheKey);
    }

    // Create and track the discovery request
    const discoveryPromise = this._performDiscovery(model, apiKey);
    this.pendingRequests.set(cacheKey, discoveryPromise);

    try {
      const result = await discoveryPromise;
      return result;
    } finally {
      // Clean up pending request tracking
      this.pendingRequests.delete(cacheKey);
    }
  }

  /**
   * Internal method to perform the actual model discovery
   * @private
   */
  async _performDiscovery(model, apiKey) {
    if (!model.url) {
      logger.warn('Cannot discover model: no URL configured', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id
      });
      return null;
    }

    try {
      // Construct /v1/models endpoint URL from chat completions URL
      const modelsUrl = this._getModelsEndpoint(model.url);

      logger.info('Discovering available models', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        url: modelsUrl,
        provider: model.provider
      });

      const headers = {
        'Content-Type': 'application/json'
      };

      // Add Authorization header if API key is provided and not a placeholder
      if (apiKey && apiKey !== 'sk-no-key-required') {
        headers['Authorization'] = `Bearer ${apiKey}`;
      }

      const response = await throttledFetch(model.id, modelsUrl, {
        method: 'GET',
        dependency: 'llm',
        headers,
        // 10 second timeout for discovery. Callers' own deadlines are applied
        // per waiter (getEffectiveModelId), never to this shared request.
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        logger.warn('Model discovery failed with HTTP error', {
          component: 'ModelDiscoveryService',
          modelConfigId: model.id,
          status: response.status,
          statusText: response.statusText
        });
        return this._rememberFailure(this._cacheKey(model));
      }

      const data = await response.json();

      // OpenAI-compatible response format: { data: [{id: "model-name", ...}], object: "list" }
      if (!data.data || !Array.isArray(data.data) || data.data.length === 0) {
        logger.warn('No models found in discovery response', {
          component: 'ModelDiscoveryService',
          modelConfigId: model.id,
          responseKeys: Object.keys(data)
        });
        return this._rememberFailure(this._cacheKey(model));
      }

      // Get the first available model (vLLM typically serves one model at a time)
      const discoveredModel = data.data[0];
      const discoveredModelId = discoveredModel.id;
      // vLLM reports the served context length here; OpenAI and most other
      // OpenAI-compatible servers omit it. Only used as a fallback for models
      // that declare no contextWindow — see getDiscoveredContextWindow().
      const maxModelLen = Number(discoveredModel.max_model_len);

      logger.info('Successfully discovered model', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        discoveredModelId,
        maxModelLen: Number.isFinite(maxModelLen) ? maxModelLen : undefined,
        totalModelsAvailable: data.data.length
      });

      // Cache the result
      const discovered = {
        modelId: discoveredModelId,
        maxModelLen: Number.isFinite(maxModelLen) && maxModelLen > 0 ? maxModelLen : null,
        timestamp: Date.now()
      };
      this.cache.set(this._cacheKey(model), discovered);
      if (model.endpoint)
        this.endpointWindows.set(`${model.id}\n${model.url}`, discovered.maxModelLen);

      return discoveredModelId;
    } catch (error) {
      logger.warn('Model discovery failed with exception', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        error: error.message,
        errorCode: error.code
      });
      return this._rememberFailure(this._cacheKey(model));
    }
  }

  /** By URL, not by place in the list: a removed server moves the others up.
   * @private
   */
  _cacheKey(model) {
    return model.endpoint ? `${model.id}@${model.url}` : model.id;
  }

  /**
   * Record a failed discovery so the next calls within FAILURE_CACHE_TTL_MS
   * fall back to the configured modelId immediately instead of waiting on the
   * endpoint again.
   * @private
   */
  _rememberFailure(modelConfigId) {
    this.cache.set(modelConfigId, {
      modelId: null,
      timestamp: Date.now(),
      ttlMs: this.FAILURE_CACHE_TTL_MS
    });
    return null;
  }

  /**
   * Construct /v1/models endpoint URL from chat completions URL
   * @param {string} chatUrl - URL to /v1/chat/completions endpoint
   * @returns {string} URL to /v1/models endpoint
   * @private
   */
  _getModelsEndpoint(chatUrl) {
    // Handle both /v1/chat/completions and /v1/responses endpoints
    return chatUrl
      .replace('/v1/chat/completions', '/v1/models')
      .replace('/v1/responses', '/v1/models');
  }

  /**
   * Get the effective model ID, using discovery if enabled
   * @param {Object} model - Model configuration object
   * @param {string} apiKey - API key for authentication
   * @param {Object} [opts]
   * @param {AbortSignal} [opts.signal] - the calling request's abort / deadline signal
   * @returns {Promise<string>} - Model ID to use for the request
   */
  async getEffectiveModelId(model, apiKey, { signal } = {}) {
    // Skip discovery if not enabled or not supported for this provider
    if (!model.autoDiscovery || !this._supportsDiscovery(model)) {
      return model.modelId;
    }

    // The discovery request is shared by every concurrent caller and bounded
    // by its own timeout; each caller waits only as long as its own signal
    // allows, so one caller's abort or deadline never affects the others.
    const discoveredModelId = await raceSignal(this.discoverModel(model, apiKey), signal);

    // Fall back to configured modelId if discovery fails
    if (!discoveredModelId) {
      logger.debug('Using configured modelId (discovery unavailable)', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        modelId: model.modelId
      });
      return model.modelId;
    }

    // Log if discovered model differs from configured model
    if (discoveredModelId !== model.modelId) {
      logger.info('Using discovered model (differs from config)', {
        component: 'ModelDiscoveryService',
        modelConfigId: model.id,
        configuredModelId: model.modelId,
        discoveredModelId
      });
    }

    return discoveredModelId;
  }

  /**
   * Context length reported by the endpoint on the last successful discovery.
   *
   * Read-only: never triggers a fetch, so callers outside the adapter path get
   * a value only once discovery has run at least once for this model config.
   * Returns null until then, and for endpoints that don't report the field.
   *
   * @param {string} modelConfigId
   * @param {number} [cacheTtlMs]
   * @returns {number|null} context length in tokens, or null if unknown
   */
  getDiscoveredContextWindow(modelConfigId, cacheTtlMs = this.DEFAULT_CACHE_TTL_MS) {
    const cached = this.cache.get(modelConfigId);
    if (!cached) return null;
    if (Date.now() - cached.timestamp >= (cached.ttlMs ?? cacheTtlMs)) return null;
    return cached.maxModelLen ?? null;
  }

  /**
   * The context length a call of the model can rely on, wherever it goes: for a
   * model with several endpoints the smallest they reported, and null while one
   * of them has not reported any.
   *
   * @param {Object} model - Model configuration object
   * @returns {number|null}
   */
  getSafeContextWindow(model) {
    if (!hasEndpoints(model)) return this.getDiscoveredContextWindow(model.id);
    const windows = model.endpoints.map(({ url }) =>
      this.endpointWindows.get(`${model.id}\n${url}`)
    );
    return windows.every(Boolean) ? Math.min(...windows) : null;
  }

  /**
   * Check if model discovery is supported for this provider
   * @param {Object} model - Model configuration object
   * @returns {boolean}
   * @private
   */
  _supportsDiscovery(model) {
    // Only OpenAI-compatible providers support /v1/models endpoint
    // This includes: openai, local (vLLM, LM Studio, Jan.ai)
    return model.provider === 'openai' || model.provider === 'local';
  }

  /**
   * Clear cache for a specific model or all models
   * @param {string|null} modelConfigId - Model config ID to clear, or null for all
   */
  clearCache(modelConfigId = null) {
    if (modelConfigId) {
      this.cache.delete(modelConfigId);
      // A model with several servers has an entry for each of them.
      for (const key of [...this.cache.keys()]) {
        if (key.startsWith(`${modelConfigId}@`)) this.cache.delete(key);
      }
      for (const key of [...this.endpointWindows.keys()]) {
        if (key.startsWith(`${modelConfigId}\n`)) this.endpointWindows.delete(key);
      }
      logger.debug('Cleared model discovery cache', {
        component: 'ModelDiscoveryService',
        modelConfigId
      });
    } else {
      this.cache.clear();
      this.endpointWindows.clear();
      logger.debug('Cleared all model discovery cache', {
        component: 'ModelDiscoveryService'
      });
    }
  }

  /**
   * Get cache statistics for monitoring/debugging
   * @returns {Object}
   */
  getCacheStats() {
    const stats = {
      totalEntries: this.cache.size,
      entries: []
    };

    for (const [modelConfigId, entry] of this.cache.entries()) {
      stats.entries.push({
        modelConfigId,
        discoveredModelId: entry.modelId,
        ageSeconds: Math.floor((Date.now() - entry.timestamp) / 1000)
      });
    }

    return stats;
  }
}

// Export singleton instance
const modelDiscoveryService = new ModelDiscoveryService();
export default modelDiscoveryService;
