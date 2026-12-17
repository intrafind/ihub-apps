// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V282 — Seed the personal workflow settings and the two group permissions
 *
 * Personal workflows are step-by-step workflows users build themselves, share
 * with roles and run. They ship dark behind `features.userWorkflows`; this
 * migration only seeds what the feature reads once an admin turns it on:
 *
 * - `platform.userWorkflows` — the limits (workflows per user, saved
 *   versions, the days an owner's stored groups are trusted), the sharing
 *   audiences, and what a personal workflow may use (model choice on; web
 *   search and connected systems off). Every value is the built-in default,
 *   so the upgrade changes nothing on its own.
 * - `groups.<id>.permissions.userWorkflows` and `.userWorkflowSharing` — who
 *   may create personal workflows, and who may share them. The built-in
 *   groups get the value a fresh installation ships with, as for personal
 *   apps (V260): signed-in users and admins may, `anonymous` may not. Custom
 *   groups are left without it (not allowed), and a value an admin already
 *   set is never touched.
 *
 * Nothing here touches `features.json`.
 */

export const version = '282';
export const description = 'add_user_workflows_settings';

export const USER_WORKFLOW_DEFAULTS = Object.freeze({
  'limits.maxWorkflowsPerUser': 20,
  'limits.maxVersions': 20,
  'limits.ownerSnapshotMaxAgeDays': 30,
  'sharing.allowUsers': true,
  'sharing.allowGroups': true,
  'sharing.allowEveryone': false,
  'capabilities.modelChoice': true,
  'capabilities.webSearch': false,
  'capabilities.integrations': []
});

/** The built-in groups and the permission a fresh installation gives them. */
export const GROUP_DEFAULTS = Object.freeze({
  admins: true,
  users: true,
  authenticated: true,
  anonymous: false
});

const GROUP_PERMISSIONS = Object.freeze(['userWorkflows', 'userWorkflowSharing']);

export async function precondition(ctx) {
  return (
    (await ctx.fileExists('config/platform.json')) || (await ctx.fileExists('config/groups.json'))
  );
}

/** Seed the missing `platform.userWorkflows` keys; returns how many were missing. */
function seedPlatform(ctx, platform) {
  return Object.entries(USER_WORKFLOW_DEFAULTS).filter(([key, value]) =>
    ctx.setDefault(platform, `userWorkflows.${key}`, Array.isArray(value) ? [...value] : value)
  ).length;
}

/** Give the built-in groups the permissions they lack; returns the changes made. */
function grantBuiltInGroups(groups) {
  const changes = [];
  for (const [groupId, value] of Object.entries(GROUP_DEFAULTS)) {
    const group = groups[groupId];
    if (!group || typeof group !== 'object') continue;
    group.permissions =
      group.permissions && typeof group.permissions === 'object' ? group.permissions : {};
    for (const permission of GROUP_PERMISSIONS.filter(
      key => group.permissions[key] === undefined
    )) {
      group.permissions[permission] = value;
      changes.push(`${permission}=${value} on group "${groupId}"`);
    }
  }
  return changes;
}

export async function up(ctx) {
  if (await ctx.fileExists('config/platform.json')) {
    const platform = await ctx.readJson('config/platform.json');
    const seeded = seedPlatform(ctx, platform);
    if (seeded > 0) await ctx.writeJson('config/platform.json', platform);
    ctx.log(`Seeded ${seeded} platform.userWorkflows defaults`);
  }
  if (!(await ctx.fileExists('config/groups.json'))) return;
  const config = await ctx.readJson('config/groups.json');
  if (!config.groups || typeof config.groups !== 'object') {
    ctx.warn('groups.json has no groups object; the personal workflow permissions are skipped');
    return;
  }
  const changes = grantBuiltInGroups(config.groups);
  for (const change of changes) ctx.log(`Set ${change}`);
  if (changes.length > 0) await ctx.writeJson('config/groups.json', config);
}
