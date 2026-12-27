// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The hold-back of the output stage: how much of the end of an answer must
 * wait for the next chunk, because it could still be the start of a match.
 *
 * Everything before that tail is released at once, so an answer without a
 * candidate streams without delay. For patterns the tail is never longer
 * than {@link MAX_HOLD_BACK}: the schema refuses output guardrails whose
 * matches can be longer (`MAX_OUTPUT_MATCH_LENGTH`). The beginning of a
 * secret is held whole, since an installation's keys can be longer.
 *
 * Per detector:
 * - secrets: the longest end of the text that is the beginning of a secret;
 * - word lists: the longest end that is the beginning of a listed word;
 * - built-in patterns: the trailing word (keys, e-mail addresses), and from
 *   the word of the first digit, `@` or key header still within the pattern's
 *   longest match;
 * - custom regex: the pattern's longest match, as the schema bounded it.
 *
 * @module services/guardrails/outputBuffer
 */
import { BUILTIN_PATTERNS } from '../../../shared/guardrails/patterns.js';
import { MAX_OUTPUT_MATCH_LENGTH } from '../../validators/guardrailsConfigSchema.js';

/** The longest tail held back for a pattern; a secret's beginning is held whole, however long. */
export const MAX_HOLD_BACK = MAX_OUTPUT_MATCH_LENGTH;

/** Built-in kinds whose matches begin at or near a digit. */
const DIGIT_KINDS = new Set([
  'phone',
  'iban',
  'creditCard',
  'deTaxId',
  'deSocialSecurity',
  'deHealthInsurance',
  'deVatId',
  'deIdCard',
  'deTaxNumber',
  'deLicensePlate',
  'deCommercialRegister',
  'dePostalCode',
  'ipAddress',
  'macAddress',
  'cryptoWallet'
]);

const WHITESPACE = /\s/;

/** Where the run of non-whitespace characters around `index` starts. */
function wordStart(text, index) {
  let i = index;
  while (i > 0 && !WHITESPACE.test(text[i - 1])) i--;
  return i;
}

/** Length of the trailing run of non-whitespace characters. */
function trailingWord(text) {
  return text.length - wordStart(text, text.length);
}

/** A letter, digit or underscore: what whole-word matching counts as a word. */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Whether a detector in `guardrails` looks at word boundaries: word lists
 * match whole words, and a custom pattern can use `\b` or lookarounds.
 *
 * @param {Object[]} guardrails - Compiled
 * @returns {boolean}
 */
export function needsWordBoundary(guardrails) {
  return guardrails.some(guardrail =>
    guardrail.detectors.some(detector => detector.type === 'wordlist' || detector.type === 'regex')
  );
}

/**
 * Move a cut in `text` back to the start of the word it falls in, so the
 * held tail never begins in the middle of a word: checked on its own, the
 * end of "Selbstmord" would otherwise match the whole word "mord". A cut at
 * the very end counts as inside a word, since the next piece can continue
 * it. Moves back at most {@link MAX_HOLD_BACK} characters; a longer run is
 * no word a list holds.
 *
 * @param {string} text
 * @param {number} cut - Index; everything before it is released
 * @returns {number}
 */
export function cutAtWordStart(text, cut) {
  const limit = Math.max(0, cut - MAX_HOLD_BACK);
  let i = cut;
  if (i < text.length && !WORD_CHAR.test(text[i])) return cut;
  while (i > limit && WORD_CHAR.test(text[i - 1])) i--;
  return i > limit || !WORD_CHAR.test(text[i - 1] || '') ? i : cut;
}

/**
 * The longest end of `text` (at most `limit` characters) that is the
 * beginning of one of `values`.
 *
 * @param {string} text
 * @param {string[]} values
 * @param {{ignoreCase?: boolean, limit?: number}} [opts]
 * @returns {number}
 */
export function longestPrefixTail(
  text,
  values,
  { ignoreCase = false, limit = MAX_HOLD_BACK } = {}
) {
  if (!text || !values?.length) return 0;
  const haystack = ignoreCase ? text.toLowerCase() : text;
  const list = ignoreCase ? values.map(value => String(value).toLowerCase()) : values;
  const longest = Math.min(limit, haystack.length, Math.max(...list.map(value => value.length)));
  for (let length = longest; length > 0; length--) {
    const tail = haystack.slice(haystack.length - length);
    if (list.some(value => value.length > length && value.startsWith(tail))) return length;
  }
  return 0;
}

/** Hold-back of one built-in detector. */
function builtinHold(text, kinds) {
  let hold = 0;
  let digitWindow = 0;
  for (const kind of kinds) {
    if (DIGIT_KINDS.has(kind)) {
      digitWindow = Math.max(digitWindow, BUILTIN_PATTERNS[kind]?.maxMatchLength || 0);
    }
  }
  // Keys and the part of an e-mail address before the `@`: the word being written.
  if (kinds.some(kind => kind === 'email' || kind === 'providerKey' || DIGIT_KINDS.has(kind))) {
    hold = Math.max(hold, trailingWord(text));
  }
  if (digitWindow > 0) {
    const from = Math.max(0, text.length - digitWindow + 1);
    const at = text.slice(from).search(/\d/);
    if (at >= 0) hold = Math.max(hold, text.length - wordStart(text, from + at));
  }
  if (kinds.includes('email')) {
    const window = BUILTIN_PATTERNS.email.maxMatchLength;
    const from = Math.max(0, text.length - window + 1);
    const at = text.indexOf('@', from);
    if (at >= 0) hold = Math.max(hold, text.length - wordStart(text, at));
  }
  if (kinds.includes('privateKey')) {
    const window = BUILTIN_PATTERNS.privateKey.maxMatchLength;
    const from = Math.max(0, text.length - window + 1);
    const at = text.indexOf('-----', from);
    if (at >= 0) hold = Math.max(hold, text.length - at);
  }
  return hold;
}

/**
 * How many characters at the end of `text` must wait for more text.
 *
 * @param {string} text - The part of the answer not yet released
 * @param {Object[]} guardrails - Compiled output guardrails
 * @param {{secrets?: () => string[]}} [deps]
 * @returns {number}
 */
export function holdBackLength(text, guardrails, { secrets = () => [] } = {}) {
  if (!text) return 0;
  let hold = 0;
  let secretHold = 0;
  for (const guardrail of guardrails) {
    for (const detector of guardrail.detectors) {
      if (detector.type === 'secrets') {
        // A secret can be longer than the cap: its beginning is held whole.
        secretHold = Math.max(
          secretHold,
          longestPrefixTail(text, secrets(), { limit: Number.POSITIVE_INFINITY })
        );
      } else if (detector.type === 'wordlist') {
        hold = Math.max(hold, longestPrefixTail(text, detector.words || [], { ignoreCase: true }));
      } else if (detector.type === 'builtin') {
        hold = Math.max(hold, builtinHold(text, detector.patterns || []));
      } else if (detector.type === 'regex') {
        hold = Math.max(hold, MAX_HOLD_BACK - 1);
      }
    }
  }
  return Math.min(Math.max(Math.min(hold, MAX_HOLD_BACK), secretHold), text.length);
}
