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

  let changes = [];
  await configStore.updateJson(GROUPS_FILE, groupsData => {
    if (!groupsData?.groups) return undefined;
    const before = structuredClone(groupsData);
    const grant = targets.filter(id => Object.hasOwn(groupsData.groups, id));
    changes = applyContentAccessChanges({
      groups: groupsData.groups,
      type,
      contentId,
      grant,
      revoke: [],
      manageableIds: grant
    });
    if (changes.length === 0) return undefined;
    assertGroupsResolvable(groupsData, before);
    groupsData.metadata = { ...groupsData.metadata, lastModified: new Date().toISOString() };
    return groupsData;
  });

  if (changes.length === 0) return [];
  await configCache.refreshCacheEntry(GROUPS_FILE);

  const admin = user?.username ?? user?.name ?? user?.id ?? 'unknown';
  const noun = type.slice(0, -1);
  for (const change of changes) {
    await saveSnapshot({
      resource: 'group',
      id: change.groupId,
      before: change.before,
      after: change.after,
      admin
    });
    await logAudit({
      req,
      action: 'update',
      resource: 'group',
      resourceId: change.groupId,
      summary: `Granted new ${noun} ${contentId} to group ${change.groupId}, a group of its creator`
    });
  }
  return changes.map(change => change.groupId);
}
