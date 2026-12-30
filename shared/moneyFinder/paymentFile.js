// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The payment export of a ledger or a bank as the rows `findMoney` takes.
 *
 * Money paid to a supplier is `out`, money that came back is `in`. A row that
 * cannot be read is counted and named by its line: a payment that is missing
 * here can hide a refund, so the report has to say so.
 *
 * @module shared/moneyFinder/paymentFile
 */
import { cents, isDecimal, sumOf } from './decimal.js';
import { TableError, dateReader, decodeTable, findTable, numberReader, titleKey } from './table.js';

/** Titles as {@link titleKey} writes them, the best one first. */
const COLUMNS = {
  date: [
    'zahldatum',
    'zahlungsdatum',
    'datumderzahlung',
    'bezahltam',
    'paymentdate',
    'datepaid',
    'paidon',
    'ausgleichsdatum',
    'clearingdate',
    'buchungsdatum',
    'buchungstag',
    'postingdate',
    'bookingdate',
    'valuta',
    'valutadatum',
    'wertstellung',
    'valuedate',
    'transactiondate',
    'datum',
    'date'
  ],
  supplier: [
    'lieferantenname',
    'lieferantname',
    'namelieferant',
    'namedeslieferanten',
    'kreditorenname',
    'kreditorname',
    'kreditorbezeichnung',
    'namekreditor',
    'suppliername',
    'vendorname',
    'nameofvendor',
    'nameofsupplier',
    'zahlungsempfaenger',
    'empfaenger',
    'empfaengername',
    'nameempfaenger',
    'beguenstigter',
    'beguenstigterzahlungspflichtiger',
    'payee',
    'payeename',
    'beneficiary',
    'beneficiaryname',
    'lieferant',
    'supplier',
    'vendor',
    'creditor',
    'kreditor',
    'name',
    'name1'
  ],
  account: [
    'kreditorennummer',
    'kreditornummer',
    'kreditorennr',
    'kreditornr',
    'kreditorenkonto',
    'lieferantennummer',
    'lieferantennr',
    'lieferantenkonto',
    'supplieraccount',
    'suppliernumber',
    'supplierno',
    'supplierid',
    'vendoraccount',
    'vendornumber',
    'vendorno',
    'vendorid',
    'konto',
    'account'
  ],
  reference: [
    'rechnungsnummer',
    'rechnungsnr',
    'rechnung',
    'invoicenumber',
    'invoiceno',
    'invoice',
    'externebelegnummer',
    'referenz',
    'reference',
    'zahlungsreferenz',
    'paymentreference',
    'referenznummer',
    'referencenumber',
    'verwendungszweck',
    'zahlungsgrund',
    'purpose',
    'remittanceinformation',
    'paymentdetails',
    'details',
    'buchungstext',
    'text',
    'description',
    'beschreibung',
    'zuordnung',
    'assignment'
  ],
  amount: [
    'zahlbetrag',
    'zahlungsbetrag',
    'gezahlterbetrag',
    'bezahlterbetrag',
    'amountpaid',
    'paidamount',
    'paymentamount',
    'betrag',
    'betrageur',
    'betragineur',
    'amount',
    'amounteur',
    'amountineur',
    'betraginhauswaehrung',
    'betraginhauswaehr',
    'umsatz'
  ],
  debit: ['soll', 'sollbetrag', 'betragsoll', 'belastung', 'debit', 'debitamount', 'moneyout'],
  credit: [
    'haben',
    'habenbetrag',
    'betraghaben',
    'gutschrift',
    'credit',
    'creditamount',
    'moneyin'
  ],
  direction: [
    'sollhabenkennzeichen',
    'sollhabenkennz',
    'sollhaben',
    'shkennzeichen',
    'sh',
    'debitcredit',
    'debitcreditindicator',
    'dc',
    'dcindicator',
    'richtung',
    'zahlungsrichtung',
    'direction',
    'inout'
  ],
  currency: ['waehrung', 'waehrg', 'whg', 'wkz', 'currency', 'currencycode']
};

const OUT = new Set(['s', 'soll', 'd', 'dr', 'debit', 'out', 'outgoing', 'ausgang', 'zahlung']);
const IN = new Set([
  'h',
  'haben',
  'c',
  'cr',
  'credit',
  'in',
  'incoming',
  'eingang',
  'refund',
  'rueckzahlung'
]);

const missing = (code, en, de, titlesEn, titlesDe) =>
  new TableError(
    code,
    `The payment file has no column with ${en}. Name it, for example, ${titlesEn}. The first line of the table must hold the column names.`,
    `In der Zahlungsdatei fehlt eine Spalte mit ${de}. Nennen Sie sie zum Beispiel ${titlesDe}. Die erste Zeile der Tabelle muss die Spaltennamen enthalten.`
  );

const EURO = new Set(['', 'EUR', '€', 'EURO', 'EUROS', '978']);
const isForeign = currency =>
  /^[A-Z]{3}$/.test(currency) || /^(?:[A-Z]{1,3})?[$£¥]$|^(?:FR|SFR|KČ|ZŁ)\.?$/.test(currency);

/** A ledger writes payments without a sign, a bank with a minus: most rows are payments. */
function outIsNegativeIn(rows) {
  const negative = rows.filter(row => row.amount.startsWith('-')).length;
  return negative > rows.length - negative;
}

/** The way each row went, and how the file said so. */
function directions(rows, hasColumn) {
  const negative = rows.filter(row => row.amount.startsWith('-')).length;
  if (!hasColumn) {
    const outIsNegative = outIsNegativeIn(rows);
    return row => (row.amount.startsWith('-') === outIsNegative ? 'out' : 'in');
  }
  // With a mark, a minus either repeats the mark or takes a booking back.
  const marked = way => rows.filter(row => row.way === way);
  const repeats = ['in', 'out'].some(
    way => marked(way).length === negative && marked(way).every(row => row.amount.startsWith('-'))
  );
  const turned = { in: 'out', out: 'in' };
  return row => (row.amount.startsWith('-') && !repeats ? turned[row.way] : row.way);
}

function readOne(text) {
  const { at, rows } = findTable(text, COLUMNS);
  const lost = new TableError(
    'letters_lost',
    'The payment file has letters that cannot be read. Save it again as "CSV UTF-8".',
    'Die Zahlungsdatei enthält unlesbare Zeichen. Speichern Sie sie noch einmal als „CSV UTF-8“.'
  );
  // "Kreditor" can be a name or a number, "Name" says it better: take the first title with names.
  const letters = place => rows.some(row => /\p{L}{2}/u.test(row.cells[place] ?? ''));
  const supplier = at.supplier?.find(letters);
  // "Kreditor" beside "Kreditorenname" holds the number of the account.
  const account =
    at.account?.[0] ?? at.supplier?.find(place => place !== supplier && !letters(place));
  const split = at.debit && at.credit;
  const gaps = [
    !at.date && [
      'date_missing',
      'the payment date',
      'dem Zahlungsdatum',
      '"Payment date"',
      '„Zahldatum“'
    ],
    supplier === undefined && [
      'supplier_missing',
      'the name of the supplier',
      'dem Namen des Lieferanten',
      '"Supplier"',
      '„Lieferant“'
    ],
    !at.reference && [
      'reference_missing',
      'the invoice number or the payment text',
      'der Rechnungsnummer oder dem Verwendungszweck',
      '"Reference"',
      '„Verwendungszweck“'
    ],
    !at.amount && !split && ['amount_missing', 'the amount', 'dem Betrag', '"Amount"', '„Betrag“']
  ].filter(Boolean);
  if (gaps.length) throw text.includes('\uFFFD') ? lost : missing(...gaps[0]);
  if (rows.some(row => row.cells[supplier]?.includes('\uFFFD'))) throw lost;

  const cell = (row, name) => row.cells[at[name]?.[0]] ?? '';
  const amountPlaces = split && !at.amount ? [at.debit[0], at.credit[0]] : [at.amount[0]];
  // A sum below the table is no payment: it has an amount and nothing that says to whom.
  const filled = rows.filter(row => cell(row, 'date') || row.cells[supplier]);
  const number = numberReader(
    filled.flatMap(row => amountPlaces.map(place => row.cells[place]).filter(Boolean))
  );
  if (!number)
    throw new TableError(
      'numbers_unclear',
      'The amounts in the payment file can be read in two ways, such as 1.234. Write them with cents, as 1234.00.',
      'Die Beträge in der Zahlungsdatei sind nicht eindeutig, zum Beispiel 1.234. Schreiben Sie sie mit Cent, also 1234,00.'
    );
  const date = dateReader(filled.map(row => cell(row, 'date')));
  if (!date)
    throw new TableError(
      'dates_unclear',
      'The dates in the payment file can be read in two ways, such as 03/04/2025. Write them as 2025-04-03.',
      'Die Datumsangaben in der Zahlungsdatei sind nicht eindeutig, zum Beispiel 03/04/2025. Schreiben Sie sie als 03.04.2025.'
    );

  const read = [];
  const unreadable = [];
  let otherCurrency = 0;
  for (const row of filled) {
    const currency = cell(row, 'currency').toUpperCase().trim();
    if (!EURO.has(currency)) {
      if (isForeign(currency)) otherCurrency += 1;
      else unreadable.push(row.line);
      continue;
    }
    const day = date(cell(row, 'date'));
    let amount;
    let way = null;
    if (amountPlaces.length === 2) {
      const [debit, credit] = amountPlaces.map(place => number(row.cells[place] || '0'));
      const isDebit = debit !== null && /[1-9]/.test(debit);
      const isCredit = credit !== null && /[1-9]/.test(credit);
      amount =
        debit === null || credit === null || isDebit === isCredit ? null : isDebit ? debit : credit;
      way = isDebit ? 'out' : 'in';
    } else {
      amount = number(cell(row, 'amount'));
      if (at.direction) {
        const mark = titleKey(cell(row, 'direction'));
        way = OUT.has(mark) ? 'out' : IN.has(mark) ? 'in' : null;
      }
    }
    const marked = Boolean(at.direction) || amountPlaces.length === 2;
    if (!day || !isDecimal(amount ?? '') || (marked && !way)) {
      unreadable.push(row.line);
      continue;
    }
    if (!/[1-9]/.test(amount)) continue;
    read.push({
      line: row.line,
      way,
      date: day,
      supplier: row.cells[supplier] ?? '',
      account: row.cells[account] ?? '',
      // An invoice number and a text can stand in two columns: both can name the invoice.
      reference: [...new Set(at.reference.map(place => row.cells[place]).filter(Boolean))].join(
        ' '
      ),
      amount
    });
  }
  if (!read.length)
    throw new TableError(
      'no_payments',
      'The payment file has no line that can be read as a payment in euros.',
      'Die Zahlungsdatei enthält keine Zeile, die als Zahlung in Euro lesbar ist.'
    );
  const hasDirection = Boolean(at.direction) || amountPlaces.length === 2;
  const directionOf = directions(read, hasDirection);
  return {
    outIsNegative: hasDirection ? null : outIsNegativeIn(read),
    rows: read.map(({ way: _way, ...row }) => ({
      ...row,
      direction: directionOf({ ...row, way: _way }),
      amount: cents(row.amount.replace('-', '')),
      currency: 'EUR'
    })),
    unreadable,
    otherCurrency
  };
}

/**
 * Read one or more payment exports.
 *
 * Two exports can overlap by a month. A row counts as often as in the file that
 * holds it most often, otherwise every overlap would look like a double
 * payment. Two equal rows inside one file stay: they are what we look for.
 *
 * @param {Array<{ name: string, content: string | Uint8Array }>} files
 * @returns {{ rows: Object[], unreadable: Array<{ file: string, lines: number[] }>,
 *   otherCurrency: number, repeated: number, first: string, last: string, total: string }}
 * @throws {TableError}
 */
export function readPayments(files) {
  const rows = [];
  const unreadable = [];
  let otherCurrency = 0;
  let repeated = 0;
  const seen = new Map();
  const signs = new Set();
  for (const { name, content } of files) {
    const read = readOne(decodeTable(content));
    if (read.unreadable.length) unreadable.push({ file: name, lines: read.unreadable });
    otherCurrency += read.otherCurrency;
    if (read.outIsNegative !== null) signs.add(read.outIsNegative);
    if (signs.size > 1)
      throw new TableError(
        'direction_unclear',
        'One payment file writes most amounts with a minus and another one without. Nobody can tell payments from refunds. Add a column "Direction" with "out" or "in" to each file.',
        'Eine Zahlungsdatei schreibt die meisten Beträge mit Minus, eine andere ohne. Zahlungen und Rückzahlungen sind so nicht zu unterscheiden. Ergänzen Sie in jeder Datei eine Spalte „Richtung“ mit „Ausgang“ oder „Eingang“.'
      );
    const keys = read.rows.map(row =>
      [row.date, row.supplier, row.account, row.reference, row.amount, row.direction].join('\u0000')
    );
    const here = new Map();
    read.rows.forEach((row, i) => {
      const times = (here.get(keys[i]) ?? 0) + 1;
      here.set(keys[i], times);
      if (times <= (seen.get(keys[i]) ?? 0)) repeated += 1;
      else rows.push({ row: rows.length + 1, ...row, file: name });
    });
    for (const [key, times] of here) seen.set(key, Math.max(times, seen.get(key) ?? 0));
  }
  const dates = rows.map(row => row.date).sort();
  return {
    rows,
    unreadable,
    otherCurrency,
    repeated,
    first: dates[0],
    last: dates.at(-1),
    total: cents(sumOf(rows.filter(row => row.direction === 'out').map(row => row.amount)))
  };
}
