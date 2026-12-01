// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V273 — Let personal apps use projects by default
 *
 * `platform.userApps.capabilities.projects` now also decides whether a chat of a
 * personal app runs inside a project and takes the projects its runner
 * attaches, so a personal app shows up in a project's app list. It is on by
 * default.
 *
 * V263 seeded the switch as `false` in the same release, before anyone could
 * have chosen it: the switch was new and unreleased. So a `false` here is that
 * seed, and it becomes `true`. A `true` stays, and a block without the key is
 * left alone (the settings reader fills the new default). An administrator who
 * wants personal apps without projects switches it off again under
 * Admin → Apps → Personal apps → Settings.
 */

export const version = '273';
export const description = 'user_apps_projects_on';

export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const platform = await ctx.readJson('config/platform.json');
  const capabilities = platform.userApps?.capabilities;
  if (!capabilities || typeof capabilities !== 'object' || capabilities.projects !== false) {
    ctx.log('platform.userApps.capabilities.projects is not the seeded false — nothing to do');
    return;
  }
  capabilities.projects = true;
  await ctx.writeJson('config/platform.json', platform);
  ctx.log('Switched platform.userApps.capabilities.projects on');
}
