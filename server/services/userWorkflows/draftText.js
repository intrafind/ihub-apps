// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of a workflow draft: what a model wrote, cleaned, and what a
 * workflow holds, as the model is shown it.
 *
 * @module services/userWorkflows/draftText
 */
import { stripHiddenCharacters } from '../../../shared/visibleText.js';

/** Ends a text that the model sees only in part. */
export const CUT_MARK = ' […cut]';

/** What the name of an action's input must be for a step to store a value for it. */
export const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/** A localized text in one language, else English, else the first there is. */
export function localText(value, language) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[language] ?? value.en ?? Object.values(value).find(v => typeof v === 'string') ?? '';
}

/** A clean text on one line of at most `max` characters, or ''. */
export function clean(value, max) {
  if (typeof value !== 'string') return '';
  return stripHiddenCharacters(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A clean text of at most `max` characters, its line breaks kept, or ''. */
export function cleanLines(value, max) {
  if (typeof value !== 'string') return '';
  return stripHiddenCharacters(value.replace(/\r\n?/g, '\n')).trim().slice(0, max);
}

/** A text cut at `max` characters, with the mark that says so. */
export function shortened(text, max) {
  return text.length > max ? text.slice(0, max) + CUT_MARK : text;
}

/**
 * The whole text behind one the model saw only in part and wrote back: the
 * original it begins. Any other text is returned as it is, and null for a cut
 * text that no original begins with.
 *
 * @param {string} text
 * @param {string[]} originals
 * @returns {string|null}
 */
export function uncut(text, originals) {
  const mark = CUT_MARK.trim();
  if (!text.endsWith(mark)) return text;
  const start = clean(text.slice(0, -mark.length), Infinity);
  return originals.find(original => clean(original, Infinity).startsWith(start)) ?? null;
}
