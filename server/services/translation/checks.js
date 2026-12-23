// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks of one translated text against its source, without a model.
 *
 * @module services/translation/checks
 */
import { placeholderTokens } from '../../../shared/guardrails/placeholders.js';
import {
  RESERVED_TEXT,
  plainText,
  sameMarkers,
  tokenize
} from '../../../shared/documentTranslation/markers.js';

/** A translation this much longer holds something that is not the translation. */
const MAX_GROWTH = 3;
/** Short texts can grow more: "OK" → "Einverstanden". */
const GROWTH_ALLOWANCE = 40;

/** Words from which on a text that did not change is worth a look. */
const UNCHANGED_MIN_WORDS = 4;

const isAddress = word => /^https?:\/\//i.test(word) || /^[^@]+@[^@]+\.[^@.]+$/.test(word);
const inOrder = list => list.sort((a, b) => a.localeCompare(b));

const digitsOf = text => inOrder(text.match(/\p{Nd}/gu) || []).join('');
/** Web and e-mail addresses, without the punctuation of the sentence around them. */
const addressesOf = text =>
  inOrder(
    text
      .split(/[\s<>"'()[\]]/)
      .map(word => {
        let end = word.length;
        while (end > 0 && '.,;:!?'.includes(word[end - 1])) end -= 1;
        return word.slice(0, end);
      })
      .filter(isAddress)
  );

/**
 * Why a translation cannot be used, or null.
 *
 * @param {string} source
 * @param {string|null} target
 * @returns {string|null}
 */
export function rejectionOf(source, target) {
  if (target === null) return 'missing';
  const words = plainText(target);
  if (!/[\p{L}\p{N}]/u.test(words)) return 'empty';
  if (!sameMarkers(source, target)) return 'markers';
  // What is left after the valid markers must not look like one.
  if (tokenize(target).some(token => token.text && token.text.search(RESERVED_TEXT) >= 0)) {
    return 'markers';
  }
  if (words.length > plainText(source).length * MAX_GROWTH + GROWTH_ALLOWANCE) return 'tooLong';
  // A masked value that was not put back would reach the file as `[EMAIL_1]`.
  const known = new Set(placeholderTokens(source));
  if (/\[[A-Z_]+\d+\]/.test(target) && placeholderTokens(target).some(token => !known.has(token))) {
    return 'maskedValue';
  }
  return null;
}

/**
 * What a person should look at in a usable translation.
 *
 * @param {string} source
 * @param {string} target
 * @returns {string[]} Codes.
 */
export function warningsOf(source, target) {
  const from = plainText(source);
  const to = plainText(target);
  const warnings = [];
  if (digitsOf(from) !== digitsOf(to)) warnings.push('numbersDiffer');
  if (addressesOf(from).join(' ') !== addressesOf(to).join(' ')) warnings.push('addressDiffers');
  if (from === to && from.split(' ').length >= UNCHANGED_MIN_WORDS) warnings.push('unchanged');
  return warnings;
}
