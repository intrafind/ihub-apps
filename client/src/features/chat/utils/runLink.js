// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The hash prefix of a link to one answer of a chat by its run (`#run-<runId>`). */
const RUN_HASH = '#run-';

/**
 * The run a chat link names (`/apps/<appId>/c/<chatId>#run-<runId>`, the link
 * of a row on the Notifications page), or null.
 *
 * @param {string|null|undefined} hash - `window.location.hash`
 * @returns {string|null}
 */
export function linkedRunId(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(RUN_HASH)) return null;
  try {
    return decodeURIComponent(hash.slice(RUN_HASH.length)) || null;
  } catch {
    return null;
  }
}
