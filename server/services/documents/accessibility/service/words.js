// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Comparing the words and numbers of an answer with those of the file.
 *
 * @module services/documents/accessibility/service/words
 */

/** On one line, without control characters; empty for what is no text. */
export const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';

export const lettersOf = text =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** Whether two names say the same: `Mieter` and `Mieterhaushalte (in %)` do not. */
export const isSame = (one, other) => lettersOf(one) === lettersOf(other);

/** Numbers that count up from one are the keys of a legend. */
export function areKeys(numbers) {
  const own = new Set(numbers);
  return [...own].every(Number.isInteger) && own.size >= 0.6 * Math.max(...own);
}
