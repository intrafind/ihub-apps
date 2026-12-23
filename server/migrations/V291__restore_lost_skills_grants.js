// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V291 — Give back the skills grant that admin saves dropped
 *
 * Until #2353 (5.5.0), saving a group in Admin → Groups rebuilt its
 * permissions without `skills`, so every group an admin had opened and saved
 * lost the grant V004 gave it. A group without `skills` grants no skill: on
 * such an installation no app offers its skills, whatever the app turns on,
 * and no sub-agent gets them either. #2353 stopped the loss but did not give
 * the grant back.
 *
 * A built-in group without the key gets the value a fresh installation ships
 * with (`server/defaults/config/groups.json`). The key can only be missing
 * through that bug: an admin who takes skills away saves `[]`, which stays.
 * Custom groups are left as they are.
 */

export const version = '291';
export const description = 'restore_lost_skills_grants';

export async function precondition(ctx) {
  return ctx.fileExists('config/groups.json');
}

export async function up(ctx) {
  const config = await ctx.readJson('config/groups.json');
  if (!config.groups || typeof config.groups !== 'object') {
    ctx.warn('groups.json has no groups object; the skills grants are skipped');
    return;
  }
  const defaults = (await ctx.readDefaultJson('config/groups.json'))?.groups || {};
  let changed = 0;
  for (const [groupId, shipped] of Object.entries(defaults)) {
    const group = config.groups[groupId];
    const skills = shipped?.permissions?.skills;
    if (!group?.permissions || group.permissions.skills !== undefined) continue;
    if (!Array.isArray(skills)) continue;
    group.permissions.skills = [...skills];
    changed++;
    ctx.log(`Restored skills ${JSON.stringify(skills)} on group "${groupId}"`);
  }
  if (changed > 0) await ctx.writeJson('config/groups.json', config);
}
