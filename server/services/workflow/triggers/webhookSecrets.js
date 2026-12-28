// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The secret of a workflow webhook at rest: encrypted with the installation's
 * key, like the secrets of the platform configuration (#4655).
 *
 * @module services/workflow/triggers/webhookSecrets
 */
import tokenStorageService from '../../TokenStorageService.js';
import logger from '../../../utils/logger.js';

/**
 * The secret as it is stored. One that is encrypted already stays as it is.
 *
 * @param {string|undefined} secret
 * @returns {string|undefined}
 */
export function sealWebhookSecret(secret) {
  if (typeof secret !== 'string' || !secret) return undefined;
  return tokenStorageService.isEncrypted(secret)
    ? secret
    : tokenStorageService.encryptString(secret);
}

/**
 * The secret to check a call with. A clear one (written into the file by
 * hand) is taken as it is, until the next save encrypts it. One that this
 * installation cannot read, for example in a file copied from another server,
 * counts as no secret: every call is refused until a new one is created.
 *
 * @param {string|undefined} stored
 * @returns {string|undefined}
 */
export function openWebhookSecret(stored) {
  if (typeof stored !== 'string' || !stored) return undefined;
  if (!tokenStorageService.isEncrypted(stored)) return stored;
  try {
    return tokenStorageService.decryptString(stored) || undefined;
  } catch {
    logger.warn('A webhook secret could not be decrypted; create a new one', {
      component: 'WorkflowWebhook'
    });
    return undefined;
  }
}
