// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking for a case file: every text that leaves in it goes through here.
 *
 * Each value found becomes a numbered placeholder (`[EMAIL_1]`), the same value
 * the same one in the whole file, so a reader can still follow who is who.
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
import { findSecrets } from '../guardrails/runChain.js';

/** The most characters of one text that go into a case file. */
export const MAX_TEXT_CHARS = 200_000;

/** Read past the cut, so a value that crosses it is found whole and dropped whole. */
const CUT_MARGIN = 10_000;

/** The detectors stop at a limit; what they left is found when they run again. */
const MAX_PASSES = 20;

const PATTERNS = [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }];

/** Where a value starts and ends; `kind` names its placeholder (`shared/guardrails/mask.js`). */
const EXTRA_PATTERNS = Object.freeze([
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
  const add = value => {
    if (typeof value === 'string' && value.trim().length >= MIN_NAME_LENGTH)
      words.add(value.trim());
  };
  const emailName = String(person?.email ?? '').split('@')[0];
  for (const value of [person?.name, person?.username, emailName]) {
    add(value);
    for (const part of String(value ?? '').split(/[\s,._@\\/-]+/u)) {
      if (!NAME_PARTICLES.has(part.toLowerCase())) add(part);
    }
  }
  // Whole: an id is often made of common words (`user-1`).
  add(person?.id);
  if (words.size === 0) return null;
  const longestFirst = [...words].sort((a, b) => b.length - a.length).map(escapeRegex);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * @param {Object} params
 * @param {Object} [params.person] - Who saves the file (`req.user`)
 * @param {string[]} [params.secrets] - Keys and passwords of this installation
 * @returns {{text: (value: string) => {text: string, cut: boolean}, value: (value: any) => any,
 *   counts: () => Record<string, number>}}
 */
export function createCaseMasker({ person, secrets = [] } = {}) {
  const numbering = { byValue: new Map(), byToken: new Map(), next: new Map(), taken: new Set() };
  const name = personRegex(person);
  const extra = name ? [...EXTRA_PATTERNS, { kind: 'name', regex: name }] : EXTRA_PATTERNS;

  const find = text => {
    const { findings, truncated } = detectPatterns(text, PATTERNS, { maxPerDetector: 1000 });
    for (const { kind, regex } of extra) {
      for (const match of text.matchAll(regex)) {
        findings.push({ kind, start: match.index, end: match.index + match[0].length });
      }
    }
    return { findings: [...findings, ...findSecrets(text, secrets)], truncated };
  };

  const mask = source => {
    const cut = source.length > MAX_TEXT_CHARS;
    let text = cut ? source.slice(0, MAX_TEXT_CHARS + CUT_MARGIN) : source;
    for (let pass = 0; ; pass += 1) {
      const { findings, truncated } = find(text);
      text = maskText(text, findings, numbering);
      if (truncated === 0) break;
      // Still too many: what was not looked at must not leave.
      if (pass === MAX_PASSES) return { text: '[NOT_CHECKED]', cut: true };
    }
    if (!cut) return { text, cut };
    // The last characters read can be the start of a value cut in two. Counted from
    // the end: many placeholders can make the masked text shorter than the limit.
    const checked = Math.max(0, Math.min(MAX_TEXT_CHARS, text.length - CUT_MARGIN));
    const end = text.slice(0, checked).replace(/\[[A-Z_]*\d*$/u, '');
    return { text: end, cut };
  };

  /** A text; one that is JSON (arguments, many tool results) is read as JSON, without its escapes. */
  const text = source => {
    const start = source.length <= MAX_TEXT_CHARS ? source.trimStart()[0] : '';
    if (start === '{' || start === '[') {
      try {
        return mask(JSON.stringify(value(JSON.parse(source))));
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
