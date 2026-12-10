// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a user's groups grant the iFinder integration, for the places that
 * reach iFinder outside an app binding: the iFinder browser
 * (`/api/integrations/ifinder/*`), adding or changing an `ifinder-*`
 * project item, reading one (`ItemTextService`, the `ifinder` source
 * provider, the smart-collection tier) and listing one by name.
 *
 * The grant is the one every integration has (`integrationAccess.js`): a key
 * in the groups' `permissions.integrations` that is `*`, the installation id
 * (`ifinder`) or its definition id (`com.intrafind/ifinder`).
 *
 * Two helpers, for two kinds of callers:
 *
 *  - {@link mayUseIFinder} answers the question and records nothing. Reads use
 *    it: a member without the grant who opens a shared project reads it many
 *    times a turn, and every one of those would otherwise count as a refusal.
 *  - {@link checkIFinderGrant} also counts a refusal as the security event
 *    `integration_not_granted` (`ihub.security.events`, with no user on the
 *    metric). Writes and the pickers use it: a refusal there is a request the
 *    user made and was turned down for.
 *
 * @module services/integrations/ifinderGrant
 */
import { IFINDER_DEFINITION_ID, IFINDER_INSTANCE_ID, installedInstance } from './ifinderConfig.js';
import { mayUseIntegration } from './integrationAccess.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';

/** The security event a refused iFinder grant counts as (`SECURITY_EVENTS`). */
export const GRANT_REFUSED_EVENT = 'integration_not_granted';

/**
 * The iFinder installation the grant is checked against. Without an installed
 * one (a test, a fresh install) the built-in id and definition stand in, so
 * the same keys decide.
 *
 * @returns {{id: string, definition: string}}
 */
export function iFinderInstallation() {
  return (
    installedInstance(IFINDER_INSTANCE_ID, IFINDER_DEFINITION_ID) || {
      id: IFINDER_INSTANCE_ID,
      definition: IFINDER_DEFINITION_ID
    }
  );
}

/**
 * Whether the user's groups grant the iFinder integration. Records nothing:
 * the check for reads.
 *
 * @param {Object|null|undefined} user - The signed-in user (enhanced or with `groups`).
 * @returns {boolean}
 */
export function mayUseIFinder(user) {
  return mayUseIntegration(iFinderInstallation(), user);
}

/**
 * Whether a project item is read from iFinder (`ifinder-document`,
 * `ifinder-query`, and any later `ifinder-*` kind).
 *
 * @param {{kind?: string}|null|undefined} item
 * @returns {boolean}
 */
export function isIFinderItem(item) {
  return typeof item?.kind === 'string' && item.kind.startsWith('ifinder-');
}

/**
 * Whether a user may see an item's name and read it as far as the iFinder
 * grant goes: every item that is not read from iFinder, and an iFinder item
 * for a user whose groups grant iFinder. Records nothing.
 *
 * @param {{kind?: string}|null|undefined} item
 * @param {Object|null|undefined} user
 * @returns {boolean}
 */
export function mayReadItemOf(item, user) {
  return !isIFinderItem(item) || mayUseIFinder(user);
}

/**
 * Check the grant and count a refusal: the check for writes and the iFinder browser.
 * Call it once per refused request; the caller throws the error that fits its
 * layer.
 *
 * @param {Object|null|undefined} user
 * @returns {boolean} true when the user may use iFinder
 *
 * @example
 * if (!checkIFinderGrant(req.user)) throw new ServiceError('INTEGRATION_NOT_GRANTED', '…');
 */
export function checkIFinderGrant(user) {
  if (mayUseIFinder(user)) return true;
  recordSecurityEvent(GRANT_REFUSED_EVENT);
  return false;
}

/** What a user without the grant is told. Names nothing of the item or document. */
export const IFINDER_NOT_GRANTED_MESSAGE = 'Your groups may not use iFinder';
