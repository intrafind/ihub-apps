// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V272 — iFinder search app: load the ifinder-search skill on every turn
 *
 * The shipped `ifinder-search` app lists the `ifinder-search` skill, but only
 * offers it: the model has to call `activate_skill` to read it. Smaller local
 * models never do, so the skill's query syntax, retry rules and the recipe for
 * finding a document the user names never reach them. `autoActivate` loads the
 * skill into every turn of this app.
 *
 * Set only where the app still lists the skill, has skills turned on and has
 * no `autoActivate` of its own — an admin who set it to `false` keeps that.
 */

import { setDefault } from './utils.js';

export const version = '272';
export const description = 'ifinder_search_autoactivate_skill';

const APP_FILE = 'apps/ifinder-search.json';
const SKILL = 'ifinder-search';

export async function precondition(ctx) {
  return ctx.fileExists(APP_FILE);
}

export async function up(ctx) {
  const app = await ctx.readJson(APP_FILE);
  if (!app || typeof app !== 'object') return;
  if (!Array.isArray(app.skills) || !app.skills.includes(SKILL)) return;
  if (app.skillSettings?.enabled !== true) return;
  if (app.skillSettings.autoActivate !== undefined) return;

  setDefault(app, 'skillSettings.autoActivate', true);
  await ctx.writeJson(APP_FILE, app);
  ctx.log(`${APP_FILE}: the ${SKILL} skill now loads on every turn`);
}
