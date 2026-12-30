// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which supplier a payment went to.
 *
 * A payment export shortens names, writes "ue" for "ü" and mixes up legal
 * forms. A name that is not the supplier's own needs a second sign: the same
 * bank account, an invoice number, or an amount of one of its invoices.
 *
 * @module shared/moneyFinder/payees
 */
import { cents, div, mul } from './decimal.js';
import { companyKey, mentions, numberKey } from './names.js';

const FOLDED = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
const fold = text =>
  companyKey(text)
    .replace(/[äöüß]/g, letter => FOLDED[letter])
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
const accountKey = account => numberKey(account);
const invoicesOf = supplier => supplier.readings.filter(r => r.kind === 'invoice');

/**
 * A payment to an unknown name still belongs to a supplier whose invoice
 * number it names. The keys are worked out once: an export can hold 100,000
 * payments to other suppliers.
 */
function byInvoiceNumber(suppliers) {
  const invoices = suppliers.flatMap(supplier =>
    invoicesOf(supplier)
      .filter(r => r.number)
      .map(r => ({ supplier, number: r.number.value, key: numberKey(r.number.value) }))
      .filter(({ key }) => key.length >= 6)
  );
  return row => {
    const text = numberKey(row.reference);
    const hits = new Set(
      invoices
        .filter(({ key, number }) => text.includes(key) && mentions(row.reference, number))
        .map(({ supplier }) => supplier)
    );
    return hits.size === 1 ? [...hits][0] : null;
  };
}

/** Suppliers that share a word with the payee which no other supplier has. */
function byWord(suppliers) {
  const owners = new Map();
  for (const supplier of suppliers) {
    for (const word of new Set(fold(supplier.name).split(' ')))
      if (word.length >= 5) owners.set(word, [...(owners.get(word) ?? []), supplier]);
  }
  const amounts = new Map(
    suppliers.map(supplier => [
      supplier,
      new Set(
        invoicesOf(supplier).flatMap(invoice => {
          const gross = invoice.gross?.value;
          if (!gross) return [];
          const percent = invoice.cashDiscount?.percent;
          return percent
            ? [cents(gross), cents(div(mul(gross, 100 - Number(percent)), 100, 8))]
            : [cents(gross)];
        })
      )
    ])
  );
  return row => {
    const hits = new Set(
      fold(row.supplier)
        .split(' ')
        .map(word => owners.get(word))
        .filter(found => found?.length === 1)
        .map(([supplier]) => supplier)
    );
    if (hits.size !== 1) return null;
    const [supplier] = hits;
    return amounts.get(supplier).has(cents(row.amount)) ? supplier : null;
  };
}

/**
 * @param {Object[]} rows
 * @param {Object[]} suppliers
 * @param {Map<string, Object>} byName suppliers by `companyKey`
 * @returns {{ paymentsOf: Map<Object, Object[]>, strays: Object[] }}
 */
export function assignPayments(rows, suppliers, byName) {
  const byFold = new Map();
  const names = suppliers.map(({ name }) => companyKey(name));
  // Two suppliers of one name, such as with two VAT ids: the name does not say which is paid.
  const isShared = key => names.indexOf(key) !== names.lastIndexOf(key);
  for (const supplier of suppliers) {
    const key = fold(supplier.name);
    byFold.set(key, byFold.has(key) ? null : supplier);
  }
  const byNumber = byInvoiceNumber(suppliers);
  const similar = byWord(suppliers);
  const owner = new Map();
  const accounts = new Map();
  for (const row of rows) {
    const supplier =
      (isShared(companyKey(row.supplier)) ? null : byName.get(companyKey(row.supplier))) ??
      byFold.get(fold(row.supplier)) ??
      byNumber(row) ??
      similar(row);
    if (!supplier) continue;
    owner.set(row, supplier);
    const key = accountKey(row.account);
    // An account two suppliers share, such as a factoring bank's, proves nothing.
    if (key.length >= 8)
      accounts.set(
        key,
        (accounts.has(key) ? accounts.get(key) : supplier) === supplier ? supplier : null
      );
  }
  const paymentsOf = new Map(suppliers.map(supplier => [supplier, []]));
  const strays = [];
  for (const row of rows) {
    const supplier = owner.get(row) ?? accounts.get(accountKey(row.account));
    if (supplier) paymentsOf.get(supplier).push(row);
    else strays.push(row);
  }
  return { paymentsOf, strays };
}
