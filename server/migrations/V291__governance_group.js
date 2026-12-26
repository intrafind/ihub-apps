// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V291 — the governance group, and today's admins in it
 *
 * Reading other people's chats and runs takes membership in the group
 * `chat-governance` from this version on; admin rights alone no longer include it. So that
 * an update takes nothing away, every existing admin becomes a member. The admins can then
 * remove whoever does not need it.
 *
 * Who is an admin:
 * - a user with a hand-assigned group that has admin access, also through inheritance;
 * - a user whose last sign-in got such a group from the identity provider, where the
 *   sign-in was remembered on the record (`groupSnapshot`);
 * - for an external user without a remembered sign-in nobody can tell yet. Their record is
 *   marked (`governancePending`), and their next sign-in decides once
 *   (`settleGovernancePending` in `utils/userManager.js`).
 *
 * A fresh installation has the group from the defaults, without members: nothing to do.
 */

import path from 'node:path';
import { getRootDir } from '../pathUtils.js';

export const version = '291';
export const description = 'governance_group';

export const GROUP_ID = 'chat-governance';

/**
 * Where users.json lives below contents/; null when it is outside. The setting is relative to
 * the installation root, as the server reads it. See V255.
 */
async function usersFileOf(ctx) {
  const fallback = 'config/users.json';
  if (!(await ctx.fileExists('config/platform.json'))) return fallback;
  const platform = await ctx.readJson('config/platform.json');
  const configured = platform?.localAuth?.usersFile;
  if (typeof configured !== 'string' || configured.trim() === '') return fallback;
  const fullPath = path.isAbsolute(configured) ? configured : path.join(getRootDir(), configured);
  const fromContents = path.relative(ctx.contentsDir, fullPath);
  const contained =
    !!fromContents && !path.isAbsolute(fromContents) && !fromContents.startsWith('..');
  return contained ? fromContents.split(path.sep).join('/') : null;
}

/** The ids of the groups that have admin access, of their own or from a parent. */
export function adminGroupsOf(groups) {
  const isAdminGroup = (id, seen = new Set()) => {
    if (seen.has(id) || !Object.hasOwn(groups, id)) return false;
    seen.add(id);
    const group = groups[id];
    if (group?.permissions?.adminAccess === true) return true;
    return Array.isArray(group?.inherits) && group.inherits.some(p => isAdminGroup(p, seen));
  };
  return new Set(Object.keys(groups).filter(id => isAdminGroup(id)));
}

/**
 * Add today's admins to the group.
 *
 * @param {Object<string, Object>} users - Users by id (modified)
 * @param {Set<string>} adminGroups
 * @returns {{added: number, pending: number}}
 */
export function addAdmins(users, adminGroups) {
  let added = 0;
  let pending = 0;
  for (const user of Object.values(users)) {
    if (!user || typeof user !== 'object') continue;
    const own = Array.isArray(user.internalGroups) ? user.internalGroups : [];
    // The id is new. Whoever has it from somewhere else gets nothing from it.
    const kept = own.filter(id => id !== GROUP_ID);
    const granted = user.groupSnapshot?.groups;
    if ([...kept, ...(Array.isArray(granted) ? granted : [])].some(id => adminGroups.has(id))) {
      user.internalGroups = [...kept, GROUP_ID];
      added++;
      continue;
    }
    if (kept.length !== own.length) user.internalGroups = kept;
    const external =
      Array.isArray(user.authMethods) && user.authMethods.some(method => method !== 'local');
    if (external && !Array.isArray(granted)) {
      user.governancePending = true;
      pending++;
    }
  }
  return { added, pending };
}

export async function precondition(ctx) {
  return ctx.fileExists('config/groups.json');
}

export async function up(ctx) {
  const config = await ctx.readJson('config/groups.json');
  if (!config.groups || typeof config.groups !== 'object') {
    ctx.warn('groups.json has no groups object; the governance group is skipped');
    return;
  }
  if (config.groups[GROUP_ID]?.permissions?.governance === true) return;

  const adminGroups = adminGroupsOf(config.groups);
  adminGroups.delete(GROUP_ID);

  // The members first: should this stop in between, the group is still missing and the next
  // start does both again.
  const usersFile = await usersFileOf(ctx);
  if (usersFile === null) {
    ctx.warn(
      'localAuth.usersFile points outside the contents directory, which migrations cannot ' +
        'reach. Nobody was added to the group "Governance": an admin adds the members by hand.'
    );
  } else if (await ctx.fileExists(usersFile)) {
    const usersConfig = await ctx.readJson(usersFile);
    if (usersConfig?.users && typeof usersConfig.users === 'object') {
      const { added, pending } = addAdmins(usersConfig.users, adminGroups);
      await ctx.writeJson(usersFile, usersConfig);
      ctx.log(
        `Added ${added} existing admin(s) to the group "Governance"; ` +
          `${pending} external user(s) are checked at their next sign-in`
      );
    }
  }

  const defaults = await ctx.readDefaultJson('config/groups.json');
  config.groups[GROUP_ID] = defaults.groups[GROUP_ID];
  await ctx.writeJson('config/groups.json', config);
  ctx.log('Added the group "Governance"');
}
