// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The groups automatic model routing matches a person by: their own groups
 * plus every group those inherit (`inherits` in groups.json), transitively.
 * Minimum levels by group (`floors.groups`), override groups, reviewer groups
 * and the requester groups of a reviewer entry all use it, so naming `legal`
 * also covers a group that inherits from `legal`.
 *
 * @module services/routing/routingGroups
 */
import configCache from '../../configCache.js';
import { effectiveGroups } from '../prompts/userPromptAccess.js';

/**
 * @param {Object|null|undefined} user - `req.user`, or `{ groups }`
 * @param {Object} [groupsConfig] - groups.json; the cached one when omitted
 * @returns {string[]}
 */
export function routingGroupsOf(user, groupsConfig) {
  if (!Array.isArray(user?.groups) || user.groups.length === 0) return [];
  return effectiveGroups(user, groupsConfig || configCache.getGroups?.()?.data || undefined);
}
