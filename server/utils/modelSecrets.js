// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The API keys in a model config: the model's own, and those of its
 * `endpoints`. One place to mask them on an admin read, to drop them from any
 * other answer, and to put them back or encrypt them on a save.
 *
 * @module utils/modelSecrets
 */
import tokenStorageService from '../services/TokenStorageService.js';
import { ServiceError } from './ServiceError.js';
import { resolveEnvVars } from './envVars.js';
import { hasEndpoints } from '../../shared/modelEndpoints.js';

/** What an admin read shows for a stored key, and a save sends back to keep it. */
export const KEY_MASK = '••••••••';

function maskKey(entry) {
  if (!entry.apiKey) return { ...entry, apiKeySet: false };
  const { apiKey: _key, ...rest } = entry;
  return { ...rest, apiKeyMasked: KEY_MASK, apiKeySet: true };
}

/**
 * A model for the admin editor: `apiKeySet` and `apiKeyMasked` instead of each key.
 *
 * @param {Object} model
 * @returns {Object} A copy
 */
export function maskModelSecrets(model) {
  const masked = maskKey(model);
  if (hasEndpoints(model)) masked.endpoints = model.endpoints.map(maskKey);
  return masked;
}

/**
 * A model without any key.
 *
 * @param {Object} model
 * @returns {Object} A copy
 */
export function withoutModelSecrets(model) {
  const { apiKey: _key, ...safe } = model;
  if (hasEndpoints(model)) {
    safe.endpoints = model.endpoints.map(({ apiKey: _endpointKey, ...endpoint }) => endpoint);
  }
  return safe;
}

/** An address to compare: the stored one can hold `${ENV}`, the admin page shows its value. */
const addressOf = url => resolveEnvVars(url || '');

/** The addresses a model's own key is sent to. */
function addressesOfModelKey(model) {
  const entries = hasEndpoints(model) ? model.endpoints.filter(({ apiKey }) => !apiKey) : [model];
  return entries.map(({ url }) => addressOf(url));
}

/**
 * The stored key behind a mask. A key was given for one service: it does not
 * follow to another address unless the admin enters it again.
 */
function keepKey(entry, storedKey, sameService) {
  if (!storedKey) {
    // Nothing stored to keep: the mask is not a key.
    delete entry.apiKey;
    return;
  }
  if (!sameService) refuseMovedKey();
  entry.apiKey = storedKey;
}

function refuseMovedKey() {
  throw new ServiceError(
    'VALIDATION_FAILED',
    'The address or provider changed: enter the API key again, or remove it'
  );
}

/**
 * Make the keys of a model an admin sent ready to store, in place: a new key is
 * encrypted, a masked one is replaced with the stored one, and the read-only
 * helper fields go.
 *
 * @param {Object} model - The model as sent
 * @param {Object|null} [stored] - The stored model it replaces
 * @returns {void}
 * @throws {ServiceError} VALIDATION_FAILED when a masked key would move to another address
 */
export function prepareModelSecrets(model, stored = null) {
  const sameProvider = stored?.provider === model.provider;
  const known = new Set(stored ? addressesOfModelKey(stored) : []);
  const settle = (entry, keep) => {
    if (entry.apiKey === KEY_MASK) keep();
    else if (entry.apiKey) entry.apiKey = tokenStorageService.encryptString(entry.apiKey);
    delete entry.apiKeySet;
    delete entry.apiKeyMasked;
  };
  for (const endpoint of hasEndpoints(model) ? model.endpoints : []) {
    settle(endpoint, () => {
      const before = stored?.endpoints?.find(
        ({ url }) => addressOf(url) === addressOf(endpoint.url)
      );
      // The mask at an address without a stored key is a key that was moved.
      if (!before?.apiKey && stored?.endpoints?.some(({ apiKey }) => apiKey)) refuseMovedKey();
      keepKey(endpoint, before?.apiKey, sameProvider);
    });
  }
  settle(model, () =>
    keepKey(
      model,
      stored?.apiKey,
      sameProvider && addressesOfModelKey(model).every(url => known.has(url))
    )
  );
}
