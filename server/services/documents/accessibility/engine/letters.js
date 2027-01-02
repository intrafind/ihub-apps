// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Letters and words: what stands once for every part of the repair that reads them.
 *
 * @module services/documents/accessibility/engine/letters
 */

export const YEAR = /^(?:19|20)\d\d$/;
/** The role of a heading; old structures also have one without a level. */
export const HEADING = /^H\d?$/;
/** A postal code and the town after it. */
export const TOWN = /^(?:[A-Z]{1,2}[- ]?)?\d{5} \p{Lu}/u;

/** The character of a letter. One without a code is a space. */
export const signOf = ({ code }) => String.fromCodePoint(code || 32);
/** The same, where one without a code has to be seen. */
export const charOf = ({ code }) => String.fromCodePoint(code || 0xfffd);
/** The same, for letters that can have been corrected already (`says`). */
export const saidBy = ({ code, says }) =>
  says ?? (code === 2 ? '-' : code >= 32 ? String.fromCodePoint(code) : ' ');
/** How large the letters of a text are on the page. */
export const sizeOf = ({ text: { fontSize, matrix } }) =>
  fontSize * Math.hypot(matrix[2], matrix[3]) || 1;

/** The letters and digits of a text, for comparing it with another one. */
export const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export const countLetters = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
export const tidy = text => text.replace(/\s+/g, ' ').trim();
export const textIn = (words, between = ' ') => words.map(({ text }) => text).join(between);

const HYPHEN = /[-\u00AD\u0002\u2010]$/;
/** `Arten- und Biotopschutz`: the hyphen at the end of the line belongs to the word. */
const GOES_WITH = /^(?:und|oder|bzw|sowie|bis|and|or|to)(?!\p{L})/u;
/** In an address the hyphen belongs to it, too. */
const ADDRESS = /(?:\/\/|www\.|@)\S*$/;

/** A text as it stands before the next line: with a space, or without the hyphen of a parted word. */
export function beforeLine(text, line) {
  if (!HYPHEN.test(text) || !/^\p{Ll}/u.test(line)) return text && `${text} `;
  if (ADDRESS.test(text)) return text;
  return GOES_WITH.test(line) || /(?<!\p{L})-$/u.test(text) ? `${text} ` : text.slice(0, -1);
}
export const joinedLines = lines => lines.reduce((text, line) => beforeLine(text, line) + line, '');

/** The value in the middle, the higher one of two; none without values. */
export const middleValue = values => [...values].sort((a, b) => a - b)[values.length >> 1];
