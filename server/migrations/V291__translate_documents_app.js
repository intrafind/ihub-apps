// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V291 — Add the shipped app `translate-documents`
 *
 * The app type `translation` is new. The app is disabled, and belongs to the
 * Preview feature `documentTranslation`, which is off: nothing changes for
 * anybody until an admin turns on both.
 */

export const version = '291';
export const description = 'translate_documents_app';

const APP_FILE = 'apps/translate-documents.json';

export async function precondition(ctx) {
  return !(await ctx.fileExists(APP_FILE));
}

export async function up(ctx) {
  await ctx.writeJson(APP_FILE, await ctx.readDefaultJson(APP_FILE));
  ctx.log('Added the disabled app "translate-documents"');
}
