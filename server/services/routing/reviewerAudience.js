// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who hears of a new approval request (#4515): the members of the reviewer
 * groups whose entry holds the request. Members are the people in users.json
 * with the groups they are known to be in while away (the groups an admin
 * assigned, and for a sign-in through an identity provider the groups their
 * last sign-in granted), inherited groups included. Someone who never signed
 * in is not known yet and hears nothing; they still find the request once
 * they open Approval requests.
 *
 * Admins, who review every request, are not told: the Approval requests tab
 * counts the open ones for them.
 *
 * @module services/routing/reviewerAudience
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { loadUsers } from '../../utils/userManager.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import { notifyRoutingReviewRequested } from '../notifications/producers.js';
import { knownGroupsOf } from '../retention/retentionPolicy.js';
import { inReviewerScope } from './reviewers.js';
import { routingGroupsOf } from './routingGroups.js';

/** At most this many people hear of one request. */
export const MAX_REVIEWER_AUDIENCE = 200;

const listOf = value => (Array.isArray(value) ? value.filter(v => typeof v === 'string') : []);

/**
 * @param {Object} review - The request, as `RoutingReviewService#create` stored it
 * @param {Object|null} policy - `modelRouting.json`
 * @param {Object} sources
 * @param {Object} sources.users - users.json → `users`, by id
 * @param {Object} [sources.platform] - platform.json
 * @param {Object} [sources.groupsConfig] - groups.json
 * @returns {string[]} User ids, the requester never among them
 */
export function reviewerAudience(review, policy, { users = {}, platform = {}, groupsConfig } = {}) {
  if (!review || policy?.review?.enabled === false) return [];
  // The entries whose scope holds this request, each with its reviewing groups.
  const entries = (policy?.review?.reviewers || [])
    .map(entry => ({
      groups: new Set(listOf(entry?.groups)),
      scope: {
        levels: listOf(entry?.levels),
        apps: listOf(entry?.apps),
        requesterGroups: listOf(entry?.requesterGroups)
      }
    }))
    .filter(entry => entry.groups.size > 0 && inReviewerScope(review, [entry.scope]));
  if (entries.length === 0) return [];
  const requester = String(review.requester?.id || '');
  const ids = [];
  for (const [id, record] of Object.entries(users || {})) {
    if (ids.length >= MAX_REVIEWER_AUDIENCE) break;
    if (!record || typeof record !== 'object' || record.active === false || id === requester) {
      continue;
    }
    const groups = routingGroupsOf({ groups: knownGroupsOf(record, platform) }, groupsConfig);
    if (entries.some(entry => groups.some(group => entry.groups.has(group)))) ids.push(id);
  }
  return ids;
}

/**
 * Tell the reviewers of a new request. Never fails the request: a person who
 * misses the notification still finds it under Approval requests.
 *
 * @param {Object} review - as `RoutingReviewService#create` stored it
 * @param {Object} [deps] - for tests: `policy`, `users`, `platform`, `groupsConfig`,
 *   `models`, and the notification deps
 * @returns {Promise<number>} How many people were told
 */
export async function tellReviewersOfRequest(review, deps = {}) {
  try {
    const policy = deps.policy ?? configCache.getModelRouting?.() ?? null;
    if (!(policy?.review?.reviewers || []).length) return 0;
    const platform = deps.platform ?? configCache.getPlatform?.() ?? {};
    const users = deps.users ?? loadUsers(localUsersFile(platform?.localAuth))?.users ?? {};
    const groupsConfig = deps.groupsConfig ?? configCache.getGroups?.()?.data;
    const ids = reviewerAudience(review, policy, { users, platform, groupsConfig });
    if (ids.length === 0) return 0;
    const models = deps.models ?? configCache.getModels?.(true)?.data ?? [];
    const model = models.find(entry => entry?.id === review.modelId);
    const results = await notifyRoutingReviewRequested(
      review,
      ids,
      { modelName: model?.name },
      deps.notify
    );
    return results.length;
  } catch (error) {
    logger.warn('Could not tell the reviewers of an approval request', {
      component: 'RoutingReviews',
      errorType: error?.code || error?.name
    });
    return 0;
  }
}
