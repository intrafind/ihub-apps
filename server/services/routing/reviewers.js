// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who may review approval requests of automatic model routing (#4515).
 *
 * Admins review every request. Besides them, the routing settings may name
 * reviewer groups (`review.reviewers`): business experts who review only the
 * requests in their scope, by the chat's level, the app, and the requester's
 * groups. An empty list in a scope field means "any". Reviewers get no other
 * admin rights: they cannot change routing rules, levels or model clearance.
 *
 * Only interactive principals review, under the same rule as admins: the
 * anonymous principal, OAuth clients, delegated tokens (personal API keys
 * included) and agents never do, whatever groups they carry.
 *
 * @module services/routing/reviewers
 */
import { isAdmin, isAdminEligiblePrincipal } from '../../utils/authorization.js';

/** Every request: what an admin sees. */
export const ALL_REQUESTS = 'all';

const ANONYMOUS_ID = 'anonymous';

const listOf = value => (Array.isArray(value) ? value.filter(v => typeof v === 'string') : []);

/**
 * The scopes a person reviews in: {@link ALL_REQUESTS} for an admin, the
 * scopes of the reviewer entries their groups match, or null when they review
 * nothing.
 *
 * @param {Object|null} user - `req.user`
 * @param {Object|null} policy - The routing settings (`modelRouting.json`)
 * @returns {'all'|Array<{levels: string[], apps: string[], requesterGroups: string[]}>|null}
 */
export function reviewerScopesOf(user, policy) {
  if (!user || user.id === ANONYMOUS_ID) return null;
  if (isAdmin(user)) return ALL_REQUESTS;
  if (!isAdminEligiblePrincipal(user)) return null;
  if (policy?.review?.enabled === false) return null;
  const groups = new Set(listOf(user.groups));
  if (groups.size === 0) return null;
  const scopes = (policy?.review?.reviewers || [])
    .filter(entry => listOf(entry?.groups).some(group => groups.has(group)))
    .map(entry => ({
      levels: listOf(entry.levels),
      apps: listOf(entry.apps),
      requesterGroups: listOf(entry.requesterGroups)
    }));
  return scopes.length > 0 ? scopes : null;
}

/**
 * Whether a request lies in one of the scopes. A request recorded before
 * requester groups were kept matches only scopes without `requesterGroups`.
 *
 * @param {Object} review - A request of {@link module:services/routing/RoutingReviewService}
 * @param {'all'|Array<Object>|null} scopes - From {@link reviewerScopesOf}
 * @returns {boolean}
 */
export function inReviewerScope(review, scopes) {
  if (scopes === ALL_REQUESTS) return true;
  if (!Array.isArray(scopes) || !review) return false;
  const requesterGroups = new Set(listOf(review.requester?.groups));
  return scopes.some(
    scope =>
      (scope.levels.length === 0 || scope.levels.includes(review.level)) &&
      (scope.apps.length === 0 || (review.appId !== null && scope.apps.includes(review.appId))) &&
      (scope.requesterGroups.length === 0 ||
        scope.requesterGroups.some(group => requesterGroups.has(group)))
  );
}

/**
 * Whether the person reviews at all (sees the Approval requests page).
 *
 * @param {Object|null} user
 * @param {Object|null} policy
 * @returns {boolean}
 */
export function isRoutingReviewer(user, policy) {
  return reviewerScopesOf(user, policy) !== null;
}

/**
 * The reviewer groups whose scope holds a request: the people told about a
 * new request besides the admins, who review every request and are not
 * listed.
 *
 * @param {Object} review
 * @param {Object|null} policy
 * @returns {string[]} The reviewer groups whose scope holds the request
 */
export function reviewerGroupsFor(review, policy) {
  const groups = new Set();
  for (const entry of policy?.review?.reviewers || []) {
    const scope = {
      levels: listOf(entry?.levels),
      apps: listOf(entry?.apps),
      requesterGroups: listOf(entry?.requesterGroups)
    };
    if (inReviewerScope(review, [scope])) listOf(entry?.groups).forEach(g => groups.add(g));
  }
  return [...groups];
}
