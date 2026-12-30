// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which agreement was valid on which day.
 *
 * Amendments, price lists and terminations override each other. This module
 * answers one question for one item and one day: what was the agreed price,
 * and why that one. When two documents contradict each other and neither says
 * which one wins, the answer is `unclear`, and nothing is claimed.
 *
 * @module shared/moneyFinder/timeline
 */
import { cmp, dec, div, mul, round, roundLike, sub, add, str } from './decimal.js';
import { itemKey, numberKey } from './names.js';

const FIRST_DAY = '0000-01-01';

export const documentDate = reading =>
  reading.date?.value ?? reading.effectiveFrom?.value ?? FIRST_DAY;
const startOf = reading => reading.effectiveFrom?.value ?? documentDate(reading);

/**
 * Put every agreement paper to its contract: by the contract's number, by the
 * link a reader proposed (`match.js`), by the contract's date, or because there
 * is only one contract.
 *
 * @returns {{ agreements: Object[], loose: Object[] }} `loose`: papers whose contract is not clear
 */
export function buildAgreements(readings) {
  const mains = readings.filter(reading => reading.kind === 'contract');
  const numberOf = reading => numberKey(reading.contractNumber?.value);
  /** Several papers can carry the number of one contract: the first one stands for all. */
  const rootOf = main => mains.find(m => numberOf(m) && numberOf(m) === numberOf(main)) ?? main;
  const only = new Set(mains.map(rootOf)).size === 1 ? rootOf(mains[0]) : null;
  const home = reading => {
    if (mains.includes(reading)) return rootOf(reading);
    const number = numberOf(reading);
    const numbered = number && mains.find(main => numberOf(main) === number);
    if (numbered) return rootOf(numbered);
    const linked = mains.find(main => main.doc === reading.contractDoc);
    if (linked) return rootOf(linked);
    const dated = reading.contractDate
      ? mains.filter(main => main.date?.value === reading.contractDate.value)
      : [];
    if (dated.length === 1) return rootOf(dated[0]);
    if (number) return number;
    return only;
  };
  const groups = new Map();
  const loose = [];
  for (const reading of readings) {
    const key = home(reading);
    if (key) groups.set(key, [...(groups.get(key) ?? []), reading]);
    else loose.push(reading);
  }
  // Papers without any contract, such as a price list alone, are the agreement themselves.
  if (loose.length && !mains.length) groups.set('without-number', loose.splice(0));
  const agreements = [...groups.values()].map((group, i) => {
    const number = group.find(r => r.contractNumber)?.contractNumber.value ?? null;
    return { key: `a${i + 1}`, number, numberKey: numberKey(number), ...buildAgreement(group) };
  });
  return { agreements, loose };
}

/** All the documents of one contract, oldest first. */
function buildAgreement(readings) {
  const documents = [...readings].sort((a, b) => documentDate(a).localeCompare(documentDate(b)));
  const capHolder = documents.find(r => r.priceCap && r.agreed?.value !== false);
  /**
   * A paper that was never accepted changes nothing. Where the supplier may
   * raise prices by a notice, a price list nobody signed is such a notice.
   */
  const isAgreed = reading =>
    reading.agreed?.value !== false &&
    !(capHolder && reading.kind === 'price_list' && reading.agreed?.value !== true);
  const agreed = documents.filter(isAgreed);
  return {
    documents,
    prices: agreed.flatMap(reading =>
      (reading.prices ?? []).map(price => ({
        ...price,
        reading,
        from: price.from ?? startOf(reading),
        signed: documentDate(reading)
      }))
    ),
    notAgreed: documents.filter(reading => !isAgreed(reading)),
    capHolder,
    priceDate: agreed.filter(r => r.priceDate).at(-1)?.priceDate,
    agreed
  };
}

const inScope = (reading, scopes) =>
  !reading.scope || scopes.some(scope => itemKey(scope) === itemKey(reading.scope.value));

/**
 * When the contract ended for a site or service, or null while it runs.
 *
 * @param {string[]} scopes the scope texts that mean this site or service
 */
export function endOf(agreement, scopes = []) {
  let end = null;
  for (const reading of agreement.agreed) {
    if (!inScope(reading, scopes)) continue;
    if (reading.endDate) end = { fact: reading.endDate, reading, reason: 'fixed_end' };
    if (reading.terminatedFor) end = { fact: reading.terminatedFor, reading, reason: 'terminated' };
    if (reading.extendedTo)
      end = { fact: reading.extendedTo, reading, reason: end?.reason ?? 'fixed_end' };
    if (reading.renews?.value === true || reading.terminationWithdrawn?.value === true) end = null;
  }
  return end;
}

/** Every end that is only for one site or service of the contract. */
export const scopedEnds = agreement =>
  agreement.agreed.filter(reading => reading.scope && reading.terminatedFor);

/**
 * Do these names mean the same item? By article number, by name, or by the
 * names a reader proposed for the invoice line (`agreedItems`, see `match.js`).
 */
export const sameItem = (term, line) => {
  if (term.sku && line.sku) return itemKey(term.sku) === itemKey(line.sku);
  const name = itemKey(term.item);
  return (
    name === itemKey(line.item) || (line.agreedItems ?? []).some(other => name === itemKey(other))
  );
};

const samePrice = (a, b) => cmp(mul(a.price, b.per ?? 1), mul(b.price, a.per ?? 1)) === 0;

/** The smallest quantity a price is for. "More than 400" starts just above 400. */
const stepOf = price => price.moreThan ?? price.minQuantity ?? 0;
const reaches = (quantity, price) =>
  price.moreThan ? cmp(quantity, price.moreThan) > 0 : cmp(quantity, price.minQuantity ?? 0) >= 0;

/**
 * The agreed price of an item on a day.
 *
 * @returns {{ status: 'none' } | { status: 'unclear', reason: string, terms: Object[] }
 *   | { status: 'ok', term: Object, replaced: Object[] }}
 */
export function priceOn(agreement, line, day, scopes = []) {
  const quantity = line.quantity ?? '1';
  const named = agreement.prices.filter(price => sameItem(price, line));
  const forItem = named.filter(price => inScope(price.reading, scopes));
  const runs = price => price.from <= day && (!price.to || day <= price.to);
  const elsewhere = named.filter(price => !forItem.includes(price) && runs(price));
  // Another price exists for one site only, and the invoice does not say its site.
  if (elsewhere.length && !scopes.length)
    return { status: 'unclear', reason: 'site_open', terms: elsewhere };
  if (forItem.length === 0) return { status: 'none' };
  let valid = forItem.filter(runs);

  // A document that says it replaces the earlier prices ends them from its first day.
  for (const reading of agreement.agreed) {
    if (reading.replacesEarlierPrices?.value !== true || !inScope(reading, scopes)) continue;
    if (startOf(reading) > day) continue;
    valid = valid.filter(
      price => price.reading === reading || price.signed > documentDate(reading)
    );
  }
  if (valid.length === 0) return { status: 'none' };

  const newest = [...valid].sort(
    (a, b) => a.from.localeCompare(b.from) || a.signed.localeCompare(b.signed)
  );
  const winner = newest.at(-1);
  const version = valid.filter(p => p.reading === winner.reading && p.from === winner.from);
  // Within one price list the highest quantity step reached counts.
  const steps = version
    .filter(price => reaches(quantity, price))
    .sort((a, b) => cmp(stepOf(a), stepOf(b)));
  const term = steps.at(-1);
  if (!term) return { status: 'unclear', reason: 'below_smallest_quantity', terms: version };

  const rival = valid.find(
    price =>
      price.reading !== term.reading &&
      !samePrice(price, term) &&
      reaches(quantity, price) &&
      ((price.from === term.from && price.signed === term.signed) || price.signed > term.signed)
  );
  if (rival) return { status: 'unclear', reason: 'two_prices', terms: [term, rival] };
  const sameStep = steps.filter(
    p => p !== term && cmp(stepOf(p), stepOf(term)) === 0 && !samePrice(p, term)
  );
  if (sameStep.length)
    return { status: 'unclear', reason: 'two_prices', terms: [term, ...sameStep] };
  return {
    status: 'ok',
    term,
    replaced: forItem.filter(p => p.reading !== term.reading && p.from <= day)
  };
}

/**
 * The newest price the supplier announced without the buyer's signature.
 *
 * @returns {{ reading: Object, price: Object } | undefined}
 */
export const noticeOn = (agreement, line, day) =>
  agreement.notAgreed
    .flatMap(reading => (reading.prices ?? []).map(price => ({ reading, price })))
    .filter(
      ({ reading, price }) => sameItem(price, line) && (price.from ?? startOf(reading)) <= day
    )
    .at(-1);

const monthOf = (year, month) => `${year}-${String(month).padStart(2, '0')}`;

/**
 * The index adjustments of one price up to a day.
 *
 * On each review day the index of the reference month is compared with the
 * starting level, with the level of the last change, or with the same month a
 * year before, whatever the clause says. Below the threshold nothing changes.
 *
 * @returns {{ status: 'none' | 'ok' | 'unclear', reason?: string, clause?: Object,
 *   steps?: Array<{ effective: string, month: string, value: string, before: string,
 *   beforeMonth: string | null, change: string }> }} `steps`: what the price moves by, in order
 */
function seriesOf(indexes, name) {
  const key = itemKey(name);
  const exact = indexes.find(index => itemKey(index.name) === key);
  if (exact || key.length < 8) return exact;
  const close = indexes.filter(index => {
    const other = itemKey(index.name);
    return other.length >= 8 && (other.includes(key) || key.includes(other));
  });
  return close.length === 1 ? close[0] : undefined;
}

export function indexOn(agreement, indexes, line, term, day) {
  const holder = agreement.agreed
    .filter(reading => reading.indexClause && startOf(reading) <= day)
    .at(-1);
  if (!holder) return { status: 'none' };
  const clause = holder.indexClause;
  // A clause can be for one item only, such as the maintenance but not the hourly rate.
  if (clause.item && !sameItem({ item: clause.item }, line) && !sameItem(term, clause))
    return { status: 'none' };
  const unclear = (reason, rest) => ({ status: 'unclear', reason, clause, holder, ...rest });
  const yearly = clause.compare === 'year_before';
  const newer = term.reading !== holder && term.signed > documentDate(holder);
  // A price agreed after the clause starts from another level than the clause's base.
  if (newer && !yearly) return unclear('price_newer_than_index_base');
  const series = seriesOf(indexes, clause.index);
  if (!series) return unclear('index_not_available');

  const reviews = clause.reviews ?? [clause];
  const baseMonth = clause.baseValue ? null : (clause.baseMonth ?? null);
  const base = clause.baseValue ?? series.values[baseMonth];
  if (
    !reviews.length ||
    reviews.some(r => !r.adjustMonth || !r.referenceMonth) ||
    (!base && !yearly)
  )
    return unclear(baseMonth ? 'index_month_missing' : 'terms_incomplete');

  const start = newer ? term.from : startOf(holder);
  const days = [];
  for (let year = Number(start.slice(0, 4)); year <= Number(day.slice(0, 4)); year++) {
    for (const { adjustMonth, referenceMonth } of reviews) {
      const effective = `${monthOf(year, adjustMonth)}-01`;
      if (effective <= start || effective > day) continue;
      if (clause.firstReview && effective.slice(0, 7) < clause.firstReview) continue;
      const of = Number(referenceMonth) >= Number(adjustMonth) ? year - 1 : year;
      days.push({ effective, of, referenceMonth });
    }
  }
  days.sort((a, b) => a.effective.localeCompare(b.effective));

  let steps = [];
  let level = { value: base, month: baseMonth };
  for (const { effective, of, referenceMonth } of days) {
    const month = monthOf(of, referenceMonth);
    const before = yearly
      ? {
          month: monthOf(of - 1, referenceMonth),
          value: series.values[monthOf(of - 1, referenceMonth)]
        }
      : level;
    const value = series.values[month];
    if (value === undefined || before.value === undefined)
      return unclear('index_month_missing', { month });
    const change = mul(sub(div(value, before.value, 10), 1), 100);
    const size = change.n < 0n ? mul(change, -1) : change;
    const counts =
      change.n !== 0n &&
      cmp(size, clause.thresholdPercent ?? 0) >= 0 &&
      !(clause.direction === 'up' && change.n < 0n) &&
      !(clause.direction === 'down' && change.n > 0n);
    if (!counts) {
      // After a change, a level close to the start again: the clause does not say what counts.
      if (clause.compare === 'base' && steps.length)
        return unclear('back_near_the_start', { month });
      continue;
    }
    const step = {
      effective,
      month,
      value,
      before: str(dec(before.value)),
      beforeMonth: before.month,
      change: str(round(change, 2))
    };
    if (clause.compare === 'base') steps = [step];
    else {
      steps.push(step);
      level = { value, month };
    }
  }
  // Steps that follow each other can also be read as one step from the first level to the last.
  // With a share of the price the two differ: the higher price is the smaller, safer claim.
  if (steps.length > 1 && !yearly) {
    const last = steps.at(-1);
    const [{ before, beforeMonth }] = steps;
    const one = [
      {
        ...last,
        before,
        beforeMonth,
        change: str(round(mul(sub(div(last.value, before, 10), 1), 100), 2))
      }
    ];
    const priceAfter = some => indexedPrice('1000000.00', { clause, steps: some });
    if (cmp(priceAfter(one), priceAfter(steps)) >= 0) steps = one;
  }
  return { status: 'ok', clause, holder, series, steps };
}

/** The price after the index steps: only the share of the price the clause names moves. */
export function indexedPrice(price, { clause, steps }) {
  const share = div(clause.sharePercent ?? 100, 100, 6);
  return steps.reduce(
    (now, step) => {
      const factor = add(sub(1, share), mul(share, div(step.value, step.before, 10)));
      return roundLike(now, mul(now, factor));
    },
    str(dec(price))
  );
}
