// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether somebody is still responsible for an agent.
 *
 * @module services/agents/ownerState
 */
import configCache from '../../configCache.js';
import { isUserActive } from '../../utils/userManager.js';
import { findUserRecord } from '../scheduler/tasks/ownerPrincipal.js';

/**
 * Whether the person an agent belongs to still has an account: `active`,
 * `deactivated`, or `gone`. Somebody who signs in through an identity provider
 * without a record in iHub is `active`: nothing says otherwise.
 *
 * @param {{ownerId: string|null, ownerRecorded: boolean}} entry - A directory entry.
 * @param {(userId: string) => {found: boolean, record?: Object, error?: Error}} lookup
 * @returns {'active'|'deactivated'|'gone'|null} null for a provided agent, which has no owner.
 */
export function ownerStateOf(entry, lookup) {
  if (entry.ownerId === null) return null;
  if (!entry.ownerId) return 'gone';
  const { found, record, error } = lookup(entry.ownerId);
  if (found) return isUserActive(record) ? 'active' : 'deactivated';
  return entry.ownerRecorded && !error ? 'gone' : 'active';
}

/** Looks up accounts, each once: for one list or one request, never longer. */
export const userLookup = () => {
  const platform = configCache.getPlatform?.() || {};
  const known = new Map();
  return id => {
    if (!known.has(id)) known.set(id, findUserRecord(id, platform));
    return known.get(id);
  };
};
