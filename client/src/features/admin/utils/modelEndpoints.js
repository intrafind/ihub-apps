// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { hasEndpoints } from '../../../../../shared/modelEndpoints.js';
import { FIELD_KEYS, isBlank } from './fieldErrors';

/** Whether a model can run on several servers: a chat model with an address of its own. */
export function canHaveEndpoints(model) {
  return (
    (model.modelType || 'chat') === 'chat' &&
    Boolean(model.provider) &&
    model.provider !== 'bedrock'
  );
}

/**
 * The servers of a model as they are saved: without empty settings and the
 * fields the server adds for display. Undefined when the model has none.
 *
 * @param {Object} model - The model as the form holds it
 * @returns {Array<{url: string, modelId?: string, concurrency?: number, apiKey?: string}>|undefined}
 */
export function endpointsPayload(model) {
  if (!hasEndpoints(model) || !canHaveEndpoints(model)) return undefined;
  return model.endpoints.map(({ url, modelId, concurrency, apiKey }) => ({
    url: (url || '').trim(),
    ...(modelId?.trim() ? { modelId: modelId.trim() } : {}),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(apiKey ? { apiKey } : {})
  }));
}

/**
 * What the JSON schema does not say about the servers: each needs an address,
 * and no two the same.
 *
 * @param {Array<{url: string}>} endpoints
 * @param {function} t - The translation function
 * @returns {Object<string, string>} Messages by field path
 */
export function endpointErrors(endpoints, t) {
  const errors = {};
  endpoints.forEach(({ url }, index) => {
    const field = `endpoints.${index}.url`;
    const isAddress = /^https?:\/\/./.test(url) || url.includes('${');
    if (isBlank(url)) errors[field] = t(FIELD_KEYS.urlRequired);
    else if (!isAddress) errors[field] = t('admin.formErrors.rule.uri');
    else if (endpoints.findIndex(other => other.url === url) < index) {
      errors[field] = t('admin.models.endpoints.duplicate', 'This server is already in the list.');
    }
  });
  return errors;
}

/**
 * The names of the server fields in the list of errors above the form.
 *
 * @param {Array<Object>} [endpoints]
 * @param {function} t - The translation function
 * @returns {Object<string, string>} Names by field path
 */
export function endpointLabels(endpoints = [], t) {
  const labels = {};
  endpoints.forEach((_, index) => {
    const server = t('admin.models.endpoints.server', 'Server {{number}}', { number: index + 1 });
    for (const field of ['url', 'modelId', 'concurrency', 'apiKey']) {
      labels[`endpoints.${index}.${field}`] = `${server}: ${t(`admin.models.fields.${field}`)}`;
    }
  });
  return labels;
}
