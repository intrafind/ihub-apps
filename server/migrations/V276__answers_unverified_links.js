// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V276 — links in answers that no source backs
 *
 * Writes `answers.unverifiedLinks: "confirm"` into `platform.json`, so the admin
 * sees the setting (Admin → Security → Links in answers). A value the admin
 * already set is kept (`setDefault` semantics).
 *
 * Behaviour change: a link in an answer that does not lead to a source of the
 * chat now asks before it opens. See `concepts/planted-links/`.
 */

export const version = '276';
export const description = 'answers_unverified_links';

export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const platform = await ctx.readJson('config/platform.json');
  ctx.setDefault(platform, 'answers.unverifiedLinks', 'confirm');
  await ctx.writeJson('config/platform.json', platform);
  ctx.log('Links in answers that no source backs now ask before they open (confirm)');
}
