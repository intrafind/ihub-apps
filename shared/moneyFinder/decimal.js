// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Exact decimal numbers for money.
 *
 * A claim that is one cent off costs a supplier's trust, and floating point
 * cannot hold 0.1. A number is an integer and a count of decimal places.
 *
 * @module shared/moneyFinder/decimal
 */

const PLAIN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/**
 * @typedef {{ n: bigint, s: number }} Decimal `n / 10^s`
 */

/**
 * @param {string|number|Decimal} value a plain number such as `-1234.50`
 * @returns {Decimal}
 */
export function dec(value) {
  if (value && typeof value === 'object' && typeof value.n === 'bigint') return value;
  const match = PLAIN.exec(String(value).trim());
  if (!match) throw new Error('Not a plain decimal number');
  const n = BigInt(match[2] + (match[3] ?? ''));
  return { n: match[1] === '-' ? -n : n, s: match[3]?.length ?? 0 };
}

/** True when `value` can be read by {@link dec}. */
export function isDecimal(value) {
  return (
    (typeof value === 'string' || typeof value === 'number') && PLAIN.test(String(value).trim())
  );
}

function align(a, b) {
  const x = dec(a);
  const y = dec(b);
  const s = Math.max(x.s, y.s);
  return [x.n * 10n ** BigInt(s - x.s), y.n * 10n ** BigInt(s - y.s), s];
}

export function add(...values) {
  return values.reduce(
    (sum, value) => {
      const [x, y, s] = align(sum, value);
      return { n: x + y, s };
    },
    { n: 0n, s: 0 }
  );
}

/** The sum of a list of any length: a call takes only so many arguments. */
export const sumOf = values => values.reduce((sum, value) => add(sum, value), dec('0'));

export function sub(a, b) {
  const [x, y, s] = align(a, b);
  return { n: x - y, s };
}

export function mul(...values) {
  return values.reduce(
    (product, value) => {
      const y = dec(value);
      return { n: product.n * y.n, s: product.s + y.s };
    },
    { n: 1n, s: 0 }
  );
}

/** Integer division, half away from zero: the rounding of German invoices. */
function divideHalfUp(n, d) {
  const negative = n < 0n !== d < 0n;
  const x = n < 0n ? -n : n;
  const y = d < 0n ? -d : d;
  const q = (x * 2n + y) / (y * 2n);
  return negative ? -q : q;
}

/** `a / b`, rounded to `places` decimal places. */
export function div(a, b, places = 10) {
  const x = dec(a);
  const y = dec(b);
  if (y.n === 0n) throw new Error('Division by zero');
  return {
    n: divideHalfUp(x.n * 10n ** BigInt(places + y.s), y.n * 10n ** BigInt(x.s)),
    s: places
  };
}

export function round(a, places = 2) {
  const x = dec(a);
  if (x.s <= places) return { n: x.n * 10n ** BigInt(places - x.s), s: places };
  return { n: divideHalfUp(x.n, 10n ** BigInt(x.s - places)), s: places };
}

/** @returns {-1|0|1} */
export function cmp(a, b) {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export const max = (a, b) => (cmp(a, b) >= 0 ? dec(a) : dec(b));
export const min = (a, b) => (cmp(a, b) <= 0 ? dec(a) : dec(b));

/** A plain string such as `-1234.50`. */
export function str(a) {
  const { n, s } = dec(a);
  const digits = (n < 0n ? -n : n).toString().padStart(s + 1, '0');
  const text = s ? `${digits.slice(0, -s)}.${digits.slice(-s)}` : digits;
  return n < 0n ? `-${text}` : text;
}

/**
 * A unit price worked out from another one, as exact as that one is written:
 * 0.2845 per kWh keeps four places, also when the last ones are zeros. Below 1
 * a price has at least four, because a cent is a large part of it.
 */
export function roundLike(price, value) {
  const { s } = dec(price);
  return str(round(value, Math.max(s, cmp(price, 1) < 0 ? 4 : 2)));
}

/** Two decimal places, as a plain string. */
export const cents = a => str(round(a, 2));
