// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V288 — The built-in `users` group may run every workflow
 *
 * Until now no shipped group granted workflows (`permissions.workflows`), so
 * only administrators could run one (AX-B10, decision 3 of the admin UI
 * rework). iHub 6 grants them to the built-in `users` group: its members run
 * every enabled workflow. Other signed-in people (the `authenticated` group
 * only) and guests still need a grant.
 *
 * A `workflows` list an admin already set on `users` is never touched, also an
 * empty one: an empty list there was written by an admin (the schema's default
 * is not stored), so it says "none".
 */

export const version = '288';
export const description = 'users_group_runs_workflows';

const GROUP = 'users';

export async function precondition(ctx) {
  return ctx.fileExists('config/groups.json');
}

export async function up(ctx) {
  const config = await ctx.readJson('config/groups.json');
  const group = config?.groups?.[GROUP];
  if (!group || typeof group !== 'object') {
    ctx.log(`No "${GROUP}" group; nothing to grant`);
    return;
  }
  group.permissions =
    group.permissions && typeof group.permissions === 'object' ? group.permissions : {};
  if (group.permissions.workflows !== undefined) {
    ctx.log(`Group "${GROUP}" already lists its workflows; left as it is`);
    return;
  }
  group.permissions.workflows = ['*'];
  await ctx.writeJson('config/groups.json', config);
  ctx.log(`Granted every workflow to group "${GROUP}"`);
}
