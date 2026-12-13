// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The groups a signed-in session acts with, taken from the user's current
 * record in users.json rather than frozen in the token.
 *
 * A session token used to carry the user's groups as they were at sign-in, and
 * `jwtAuth` trusted that list for the token's whole life. Taking a group away
 * from someone in Admin → Users (removing `admins`, say) therefore changed
 * nothing until they signed in again or the token expired (#1737).
 *
 * - Local users have no groups from anywhere else, so their groups are worked
 *   out again from the record on every request, exactly as at sign-in.
 * - For OIDC, LDAP, Teams and NTLM, only the groups an admin assigned by hand
 *   are in users.json. The rest come from the identity provider at sign-in and
 *   cannot be asked for again on every request. The token therefore names, in
 *   its `manualGroups` claim, the groups it holds only because an admin
 *   assigned them; each request swaps those for the ones the record assigns
 *   now. A group the identity provider also grants is not in that claim, so
 *   removing it by hand does not take away what the provider gives.
 *
 * Copies of a session's groups live on after it: a personal API key keeps its
 * owner's (`ownerGroups`, `ownerManualGroups`), and an OAuth grant keeps the
 * groups of the user who authorized it (`userGroups`, `userManualGroups`, and
 * the `manualGroups` claim of the tokens it mints). They are brought up to
 * date the same way, from the record of the user they stand for.
 *
 * A token or copy made before the manual part was recorded keeps its groups
 * as they are until it expires or is renewed.
 *
 * @module utils/sessionGroups
 */

import { enhanceUserGroups, getAuthenticatedGroup } from './authorization.js';

const stringsOf = value =>
  Array.isArray(value) ? value.filter(group => typeof group === 'string') : [];

/**
 * The manually assigned groups a session holds for no other reason.
 *
 * @param {string[]} manualGroups - The user's `internalGroups` at sign-in
 * @param {string[]} otherGroups - The groups the sign-in grants anyway
 *   (mapped identity-provider groups, `authenticated`, provider defaults)
 * @returns {string[]}
 */
export function manualOnlyGroups(manualGroups, otherGroups) {
  const other = new Set(stringsOf(otherGroups));
  return [...new Set(stringsOf(manualGroups))].filter(group => !other.has(group));
}

/**
 * The groups users.json assigns a user by hand. A local user without any falls
 * back to `users`, as the local sign-in does.
 *
 * @param {Object} record - The user's record in users.json
 * @returns {string[]}
 */
function recordManualGroups(record) {
  if (Array.isArray(record?.internalGroups)) return stringsOf(record.internalGroups);
  return isLocalRecord(record) ? ['users'] : [];
}

/**
 * Whether a users.json record is a local user. Its auth methods decide; a
 * password hash only stands in for a record that lists none (the shipped
 * users), since an admin can set a password on an SSO user.
 *
 * @param {Object} record - The user's record in users.json
 * @returns {boolean}
 */
export function isLocalRecord(record) {
  const authMethods = record?.authMethods;
  return Array.isArray(authMethods)
    ? authMethods.includes('local')
    : typeof record?.passwordHash === 'string';
}

/**
 * A local user's groups now, worked out the way the local sign-in does.
 *
 * @param {Object} record - The user's record in users.json
 * @param {Object} authConfig - `platform.auth`
 * @returns {string[]}
 */
export function currentLocalGroups(record, authConfig) {
  return enhanceUserGroups({ id: record?.id, groups: localManualGroups(record) }, authConfig || {})
    .groups;
}

/**
 * A local user's manually assigned groups, with the `users` fallback the local
 * sign-in uses when the record has none (an empty list stays empty).
 *
 * @param {Object} record - The user's record in users.json
 * @returns {string[]}
 */
function localManualGroups(record) {
  return Array.isArray(record?.internalGroups) ? stringsOf(record.internalGroups) : ['users'];
}

/**
 * A copy of groups taken earlier (a token's claims, a personal API key, an
 * OAuth grant), brought up to date: the groups it holds only because an admin
 * assigned them are replaced by those the record assigns now.
 *
 * Without `manualGroups` the copy predates this and is returned as it is.
 *
 * @param {{groups?: string[], manualGroups?: string[]}} snapshot
 * @param {Object} record - The user's record in users.json
 * @returns {{groups: string[], manualGroups: (string[]|undefined)}} The groups
 *   now, and the part of them that is manual only, to store with a new copy
 */
export function currentSnapshotGroups(snapshot, record) {
  const snapshotGroups = stringsOf(snapshot?.groups);
  if (!Array.isArray(snapshot?.manualGroups)) {
    return { groups: snapshotGroups, manualGroups: undefined };
  }

  const earlierManual = new Set(stringsOf(snapshot.manualGroups));
  const granted = snapshotGroups.filter(group => !earlierManual.has(group));
  const manual = recordManualGroups(record);
  return {
    groups: [...new Set([...granted, ...manual])],
    manualGroups: manualOnlyGroups(manual, granted)
  };
}

/**
 * The groups a session token acts with now, and their manual-only part, which
 * goes on `req.user` so that anything copied from the session (a personal API
 * key, an OAuth grant) can be brought up to date the same way.
 *
 * @param {Object} claims - The verified token claims
 * @param {Object} record - The user's record in users.json
 * @param {Object} authConfig - `platform.auth`
 * @returns {{groups: string[], manualGroups: (string[]|undefined)}}
 */
export function currentSessionGroups(claims, record, authConfig) {
  if (claims?.authMode === 'local') {
    return {
      groups: currentLocalGroups(record, authConfig),
      manualGroups: manualOnlyGroups(localManualGroups(record), [getAuthenticatedGroup(authConfig)])
    };
  }
  return currentSnapshotGroups(claims, record);
}
