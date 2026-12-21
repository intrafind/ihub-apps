// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { countKinds, detectPatterns } from '../../../../../shared/guardrails/detect.js';

/**
 * The browser check of the content guardrails (#4432, level 1): what the
 * guardrails the server sent (`GET /api/guardrails/client-config`) find in the
 * text of the composer, and the text with those findings masked.
 *
 * The same detector code as on the server (`shared/guardrails/detect.js`), so
 * both find the same thing. The server check always runs too; this one only
 * lets a person see and fix a finding before anything leaves the browser.
 */

/** Longest text the browser checks; the server checks the rest. */
export const MAX_BROWSER_CHECK_CHARS = 100_000;

/** Whether a guardrail has a detector that runs an admin's own pattern. */
export function hasCustomPattern(guardrail) {
  return (guardrail?.detectors || []).some(detector => detector?.type === 'regex');
}

/**
 * Check a text against the browser guardrails.
 *
 * @param {string} text
 * @param {Object[]} guardrails - From the client config
 * @param {Object} [options]
 * @param {Map<Object, RegExp|null>} [options.compiled] - Cache of compiled word lists
 * @returns {Array<{id: string, findings: Object[], kinds: Record<string, number>, complete: boolean}>}
 *   One entry per guardrail that found something; `complete` is false when
 *   it found more than it lists or the text is longer than the browser checks
 */
export function checkComposerText(text, guardrails, { compiled } = {}) {
  const full = typeof text === 'string' ? text : '';
  const value = full.slice(0, MAX_BROWSER_CHECK_CHARS);
  if (!value.trim()) return [];
  const results = [];
  for (const guardrail of guardrails || []) {
    const { findings, truncated } = detectPatterns(value, guardrail.detectors, { compiled });
    if (findings.length > 0) {
      results.push({
        id: guardrail.id,
        findings,
        kinds: countKinds(findings),
        // Every finding is listed: masking them leaves none behind.
        complete: truncated === 0 && full.length <= MAX_BROWSER_CHECK_CHARS
      });
    }
  }
  return results;
}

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
 * @param {Object} [numbering] - The placeholders given out so far in this chat
 *   (`browserMasks.js`): a value masked before gets its placeholder again, a
 *   new one the next number. Filled with the new ones.
 * @param {Map<string, string>} [numbering.byValue] - `kind\u0000value` → `IBAN_1`
 * @param {Map<string, string>} [numbering.byToken] - `IBAN_1` → value
 * @param {Map<string, number>} [numbering.next] - `IBAN` → the next number to give out
 * @param {Set<string>} [numbering.taken] - Placeholders the chat holds already
 *   (the server's own): never given out
 * @returns {string}
 */
export function maskText(text, findings, numbering = null) {
  const byValue = numbering?.byValue || new Map();
  const byToken = numbering?.byToken || new Map();
  const next = numbering?.next || new Map();
  const taken = numbering?.taken || new Set();
  let out = '';
  let at = 0;
  for (const finding of coveringRanges(findings)) {
    const value = text.slice(finding.start, finding.end);
    const key = `${finding.kind}\u0000${value}`;
    let token = byValue.get(key);
    if (!token) {
      const word = PLACEHOLDER[finding.kind] || PLACEHOLDER.custom;
      // Numbers count on and are never given out again, also after the value
      // they stood for was dropped; one the chat holds already is skipped.
      let number = next.get(word) || 1;
      while (byToken.has(`${word}_${number}`) || taken.has(`${word}_${number}`)) number += 1;
      next.set(word, number + 1);
      token = `${word}_${number}`;
      byValue.set(key, token);
      byToken.set(token, value);
    }
    out += `${text.slice(at, finding.start)}[${token}]`;
    at = finding.end;
  }
  return out + text.slice(at);
}

/**
 * The kinds of several results added up.
 *
 * @param {Array<{kinds: Record<string, number>}>} results
 * @returns {Record<string, number>}
 */
export function sumKinds(results) {
  const kinds = {};
  for (const result of results || []) {
    for (const [kind, count] of Object.entries(result.kinds || {})) {
      kinds[kind] = (kinds[kind] || 0) + count;
    }
  }
  return kinds;
}

/**
 * What the dialog shows for the guardrails the browser found something for,
 * in the shape of a server refusal's `details` (`chatPrecheck.js`), so one
 * dialog serves both.
 *
 * @param {Array<{id: string, kinds: Object}>} acting - Results of active guardrails that warn or block
 * @param {Map<string, Object>} byId - The guardrails of the client config
 * @returns {{code: string, details: Object}}
 */
export function browserRefusalOf(acting, byId) {
  const guardrails = acting.map(result => {
    const guardrail = byId.get(result.id);
    return {
      id: result.id,
      name: guardrail.name,
      message: guardrail.message,
      action: guardrail.action,
      kinds: result.kinds,
      ...(guardrail.reasonRequired ? { reasonRequired: true } : {})
    };
  });
  const choicesOf = result => byId.get(result.id)?.choices || ['edit'];
  const overridable = acting.every(result => choicesOf(result).includes('sendAnyway'));
  // Only when masking leaves nothing behind that the dialog promised to replace.
  const maskable = acting.every(
    result => choicesOf(result).includes('sendMasked') && result.complete !== false
  );
  return {
    code: acting.some(result => byId.get(result.id)?.action === 'block')
      ? 'GUARDRAIL_BLOCKED'
      : 'GUARDRAIL_WARNING',
    details: {
      source: 'browser',
      guardrails,
      kinds: sumKinds(acting),
      ...(overridable
        ? {
            overridable: true,
            reasonRequired: acting.some(result => byId.get(result.id)?.reasonRequired === true)
          }
        : {}),
      ...(maskable ? { maskable: true } : {})
    }
  };
}
