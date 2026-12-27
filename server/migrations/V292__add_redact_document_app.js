// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V292 — Add the "Redact a document" app (#4436)
 *
 * A fresh installation gets `apps/redact-document.json` from the defaults.
 * An existing one gets it here, when it has no app of that ID yet. The app
 * needs the preview feature `redaction`, which stays off: nobody sees the
 * app until an admin switches the feature on. An app file that is already
 * there is never touched.
 */

export const version = '292';
export const description = 'add_redact_document_app';

const APP_FILE = 'apps/redact-document.json';

export async function precondition(ctx) {
  return !(await ctx.fileExists(APP_FILE));
}

export async function up(ctx) {
  const app = await ctx.readDefaultJson(APP_FILE);
  await ctx.writeJson(APP_FILE, app);
  ctx.log('Added the app redact-document; it shows once the feature "redaction" is on');
}
