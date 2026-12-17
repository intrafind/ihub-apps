// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which content a content admin may manage in the admin area: the content their
 * groups grant them, by the same rule the app catalog and the prompt library
 * use (group membership, inherited groups, the `*` wildcard, ids matched
 * without regard to case). A full administrator manages everything. Nobody
 * else manages anything.
 *
 * The grant decides what a content admin manages; it gives nobody admin
 * rights. `contentAdminAuth` still decides who is a content admin at all.
 *
 * @module utils/contentAdminScope
 */
import { isAdmin, isContentAdmin } from './authorization.js';
import { hasIdCaseInsensitive } from './resourceLookup.js';
import { ServiceError } from './ServiceError.js';

/** The content types a content admin's group grants scope. */
export const SCOPED_CONTENT_TYPES = Object.freeze(['apps', 'prompts', 'skills', 'workflows']);

/** The id a permission list names an item by: skills by their name. */
export function contentIdOf(item) {
  return item?.id ?? item?.name;
}

/**
 * The ids the caller's groups grant for a type, as a Set.
 *
 * @param {Object} user - `req.user`
 * @param {string} type - One of SCOPED_CONTENT_TYPES
 * @returns {Set<string>}
 */
function grantedIds(user, type) {
  const granted = user?.permissions?.[type];
  if (granted instanceof Set) return granted;
  if (Array.isArray(granted)) return new Set(granted);
  return new Set();
}

/**
 * Whether the caller manages everything of a type: a full admin, or a content
 * admin whose groups grant the `*` wildcard.
 *
 * @param {Object} user - `req.user`
 * @param {string} type - One of SCOPED_CONTENT_TYPES
 * @returns {boolean}
 */
export function managesAllContent(user, type) {
  if (isAdmin(user)) return true;
  return isContentAdmin(user) && grantedIds(user, type).has('*');
}

/**
 * Whether the caller may manage one piece of content.
 *
 * @param {Object} user - `req.user`
 * @param {string} type - One of SCOPED_CONTENT_TYPES
 * @param {string} id - The content's id (a skill: its name)
 * @returns {boolean}
 */
export function mayManageContent(user, type, id) {
  if (isAdmin(user)) return true;
  if (!isContentAdmin(user)) return false;
  const granted = grantedIds(user, type);
  return granted.has('*') || hasIdCaseInsensitive(granted, id);
}

/**
 * The items of a list the caller may manage, in their order.
 *
 * @template T
 * @param {Object} user - `req.user`
 * @param {string} type - One of SCOPED_CONTENT_TYPES
 * @param {T[]} items - The configured items
 * @returns {T[]}
 */
export function manageableContent(user, type, items) {
  if (!Array.isArray(items)) return [];
  if (managesAllContent(user, type)) return items;
  return items.filter(item => mayManageContent(user, type, contentIdOf(item)));
}

/**
 * Refuses content the caller may not manage.
 *
 * @param {Object} user - `req.user`
 * @param {string} type - One of SCOPED_CONTENT_TYPES
 * @param {string} id - The content's id
 * @throws {ServiceError} `FORBIDDEN` when the caller's groups do not grant it
 */
export function assertMayManageContent(user, type, id) {
  if (!mayManageContent(user, type, id)) {
    throw new ServiceError(
      'FORBIDDEN',
      `Your groups do not grant this ${type.slice(0, -1)}, so you cannot manage it.`
    );
  }
}
