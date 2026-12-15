// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Ending the other sessions of a local user when their password changes.
 *
 * A local user's record in users.json carries `sessionGeneration`, and every
 * session token iHub issues for them carries the generation it was issued for
 * (claim `sessionGeneration`). A password change by the user raises the
 * record's generation, so every older token stops working on its next request,
 * while the session that made the change gets a new token.
 *
 * A counter rather than a timestamp: `iat` has second granularity, so a token
 * issued in the same second as the change would compare equal and survive.
 * Records and tokens from before this existed count as generation 0.
 *
 * @module utils/localSessionGeneration
 */

/**
 * The session generation of a users.json record.
 *
 * @param {{sessionGeneration?: unknown}|undefined} record
 * @returns {number}
 */
export function recordSessionGeneration(record) {
  const value = record?.sessionGeneration;
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * Whether a local session token is of the record's current generation.
 *
 * @param {{sessionGeneration?: unknown}} claims - The verified token claims
 * @param {{sessionGeneration?: unknown}|undefined} record - The user's record
 * @returns {boolean}
 */
export function isCurrentSessionGeneration(claims, record) {
  const claimed = Number.isInteger(claims?.sessionGeneration) ? claims.sessionGeneration : 0;
  return claimed >= recordSessionGeneration(record);
}
