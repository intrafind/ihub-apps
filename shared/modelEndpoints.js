// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A model that runs on several servers (`endpoints`): usually the same weights
 * behind more than one address, e.g. one vLLM per GPU. A model has either `url` or
 * `endpoints`. Everything that talks to one server gets a view of the model
 * with that server's `url` and key, so it needs no knowledge of the list.
 *
 * @module shared/modelEndpoints
 */

/** The most endpoints one model may list (also bounds the metric labels). */
export const MAX_MODEL_ENDPOINTS = 64;

/**
 * Whether a model lists endpoints instead of one `url`.
 *
 * @param {Object} [model] - Model config
 * @returns {boolean}
 */
export function hasEndpoints(model) {
  return Array.isArray(model?.endpoints) && model.endpoints.length > 0;
}

/**
 * The model as it is reached at one of its endpoints: `url`, and the
 * model name, key and concurrency where the endpoint sets its own. `endpoint.index` says which one.
 *
 * @param {Object} model - A model with `endpoints`
 * @param {number} index - Position in `model.endpoints`
 * @returns {Object}
 * @example
 * endpointModel({ id: 'm', endpoints: [{ url: 'http://gpu-01' }] }, 0);
 * // -> { id: 'm', url: 'http://gpu-01', endpoint: { index: 0, ownKey: false } }
 */
export function endpointModel(model, index) {
  const { endpoints, ...rest } = model;
  const { url, modelId, apiKey, concurrency } = endpoints[index];
  return {
    ...rest,
    url,
    ...(modelId ? { modelId } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(concurrency ? { concurrency } : {}),
    endpoint: { index, ownKey: Boolean(apiKey) }
  };
}

/**
 * The model at its first endpoint, for what asks one server only (model
 * discovery, gateway drift, watermark detection). A model with a `url` is
 * returned as it is.
 *
 * @param {Object} model
 * @returns {Object}
 */
export function primaryEndpointModel(model) {
  return hasEndpoints(model) ? endpointModel(model, 0) : model;
}

/**
 * The address of a model: its `url`, or that of its first endpoint.
 *
 * @param {Object} [model]
 * @returns {string|undefined}
 */
export function modelUrl(model) {
  return modelUrls(model)[0];
}

/**
 * Every address of a model: those of its endpoints, or its one `url`.
 *
 * @param {Object} [model]
 * @returns {Array<string|undefined>}
 */
export function modelUrls(model) {
  return hasEndpoints(model) ? model.endpoints.map(({ url }) => url) : [model?.url];
}
