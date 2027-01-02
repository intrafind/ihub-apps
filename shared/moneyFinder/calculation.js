// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A calculation that can be checked by somebody else.
 *
 * Every step is stored with its inputs, and every input says where it comes
 * from: a quote, a row of the payment export, an index table, or a rule. The
 * verifier (`verify.js`) works the steps out again with its own code.
 *
 * @module shared/moneyFinder/calculation
 */
import { add, cents, cmp, dec, div, mul, round, roundLike, str, sub } from './decimal.js';

export class Calculation {
  constructor() {
    this.steps = [];
  }

  /** @param {Object} source `{ evidence }`, `{ payment }`, `{ index, month }` or `{ rule }` */
  input(value, label, source, params) {
    return this.#push({ op: 'input', value: str(dec(value)), label, source, params });
  }

  #push(step) {
    const id = `s${this.steps.length + 1}`;
    this.steps.push({ id, ...step });
    return id;
  }

  value(id) {
    return this.steps[Number(id.slice(1)) - 1].value;
  }

  #op(op, args, label, params, compute) {
    const value = compute(...args.map(id => this.value(id)));
    return this.#push({ op, args, value: str(value), label, params });
  }

  sum(args, label, params) {
    return this.#op('sum', args, label, params, (...v) => cents(add(...v)));
  }

  minus(a, b, label, params) {
    return this.#op('minus', [a, b], label, params, (x, y) => sub(x, y));
  }

  /** a × b, to the cent. */
  times(a, b, label, params) {
    return this.#op('times', [a, b], label, params, (x, y) => cents(mul(x, y)));
  }

  /** a × b, exact: a quantity such as 2 × 0.003 is no amount of money. */
  product(a, b, label, params) {
    return this.#op('product', [a, b], label, params, (x, y) => str(mul(x, y)));
  }

  /** a % of b, to the cent. */
  percent(a, b, label, params) {
    return this.#op('percent', [a, b], label, params, (x, y) => cents(div(mul(x, y), 100, 8)));
  }

  /** a × b ÷ c, to the cent. */
  share(a, b, c, label, params) {
    return this.#op('share', [a, b, c], label, params, (x, y, z) => cents(div(mul(x, y), z, 8)));
  }

  /** a ÷ b, kept exact enough for a unit price. */
  per(a, b, label, params) {
    return this.#op('per', [a, b], label, params, (x, y) => trim(div(x, y, 8)));
  }

  /** price × (1 + percent%), as exact as the price is written. */
  raised(price, percent, label, params) {
    return this.#op('raised', [price, percent], label, params, (p, x) =>
      roundLike(p, mul(p, add(1, div(x, 100, 8))))
    );
  }

  /** price × (1 − share% + share% × index ÷ base), as exact as the price is written. */
  indexed(price, share, index, base, label, params) {
    return this.#op('indexed', [price, share, index, base], label, params, (p, s, i, b) => {
      const part = div(s, 100, 6);
      return roundLike(p, mul(p, add(sub(1, part), mul(part, div(i, b, 10)))));
    });
  }
}

/** Drop zeros at the end, so 0.12000000 reads 0.12. */
export function trim(value) {
  let x = dec(value);
  while (x.s > 2 && x.n % 10n === 0n) x = { n: x.n / 10n, s: x.s - 1 };
  return x;
}

export { cmp, round };
