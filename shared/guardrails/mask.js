// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking what the detectors found (`detect.js`): each finding becomes a
 * numbered placeholder per kind. The browser check of the content guardrails
 * masks a message with it before it is sent; model routing uses it to tell
 * whether a masked message could go to the model the person picked.
 *
 * Dependency-free and side-effect-free.
 *
 * @module shared/guardrails/mask
 */

/** The word of a placeholder per kind: `[IBAN_1]`. */
const PLACEHOLDER = Object.freeze({
  email: 'EMAIL',
  phone: 'PHONE',
  iban: 'IBAN',
  creditCard: 'CARD',
  deTaxId: 'TAX_ID',
  providerKey: 'API_KEY',
  privateKey: 'PRIVATE_KEY',
  word: 'TERM',
  custom: 'REDACTED'
});

/**
 * The findings as ranges that cover all of them: overlapping findings become
 * one range over their union, named by the kind of its longest finding.
 *
 * @param {Array<{kind: string, start: number, end: number}>} findings
 * @returns {Array<{kind: string, start: number, end: number}>}
 */
function coveringRanges(findings) {
  const sorted = (findings || [])
    .filter(f => Number.isInteger(f?.start) && Number.isInteger(f?.end) && f.end > f.start)
    .map(({ kind, start, end }) => ({ kind, start, end }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const ranges = [];
  for (const finding of sorted) {
    const last = ranges.at(-1);
    if (last && finding.start < last.end) {
      if (finding.end > last.end) last.end = finding.end;
      if (finding.end - finding.start > last.longest) {
        last.longest = finding.end - finding.start;
        last.kind = finding.kind;
      }
      continue;
    }
    ranges.push({ ...finding, longest: finding.end - finding.start });
  }
  return ranges.map(({ kind, start, end }) => ({ kind, start, end }));
}

/**
 * The text with every finding replaced by a numbered placeholder per kind
 * (`[IBAN_1]`, `[EMAIL_2]`). The same value gets the same placeholder. The
 * model sees the placeholders; the values never leave the browser.
 *
 * @param {string} text
 * @param {Array<{kind: string, start: number, end: number}>} findings - Of any guardrails
 * @returns {string}
 */
export function maskText(text, findings) {
  const numbers = new Map();
  const counters = {};
  let out = '';
  let at = 0;
  for (const finding of coveringRanges(findings)) {
    const value = text.slice(finding.start, finding.end);
    const key = `${finding.kind}\u0000${value}`;
    let placeholder = numbers.get(key);
    if (!placeholder) {
      const word = PLACEHOLDER[finding.kind] || PLACEHOLDER.custom;
      counters[word] = (counters[word] || 0) + 1;
      placeholder = `[${word}_${counters[word]}]`;
      numbers.set(key, placeholder);
    }
    out += text.slice(at, finding.start) + placeholder;
    at = finding.end;
  }
  return out + text.slice(at);
}
