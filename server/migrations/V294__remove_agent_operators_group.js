// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V294 — Remove the unused group "Agent Operators"
 *
 * V042 added the group `agent-operators` for people who start agent runs and
 * approve their checkpoints. Nothing reads it: who may use agents is the group
 * permission `agents`, and who answers a question is named on the task or the
 * agent. The group only gave its members every app, model, prompt and skill.
 *
 * The group is removed when nobody uses it. It stays, with a warning, when
 *  - it has mappings from an identity provider,
 *  - another group inherits from it,
 *  - it gives admin access,
 *  - `platform.json` names it, for example in the `defaultGroups` of a
 *    sign-in method,
 *  - a user in the users file is a member, or
 *  - the users file (`localAuth.usersFile` in `platform.json`) lies outside
 *    the contents directory, where this migration cannot read it.
 *
 * The group `agents` stays: agent profiles run as a service account that is in
 * it by default.
 */

export const version = '294';
export const description = 'remove_agent_operators_group';

export const GROUP_ID = 'agent-operators';

export async function precondition(ctx) {
  return ctx.fileExists('config/groups.json');
}

const DEFAULT_USERS_FILE = 'config/users.json';

/**
 * The users file, relative to the contents directory, or null when
 * `localAuth.usersFile` points outside of it. The setting is relative to the
 * installation root, so a file in the contents directory starts with
 * `contents/`.
 */
async function usersFile(ctx) {
  if (!(await ctx.fileExists('config/platform.json'))) return DEFAULT_USERS_FILE;
  const configured = (await ctx.readJson('config/platform.json'))?.localAuth?.usersFile;
  if (typeof configured !== 'string' || configured.trim() === '') return DEFAULT_USERS_FILE;
  const normalized = configured.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized.startsWith('contents/') || normalized.includes('..')) return null;
  return normalized.slice('contents/'.length);
}

/** Why the group is still in use, or null when it can go. */
async function reasonToKeep(ctx, groups) {
  const group = groups[GROUP_ID];
  if (Array.isArray(group.mappings) && group.mappings.length > 0) {
    return 'it has mappings from an identity provider';
  }
  const heir = Object.entries(groups).find(
    ([id, other]) =>
      id !== GROUP_ID && Array.isArray(other?.inherits) && other.inherits.includes(GROUP_ID)
  );
  if (heir) return `the group "${heir[0]}" inherits from it`;
  if (group.permissions?.adminAccess === true) return 'it gives admin access';
  if (await ctx.fileExists('config/platform.json')) {
    const platform = JSON.stringify(await ctx.readJson('config/platform.json'));
    if (platform.includes(`"${GROUP_ID}"`)) return 'platform.json names it';
  }
  const file = await usersFile(ctx);
  if (file === null) return 'the users file lies outside the contents directory';
  if (await ctx.fileExists(file)) {
    const users = (await ctx.readJson(file))?.users;
    const list = users && typeof users === 'object' ? Object.values(users) : [];
    const member = list.some(user =>
      [user?.internalGroups, user?.groups].some(
        value => Array.isArray(value) && value.includes(GROUP_ID)
      )
    );
    if (member) return 'at least one user is a member';
  }
  return null;
}

export async function up(ctx) {
  const config = await ctx.readJson('config/groups.json');
  const groups = config.groups;
  if (!groups || typeof groups !== 'object' || !groups[GROUP_ID]) return;
  if (typeof groups[GROUP_ID] !== 'object') return;
  const reason = await reasonToKeep(ctx, groups);
  if (reason) {
    ctx.warn(`The group "${GROUP_ID}" is kept: ${reason}. Nothing in iHub needs it any more.`);
    return;
  }
  delete groups[GROUP_ID];
  await ctx.writeJson('config/groups.json', config);
  ctx.log(`Removed the unused group "${GROUP_ID}"`);
}
