// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { saveBlobAs } from './externalNavigation';

/** The text of a case file: what the preview shows is, byte for byte, what is saved. */
export const caseFileText = file => JSON.stringify(file, null, 2);

/**
 * Save a case file (`docs/case-files.md`) to the downloads.
 *
 * @param {Object} file
 * @returns {boolean} Whether the download was started
 */
export function saveCaseFile(file) {
  // The end of the id: its start says only what kind of run it is (`chat-…`).
  const name = `ihub-case-${String(file?.run?.id ?? 'run').slice(-8)}.json`;
  return saveBlobAs(new Blob([caseFileText(file)], { type: 'application/json' }), name);
}
