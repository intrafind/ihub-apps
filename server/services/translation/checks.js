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

/** Digits with what may stand between them in one number, date, time or range. */
const NUMBER = /\p{Nd}+(?:[.,'’\u00A0\u202F/:-]\p{Nd}+)*/gu;
/** A date, a time or a range: three groups of digits, or two around `/`, `:` or `-`. */
const DATE_OR_TIME = /\p{Nd}(?:[/:-]\p{Nd}|[.,]\p{Nd}+[.,]\p{Nd})/u;
/**
 * One way to write a number: `1,000.5` and `1.000,5` are the same, `2.5` and
 * `25` are not. A separator before exactly three digits stands for thousands.
 */
const normalized = number =>
  number.replace(/[.,'’\u00A0\u202F](?=\p{Nd}{3}(?!\p{Nd}))/gu, '').replace(',', '.');
/** `10 p.m.`, `10:30 pm` */
const HALF_DAY_TIME = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?([ap])\.?m\b/gi;
/** `12 am`: midnight, or German as in `die 12 am häufigsten`. */
const TWELVE_AM = /\b12\s?am\b/;
/** Times of 24 hours, and a full hour without its minutes: `10 p.m.` is `22 Uhr` or `22:00`. */
const withFullDayTimes = text =>
  text
    .replace(
      HALF_DAY_TIME,
      (_, hour, minutes, half) =>
        (Number(hour) % 12) + (half.toLowerCase() === 'p' ? 12 : 0) + (minutes ? `:${minutes}` : '')
    )
    .replace(/\b([01]?\d|2[0-3]):00\b(?!:)/g, '$1');
/** The groups of digits in a list of numbers, whatever stands between them. */
const digitGroupsOf = numbers => inOrder(numbers.join(' ').match(/\p{Nd}+/gu) || []).join(' ');

/**
 * The same numbers, in any order in the text. Only a date, a time or a range may
 * be written differently (`3/1/2027`, `1.3.2027`); `15.42` and `42.15` are
 * different numbers.
 */
function sameNumbers(from, to) {
  const added = to.match(NUMBER) || [];
  const missing = (from.match(NUMBER) || []).filter(number => {
    const at = added.findIndex(other => normalized(other) === normalized(number));
    if (at >= 0) added.splice(at, 1);
    return at < 0;
  });
  const isDate = number => DATE_OR_TIME.test(number);
  return (
    digitGroupsOf(missing) === digitGroupsOf(added) &&
    (missing.every(isDate) || added.every(isDate))
  );
}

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
  // A masked value that was not put back would reach the file as `<pii type='email' id='1'/>`.
  // Counted, not compared: `[Figure 1]` may become `[Abbildung 1]`.
  if (placeholderTokens(target).length > placeholderTokens(source).length) return 'maskedValue';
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
  const isSame =
    sameNumbers(withFullDayTimes(from), withFullDayTimes(to)) ||
    (TWELVE_AM.test(`${from} ${to}`) && sameNumbers(from, to));
  if (!isSame) warnings.push('numbersDiffer');
  if (addressesOf(from).join(' ') !== addressesOf(to).join(' ')) warnings.push('addressDiffers');
  if (from === to && from.split(' ').length >= UNCHANGED_MIN_WORDS) warnings.push('unchanged');
  return warnings;
}
