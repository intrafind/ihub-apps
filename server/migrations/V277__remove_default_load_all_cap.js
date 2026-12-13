// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V277 — no fixed load-all cap by default.
 *
 * `platform.projects.loadAllMaxTokens` used to default to 50,000 tokens, and
 * V172 wrote that value into every `platform.json`. A request's load-all
 * budget was `min(loadAllMaxTokens, 40 % of the model's context window)`, so
 * on today's large-window models the 50,000 was what bound. The setting is now
 * optional: absent means no platform cap, the budget is 40 % of the window.
 *
 * This migration removes `projects.loadAllMaxTokens` when it holds exactly the
 * old default (50000), the value V172 wrote. Any other value is an admin's own
 * choice and stays. `server/defaults/config/platform.json` no longer carries the
 * key, so a fresh install has no cap either.
 *
 * An admin who wants the old behaviour sets `projects.loadAllMaxTokens` to
 * 50000 again (Admin → Projects → Settings, or `platform.json`); this migration
 * runs once and never removes it again.
 */

export const version = '277';
export const description = 'remove_default_load_all_cap';

const PLATFORM_FILE = 'config/platform.json';

/** The default V172 wrote; only this value is taken as "not chosen by an admin". */
export const OLD_DEFAULT_LOAD_ALL_MAX_TOKENS = 50000;

export async function precondition(ctx) {
  return ctx.fileExists(PLATFORM_FILE);
}

export async function up(ctx) {
  const platform = await ctx.readJson(PLATFORM_FILE);
  const projects = platform?.projects;
  if (!projects || typeof projects !== 'object' || !('loadAllMaxTokens' in projects)) {
    ctx.log('projects.loadAllMaxTokens not set; nothing to do');
    return;
  }
  if (projects.loadAllMaxTokens !== OLD_DEFAULT_LOAD_ALL_MAX_TOKENS) {
    ctx.log(
      `projects.loadAllMaxTokens is ${JSON.stringify(projects.loadAllMaxTokens)}, not the old default; kept`
    );
    return;
  }
  delete projects.loadAllMaxTokens;
  await ctx.writeJson(PLATFORM_FILE, platform);
  ctx.log(
    'Removed projects.loadAllMaxTokens (the old default 50000): the load-all budget is now 40 % of the model context window'
  );
}
