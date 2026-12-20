// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V290 — Seed the group permission to share agents
 *
 * `groups.<id>.permissions.agentSharing` ("Share agents"): share the agents
 * one owns with other users or groups. A member uses the agent as
 * themselves; only the owner changes it.
 *
 * The built-in groups get the value a fresh installation ships with, the
 * same as for sharing personal workflows: admins, users and signed-in users
 * may share, `anonymous` may not. Custom groups are left without the key
 * (not allowed), and a value an admin already set is never touched.
 */

export const version = '290';
export const description = 'agent_sharing_permission';

/** The built-in groups and the permission a fresh installation gives them. */
export const GROUP_DEFAULTS = Object.freeze({
  admins: Object.freeze({ agentSharing: true }),
  users: Object.freeze({ agentSharing: true }),
  authenticated: Object.freeze({ agentSharing: true }),
  anonymous: Object.freeze({ agentSharing: false })
});

export async function precondition(ctx) {
  return ctx.fileExists('config/groups.json');
}

/** Give the built-in groups the permissions they lack; returns the changes made. */
function grantBuiltInGroups(groups) {
  const changes = [];
  for (const [groupId, defaults] of Object.entries(GROUP_DEFAULTS)) {
    const group = groups[groupId];
    if (!group || typeof group !== 'object') continue;
    group.permissions =
      group.permissions && typeof group.permissions === 'object' ? group.permissions : {};
    for (const [permission, value] of Object.entries(defaults)) {
      if (group.permissions[permission] !== undefined) continue;
      group.permissions[permission] = value;
      changes.push(`${permission}=${value} on group "${groupId}"`);
    }
  }
  return changes;
}

export async function up(ctx) {
  const config = await ctx.readJson('config/groups.json');
  if (!config.groups || typeof config.groups !== 'object') {
    ctx.warn('groups.json has no groups object; the agent sharing permission is skipped');
    return;
  }
  const changes = grantBuiltInGroups(config.groups);
  for (const change of changes) ctx.log(`Set ${change}`);
  if (changes.length > 0) await ctx.writeJson('config/groups.json', config);
}
