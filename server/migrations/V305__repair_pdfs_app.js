// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V305 — Add the shipped app `repair-pdfs`
 *
 * The app type `accessibility-repair` is new. The app is disabled, and belongs
 * to the Preview feature `pdfAccessibility`, which is off: nothing changes for
 * anybody until an admin turns on both.
 */

export const version = '305';
export const description = 'repair_pdfs_app';

const APP_FILE = 'apps/repair-pdfs.json';

export async function precondition(ctx) {
  return !(await ctx.fileExists(APP_FILE));
}

export async function up(ctx) {
  await ctx.writeJson(APP_FILE, await ctx.readDefaultJson(APP_FILE));
  ctx.log('Added the disabled app "repair-pdfs"');
}
