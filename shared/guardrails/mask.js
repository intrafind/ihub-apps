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
import { formatPlaceholder } from './placeholders.js';

/** The type of a placeholder per kind: `IBAN` for `<pii type='iban' id='1'/>`. */
const PLACEHOLDER = Object.freeze({
  email: 'EMAIL',
  phone: 'PHONE',
  iban: 'IBAN',
  creditCard: 'CARD',
  deTaxId: 'TAX_ID',
  deSocialSecurity: 'SOCIAL_SECURITY',
  deHealthInsurance: 'HEALTH_INSURANCE',
  deVatId: 'VAT_ID',
  deIdCard: 'ID_CARD',
  deTaxNumber: 'TAX_NUMBER',
  deLicensePlate: 'LICENSE_PLATE',
  deCommercialRegister: 'COMMERCIAL_REGISTER',
  dePostalCode: 'POSTAL_CODE',
  ipAddress: 'IP_ADDRESS',
  macAddress: 'MAC_ADDRESS',
  cryptoWallet: 'CRYPTO_WALLET',
  providerKey: 'API_KEY',
  privateKey: 'PRIVATE_KEY',
  name: 'NAME',
  address: 'ADDRESS',
  organisation: 'ORGANISATION',
  dateOfBirth: 'DATE_OF_BIRTH',
  secret: 'SECRET',
  url: 'URL',
  host: 'HOST',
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
 * (`<pii type='iban' id='1'/>`). The same value gets the same placeholder. The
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
 * @param {(token: string) => string} [format] - Writes the placeholder of a token
 * @returns {string}
 */
export function maskText(text, findings, numbering = null, format = formatPlaceholder) {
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
    out += text.slice(at, finding.start) + format(token);
    at = finding.end;
  }
  return out + text.slice(at);
}
