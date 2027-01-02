// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The second opinion on a finding.
 *
 * It opens every quote in its document, looks every input up at its source
 * and works every step out again. It shares no arithmetic with the code that
 * made the finding: numbers here are fractions of whole numbers.
 *
 * @module shared/moneyFinder/verify
 */
import { holdsNumber, locate } from './quotes.js';

/** `[numerator, denominator]` of a plain decimal text. */
function fraction(text) {
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(text));
  if (!match) throw new Error(`not a number: ${text}`);
  const places = match[3] ?? '';
  const value = BigInt(match[2] + places);
  return [match[1] ? -value : value, 10n ** BigInt(places.length)];
}

const plus = ([a, b], [c, d]) => [a * d + c * b, b * d];
const negative = ([a, b]) => [-a, b];
const times = ([a, b], [c, d]) => [a * c, b * d];
const over = ([a, b], [c, d]) => (c < 0n ? [-a * d, b * -c] : [a * d, b * c]);
const HUNDRED = [100n, 1n];

/** A new unit price is as exact as the old one is written, and has four places below 1. */
const unitStep = price => {
  const written = (String(price).split('.')[1] ?? '').length;
  const least = /^0*(\.|$)/.test(String(price)) ? 4 : 2;
  return `0.${'1'.padStart(Math.max(written, least), '0')}`;
};

/** Is `written` the exact result to within half of `step`? */
function near(exact, written, step) {
  const [p, q] = plus(exact, negative(fraction(written)));
  const distance = p < 0n ? -p : p;
  const [sp, sq] = fraction(step);
  return distance * sq * 2n <= sp * q;
}

const HALF_CENT = '0.01';
const TINY = '0.00000001';

const RULES = {
  sum: args => [args.reduce(plus, [0n, 1n]), HALF_CENT],
  minus: ([a, b]) => [plus(a, negative(b)), '0'],
  times: ([a, b]) => [times(a, b), HALF_CENT],
  product: ([a, b]) => [times(a, b), '0'],
  percent: ([a, b]) => [over(times(a, b), HUNDRED), HALF_CENT],
  share: ([a, b, c]) => [over(times(a, b), c), HALF_CENT],
  per: ([a, b]) => [over(a, b), TINY],
  raised: ([price, percent], [written]) => [
    times(price, plus([1n, 1n], over(percent, HUNDRED))),
    unitStep(written)
  ],
  indexed: ([price, share, index, base], [written]) => {
    const part = over(share, HUNDRED);
    const factor = plus(plus([1n, 1n], negative(part)), times(part, over(index, base)));
    return [times(price, factor), unitStep(written)];
  }
};

const dayNumber = date =>
  Date.UTC(...date.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0))) / 86_400_000;

function sourceProblem(step, finding, { payments, indexes }) {
  const { source } = step;
  if (!source) return 'no_source';
  if (source.evidence !== undefined) {
    const evidence = finding.evidence[source.evidence];
    return evidence && holdsNumber(evidence.quote, step.value) ? null : 'number_not_in_quote';
  }
  if (source.payment !== undefined) {
    const row = payments.rows.find(r => r.row === source.payment);
    if (!row) return 'payment_not_found';
    if (step.label === 'payment_share') {
      const [a, b] = plus(fraction(row.amount), negative(fraction(step.value)));
      return a * b >= 0n || step.value === row.amount ? null : 'payment_differs';
    }
    return near(fraction(row.amount), step.value, '0') ? null : 'payment_differs';
  }
  if (source.index !== undefined) {
    const value = indexes.find(i => i.id === source.index)?.values[source.month];
    return value !== undefined && near(fraction(value), step.value, '0') ? null : 'index_differs';
  }
  if (source.rule === 'days') {
    const days = dayNumber(source.to) - dayNumber(source.from) + 1;
    return days === Number(step.value) ? null : 'days_differ';
  }
  if (source.rule === 'months') {
    const month = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
    const whole = source.from.endsWith('-01') && new Date(`${source.to}T00:00:00Z`);
    const lastDay = whole && new Date(whole.getTime() + 86_400_000).getUTCDate() === 1;
    return lastDay && month(source.to) - month(source.from) + 1 === Number(step.value)
      ? null
      : 'months_differ';
  }
  if (source.rule === 'conversion')
    return ['10', '12', '60', '100', '1000'].includes(step.value) ? null : 'rule_differs';
  const fixed = { percent: '100', whole_price: '100', no_vat: '0', cents: '100' }[source.rule];
  if (fixed) return near(fraction(fixed), step.value, '0') ? null : 'rule_differs';
  return source.rule === 'other_claim' ? null : 'no_source';
}

/**
 * @returns {{ ok: boolean, quotes: Array<{ ok: boolean, place: Object | null }>,
 *   steps: Array<{ id: string, ok: boolean, problem: string | null }> }}
 */
export function verifyFinding(finding, { documents, payments, indexes = [] }) {
  const quotes = finding.evidence.map(evidence => {
    const place = locate(
      documents.find(d => d.id === evidence.doc),
      evidence
    );
    return { ok: Boolean(place), place };
  });
  const known = new Map();
  const steps = finding.calculation.map(step => {
    let problem = null;
    try {
      if (step.op === 'input') problem = sourceProblem(step, finding, { payments, indexes });
      else {
        const [exact, precision] = RULES[step.op](
          step.args.map(id => known.get(id)),
          step.args.map(id => finding.calculation.find(s => s.id === id)?.value)
        );
        if (!near(exact, step.value, precision)) problem = 'result_differs';
      }
      known.set(step.id, fraction(step.value));
    } catch (error) {
      problem = error.message;
    }
    return { id: step.id, ok: !problem, problem };
  });
  const values = finding.calculation.map(step => step.value);
  const { net, vat, gross, worth } = finding.amount;
  const total = plus(plus(fraction(net), fraction(vat)), negative(fraction(gross)));
  const amounts =
    [net, gross, worth].every(v => values.some(w => near(fraction(v), w, '0'))) && total[0] === 0n;
  return {
    ok: amounts && quotes.every(q => q.ok) && steps.every(s => s.ok),
    amounts,
    quotes,
    steps
  };
}
