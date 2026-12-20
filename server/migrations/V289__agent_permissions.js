// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V289 — Seed the group permissions of agents
 *
 * Agents ship dark behind `features.agents`. Two group permissions decide who
 * may use them once an admin turns the feature on:
 *
 * - `groups.<id>.permissions.agents` ("Use agents"): create agents of one's
 *   own and chat with them.
 * - `groups.<id>.permissions.publishAgents` ("Publish agents"): provide
 *   agents for other users. `adminAccess` implies it at runtime.
 *
 * The built-in groups get the value a fresh installation ships with: signed-in
 * users and admins may use agents, admins may publish them, `anonymous` may do
 * neither. Custom groups are left without the keys (not allowed), and a value
 * an admin already set is never touched.
 *
 * Nothing here touches `features.json`: after the upgrade nobody sees agents
 * until an admin switches the feature on.
 */

export const version = '289';
export const description = 'agent_permissions';

/** The built-in groups and the two permissions a fresh installation gives them. */
export const GROUP_DEFAULTS = Object.freeze({
  admins: Object.freeze({ agents: true, publishAgents: true }),
  users: Object.freeze({ agents: true, publishAgents: false }),
  authenticated: Object.freeze({ agents: true, publishAgents: false }),
  anonymous: Object.freeze({ agents: false, publishAgents: false })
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
    ctx.warn('groups.json has no groups object; the agent permissions are skipped');
    return;
  }
  const changes = grantBuiltInGroups(config.groups);
  for (const change of changes) ctx.log(`Set ${change}`);
  if (changes.length > 0) await ctx.writeJson('config/groups.json', config);
}
