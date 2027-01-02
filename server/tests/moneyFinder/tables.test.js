// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files a person uploads for the money finder: payment exports and index
 * tables as ledgers, banks and Excel write them. What can be read in two ways
 * is refused with a sentence that names the column and repeats no content.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readIndexes } from '../../../shared/moneyFinder/indexFile.js';
import { readPayments } from '../../../shared/moneyFinder/paymentFile.js';
import { TableError } from '../../../shared/moneyFinder/table.js';

const read = (content, name = 'payments.csv') => readPayments([{ name, content }]);
const short = ({ rows }) =>
  rows.map(row => [row.date, row.supplier, row.reference, row.amount, row.direction]);
const refused = (run, code) => {
  let error;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof TableError, String(error));
  assert.equal(error.code, code);
  assert.ok(error.messages.en && error.messages.de);
  return error;
};

describe('payment export', () => {
  it('reads a German ledger export with a refund', () => {
    const result = read(
      '\uFEFFZahldatum;Kreditor;Kreditorenname;Rechnungsnummer;Buchungstext;Betrag\r\n' +
        '03.06.2024;70330;"Müller & Söhne; Technik GmbH";RE-1;Zahlung;1.234,50\r\n' +
        '04.06.24;70330;"Müller & Söhne; Technik GmbH";RE-1;Rückzahlung;34,50-\r\n' +
        '05.06.2024;70331;Muster AG;RE-2;;99\r\n' +
        ';;;;Summe;1.299,00\r\n'
    );
    assert.deepEqual(short(result), [
      ['2024-06-03', 'Müller & Söhne; Technik GmbH', 'RE-1 Zahlung', '1234.50', 'out'],
      ['2024-06-04', 'Müller & Söhne; Technik GmbH', 'RE-1 Rückzahlung', '34.50', 'in'],
      ['2024-06-05', 'Muster AG', 'RE-2', '99.00', 'out']
    ]);
    assert.deepEqual(result.unreadable, []);
    assert.equal(result.total, '1333.50');
    assert.deepEqual(
      result.rows.map(row => [row.row, row.line, row.account]),
      [
        [1, 2, '70330'],
        [2, 3, '70330'],
        [3, 4, '70331']
      ]
    );
  });

  it('reads an English export with commas, and dates that start with the month', () => {
    const result = read(
      'Payment Date,Vendor Name,Reference,Amount\n' +
        '01/22/2024,"Example, Ltd",INV-1,"14,400.00"\n02/03/2024,"Example, Ltd",INV-2,(20.00)\n03/05/2024,B Inc,INV-3,7\n'
    );
    assert.deepEqual(short(result), [
      ['2024-01-22', 'Example, Ltd', 'INV-1', '14400.00', 'out'],
      ['2024-02-03', 'Example, Ltd', 'INV-2', '20.00', 'in'],
      ['2024-03-05', 'B Inc', 'INV-3', '7.00', 'out']
    ]);
  });

  it('reads a bank export: lines above the table, tabs, a minus for money out', () => {
    const result = read(
      'Umsätze\tKonto 1\n\nBuchungstag\tEmpfänger\tVerwendungszweck\tBetrag\tWährung\n' +
        '2024-01-02\tMuster AG\tRE 1\t-10,00\tEUR\n2024-01-03\tMuster AG\tRE 2\t-20,00\tEUR\n' +
        '2024-01-04\tMuster AG\tGutschrift RE 1\t5,00\tEUR\n2024-01-05\tMuster AG\tRE 3\t-1,00\tUSD\n'
    );
    assert.deepEqual(
      result.rows.map(row => [row.amount, row.direction]),
      [
        ['10.00', 'out'],
        ['20.00', 'out'],
        ['5.00', 'in']
      ]
    );
    assert.equal(result.otherCurrency, 1);
  });

  it('reads the way from two columns or from a mark', () => {
    const head = 'Datum;Lieferant;Text;';
    const two = read(`${head}Soll;Haben\n01.01.2024;Muster;A;5,00;\n02.01.2024;Muster;B;;3,00\n`);
    const ways = result => result.rows.map(row => row.direction);
    assert.deepEqual(ways(two), ['out', 'in']);
    const marked = `${head}Betrag;Soll/Haben\n01.01.2024;Muster;A;5,00;S\n02.01.2024;Muster;B;`;
    assert.deepEqual(ways(read(`${marked}3,00;H\n`)), ['out', 'in']);
    // The minus repeats the mark …
    assert.deepEqual(ways(read(`${marked}-3,00;H\n`)), ['out', 'in']);
    // … or takes a payment back.
    assert.deepEqual(ways(read(`${marked}3,00;S\n03.01.2024;Muster;B;-3,00;S\n`)), [
      'out',
      'out',
      'in'
    ]);
  });

  it('reads Windows-1252 bytes as Excel saves them', () => {
    const bytes = Buffer.from(
      'Datum;Empfänger;Text;Betrag\n01.02.2024;Müller;RE1;5,00\n',
      'latin1'
    );
    assert.equal(read(bytes).rows[0].supplier, 'Müller');
  });

  it('takes a payment of two overlapping files once, and a double one inside a file twice', () => {
    const head = 'Datum;Lieferant;Text;Betrag\n';
    const twice = '01.02.2024;Muster;RE1;5,00\n01.02.2024;Muster;RE1;5,00\n';
    const result = readPayments([
      { name: 'a.csv', content: head + twice },
      { name: 'b.csv', content: `${head}${twice}02.02.2024;Muster;RE2;5,00\n` }
    ]);
    assert.equal(result.rows.length, 3);
    assert.equal(result.repeated, 2);
    assert.deepEqual(
      result.rows.map(row => row.row),
      [1, 2, 3]
    );
  });

  it('counts a payment as often as the file that holds it most often', () => {
    const head = 'Datum;Lieferant;Text;Betrag\n';
    const one = '01.02.2024;Muster;RE1;5,00\n';
    const result = readPayments([
      { name: 'a.csv', content: head + one },
      { name: 'b.csv', content: head + one + one },
      { name: 'c.csv', content: head + one }
    ]);
    assert.deepEqual([result.rows.length, result.repeated], [2, 2]);
  });

  it('refuses two files that write the way of the money differently', () => {
    const head = 'Datum;Lieferant;Text;Betrag\n';
    const files = [
      { name: 'a.csv', content: `${head}01.02.2024;Muster;RE1;5,00\n` },
      { name: 'b.csv', content: `${head}03.02.2024;Muster;RE1;-5,00\n` }
    ];
    refused(() => readPayments(files), 'direction_unclear');
  });

  it('knows the signs of the euro and takes no other currency for one', () => {
    const { rows, otherCurrency, unreadable } = read(
      'Datum;Lieferant;Text;Betrag;Währung\n' +
        ['€', 'Euro', '', 'US$', 'chf', '£', 'xx?']
          .map((currency, i) => `0${i + 1}.02.2024;Muster;RE${i};5,00;${currency}\n`)
          .join('')
    );
    assert.deepEqual([rows.length, otherCurrency, unreadable.length], [3, 3, 1]);
  });

  it('refuses a quotation mark that swallows lines, and keeps a cell of two lines', () => {
    const head = 'Datum;Lieferant;Betrag;Text\n01.02.2024;Muster;5,00;RE1\n';
    const after = '03.02.2024;Muster;-5,00;RE1 refund\n';
    const open = `${head}02.02.2024;Muster;5,00;"RE2\n${after}`;
    assert.match(refused(() => read(open), 'quote_not_closed').messages.en, /Line 3/);
    refused(() => read(`${open}04.02.2024;"Muster";5,00;RE4\n`), 'quote_not_closed');
    assert.equal(read(`${head}02.02.2024;Muster;5,00;"RE2\nMay"\n${after}`).rows.length, 3);
  });

  it('names the lines it could not read', () => {
    const result = read(
      'Datum;Lieferant;Text;Betrag\n01.02.2024;Muster;A;5,00\n31.02.2024;Muster;B;5,00\n01.03.2024;Muster;C;abc\n'
    );
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.unreadable, [{ file: 'payments.csv', lines: [3, 4] }]);
  });

  it('refuses a file without a column it needs, and names the column', () => {
    const row = '\n01.02.2024;Muster Geheim;RE1;5,00\n';
    refused(() => read(`Lieferant;Text;Betrag${row}`), 'date_missing');
    const error = refused(
      () => read(`Datum;Kreditor;Text;Betrag\n1.2.2024;70330;A;5,00\n`),
      'supplier_missing'
    );
    assert.match(error.messages.de, /Lieferant/);
    refused(() => read(`Datum;Lieferant;Betrag${row}`), 'reference_missing');
    assert.doesNotMatch(
      refused(() => read(`Datum;Lieferant;Text;Wert${row}`), 'amount_missing').message,
      /Geheim/
    );
    refused(() => read(''), 'date_missing');
  });

  it('refuses what can be read in two ways', () => {
    refused(
      () => read('Datum;Lieferant;Text;Betrag\n01.02.2024;M AG;A;1.234\n'),
      'numbers_unclear'
    );
    refused(
      () =>
        read(
          'Datum;Lieferant;Text;Betrag\n01.02.2024;M AG;A;1.234,50\n01.02.2024;M AG;A;1,234.50\n'
        ),
      'numbers_unclear'
    );
    refused(() => read('Date,Supplier,Text,Amount\n03/04/2024,M Ltd,A,5.00\n'), 'dates_unclear');
    refused(
      () => read('Datum;Lieferant;Text;Betrag\n01.02.2024;M\uFFFDller;A;5,00\n'),
      'letters_lost'
    );
  });
});

describe('index table', () => {
  const indexes = content => readIndexes([{ name: 'index.csv', content }]);

  it('reads names, months and values as people write them', () => {
    const [diesel, tech] = indexes(
      'Name;Monat;Wert\nDieselindex;2024-10;103,9\nDieselindex;10/2025;104,4\nTechnikindex;Oktober 2024;103,2\nTechnikindex;01.11.2024;103,5\n'
    );
    assert.equal(diesel.name, 'Dieselindex');
    assert.deepEqual(diesel.values, { '2024-10': '103.9', '2025-10': '104.4' });
    assert.deepEqual(tech.values, { '2024-10': '103.2', '2024-11': '103.5' });
    assert.notEqual(diesel.id, tech.id);
  });

  it('refuses a missing column, a wrong line and two values for one month', () => {
    refused(() => indexes('Name;Monat\nA;2024-10\n'), 'index_value_missing');
    refused(() => indexes('Name;Monat;Wert\nA;2024-13;1,5\n'), 'index_line_unreadable');
    refused(() => indexes('Name;Monat;Wert\nA;2024-10;1,5\na;10.2024;1,6\n'), 'index_two_values');
  });

  it('is optional', () => assert.deepEqual(readIndexes([]), []));
});
