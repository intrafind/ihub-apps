// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V273 — iFinder search app: single-line input
 *
 * A search is one line. The `ifinder-search` app shipped a five-row input
 * field; it now ships a single-line one. Switched only where the input is
 * still exactly the shipped `multiline` with 5 rows — any other type or row
 * count is an admin's choice and stays. The microphone settings are kept.
 */

export const version = '273';
export const description = 'ifinder_search_singleline_input';

const APP_FILE = 'apps/ifinder-search.json';

export async function precondition(ctx) {
  return ctx.fileExists(APP_FILE);
}

export async function up(ctx) {
  const app = await ctx.readJson(APP_FILE);
  const inputMode = app?.inputMode;
  if (!inputMode || inputMode.type !== 'multiline' || inputMode.rows !== 5) return;

  inputMode.type = 'singleline';
  await ctx.writeJson(APP_FILE, app);
  ctx.log(`${APP_FILE}: single-line input`);
}
