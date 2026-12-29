// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Keeps new content within reach of the content admin who created it.
 *
 * A content admin manages only the content their groups grant
 * (`utils/contentAdminScope.js`). An app, prompt, skill or workflow they create
 * or install is not in any group's list yet, so they would lose it the moment
 * it is saved. This grants it to the creator's own groups that carry the
 * Content Admin permission, the way the Group access card would. A full admin,
 * and a content admin whose groups grant `*` for the type, gets no change.
 *
 * @module services/contentAdminGrant
 */
import configStore from './config/ConfigStore.js';
import configCache from '../configCache.js';
import { logAudit } from './AuditLogService.js';
import { saveSnapshot } from './ChangeHistoryService.js';
import { assertGroupsResolvable } from '../utils/adminGuards.js';
import { applyContentAccessChanges } from '../utils/contentAccess.js';
import { managesAllContent } from '../utils/contentAdminScope.js';
import { loadGroupsConfiguration } from '../utils/authorization.js';
import logger from '../utils/logger.js';

const GROUPS_FILE = 'config/groups.json';

/**
 * The creator's own groups (not the ones every user carries) that give the
 * Content Admin permission, by the resolved (inherited) configuration.
 *
 * @param {Object} user - `req.user`
 * @param {Object<string, object>} resolvedGroups - Groups with inheritance resolved
 * @returns {string[]}
 */
export function creatorContentAdminGroups(user, resolvedGroups) {
  const authenticatedGroup = configCache.getPlatform()?.auth?.authenticatedGroup || 'authenticated';
  const implicit = new Set([authenticatedGroup, 'authenticated', 'anonymous']);
  const own = Array.isArray(user?.groups) ? user.groups : [];
  return own.filter(
    id =>
      typeof id === 'string' &&
      !implicit.has(id) &&
      Object.hasOwn(resolvedGroups || {}, id) &&
      resolvedGroups[id]?.permissions?.contentAdmin === true
  );
}

/**
 * The groups {@link grantNewContentToCreator} is about to change for new content: those of the
 * creator that do not have it yet.
 *
 * @param {Object} user - `req.user`
 * @param {'apps'|'prompts'|'skills'|'workflows'} type
 * @param {string} contentId
 * @returns {Promise<string[]>}
 */
export async function groupsToGrant(user, type, contentId) {
  if (managesAllContent(user, type)) return [];
  const targets = creatorContentAdminGroups(user, loadGroupsConfiguration()?.groups || {});
  if (targets.length === 0) return [];
  const groups = (await configStore.readJson(GROUPS_FILE))?.groups || {};
  const grant = targets.filter(id => Object.hasOwn(groups, id));
  return applyContentAccessChanges({
    groups: structuredClone(groups),
    type,
    contentId,
    grant,
    manageableIds: grant
  }).map(({ groupId }) => groupId);
}

/**
 * Write one change of the groups that have a piece of content, with a snapshot and an audit
 * entry for each group.
 *
 * @param {(groups: Object) => Array<Object>} change - Changes the groups in place and returns
 *   what `applyContentAccessChanges` returns
 * @param {(groupId: string) => string} summary - Of the audit entry
 * @returns {Promise<string[]>} The changed groups
 */
async function writeGroups({ req, change, summary }) {
  let changes = [];
  await configStore.updateJson(GROUPS_FILE, groupsData => {
    if (!groupsData?.groups) return undefined;
    const before = structuredClone(groupsData);
    changes = change(groupsData.groups);
    if (changes.length === 0) return undefined;
    assertGroupsResolvable(groupsData, before);
    groupsData.metadata = { ...groupsData.metadata, lastModified: new Date().toISOString() };
    return groupsData;
  });
  if (changes.length === 0) return [];
  await configCache.refreshCacheEntry(GROUPS_FILE);

  const user = req?.user;
  const admin = user?.username ?? user?.name ?? user?.id ?? 'system';
  for (const { groupId, before, after } of changes) {
    await saveSnapshot({ resource: 'group', id: groupId, before, after, admin });
    await logAudit({
      ...(req ? { req } : { actor: { id: 'system', name: 'system' } }),
      action: 'update',
      resource: 'group',
      resourceId: groupId,
      summary: summary(groupId)
    });
  }
  return changes.map(({ groupId }) => groupId);
}

/**
 * Take back the grants of content that was created and is removed again: the groups in
 * `groupIds`, and no other. A group that is gone, or that has everything by now, is left alone.
 *
 * @param {'apps'|'prompts'|'skills'|'workflows'} type
 * @param {string} contentId
 * @param {string[]} groupIds - What {@link groupsToGrant} said before it was created
 * @param {{req?: Object}} [context] - Without a request the audit entry names the system
 * @returns {Promise<string[]>} The groups it was taken from
 */
export async function revokeCreatedContent(type, contentId, groupIds, { req } = {}) {
  if (groupIds.length === 0) return [];
  return writeGroups({
    req,
    change: groups => {
      const revoke = groupIds.filter(
        id => Object.hasOwn(groups, id) && !groups[id].permissions?.[type]?.includes('*')
      );
      return applyContentAccessChanges({
        groups,
        type,
        contentId,
        revoke,
        manageableIds: revoke
      });
    },
    summary: groupId =>
      `Took ${type.slice(0, -1)} ${contentId}, which is removed again, from group ${groupId}`
  });
}

/**
 * Grant a piece of content the caller just created to their content-admin
 * groups, unless they manage every item of its type already.
 *
 * @param {Object} req - Express request (for the user and the audit entry)
 * @param {'apps'|'prompts'|'skills'|'workflows'} type - The content type
 * @param {string} contentId - The new content's id (a skill: its name)
 * @returns {Promise<string[]>} The groups the content was granted to
 */
export async function grantNewContentToCreator(req, type, contentId) {
  const user = req.user;
  if (managesAllContent(user, type)) return [];

  const resolved = loadGroupsConfiguration()?.groups || {};
  const targets = creatorContentAdminGroups(user, resolved);
  if (targets.length === 0) {
    logger.warn('New content was not granted to any group of its creator', {
      component: 'ContentAdminGrant',
      type
    });
    return [];
  }

  return writeGroups({
    req,
    change: groups => {
      const grant = targets.filter(id => Object.hasOwn(groups, id));
      return applyContentAccessChanges({ groups, type, contentId, grant, manageableIds: grant });
    },
    summary: groupId =>
      `Granted new ${type.slice(0, -1)} ${contentId} to group ${groupId}, a group of its creator`
  });
}
