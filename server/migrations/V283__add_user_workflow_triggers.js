// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V283 — Seed the limits of personal workflow triggers and the group permission
 *
 * A personal workflow may run on a schedule or when another system calls its
 * webhook, as its owner. This migration seeds what that reads:
 *
 * - `platform.userWorkflows.triggers` — the shortest time between two
 *   scheduled runs (`minIntervalMinutes`, 60) and the runs one webhook may
 *   start in an hour (`webhookRunsPerHour`, 20). The built-in defaults, so
 *   the upgrade changes nothing on its own.
 * - `groups.<id>.permissions.userWorkflowTriggers` — who may set them. Only
 *   the built-in `admins` group gets it; `users`, `authenticated` and
 *   `anonymous` get `false`, as on a fresh installation. Custom groups are left
 *   without it (not allowed), and a value an admin already set is never touched.
 *
 * Nothing here touches `features.json`.
 */

export const version = '283';
export const description = 'add_user_workflow_triggers';

export const TRIGGER_DEFAULTS = Object.freeze({
  'triggers.minIntervalMinutes': 60,
  'triggers.webhookRunsPerHour': 20
});

/** The built-in groups and the permission a fresh installation gives them. */
export const GROUP_DEFAULTS = Object.freeze({
  admins: true,
  users: false,
  authenticated: false,
  anonymous: false
});

const PERMISSION = 'userWorkflowTriggers';

export async function precondition(ctx) {
  return (
    (await ctx.fileExists('config/platform.json')) || (await ctx.fileExists('config/groups.json'))
  );
}

export async function up(ctx) {
  if (await ctx.fileExists('config/platform.json')) {
    const platform = await ctx.readJson('config/platform.json');
    const seeded = Object.entries(TRIGGER_DEFAULTS).filter(([key, value]) =>
      ctx.setDefault(platform, `userWorkflows.${key}`, value)
    ).length;
    if (seeded > 0) await ctx.writeJson('config/platform.json', platform);
    ctx.log(`Seeded ${seeded} platform.userWorkflows.triggers defaults`);
  }
  if (!(await ctx.fileExists('config/groups.json'))) return;
  const config = await ctx.readJson('config/groups.json');
  if (!config.groups || typeof config.groups !== 'object') {
    ctx.warn('groups.json has no groups object; the trigger permission is skipped');
    return;
  }
  let changed = 0;
  for (const [groupId, value] of Object.entries(GROUP_DEFAULTS)) {
    const group = config.groups[groupId];
    if (!group || typeof group !== 'object') continue;
    group.permissions =
      group.permissions && typeof group.permissions === 'object' ? group.permissions : {};
    if (group.permissions[PERMISSION] !== undefined) continue;
    group.permissions[PERMISSION] = value;
    changed += 1;
    ctx.log(`Set ${PERMISSION}=${value} on group "${groupId}"`);
  }
  if (changed > 0) await ctx.writeJson('config/groups.json', config);
}
