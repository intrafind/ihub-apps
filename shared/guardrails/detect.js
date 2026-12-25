// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The pattern detectors that run the same in the server and the browser:
 * built-in patterns, word lists and custom regular expressions.
 *
 * A finding is `{ kind, detector, start, end, label? }` with offsets on the
 * ORIGINAL text (the text is normalised before matching and the ranges are
 * mapped back). A finding never carries the matched text: callers that need
 * it slice it from their own copy, and nothing that is stored or sent to a
 * log gets it.
 *
 * How a custom regex runs is the caller's choice (`runRegex`): the server
 * runs it in a `vm` context with a time budget
 * (`server/services/guardrails/detectors/customRegex.js`); the browser runs it
 * in a worker. Without `runRegex`, it runs directly.
 *
 * @module shared/guardrails/detect
 */

import { BUILTIN_PATTERNS, MAX_SCAN_RANGES } from './patterns.js';
import { normalizeForMatching, toOriginalRange } from './normalize.js';

/** Most findings one detector reports for one text; the rest are counted, not listed. */
export const MAX_FINDINGS_PER_DETECTOR = 50;

/**
 * Built-in kinds by strength. A finding inside a stronger one is dropped: the
 * digits of an IBAN are not also a phone number.
 */
const BUILTIN_PRECEDENCE = [
  'privateKey',
  'providerKey',
  'iban',
  'creditCard',
  'deTaxId',
  'deSocialSecurity',
  'deVatId',
  'deHealthInsurance',
  'deIdCard',
  'cryptoWallet',
  'macAddress',
  'ipAddress',
  'deCommercialRegister',
  'deTaxNumber',
  'deLicensePlate',
  'email',
  'phone',
  'dePostalCode'
];

/**
 * Drop built-in findings that overlap a stronger built-in finding.
 *
 * Kept findings never overlap each other (findings of one kind come from one
 * global scan, and a finding that overlaps a kept one of another kind is
 * dropped), so they stay sorted by start and only the kept finding that starts
 * last before a candidate ends can overlap it: one binary search per finding,
 * not a scan over all kept ones. A long attachment with thousands of numbers
 * stays fast.
 *
 * @param {Array<{kind: string, start: number, end: number}>} findings
 * @returns {Array<{kind: string, start: number, end: number}>}
 */
export function dropOverlaps(findings) {
  const rank = kind => {
    const index = BUILTIN_PRECEDENCE.indexOf(kind);
    return index === -1 ? BUILTIN_PRECEDENCE.length : index;
  };
  const ordered = [...findings].sort((a, b) => rank(a.kind) - rank(b.kind) || a.start - b.start);
  const kept = [];
  for (const finding of ordered) {
    // The last kept finding that starts before this one ends.
    let low = 0;
    let high = kept.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (kept[middle].start < finding.end) low = middle + 1;
      else high = middle;
    }
    const before = kept[low - 1];
    const overlaps = before && before.end > finding.start && before.kind !== finding.kind;
    if (!overlaps) kept.splice(low, 0, finding);
  }
  return kept;
}

/** Characters that make up a "word" for whole-word matching of word lists. */
const WORD_CHAR = '[\\p{L}\\p{N}_]';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a word list into one case-insensitive regular expression.
 *
 * @param {{words: string[], wholeWord?: boolean}} detector
 * @returns {RegExp|null} `null` for an empty list
 */
export function compileWordlist({ words, wholeWord = true }) {
  const cleaned = [
    ...new Set(
      (Array.isArray(words) ? words : [])
        .map(word => (typeof word === 'string' ? normalizeForMatching(word.trim()).text : ''))
        .filter(Boolean)
    )
  ]
    // Longest first, so "data protection" wins over "data".
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex);
  if (cleaned.length === 0) return null;
  const body = `(?:${cleaned.join('|')})`;
  const source = wholeWord ? `(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})` : body;
  return new RegExp(source, 'giu');
}

/**
 * All matches of a compiled regular expression, as ranges.
 *
 * @param {RegExp} regex - With the `g` flag
 * @param {string} text
 * @param {number} [limit] - Stop after this many matches (and one more, so a caller can tell)
 * @returns {Array<{start: number, end: number}>}
 */
export function matchAll(regex, text, limit = MAX_FINDINGS_PER_DETECTOR * 4) {
  const ranges = [];
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    ranges.push({ start: match.index, end: match.index + match[0].length });
    if (ranges.length > limit) break;
  }
  return ranges;
}

/**
 * The ranges of one built-in detector, overlaps dropped, and whether a scan stopped at its limit.
 *
 * @returns {{ranges: Array<{start: number, end: number, kind: string}>, saturated: number}}
 */
function builtinRanges(detector, text) {
  const ranges = [];
  let saturated = 0;
  for (const kind of detector.patterns || []) {
    const pattern = BUILTIN_PATTERNS[kind];
    if (!pattern) continue;
    const found = pattern.scan(text);
    // The scan stops at MAX_SCAN_RANGES without saying so: a full scan may have missed some.
    if (found.length >= MAX_SCAN_RANGES) saturated += 1;
    for (const range of found) ranges.push({ ...range, kind });
  }
  return { ranges: dropOverlaps(ranges), saturated };
}

/** The compiled regular expression of a word list, cached per detector. */
function wordlistRegex(detector, compiled) {
  let regex = compiled?.get(detector);
  if (regex === undefined) {
    regex = compileWordlist(detector);
    compiled?.set(detector, regex);
  }
  return regex;
}

/**
 * Run the pattern detectors of one guardrail over `text`.
 *
 * @param {string} text - The original text
 * @param {Array<Object>} detectors - Detector configs: `{ type: 'builtin', patterns }`,
 *   `{ type: 'wordlist', label, words, wholeWord }`, `{ type: 'regex', label, pattern, flags }`.
 *   Other types are skipped (the server runs them).
 * @param {Object} [options]
 * @param {(detector: Object, text: string) => Array<{start: number, end: number}>} [options.runRegex]
 *   How a custom regex runs; receives the normalised text
 * @param {Map<Object, RegExp|null>} [options.compiled] - Cache of compiled word lists, keyed by detector
 * @param {number} [options.maxPerDetector] - Findings kept per detector kind (default 50, enough to
 *   show); a caller that counts findings, like model routing, asks for more
 * @returns {{findings: Array<{kind: string, detector: string, start: number, end: number, label?: string}>, truncated: number}}
 */
export function detectPatterns(
  text,
  detectors,
  { runRegex, compiled, maxPerDetector = MAX_FINDINGS_PER_DETECTOR } = {}
) {
  const normalized = normalizeForMatching(typeof text === 'string' ? text : '');
  const findings = [];
  let truncated = 0;
  const add = (ranges, base) => {
    const kept = ranges.slice(0, maxPerDetector);
    truncated += ranges.length - kept.length;
    for (const range of kept) {
      findings.push({ ...base, ...toOriginalRange(normalized, range.start, range.end) });
    }
  };
  const runners = {
    builtin: detector => {
      const { ranges, saturated } = builtinRanges(detector, normalized.text);
      truncated += saturated;
      for (const kind of detector.patterns || []) {
        add(
          ranges.filter(range => range.kind === kind),
          { kind, detector: 'builtin' }
        );
      }
    },
    wordlist: detector => {
      const regex = wordlistRegex(detector, compiled);
      if (!regex) return;
      add(matchAll(regex, normalized.text, maxPerDetector * 4), {
        kind: 'word',
        detector: 'wordlist',
        label: detector.label
      });
    },
    regex: detector => {
      const ranges = runRegex
        ? runRegex(detector, normalized.text)
        : matchAll(
            new RegExp(detector.pattern, `g${detector.flags || ''}`),
            normalized.text,
            maxPerDetector * 4
          );
      add(ranges, { kind: 'custom', detector: 'regex', label: detector.label });
    }
  };
  for (const detector of Array.isArray(detectors) ? detectors : []) {
    if (!detector || typeof detector !== 'object') continue;
    // Other types are run by the server.
    if (Object.hasOwn(runners, detector.type)) runners[detector.type](detector);
  }
  findings.sort((a, b) => a.start - b.start || b.end - a.end);
  return { findings, truncated };
}

/**
 * Count findings by kind (`{ iban: 1, email: 2 }`): what events, metrics and
 * warnings carry instead of the values.
 *
 * @param {Array<{kind: string, label?: string}>} findings
 * @returns {Record<string, number>}
 */
export function countKinds(findings) {
  const counts = {};
  for (const finding of findings || []) {
    const key = finding.kind;
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}
