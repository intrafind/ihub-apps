// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which payment settled which invoice.
 *
 * @module shared/moneyFinder/ledger
 */
import { add, cents, cmp, div, dec, max, min, mul, str, sub } from './decimal.js';
import { addDays } from './dates.js';
import { companyKey, mentions, numberKey } from './names.js';

const ZERO = dec(0);

/** Suppliers whose name is this name with words more or less: perhaps the same company. */
export function similarNames(supplier, suppliers) {
  const wordsOf = one => companyKey(one.name).split(' ').filter(Boolean);
  const holds = (long, short) =>
    short.some(word => word.length >= 6) && short.every(word => long.includes(word));
  const mine = wordsOf(supplier);
  return suppliers.filter(other => {
    const all = wordsOf(other);
    return other !== supplier && (holds(all, mine) || holds(mine, all));
  });
}

/** Suppliers are the same when the VAT id is, and otherwise when the name is. */
export function buildSuppliers(readings) {
  const byVat = new Map();
  const byName = new Map();
  const suppliers = [];
  for (const reading of readings) {
    const name = reading.supplier?.value;
    const vat = numberKey(reading.supplierVatId?.value);
    const key = companyKey(name);
    let supplier = (vat && byVat.get(vat)) || (key && byName.get(key));
    if (supplier && vat && supplier.vatId && supplier.vatId !== vat) supplier = byVat.get(vat);
    if (!supplier) {
      if (!key && !vat) continue;
      supplier = { id: `supplier-${suppliers.length + 1}`, name, vatId: vat || null, readings: [] };
      suppliers.push(supplier);
    }
    if (vat) {
      supplier.vatId ??= vat;
      byVat.set(vat, supplier);
    }
    if (key && !byName.has(key)) byName.set(key, supplier);
    supplier.readings.push(reading);
  }
  joinShortNames(suppliers, byName);
  return { suppliers, byName, orphans: adopt(readings, suppliers) };
}

/**
 * A letter head can hold only the first word of a name. The papers belong to
 * the longer name only when a contract number says so too: "Schneider" and
 * "Schneider Elektrotechnik" can be two companies.
 */
function joinShortNames(suppliers, byName) {
  const wordsOf = supplier => companyKey(supplier.name).split(' ').filter(Boolean);
  const contractsOf = supplier =>
    new Set(
      supplier.readings.map(r => numberKey(r.contractNumber?.value)).filter(key => key.length >= 4)
    );
  const joins = [];
  for (const short of suppliers.filter(supplier => !supplier.vatId)) {
    const words = wordsOf(short);
    if (!words.some(word => word.length >= 6)) continue;
    const numbers = contractsOf(short);
    const full = suppliers.filter(other => {
      const all = wordsOf(other);
      return other !== short && all.length > words.length && words.every(w => all.includes(w));
    });
    if (full.length === 1 && [...contractsOf(full[0])].some(number => numbers.has(number)))
      joins.push([short, full[0]]);
  }
  for (const [short, full] of joins) {
    // The longer name can itself be joined to a still longer one: then this one stays.
    if (joins.some(([other]) => other === full)) continue;
    full.readings.push(...short.readings);
    for (const [key, supplier] of byName) if (supplier === short) byName.set(key, full);
    suppliers.splice(suppliers.indexOf(short), 1);
  }
}

/**
 * Many amendments and letters name only the people who signed them. They
 * belong to the supplier whose contract they name by its number or its date.
 *
 * @returns {Object[]} papers that still belong to nobody
 */
function adopt(readings, suppliers) {
  const contracts = suppliers.flatMap(supplier =>
    supplier.readings.filter(r => r.kind === 'contract').map(contract => ({ supplier, contract }))
  );
  const ownerBy = (fact, of, key) => {
    if (!fact || !key(fact.value)) return null;
    const hits = contracts.filter(({ contract }) => key(contract[of]?.value) === key(fact.value));
    return new Set(hits.map(hit => hit.supplier)).size === 1 ? hits[0].supplier : null;
  };
  const same = value => value;
  return readings
    .filter(r => !companyKey(r.supplier?.value) && !numberKey(r.supplierVatId?.value))
    .filter(reading => {
      const supplier =
        ownerBy(reading.contractNumber, 'contractNumber', numberKey) ??
        ownerBy(reading.contractDate, 'date', same);
      supplier?.readings.push(reading);
      return !supplier;
    });
}

const grossOf = reading => reading.gross?.value;
const equal = (a, b) => cmp(a, b) === 0;
const nearlyEqual = (a, b) => cmp(sub(a, b), '-0.01') >= 0 && cmp(sub(a, b), '0.01') <= 0;

/** The letters and digits of a number, as a pattern: `RE-24-0815` is `A-9-9`. */
const shapeOf = text => text.replace(/\p{L}+/gu, 'A').replace(/\d+/g, '9');

/** Words of a payment text that look like an invoice number of this supplier, but are none we have. */
function unknownNumbers(reference, known) {
  const shapes = new Set(known.map(number => shapeOf(number.toUpperCase())));
  const keys = known.map(numberKey);
  return String(reference ?? '')
    .toUpperCase()
    .split(/[\s,;+&]+/)
    .filter(word => /\d{3}/.test(word) && shapes.has(shapeOf(word)))
    .filter(word => !keys.includes(numberKey(word)));
}

/** Invoices whose number ends with a digit group of the text: "3407+3421". */
function byLastDigits(reference, invoices, amount) {
  const groups = String(reference ?? '').match(/\d{3,}/g) ?? [];
  const hits = invoices.filter(invoice => {
    const tail = /\d+$/.exec(numberKey(invoice.number?.value))?.[0];
    return (
      tail && groups.some(group => tail === group || (group.length >= 4 && tail.endsWith(group)))
    );
  });
  const sum = add(...hits.map(invoice => grossOf(invoice) ?? 0));
  return hits.length && nearlyEqual(sum, amount) ? hits : [];
}

/**
 * Join the payment export to the invoices of one supplier.
 *
 * A payment belongs to an invoice when its text names the invoice number. A
 * payment that names several invoices is shared out in their order; credit
 * notes it names are taken off. What names no number is matched by its amount,
 * and only where a single answer is possible.
 *
 * @param {Object} input
 * @param {(invoice: Object) => ({ percent: string, days: string, start: string | null } | null)}
 *   input.discountOf `start` is the day the discount days count from
 * @returns {{ accounts: Map<Object, Object>, unmatched: Object[] }}
 */
export function buildAccounts({ invoices, creditNotes, payments, discountOf }) {
  const accounts = new Map(
    invoices.map(invoice => [invoice, { invoice, out: [], in: [], credits: [], creditsUsed: [] }])
  );
  const creditOwner = new Map();
  const looseCredits = new Map();
  for (const credit of creditNotes) {
    const target = invoices.find(
      i => i.number && numberKey(i.number.value) === numberKey(credit.creditFor?.value)
    );
    if (!target) {
      looseCredits.set(credit, { credit, used: [] });
      continue;
    }
    accounts.get(target).credits.push(credit);
    creditOwner.set(credit, target);
  }

  const book = (payment, named, namedCredits, how) => {
    // Credit notes a payment names were taken off it: they are used up.
    const creditSum = add(...namedCredits.map(c => grossOf(c) ?? 0));
    for (const credit of namedCredits) {
      const owner = creditOwner.get(credit);
      if (owner) accounts.get(owner).creditsUsed.push({ credit, payment });
      else looseCredits.get(credit)?.used.push(payment);
    }
    let left = add(payment.amount, creditSum);
    named.forEach((invoice, i) => {
      const last = i === named.length - 1;
      const due = grossOf(invoice) ?? 0;
      let share = last ? left : min(left, due);
      if (!last && named.length > 1) {
        const discount = discountOf(invoice);
        // A shared payment that took the discount on every invoice.
        const all = add(...named.map(n => grossOf(n) ?? 0));
        if (discount && cmp(add(payment.amount, creditSum), all) < 0) {
          share = min(left, sub(due, cents(div(mul(due, discount.percent), 100, 8))));
        }
      }
      accounts.get(invoice).out.push({
        payment,
        amount: str(share),
        shared: named.length > 1,
        withCredits: namedCredits,
        how
      });
      left = sub(left, share);
    });
  };

  /** Money back for several invoices: shared out only when the sum says how. */
  const shareRefund = (payment, named) => {
    const mine = named.map(invoice => accounts.get(invoice));
    for (const account of mine) settle(account, discountOf(account.invoice));
    const refund = (account, amount, isShared) =>
      account.in.push({ payment, amount, shared: isShared });
    const only = mine.filter(a => grossOf(a.invoice) && equal(grossOf(a.invoice), payment.amount));
    for (const amountOf of [a => str(sub(a.paid, a.refunded)), a => a.excess ?? '0']) {
      const parts = mine.map(amountOf);
      if (parts.every(part => cmp(part, 0) > 0) && equal(add(...parts), payment.amount)) {
        mine.forEach((account, i) => refund(account, parts[i], true));
        return;
      }
    }
    if (only.length === 1) refund(only[0], payment.amount, false);
    else for (const account of mine) account.openRefund = payment;
  };

  const open = [];
  const shared = [];
  const sorted = [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
  for (const payment of sorted) {
    const named = invoices.filter(i => i.number && mentions(payment.reference, i.number.value));
    const namedCredits = creditNotes.filter(
      c => c.number && mentions(payment.reference, c.number.value)
    );
    if (payment.direction === 'in') {
      if (named.length > 1) {
        shared.push({ payment, named });
        continue;
      }
      const target = named[0] ?? creditOwner.get(namedCredits[0]);
      if (target) accounts.get(target).in.push({ payment, amount: payment.amount });
      else if (namedCredits[0]) looseCredits.get(namedCredits[0]).used.push(payment);
      else open.push(payment);
      continue;
    }
    if (named.length) book(payment, named, namedCredits, 'number');
    else open.push(payment);
  }

  for (const { payment, named } of shared) shareRefund(payment, named);

  const known = invoices.map(i => i.number?.value).filter(Boolean);
  const unmatched = [];
  const settleAll = () => {
    for (const account of accounts.values()) settle(account, discountOf(account.invoice));
  };
  const reduced = invoice => {
    const discount = discountOf(invoice);
    const gross = grossOf(invoice);
    return discount ? cents(sub(gross, div(mul(gross, discount.percent), 100, 8))) : gross;
  };
  for (const payment of open.filter(p => p.direction !== 'in')) {
    const digits = byLastDigits(payment.reference, invoices, payment.amount);
    const strange = unknownNumbers(payment.reference, known);
    // The oldest unpaid invoice with exactly this amount, with or without its discount.
    const unpaid = invoices
      .filter(i => grossOf(i) && !accounts.get(i).out.length && i.date?.value <= payment.date)
      .filter(i => equal(grossOf(i), payment.amount) || nearlyEqual(reduced(i), payment.amount))
      .sort((a, b) => a.date.value.localeCompare(b.date.value));
    if (digits.length) book(payment, digits, [], 'digits');
    else if (unpaid.length && !strange.length) book(payment, unpaid.slice(0, 1), [], 'amount');
    else unmatched.push({ ...payment, strange });
  }
  settleAll();

  // Money that came back without a number: it belongs to the one open amount it equals.
  for (const payment of open.filter(p => p.direction === 'in')) {
    const owed = [...accounts.values()].filter(
      a =>
        a.excess &&
        cmp(a.excess, 0) > 0 &&
        a.out.at(-1)?.payment.date <= payment.date &&
        (equal(a.excess, payment.amount) ||
          a.credits.some(credit => equal(grossOf(credit) ?? 0, payment.amount)))
    );
    const credit = [...looseCredits.values()].find(
      c => !c.used.length && grossOf(c.credit) && equal(grossOf(c.credit), payment.amount)
    );
    if (owed.length === 1) {
      owed[0].in.push({ payment, amount: payment.amount, how: 'amount' });
      settle(owed[0], discountOf(owed[0].invoice));
    } else if (credit) credit.used.push(payment);
    else unmatched.push(payment);
  }
  return { accounts, unmatched, looseCredits: [...looseCredits.values()] };
}

/** True when the credit note itself already takes the discount off. */
export const isReducedCredit = credit =>
  (credit.lines ?? []).some(line => line.net && cmp(line.net, 0) < 0);

/** What a credit note is worth on an invoice that was paid with a discount. */
function creditWorth(credit, discount) {
  const gross = grossOf(credit) ?? 0;
  if (isReducedCredit(credit)) return gross;
  return sub(gross, cents(div(mul(gross, discount.percent), 100, 8)));
}

/** What was owed, what was paid, and what is left over. */
function settle(account, discount) {
  const gross = grossOf(account.invoice);
  account.paid = cents(add(...account.out.map(p => p.amount)));
  account.refunded = cents(add(...account.in.map(p => p.amount)));
  if (!gross) return;
  const credits = add(...account.credits.map(c => grossOf(c) ?? 0));
  const used = add(...account.creditsUsed.map(({ credit }) => grossOf(credit) ?? 0));
  account.openCredit = str(max(ZERO, sub(credits, used)));
  account.owed = str(sub(gross, account.openCredit));

  const first = account.out[0];
  if (discount && first) {
    account.discountUntil = discount.start ? addDays(discount.start, Number(discount.days)) : null;
    const reduced = cents(sub(gross, div(mul(gross, discount.percent), 100, 8)));
    account.inTime = Boolean(account.discountUntil) && first.payment.date <= account.discountUntil;
    // The discount was taken off when the first payment is the reduced amount, a cent either way.
    // Taken too late, or nobody knows from which day: the full amount is owed.
    account.discountDeducted = nearlyEqual(first.amount, reduced);
    account.discountTaken = account.discountDeducted && account.inTime;
    if (account.discountTaken) {
      // A credit on an invoice paid with a discount is worth that much less.
      const worth = add(
        ...account.credits
          .filter(credit => !account.creditsUsed.some(used => used.credit === credit))
          .map(credit => creditWorth(credit, discount))
      );
      account.owed = str(sub(first.amount, worth));
    }
  }
  account.excess = str(sub(sub(account.paid, account.refunded), account.owed));
}
