// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in patterns of content guardrails: personal data and keys.
 *
 * A pattern is a cheap candidate regex plus a check that throws out what only
 * looks right: an IBAN must have its country's length and pass mod 97, a card
 * number must pass Luhn and start like a card, a German tax ID must pass its
 * ISO 7064 check digit, and so must the other German numbers (social
 * security, health insurance, VAT ID, ID card and passport). That keeps the
 * false alarms of observe mode low.
 *
 * The same code runs on the server and in the browser, so both find the same
 * thing (concept README, "A check in the browser"). Pure ESM, no Node APIs.
 *
 * Each pattern answers `scan(text)` with ranges on the text it was given; the
 * caller normalises first (`normalize.js`) and maps the ranges back.
 * `maxMatchLength` bounds a match, so the answer buffer of the output stage
 * knows how much text it may have to hold back.
 *
 * @module shared/guardrails/patterns
 */

/** IBAN length per country (ISO 13616 registry). */
const IBAN_LENGTHS = Object.freeze({
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27,
  GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26,
  IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24,
  ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
  RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24,
  TR: 26, UA: 29, VA: 22, VG: 24, XK: 20
}); // prettier-ignore

/**
 * Whether a compact IBAN passes the ISO 7064 mod 97-10 check.
 *
 * @param {string} iban - Upper case, no spaces
 * @returns {boolean}
 */
export function ibanChecksumValid(iban) {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    const value = code >= 65 && code <= 90 ? String(code - 55) : char;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * Whether a digit string passes the Luhn check.
 *
 * @param {string} digits
 * @returns {boolean}
 */
export function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = Number(digits[i]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Whether a card number starts like a card of a known network, at a length
 * that network issues.
 *
 * @param {string} digits
 * @returns {boolean}
 */
function cardPrefixValid(digits) {
  const len = digits.length;
  const two = Number(digits.slice(0, 2));
  const four = Number(digits.slice(0, 4));
  const three = Number(digits.slice(0, 3));
  if (digits[0] === '4') return len === 13 || len === 16 || len === 19; // Visa
  if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return len === 16; // Mastercard
  if (two === 34 || two === 37) return len === 15; // American Express
  if (four === 6011 || two === 65 || (three >= 644 && three <= 649)) return len >= 16; // Discover
  if (four >= 3528 && four <= 3589) return len >= 16; // JCB
  if (two === 36 || two === 38 || two === 39 || (three >= 300 && three <= 305)) return len >= 14; // Diners
  if (two === 62) return len >= 16; // UnionPay
  if (['50', '56', '57', '58', '63', '67'].includes(digits.slice(0, 2))) return len >= 12; // Maestro
  return false;
}

/**
 * Whether 11 digits form a valid German tax identification number
 * (Steuerliche Identifikationsnummer): no leading zero, the digit pattern of
 * the first ten digits, and the ISO 7064 MOD 11,10 check digit.
 *
 * @param {string} digits
 * @returns {boolean}
 */
export function deTaxIdValid(digits) {
  if (!/^[1-9]\d{10}$/.test(digits)) return false;
  const counts = new Map();
  for (const digit of digits.slice(0, 10)) counts.set(digit, (counts.get(digit) || 0) + 1);
  const repeated = [...counts.values()].filter(count => count > 1);
  // Exactly one digit occurs twice or three times; every other digit at most once.
  if (repeated.length !== 1 || repeated[0] > 3) return false;
  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (Number(digits[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(digits[10]);
}

/** The digit sum of a product of two single digits. */
function digitSum(value) {
  return value > 9 ? Math.floor(value / 10) + (value % 10) : value;
}

/** A letter as its place in the alphabet, two digits: A = 01, Z = 26. */
function letterDigits(letter) {
  return String(letter.charCodeAt(0) - 64).padStart(2, '0');
}

/**
 * Whether a German pension insurance number (Rentenversicherungsnummer, also
 * the social security number) is valid: area, date of birth, the first letter
 * of the birth name, a serial number and the check digit of the Deutsche
 * Rentenversicherung (weights 2 1 2 5 7 1 2 1 2 1 2 1 over the letter as two
 * digits, digit sums, modulo 10).
 *
 * @param {string} value - Upper case, spaces allowed
 * @returns {boolean}
 */
export function deSocialSecurityValid(value) {
  const match = /^(\d{2})(\d{2})(\d{2})(\d{2})([A-Z])(\d{2})(\d)$/.exec(value.replace(/ /g, ''));
  if (!match) return false;
  const [, area, day, month, year, letter, serial, check] = match;
  if (area === '00' || Number(month) < 1 || Number(month) > 12) return false;
  if (Number(day) < 1 || Number(day) > 31) return false;
  const digits = area + day + month + year + letterDigits(letter) + serial;
  const weights = [2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1];
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += digitSum(Number(digits[i]) * weights[i]);
  return sum % 10 === Number(check);
}

/**
 * Whether a German health insurance number (Krankenversichertennummer, the
 * lasting part of ten characters) is valid: a letter, eight digits and a check
 * digit (weights 1 2 1 2 … over the letter as two digits, digit sums,
 * modulo 10).
 *
 * @param {string} value
 * @returns {boolean}
 */
export function deHealthInsuranceValid(value) {
  const match = /^([A-Z])(\d{8})(\d)$/.exec(value);
  if (!match) return false;
  const digits = letterDigits(match[1]) + match[2];
  let sum = 0;
  for (let i = 0; i < digits.length; i++) sum += digitSum(Number(digits[i]) * (i % 2 ? 2 : 1));
  return sum % 10 === Number(match[3]);
}

/**
 * Whether a German VAT ID (Umsatzsteuer-Identifikationsnummer, `DE` and nine
 * digits) passes its ISO 7064 MOD 11,10 check digit.
 *
 * @param {string} value - Spaces allowed
 * @returns {boolean}
 */
export function deVatIdValid(value) {
  const match = /^DE(\d{9})$/.exec(value.replace(/ /g, ''));
  if (!match) return false;
  const digits = match[1];
  let product = 10;
  for (let i = 0; i < 8; i++) {
    let sum = (Number(digits[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(digits[8]);
}

/**
 * Whether the number of a German ID card or passport, with its check digit
 * (as the machine-readable zone writes it), is valid: nine characters of the
 * document alphabet and the ICAO 9303 check digit (weights 7 3 1, A = 10).
 *
 * @param {string} value - Ten characters
 * @returns {boolean}
 */
export function deIdCardValid(value) {
  if (!/^[CFGHJKLMNPRTVWXYZ][CFGHJKLMNPRTVWXYZ0-9]{8}\d$/.test(value)) return false;
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const char = value[i];
    const number = char >= '0' && char <= '9' ? Number(char) : char.charCodeAt(0) - 55;
    sum += number * weights[i % 3];
  }
  return sum % 10 === Number(value[9]);
}

/**
 * Words that name an ID card or a passport number. The printed number has no
 * check digit, so nine characters count only right after such a word.
 */
const ID_CARD_CONTEXT =
  /(?:ausweis|reisepass|passnummer|pass-?nr|dokumentennummer|passport|id card|identity card|document number)[^\n]{0,24}$/i;

/** Most ranges one built-in pattern reports for one text. */
export const MAX_SCAN_RANGES = 1000;

/**
 * Run `regex` over `text` and keep the ranges `refine` accepts.
 *
 * @param {RegExp} regex - With the `g` flag
 * @param {string} text
 * @param {(match: RegExpExecArray) => ({start: number, end: number}|null|boolean)} [refine]
 *   `true` keeps the whole match, a range keeps that range, anything else drops it
 * @returns {Array<{start: number, end: number}>}
 */
function scanWith(regex, text, refine) {
  const ranges = [];
  // A text with more matches than this is reported as such; listing every
  // one of them would only cost time (`detect.js` lists 50 per detector).
  const limit = MAX_SCAN_RANGES;
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    const kept = refine ? refine(match) : true;
    if (kept === true) ranges.push({ start: match.index, end: match.index + match[0].length });
    else if (kept && typeof kept === 'object') {
      ranges.push(kept);
      // A range shorter than the match leaves the rest to scan: a second IBAN
      // right after the first, say.
      regex.lastIndex = kept.end;
    } else {
      // A rejected candidate can hide a real one inside it (a date before a
      // phone number, a word before an IBAN): scan again from the next
      // character. The lookbehinds keep a restart from matching mid-token.
      regex.lastIndex = match.index + 1;
    }
    if (ranges.length >= limit) break;
  }
  return ranges;
}

/** Whether a phone candidate (ending in a digit) is a phone number. */
function phoneValid(value) {
  const digits = value.replace(/\D/g, '');
  // A date or a version number is not a phone number.
  if (/\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(value) && !/\s/.test(value)) return false;
  if (/^\d{1,2}\.\d{1,2}\.\d{2,4}(?!\d)/.test(value)) return false;
  if ((value.match(/\(/g) || []).length > 1 || (value.match(/\)/g) || []).length > 1) {
    return false;
  }
  const international = value.startsWith('+') || value.startsWith('00');
  return international
    ? digits.length >= 8 && digits.length <= 15 + (value.startsWith('00') ? 2 : 0)
    : digits.length >= 9 && digits.length <= 13;
}

const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g;
const PHONE = /(?<![\w+])(?:(?:\+|00)[1-9]|0[1-9])[\d \-/().]{5,22}\d(?!\d)/g;
const IBAN = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}/g;
const CARD = /(?<![\d.,])\d(?:[ -]?\d){12,18}(?![\d])/g;
const DE_TAX_ID = /(?<![\d.,/-])[1-9]\d(?: ?\d{3}){3}(?![\d])/g;
const DE_SOCIAL_SECURITY = /(?<![A-Za-z0-9])\d{2} ?\d{6} ?[A-Z] ?\d{2} ?\d(?![A-Za-z0-9])/g;
const DE_HEALTH_INSURANCE = /(?<![A-Za-z0-9])[A-Z]\d{9}(?![A-Za-z0-9])/g;
const DE_VAT_ID = /(?<![A-Za-z0-9])DE ?\d{3} ?\d{3} ?\d{3}(?![A-Za-z0-9])/g;
const DE_ID_CARD =
  /(?<![A-Za-z0-9])[CFGHJKLMNPRTVWXYZ][CFGHJKLMNPRTVWXYZ0-9]{8}\d?(?![A-Za-z0-9])/g;
const PROVIDER_KEY = new RegExp(
  [
    'sk-(?:proj-|ant-(?:api\\d{2}-)?)?[A-Za-z0-9_-]{20,200}',
    'gh[pousr]_[A-Za-z0-9]{36,80}',
    'github_pat_[A-Za-z0-9_]{22,120}',
    'xox[abposr]-[A-Za-z0-9-]{10,120}',
    'AKIA[0-9A-Z]{16}',
    'AIza[0-9A-Za-z_-]{35}',
    'glpat-[A-Za-z0-9_-]{20,80}'
  ]
    .map(source => `(?<![A-Za-z0-9_-])${source}(?![A-Za-z0-9_-])`)
    .join('|'),
  'g'
);
const PRIVATE_KEY = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g; // prettier-ignore

/**
 * The built-in patterns, by kind.
 *
 * @type {Readonly<Record<string, {maxMatchLength: number, scan: (text: string) => Array<{start: number, end: number}>}>>}
 */
export const BUILTIN_PATTERNS = Object.freeze({
  email: {
    maxMatchLength: 254,
    scan: text => scanWith(EMAIL, text)
  },
  phone: {
    maxMatchLength: 30,
    scan: text =>
      scanWith(PHONE, text, match => {
        // The candidate can run on into the next number ("030 1234567 / 0171
        // 7654321"): try the whole match, then each shorter prefix that ends
        // before a separator, longest first.
        const value = match[0];
        // Not the rest of a date or a decimal number ("01.02.2024").
        const before = match.input.slice(Math.max(0, match.index - 2), match.index);
        if (/\d[./,]$/.test(before)) return false;
        for (let end = value.length; end > 0; end--) {
          if (end < value.length && !/[ /-]/.test(value[end])) continue;
          const candidate = value.slice(0, end).trimEnd();
          if (!/\d$/.test(candidate)) continue;
          if (phoneValid(candidate))
            return { start: match.index, end: match.index + candidate.length };
        }
        return false;
      })
  },
  iban: {
    maxMatchLength: 42,
    scan: text =>
      scanWith(IBAN, text, match => {
        const length = IBAN_LENGTHS[match[0].slice(0, 2)];
        if (!length) return false;
        // The candidate can run into the next upper-case word: cut it at the
        // country's length, counting characters without the spaces.
        let taken = 0;
        let end = match.index;
        for (const char of match[0]) {
          end += 1;
          if (char !== ' ') taken += 1;
          if (taken === length) break;
        }
        if (taken < length) return false;
        const compact = text.slice(match.index, end).replace(/ /g, '');
        // The IBAN must end there, not in the middle of a longer token.
        if (/[A-Za-z0-9]/.test(text[end] || '')) return false;
        return ibanChecksumValid(compact) ? { start: match.index, end } : false;
      })
  },
  creditCard: {
    maxMatchLength: 23,
    scan: text =>
      scanWith(CARD, text, match => {
        // The match can run on into an expiry date or a security code
        // ("4111 1111 1111 1111 123"): try the whole match, then each shorter
        // prefix that ends before a separator, longest first.
        const value = match[0];
        for (let end = value.length; end > 0; end--) {
          if (end < value.length && !/[ -]/.test(value[end])) continue;
          const digits = value.slice(0, end).replace(/\D/g, '');
          if (digits.length < 13) break;
          if (digits.length > 19) continue;
          if (/^(\d)\1+$/.test(digits)) continue;
          if (cardPrefixValid(digits) && luhnValid(digits)) {
            return { start: match.index, end: match.index + end };
          }
        }
        return false;
      })
  },
  deTaxId: {
    maxMatchLength: 14,
    scan: text => scanWith(DE_TAX_ID, text, match => deTaxIdValid(match[0].replace(/ /g, '')))
  },
  deSocialSecurity: {
    maxMatchLength: 15,
    scan: text => scanWith(DE_SOCIAL_SECURITY, text, match => deSocialSecurityValid(match[0]))
  },
  deHealthInsurance: {
    maxMatchLength: 10,
    scan: text => scanWith(DE_HEALTH_INSURANCE, text, match => deHealthInsuranceValid(match[0]))
  },
  deVatId: {
    maxMatchLength: 14,
    scan: text => scanWith(DE_VAT_ID, text, match => deVatIdValid(match[0]))
  },
  deIdCard: {
    maxMatchLength: 10,
    scan: text =>
      scanWith(DE_ID_CARD, text, match => {
        const value = match[0];
        // A letter and nine digits is a health insurance number first.
        if (value.length === 10 && deIdCardValid(value)) return true;
        if (value.length !== 9 || !/\d/.test(value)) return false;
        const before = match.input.slice(Math.max(0, match.index - 48), match.index);
        return ID_CARD_CONTEXT.test(before);
      })
  },
  providerKey: {
    maxMatchLength: 220,
    scan: text => scanWith(PROVIDER_KEY, text)
  },
  privateKey: {
    maxMatchLength: 48,
    scan: text => scanWith(PRIVATE_KEY, text)
  }
});
