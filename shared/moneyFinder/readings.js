// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a reader (a model, or the parser of an e-invoice) says a document holds,
 * checked against the document before anything is calculated from it.
 *
 * Every fact is `{ value, quote, page }`. A fact stays only when its quote
 * stands in the document word for word and, for a number or a date, when the
 * quote holds that number or date. What fails is dropped and reported, so a
 * reading mistake becomes a question for a person and never a claim.
 *
 * @module shared/moneyFinder/readings
 */
import { cmp, cents, div, isDecimal, mul, str, sub, add } from './decimal.js';
import { isDate } from './dates.js';
import { companyKey, holdsWhole } from './names.js';
import { datesIn, datesInYear, holdsNegative, holdsNumber, locate, monthsIn } from './quotes.js';

/** Documents that say what was agreed. */
export const AGREEMENT_KINDS = ['contract', 'amendment', 'price_list', 'termination'];
/** Documents that say what was charged. */
export const BILLING_KINDS = ['invoice', 'credit_note'];

const NUMBER_FACTS = new Set([
  'net',
  'vat',
  'gross',
  'vatRate',
  'percent',
  'days',
  'threshold',
  'baseValue',
  'thresholdPercent',
  'sharePercent',
  'price',
  'quantity',
  'per',
  'times',
  'minQuantity',
  'moreThan',
  'paymentDays'
]);
const DATE_FACTS = new Set([
  'date',
  'effectiveFrom',
  'contractDate',
  'endDate',
  'terminatedFor',
  'extendedTo',
  'orderDate',
  'deliveryDate',
  'from',
  'to',
  'periodFrom',
  'periodTo'
]);

/** Numbers that say which paper or article is meant. */
const NAME_FACTS = new Set([
  'number',
  'contractNumber',
  'creditFor',
  'replaces',
  'orderNumber',
  'deliveryNote',
  'supplierVatId',
  'sku'
]);
/** One value with its quote. Everything else with a quote is a group of values. */
const isSingle = name =>
  name === 'supplier' || [NUMBER_FACTS, DATE_FACTS, NAME_FACTS].some(set => set.has(name));
const holdsCompany = (quote, value) => {
  const words = companyKey(quote).split(' ');
  return companyKey(value)
    .split(' ')
    .every(word => words.includes(word));
};

/** Facts whose value may differ from the words of the quote, such as yes/no. */
const isFact = value => value && typeof value === 'object' && 'value' in value && 'quote' in value;

function factProblem(document, name, fact) {
  if (!locate(document, fact)) return 'quote_not_found';
  if (NUMBER_FACTS.has(name)) {
    if (!isDecimal(fact.value)) return 'not_a_number';
    if (!holdsNumber(fact.quote, fact.value)) return 'number_not_in_quote';
    if (isNegative(fact.value) && !holdsNegative(fact.quote, fact.value))
      return 'sign_not_in_quote';
  }
  if (NAME_FACTS.has(name) && !holdsWhole(fact.quote, fact.value)) return 'name_not_in_quote';
  if (name === 'supplier' && !holdsCompany(fact.quote, fact.value)) return 'name_not_in_quote';
  if (DATE_FACTS.has(name)) {
    if (!isDate(fact.value)) return 'not_a_date';
    if (!datesIn(fact.quote).includes(fact.value)) return 'date_not_in_quote';
  }
  return null;
}

const isNegative = value => isDecimal(value) && cmp(value, 0) < 0;
const isPositive = value => isDecimal(value) && cmp(value, 0) > 0;

/** A price in cents is a price for 100 units in euros: `5.80 ct` is `5.80` per 100. */
function inEuros(group, quote) {
  const cents = /(?:\bct\b|\bcents?\b|¢)/i.test(quote);
  if (!cents || !group.price || !isPositive(group.per ?? 1)) return group;
  // Some readers write the 100 themselves.
  if (group.currency !== 'ct' && String(group.per) === '100') return { ...group, cents: true };
  if (group.currency !== 'ct') return group;
  return { ...group, currency: 'EUR', cents: true, per: str(mul(group.per ?? 1, 100)) };
}

const lineTotal = ({ price, quantity, times, per }) =>
  cents(div(mul(price, quantity, times ?? 1), per ?? 1, 6));

/** "3 months at 4,850.00 each" shows no total: it is worked out, and the invoice total proves it. */
function withTotal(line) {
  const { price, quantity, net, quote } = line;
  if (![line.per ?? 1, line.times ?? 1].every(isPositive)) return line;
  if (![price, quantity, net].every(isDecimal) || holdsNumber(quote ?? '', net)) return line;
  const expected = lineTotal(line);
  return cmp(expected, net) === 0 ? { ...line, netWorkedOut: true } : line;
}

/**
 * The months of an index clause must stand in its quote. One that does not
 * leaves the clause without review days: it still says that the price can move,
 * so there is a question and no claim.
 */
function withProvenMonths(clause, report) {
  const months = monthsIn(clause.quote);
  const isProven = value => !value || months.has(Number(value));
  const isProvenMonth = value =>
    !value ||
    (isProven(String(value).slice(5, 7)) &&
      clause.quote.replace(/(?<=\d)O/g, '0').includes(String(value).slice(0, 4)));
  const reviews = Array.isArray(clause.reviews) ? clause.reviews : [clause];
  if (
    [clause.baseMonth, clause.firstReview].every(isProvenMonth) &&
    reviews.every(r => isProven(r?.adjustMonth) && isProven(r?.referenceMonth))
  )
    return clause;
  report('indexClause', 'month_not_in_quote', clause.quote);
  const { adjustMonth: _adjust, referenceMonth: _reference, ...rest } = clause;
  return { ...rest, reviews: [] };
}

/** An amount of a credit note printed with a minus is the same credit. */
const positiveOf = value => (isNegative(value) ? str(mul(value, -1)) : value);
function withoutMinus(credit) {
  const total = credit.gross ?? credit.net;
  if (!total || !isNegative(total.value)) return credit;
  const turned = { ...credit };
  for (const name of ['net', 'vat', 'gross'])
    if (turned[name]) turned[name] = { ...turned[name], value: positiveOf(turned[name].value) };
  // On such a paper a line that takes something off the credit has no minus.
  turned.lines = credit.lines.map(line => {
    if (!isDecimal(line.net)) return line;
    const net = str(mul(line.net, -1));
    if (isNegative(line.quantity)) return { ...line, net, quantity: positiveOf(line.quantity) };
    return isDecimal(line.price)
      ? { ...line, net, price: str(mul(line.price, -1)) }
      : { ...line, net };
  });
  return turned;
}

/** Check a group whose fields share one quote, such as an invoice line. */
function groupProblem(document, group, { year, kind } = {}) {
  if (!locate(document, group)) return 'quote_not_found';
  const needed = { prices: ['price'], rebates: ['percent', 'threshold'] }[kind] ?? [];
  if (needed.some(name => !isDecimal(group[name]))) return 'not_a_number';
  for (const [name, value] of Object.entries(group)) {
    if (value === null || value === undefined || name === 'quote' || name === 'page') continue;
    if (['per', 'times'].includes(name) && !isPositive(value)) return 'not_a_number';
    // "per 1 piece" and "from 1 piece" are what a price means when it says nothing.
    if (name === 'per' && group.cents) continue;
    if (name === 'net' && group.netWorkedOut) continue;
    // "from" of a discount is the event the days count from, not a date.
    if (name === 'from' && ['invoice', 'delivery'].includes(value)) continue;
    if ((name === 'per' || name === 'minQuantity') && isDecimal(value) && cmp(value, 1) <= 0)
      continue;
    if (NUMBER_FACTS.has(name)) {
      if (!isDecimal(value)) return 'not_a_number';
      if (!holdsNumber(group.quote, value)) return 'number_not_in_quote';
      if (isNegative(value) && !holdsNegative(group.quote, value)) return 'sign_not_in_quote';
    }
    if (DATE_FACTS.has(name)) {
      if (!isDate(value)) return 'not_a_date';
      // "for May" on an invoice of 2024 is May 2024.
      const near = year && Math.abs(Number(value.slice(0, 4)) - year) <= 1;
      const dates = near ? datesInYear(group.quote, value.slice(0, 4)) : datesIn(group.quote);
      if (![...dates].includes(value)) return 'date_not_in_quote';
    }
  }
  return null;
}

/**
 * @param {{ id: string, pages: string[] }} document
 * @param {Object} reading
 * @returns {{ reading: Object, problems: Array<{ doc: string, field: string, code: string, quote?: string }> }}
 */
export function checkReading(document, reading) {
  const problems = [];
  const clean = { doc: document.id, kind: reading.kind, title: document.title };
  // Only a proven invoice date can say which year "for May" means.
  const { date } = reading;
  const dated = isFact(date) && date.value !== null && !factProblem(document, 'date', date);
  const report = (field, code, quote) => problems.push({ doc: document.id, field, code, quote });

  for (const [name, value] of Object.entries(reading)) {
    if (['doc', 'kind', 'title'].includes(name) || value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      clean[name] = value
        .map(group => inEuros(group ?? {}, group?.quote ?? ''))
        .map(group => (name === 'lines' ? withTotal(group) : group))
        .filter((group, i) => {
          const problem = groupProblem(document, group, { kind: name });
          if (problem) report(`${name}.${i + 1}`, problem, group.quote);
          return !problem;
        })
        // An article number from another line is left out, the line itself is right.
        .map((group, i) => {
          const wrong = ['sku', 'deliveryNote'].filter(
            field => group[field] && !holdsWhole(group.quote, group[field])
          );
          if (!wrong.length) return group;
          report(`${name}.${i + 1}`, 'name_not_in_quote', group.quote);
          return Object.fromEntries(Object.entries(group).filter(([key]) => !wrong.includes(key)));
        })
        // "2 passes of 8,400 m²" is one quantity for everything that follows.
        .map(group => {
          if (!group.times || !group.quantity) return group;
          return {
            ...group,
            quantity: str(mul(group.quantity, group.times)),
            counted: group.times
          };
        });
    } else if (isFact(value)) {
      if (value.value === null) continue;
      const problem = factProblem(document, name, value);
      if (problem) report(name, problem, value.quote);
      else clean[name] = value;
    } else if (typeof value === 'object' && 'quote' in value && !isSingle(name)) {
      const year = name === 'period' && dated && Number(date.value.slice(0, 4));
      const problem = groupProblem(document, value, { year });
      if (problem) report(name, problem, value.quote);
      else clean[name] = name === 'indexClause' ? withProvenMonths(value, report) : value;
    } else {
      report(name, 'no_quote');
    }
  }

  if (BILLING_KINDS.includes(clean.kind)) {
    const lines = clean.lines ?? [];
    clean.lines = lines.filter((line, i) => {
      if (!line.price || !line.quantity || !line.net) return true;
      const expected = lineTotal({ ...line, times: 1 });
      if (cmp(expected, line.net) === 0) return true;
      report(`lines.${i + 1}`, 'line_does_not_add_up', line.quote);
      return false;
    });
    clean.complete =
      clean.lines.length === (reading.lines ?? []).length &&
      Boolean(clean.net) &&
      cmp(cents(add(...clean.lines.map(line => line.net ?? '0'))), clean.net.value) === 0;
    if (!clean.complete && clean.net) report('net', 'lines_do_not_add_up', clean.net.quote);
    if (clean.net && clean.vat && clean.gross) {
      const total = add(clean.net.value, clean.vat.value);
      if (cmp(sub(total, clean.gross.value), 0) !== 0) {
        report('gross', 'total_does_not_add_up', clean.gross.quote);
        clean.complete = false;
      }
    }
  }
  return { reading: clean.kind === 'credit_note' ? withoutMinus(clean) : clean, problems };
}
