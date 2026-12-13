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
 * A token minted before the claim existed keeps its groups as they are until
 * it expires.
 *
 * @module utils/sessionGroups
 */

import { enhanceUserGroups } from './authorization.js';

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
 * A local user's groups now, worked out the way the local sign-in does.
 *
 * @param {Object} record - The user's record in users.json
 * @param {Object} authConfig - `platform.auth`
 * @returns {string[]}
 */
export function currentLocalGroups(record, authConfig) {
  const base = Array.isArray(record?.internalGroups) ? record.internalGroups : ['users'];
  return enhanceUserGroups({ id: record?.id, groups: [...base] }, authConfig || {}).groups;
}

/**
 * An external (OIDC, LDAP, Teams, NTLM) session's groups now: the groups the
 * sign-in granted, with the manual ones replaced by those the record assigns
 * now.
 *
 * @param {Object} claims - The verified token claims
 * @param {Object} record - The user's record in users.json
 * @returns {string[]}
 */
export function currentExternalGroups(claims, record) {
  const tokenGroups = stringsOf(claims?.groups);
  if (!Array.isArray(claims?.manualGroups)) return tokenGroups;

  const signInManual = new Set(stringsOf(claims.manualGroups));
  const granted = tokenGroups.filter(group => !signInManual.has(group));
  return [...new Set([...granted, ...stringsOf(record?.internalGroups)])];
}
