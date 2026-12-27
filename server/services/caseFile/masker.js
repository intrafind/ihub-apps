// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking for a case file: every text that leaves in it goes through here.
 *
 * Each value found becomes a numbered placeholder (`[EMAIL_1]`), the same value
 * the same one in the whole file, so a reader can still follow who is who. The form is not
 * the tag a model gets (`<pii type='email' id='1'/>`): a text can hold such tags already,
 * with numbers of their own.
 *
 * What it finds: the built-in patterns of the guardrails, this installation's
 * keys and passwords, web addresses and server names, and the name and account
 * of the person who saves the file. It does not find other people's names, so
 * the person reads the file before sending it (`docs/case-files.md`).
 *
 * @module services/caseFile/masker
 */
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../shared/guardrails/kinds.js';
import { maskText } from '../../../shared/guardrails/mask.js';
import { normalizeForMatching, toOriginalRange } from '../../../shared/guardrails/normalize.js';
import { findSecrets } from '../guardrails/runChain.js';

/** The most characters of one text that go into a case file. */
export const MAX_TEXT_CHARS = 200_000;

/** Read past the cut, so a value that crosses it is found whole and dropped whole. */
const CUT_MARGIN = 10_000;

/** The detectors stop at a limit; what they left is found when they run again. */
const MAX_PASSES = 20;

/** `EMAIL_1` → `[EMAIL_1]`. */
const bracketed = token => `[${token}]`;

const PATTERNS = [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }];

/** Where a value starts and ends; `kind` names its placeholder (`shared/guardrails/mask.js`). */
const EXTRA_PATTERNS = Object.freeze([
  {
    // The whole key; the built-in pattern finds its first line only. Without an end
    // marker (the text was cut there) everything after the first line goes.
    kind: 'privateKey',
    regex:
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/gu
  },
  // The whole address: its path and query name people, projects and keys too.
  { kind: 'url', regex: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>\\)\]}]+/giu },
  { kind: 'host', regex: /\\\\[\w.-]+(?:\\[^\s"'<>|]*)?/gu },
  { kind: 'host', regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/gu },
  {
    kind: 'host',
    // The lookbehind lets a long run of such characters be tried once, not at every hyphen.
    regex:
      /(?<![a-z0-9.-])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|internal|intern|intranet|corp|lan)\b/giu
  }
]);

/** A part of a name shorter than this is too common a word to look for. */
const MIN_NAME_LENGTH = 3;

/** The shortest whole name or account to look for: `Li`. */
const MIN_WHOLE_LENGTH = 2;

/** Parts of names that are common words. */
const NAME_PARTICLES = new Set(
  'von van der den dem del della des dos das ten ter zur zum und and the'.split(' ')
);

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What identifies the person: the parts of the name, the account and the part of the
 * e-mail address before the @.
 *
 * @param {{id?: string, name?: string, username?: string, email?: string}} [person]
 * @returns {RegExp|null}
 */
function personRegex(person) {
  const words = new Set();
  const add = (value, shortest) => {
    if (typeof value === 'string' && value.trim().length >= shortest) words.add(value.trim());
  };
  const emailName = String(person?.email ?? '').split('@')[0];
  for (const value of [person?.name, person?.username, emailName]) {
    add(value, MIN_WHOLE_LENGTH);
    for (const part of String(value ?? '').split(/[\s,._@\\/-]+/u)) {
      if (!NAME_PARTICLES.has(part.toLowerCase())) add(part, MIN_NAME_LENGTH);
    }
  }
  // Whole: an id is often made of common words (`user-1`).
  add(person?.id, MIN_WHOLE_LENGTH);
  if (words.size === 0) return null;
  const longestFirst = [...words].sort((a, b) => b.length - a.length).map(escapeRegex);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}

/** Starts like a JSON object or list; `[Page 1]` does not. */
const JSON_START = /^\s*(?:\{\s*"|\[\s*[[{"])/u;
const JSON_ESCAPES = { b: ' ', f: ' ', n: '\n', r: '\r', t: '\t' };
/** JSON in JSON in JSON: more levels than any record has. */
const MAX_JSON_LEVELS = 10;

/**
 * `\\u0040` is an @ and `\\/` a slash, however many levels of JSON are around them.
 * The lookbehind lets a long run of backslashes be tried once, not at each of them.
 * A code can stand for the backslash of the next code (`\\u005cu0040`), so it is
 * repeated until nothing is left to decode.
 *
 * @param {string} source
 * @returns {string|null} Null when there are more levels than are looked at
 */
function withoutCodes(source) {
  let text = source;
  for (let level = 0; level <= MAX_JSON_LEVELS; level += 1) {
    const decoded = text
      .replace(/(?<!\\)\\+u([0-9a-f]{4})/giu, (_, hex) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
      .replace(/(?<!\\)\\+\//gu, '/');
    if (decoded === text) return text;
    text = decoded;
  }
  return null;
}

/**
 * A text without the escapes of JSON, for one that cannot be parsed (cut, too long,
 * JSON inside other text): behind an escape an address or a name is not found.
 *
 * @param {string} source
 * @returns {string|null} Null when there are more levels than are looked at
 */
function withoutEscapes(source) {
  let text = source;
  for (
    let level = 0;
    level < MAX_JSON_LEVELS && (text.includes('\\"') || (level === 0 && JSON_START.test(text)));
    level += 1
  ) {
    text = text.replace(/\\(["\\/bfnrt])/gu, (_, char) => JSON_ESCAPES[char] ?? char);
  }
  return text.includes('\\"') ? null : text;
}

/**
 * @param {Object} params
 * @param {Object} [params.person] - Who saves the file (`req.user`)
 * @param {string[]} [params.secrets] - Keys and passwords of this installation
 * @returns {{text: (value: string) => {text: string, cut: boolean}, value: (value: any) => any,
 *   cuts: () => number, counts: () => Record<string, number>}}
 */
export function createCaseMasker({ person, secrets = [] } = {}) {
  const numbering = { byValue: new Map(), byToken: new Map(), next: new Map(), taken: new Set() };
  const name = personRegex(person);
  const extra = name ? [...EXTRA_PATTERNS, { kind: 'name', regex: name }] : EXTRA_PATTERNS;

  const find = text => {
    const { findings, truncated } = detectPatterns(text, PATTERNS, { maxPerDetector: 1000 });
    // As written, and as the built-in patterns read it: without invisible characters.
    const readings = [{ text, starts: null, ends: null }, normalizeForMatching(text)];
    for (const reading of readings[1].starts ? readings : readings.slice(0, 1)) {
      for (const { kind, regex } of extra) {
        for (const match of reading.text.matchAll(regex)) {
          const range = toOriginalRange(reading, match.index, match.index + match[0].length);
          findings.push({ kind, ...range });
        }
      }
    }
    return { findings: [...findings, ...findSecrets(text, secrets)], truncated };
  };

  /** How many texts were cut, also inside a JSON value. */
  let cuts = 0;

  /** The text with every value replaced; null when there were too many to look at all. */
  const replaceAll = source => {
    let text = source;
    for (let pass = 0; pass <= MAX_PASSES; pass += 1) {
      const { findings, truncated } = find(text);
      text = maskText(text, findings, numbering, bracketed);
      if (truncated === 0) return text;
    }
    return null;
  };

  /**
   * @param {string} source
   * @param {boolean} [isJson] - It is valid JSON with masked values: its escapes stay
   */
  const mask = (source, isJson = false) => {
    const tooLong = source.length > MAX_TEXT_CHARS;
    const read = tooLong ? source.slice(0, MAX_TEXT_CHARS + CUT_MARGIN) : source;
    // A key of this installation can hold such a code itself, so keys are looked for first.
    const readable = isJson
      ? read
      : withoutCodes(maskText(read, findSecrets(read, secrets), numbering, bracketed));
    let text = readable === null ? null : replaceAll(readable);
    if (text !== null && !isJson) {
      // As written first (a path has backslashes, too), then without escapes.
      const plain = withoutEscapes(text);
      if (plain !== text) text = plain === null ? null : replaceAll(plain);
    }
    // What was not looked at must not leave.
    if (text === null) {
      cuts += 1;
      return { text: '[NOT_CHECKED]', cut: true };
    }
    // Placeholders can make a text longer than the limit, too.
    if (!tooLong && text.length <= MAX_TEXT_CHARS) return { text, cut: false };
    cuts += 1;
    // The last characters read can be the start of a value cut in two. Counted from
    // the end: many placeholders can make the masked text shorter than the limit.
    const checked = tooLong
      ? Math.max(0, Math.min(MAX_TEXT_CHARS, text.length - CUT_MARGIN))
      : MAX_TEXT_CHARS;
    return { text: text.slice(0, checked).replace(/\[[A-Z_]*\d*$/u, ''), cut: true };
  };

  /** A text; one that is JSON (arguments, many tool results) is read as JSON, without its escapes. */
  const text = source => {
    const start = source.length <= MAX_TEXT_CHARS ? source.trimStart()[0] : '';
    if (start === '{' || start === '[') {
      try {
        const before = cuts;
        const { text: masked } = mask(JSON.stringify(value(JSON.parse(source))), true);
        return { text: masked, cut: cuts > before };
      } catch {
        /* not JSON: a text like any other */
      }
    }
    return mask(source);
  };

  /** Strings, keys and long numbers of any JSON value. */
  const value = input => {
    if (typeof input === 'string') return text(input).text;
    if (typeof input === 'number') {
      const masked = mask(String(input)).text;
      return masked === String(input) ? input : masked;
    }
    if (Array.isArray(input)) return input.map(value);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input).map(([key, item]) => [mask(key).text, value(item)])
      );
    }
    return input;
  };

  return {
    text,
    value,
    cuts: () => cuts,
    /** How many different values were replaced, by placeholder word. */
    counts() {
      const counts = {};
      for (const token of numbering.byToken.keys()) {
        const word = token.replace(/_\d+$/u, '');
        counts[word] = (counts[word] || 0) + 1;
      }
      return counts;
    }
  };
}
