// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A made-up company with made-up suppliers, for tests and for the try-it page.
 *
 * It writes papers as people read them (no facts beside them), a payment
 * export and an index table, and the answer key: which money was planted, and
 * which cases only look like it. Readers never see the key.
 *
 * Usage: node server/tests/moneyFinder/sample/build.mjs <folder>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add, cents, div, mul, sub } from '../../../../shared/moneyFinder/decimal.js';
import { addDays } from '../../../../shared/moneyFinder/dates.js';

const BUYER = 'Musterwerk Pumpen GmbH';
const de = value => {
  const [whole, part] = cents(value).split('.');
  return `${whole.replace(/\B(?=(\d{3})+$)/g, '.')},${part}`;
};
const en = value => {
  const [whole, part] = cents(value).split('.');
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${part}`;
};
const deDate = date => date.split('-').reverse().join('.');
const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const enDate = date =>
  `${Number(date.slice(8))} ${MONTHS_EN[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const two = n => String(n).padStart(2, '0');

export function buildSample() {
  const documents = [];
  const rows = [];
  const key = { money: [], traps: [] };
  const paper = (id, kind, title, language, ...pages) => {
    documents.push({ id, kind, title, language, pages: pages.map(p => p.trim()) });
  };
  const pay = (date, supplier, account, reference, amount, direction = 'out') =>
    rows.push({
      date,
      supplier,
      account,
      reference,
      amount: cents(amount),
      currency: 'EUR',
      direction
    });

  /** An invoice as it lies in the archive. Returns its gross amount. */
  const invoice = ({
    id,
    supplier,
    number,
    date,
    facts,
    lines,
    terms,
    language = 'de',
    vat = '19',
    title,
    footer = ''
  }) => {
    const net = cents(add(...lines.map(l => l.net)));
    const tax = cents(div(mul(net, vat), 100, 6));
    const gross = cents(add(net, tax));
    const f = language === 'de' ? de : en;
    const d = language === 'de' ? deDate : enDate;
    const table = lines
      .map(
        (l, i) =>
          `${i + 1}  ${l.item}  ${l.quantityText ?? l.quantity} ${l.unit}  ${f(l.price)} EUR${l.perText ? ` ${l.perText}` : ''}  ${f(l.net)} EUR`
      )
      .join('\n');
    const text =
      language === 'de'
        ? `${supplier.name}\n${supplier.street}\nUSt-IdNr.: ${supplier.vatId}\n\nAn\n${BUYER}\nKreditorenbuchhaltung\n\n${title ?? 'Rechnung'}\n\n${title === 'Gutschrift' ? 'Gutschriftsnummer' : 'Rechnungsnummer'}: ${number}\nRechnungsdatum: ${d(date)}\n${facts.join('\n')}\n\nPos.  Bezeichnung  Menge  Einzelpreis  Betrag\n${table}\n\nNettobetrag: ${f(net)} EUR\nUmsatzsteuer ${vat} %: ${f(tax)} EUR\n${title === 'Gutschrift' ? 'Gutschriftsbetrag' : 'Rechnungsbetrag'}: ${f(gross)} EUR\n\n${terms}\n${footer}`
        : `${supplier.name}\n${supplier.street}\nVAT ID: ${supplier.vatId}\n\nBill to\n${BUYER}\nAccounts payable\n\n${title ?? 'Invoice'}\n\nInvoice number: ${number}\nInvoice date: ${d(date)}\n${facts.join('\n')}\n\nNo.  Description  Quantity  Unit price  Amount\n${table}\n\nNet amount: ${f(net)} EUR\nVAT ${vat} % (reverse charge): ${f(tax)} EUR\nTotal: ${f(gross)} EUR\n\n${terms}\n${footer}`;
    paper(
      id,
      title === 'Gutschrift' ? 'credit_note' : 'invoice',
      `${title ?? (language === 'de' ? 'Rechnung' : 'Invoice')} ${number}`,
      language,
      text
    );
    return gross;
  };

  // ---- 1. Cleaning: a lower price from an amendment, billed too late ----
  const clean = {
    name: 'Klarblick Mustereinigung GmbH',
    street: 'Beispielweg 4, 00000 Musterstadt',
    vatId: 'DE000000101'
  };
  paper(
    'kb-vertrag',
    'contract',
    'Rahmenvertrag RV-2023-118',
    'de',
    `
Rahmenvertrag über Gebäudereinigung
Vertragsnummer: RV-2023-118

zwischen der ${BUYER} (Auftraggeber)
und der ${clean.name}, USt-IdNr. ${clean.vatId} (Auftragnehmer)

§ 1 Gegenstand
Der Auftragnehmer reinigt die Büro- und Sozialräume des Auftraggebers am Standort Musterstadt nach dem Leistungsverzeichnis in Anlage 1.

§ 2 Laufzeit
Der Vertrag beginnt am 01.01.2023 und läuft auf unbestimmte Zeit. Er kann mit einer Frist von drei Monaten zum Ende eines Kalenderhalbjahres gekündigt werden.`,
    `
§ 3 Vergütung
(1) Für die Unterhaltsreinigung zahlt der Auftraggeber eine Pauschale von 2.150,00 EUR je Monat.
(2) Sonderreinigungen werden nur auf Bestellung ausgeführt und mit 34,50 EUR je Stunde vergütet.
(3) Alle Preise verstehen sich zuzüglich der gesetzlichen Umsatzsteuer.
(4) Maßgeblich ist der Preis, der im Monat der Leistung gilt.

§ 4 Zahlung
Rechnungen sind innerhalb von 30 Tagen nach Rechnungsdatum ohne Abzug zahlbar.

§ 5 Änderungen
Änderungen und Ergänzungen dieses Vertrags bedürfen der Unterschrift beider Parteien.

Musterstadt, den 12.12.2022
gez. für den Auftraggeber          gez. für den Auftragnehmer`
  );
  paper(
    'kb-nachtrag-1',
    'amendment',
    'Nachtrag 1 zu RV-2023-118',
    'de',
    `
Nachtrag Nr. 1 zum Rahmenvertrag RV-2023-118

zwischen der ${BUYER} und der ${clean.name}

1. Das Gebäude C wird ab dem 01.07.2024 nicht mehr gereinigt.
2. Die Pauschale für die Unterhaltsreinigung beträgt ab dem 01.07.2024 1.980,00 EUR je Monat.
3. Alle übrigen Regelungen des Rahmenvertrags bleiben unverändert.

Musterstadt, den 03.06.2024
gez. für den Auftraggeber          gez. für den Auftragnehmer`
  );
  paper(
    'kb-nachtrag-2',
    'amendment',
    'Nachtrag 2 zu RV-2023-118',
    'de',
    `
Nachtrag Nr. 2 zum Rahmenvertrag RV-2023-118

zwischen der ${BUYER} und der ${clean.name}

1. Wegen des neuen Tariflohns beträgt die Pauschale für die Unterhaltsreinigung ab dem 01.04.2025 2.045,00 EUR je Monat.
2. Alle übrigen Regelungen bleiben unverändert.

Musterstadt, den 17.03.2025
gez. für den Auftraggeber          gez. für den Auftragnehmer`
  );
  for (let i = 0; i < 24; i++) {
    const y = 2024 + Math.floor(i / 12);
    const m = (i % 12) + 1;
    const price = i < 12 ? '2150.00' : i < 15 ? '1980.00' : '2045.00';
    const number = `KB-${y}-${two(m)}17`;
    const date = lastDay(y, m);
    const gross = invoice({
      id: `kb-${y}-${two(m)}`,
      supplier: clean,
      number,
      date,
      facts: ['Vertrag: RV-2023-118', `Leistungszeitraum: 01.${two(m)}.${y} bis ${deDate(date)}`],
      lines: [
        { item: 'Unterhaltsreinigung Pauschale', quantity: '1', unit: 'Monat', price, net: price }
      ],
      terms: 'Zahlbar innerhalb von 30 Tagen ohne Abzug.'
    });
    pay(addDays(date, 24), clean.name, 'K70110', number, gross);
    if (y === 2024 && m === 3)
      pay(
        '2024-05-14',
        'KLARBLICK MUSTEREINIGUNG',
        'K70884',
        `RE ${number.replace(/-/g, ' ')}`,
        gross
      );
  }
  key.money.push(
    {
      kind: 'above_contract',
      supplier: clean.name,
      worth: '1020.00',
      about: 'six months at 2,150 instead of 1,980'
    },
    {
      kind: 'double_payment',
      supplier: clean.name,
      worth: '2558.50',
      about: 'March 2024 paid to two supplier accounts'
    }
  );
  key.traps.push('the same amount every month', 'a price rise that was agreed');

  // ---- 2. Steel: price list nobody signed, discounts, rebate, twin invoice ----
  const steel = {
    name: 'Beispiel Stahlhof AG',
    street: 'Werkstraße 11, 00000 Beispielhausen',
    vatId: 'DE000000202'
  };
  paper(
    'sh-vertrag',
    'contract',
    'Liefervertrag SH-4471',
    'de',
    `
Liefervertrag über Stahlbleche
Vertragsnummer: SH-4471

zwischen der ${BUYER} (Käufer)
und der ${steel.name}, USt-IdNr. ${steel.vatId} (Verkäufer)

§ 1 Gegenstand
Der Verkäufer liefert Grobblech S355 und Feinblech DC01 auf Bestellung des Käufers.

§ 2 Beginn
Der Vertrag gilt ab dem 01.01.2024 und verlängert sich jeweils um ein Jahr.`,
    `
§ 3 Preise
(1) Grobblech S355: 148,00 EUR je 100 kg.
(2) Grobblech S355 ab einer Menge von 5.000 kg je Bestellung: 141,50 EUR je 100 kg.
(3) Feinblech DC01: 163,00 EUR je 100 kg.
(4) Es gilt der Preis am Tag der Bestellung.
(5) Preisänderungen werden erst wirksam, wenn der Käufer ihnen schriftlich zugestimmt hat.

§ 4 Zahlung
Bei Zahlung innerhalb von 14 Tagen nach Rechnungsdatum gewährt der Verkäufer 2 % Skonto auf den Rechnungsbetrag, sonst 30 Tage netto.

§ 5 Jahresbonus
Erreicht der Nettoumsatz eines Kalenderjahres 50.000,00 EUR, vergütet der Verkäufer 3 % des gesamten Nettoumsatzes dieses Jahres. Der Bonus wird bis zum 31. März des Folgejahres gutgeschrieben.

Beispielhausen, den 04.12.2023
gez. Käufer          gez. Verkäufer`
  );
  paper(
    'sh-preisliste',
    'price_list',
    'Preisliste Stahlhof Juli 2024',
    'de',
    `
${steel.name}
Preisliste, gültig ab 01.07.2024
zu Vertrag SH-4471

Grobblech S355: 152,00 EUR je 100 kg
Feinblech DC01: 169,00 EUR je 100 kg

Wir bitten um Ihre schriftliche Zustimmung zu den neuen Preisen.

Zustimmung des Käufers: ______________________ (Datum, Unterschrift)

Beispielhausen, den 10.06.2024`
  );
  paper(
    'sh-nachtrag',
    'amendment',
    'Preisvereinbarung 2025 zu SH-4471',
    'de',
    `
Preisvereinbarung 2025 zum Liefervertrag SH-4471

zwischen der ${BUYER} und der ${steel.name}

Für Bestellungen ab dem 01.01.2025 gelten diese Preise:
Grobblech S355: 144,00 EUR je 100 kg
Grobblech S355 ab einer Menge von 5.000 kg je Bestellung: 138,00 EUR je 100 kg
Feinblech DC01: 160,00 EUR je 100 kg

Beispielhausen, den 09.12.2024
gez. Käufer          gez. Verkäufer`
  );
  const steelInvoice = (id, number, order, delivery, note, lines) =>
    invoice({
      id,
      supplier: steel,
      number,
      date: addDays(delivery, 1),
      facts: [
        'Vertrag: SH-4471',
        `Bestelldatum: ${deDate(order)}`,
        `Lieferdatum: ${deDate(delivery)}`,
        `Lieferschein: ${note}`
      ],
      lines: lines.map(([item, kg, price]) => ({
        item,
        quantity: String(kg),
        quantityText: String(kg).replace(/\B(?=(\d{3})+$)/g, '.'),
        unit: 'kg',
        price,
        perText: 'je 100 kg',
        net: cents(div(mul(price, kg), 100, 6))
      })),
      terms: 'Zahlbar innerhalb von 14 Tagen mit 2 % Skonto oder innerhalb von 30 Tagen netto.'
    });
  const S = 'Grobblech S355';
  const F = 'Feinblech DC01';
  const reduced = gross => cents(sub(gross, div(mul(gross, 2), 100, 6)));
  let g = steelInvoice('sh-01', '24-10233', '2024-01-15', '2024-01-29', 'LS 88101', [
    [S, 6200, '141.50']
  ]);
  pay('2024-02-08', steel.name, 'K70220', '24-10233', reduced(g));
  g = steelInvoice('sh-02', '24-10391', '2024-02-19', '2024-03-04', 'LS 88242', [
    [S, 3400, '148.00'],
    [F, 1200, '163.00']
  ]);
  pay('2024-03-14', steel.name, 'K70220', '24-10391', g); // paid in time, in full
  g = steelInvoice('sh-03', '24-10588', '2024-04-10', '2024-04-24', 'LS 88390', [
    [S, 7500, '141.50']
  ]);
  pay('2024-05-06', steel.name, 'K70220', '24-10588', g); // paid in time, in full
  g = steelInvoice('sh-04', '24-10720', '2024-06-03', '2024-06-18', 'LS 88511', [
    [F, 2600, '163.00']
  ]);
  pay('2024-07-15', steel.name, 'K70220', '24-10720', g); // too late for the discount
  g = steelInvoice('sh-05', '24-10866', '2024-07-22', '2024-08-05', 'LS 88640', [
    [S, 4100, '152.00']
  ]);
  pay('2024-08-30', steel.name, 'K70220', '24-10866', g);
  g = steelInvoice('sh-06', '24-10951', '2024-08-26', '2024-09-09', 'LS 88702', [
    [S, 4600, '152.00'],
    [F, 1500, '169.00']
  ]);
  pay('2024-10-04', steel.name, 'K70220', '24-10951', g);
  g = steelInvoice('sh-07', '24-11038', '2024-10-07', '2024-10-21', 'LS 88815', [
    [S, 8200, '141.50']
  ]);
  pay('2024-10-31', steel.name, 'K70220', '24-11038', reduced(g));
  g = steelInvoice('sh-07b', '24-11079', '2024-10-07', '2024-10-21', 'LS 88815', [
    [S, 8200, '141.50']
  ]);
  pay('2024-11-19', steel.name, 'K70220', '24-11079', g);
  g = steelInvoice('sh-08', '24-11190', '2024-12-18', '2025-01-09', 'LS 88990', [
    [S, 3000, '148.00']
  ]);
  pay('2025-02-05', steel.name, 'K70220', '24-11190', g); // ordered before the new price
  g = steelInvoice('sh-09', '25-10077', '2025-02-10', '2025-02-24', 'LS 89120', [
    [S, 5600, '138.00']
  ]);
  pay('2025-03-07', steel.name, 'K70220', '25-10077', reduced(g));
  g = steelInvoice('sh-10', '25-10214', '2025-05-05', '2025-05-19', 'LS 89277', [
    [F, 2200, '160.00']
  ]);
  pay('2025-06-13', steel.name, 'K70220', '25-10214', g);
  const back = {
    item: 'Rücknahme Feinblech DC01 (Falschlieferung)',
    quantity: '800',
    unit: 'kg',
    price: '160.00',
    perText: 'je 100 kg',
    net: '1280.00'
  };
  invoice({
    id: 'sh-gs',
    supplier: steel,
    number: 'GS-25-0311',
    date: '2025-06-24',
    title: 'Gutschrift',
    facts: ['Vertrag: SH-4471', 'zu Rechnung: 25-10214'],
    lines: [back],
    terms: 'Bitte verrechnen Sie den Betrag mit Ihrer nächsten Zahlung.'
  });
  g = steelInvoice('sh-11', '25-10480', '2025-09-08', '2025-09-22', 'LS 89530', [
    [S, 5200, '138.00']
  ]);
  pay('2025-10-03', steel.name, 'K70220', '25-10480', reduced(g));
  key.money.push(
    {
      kind: 'above_contract',
      supplier: steel.name,
      worth: '164.00',
      about: 'S355 4,100 kg at the unsigned price'
    },
    {
      kind: 'above_contract',
      supplier: steel.name,
      worth: '184.00',
      about: 'S355 4,600 kg at the unsigned price'
    },
    {
      kind: 'above_contract',
      supplier: steel.name,
      worth: '90.00',
      about: 'DC01 1,500 kg at the unsigned price'
    },
    {
      kind: 'double_invoice',
      supplier: steel.name,
      worth: '11603.00',
      about: 'delivery note LS 88815 billed twice'
    },
    {
      kind: 'missed_discount',
      supplier: steel.name,
      worth: '352.01',
      about: 'two invoices paid in time without the discount'
    },
    {
      kind: 'open_credit',
      supplier: steel.name,
      worth: '1523.20',
      about: 'credit note GS-25-0311 never used'
    },
    {
      kind: 'missed_rebate',
      supplier: steel.name,
      worth: '1726.07',
      about: 'yearly bonus 2024 never credited: 3 % of 57,535.50'
    }
  );
  key.traps.push(
    'a payment after the discount period',
    'an order placed before the price went down',
    'the lower price from 5,000 kg'
  );

  // ---- 3. Software: subscription billed after it was terminated ----
  const cloud = {
    name: 'Example Cloud Ltd',
    street: '1 Sample Quay, Dublin 00',
    vatId: 'IE0000303X'
  };
  paper(
    'ec-contract',
    'contract',
    'Subscription agreement EC-20917',
    'en',
    `
Subscription Agreement
Agreement number: EC-20917

between ${BUYER} ("Customer") and ${cloud.name}, VAT ID ${cloud.vatId} ("Provider")

1. Service
Provider makes the Fleet Monitor service available to Customer for 120 named users.

2. Term
This Agreement starts on 1 January 2023 and continues until it is terminated by either party with three months' written notice to the end of any calendar month.`,
    `
3. Fees
3.1 The subscription fee is EUR 4,800.00 per month, billed quarterly in advance.
3.2 Usage above the included volume is billed after the end of the quarter in which it occurred.
3.3 The fee in force on the first day of the service period applies.

4. Effect of termination
No fees are due for any period after the date on which termination takes effect. Provider refunds fees paid in advance for such a period within thirty days.

Signed for Customer, 5 December 2022          Signed for Provider, 7 December 2022`
  );
  paper(
    'ec-termination',
    'termination',
    'Confirmation of termination EC-20917',
    'en',
    `
${cloud.name}
1 Sample Quay, Dublin 00

To ${BUYER}

Confirmation of termination
Agreement number: EC-20917

Dear Customer,

we confirm receipt of your notice dated 21 November 2024. The Agreement ends on 28 February 2025. Your data stays available for export for a further 30 days free of charge.

Dublin, 26 November 2024
Customer Success Team`
  );
  for (const [y, q] of [
    [2024, 1],
    [2024, 2],
    [2024, 3],
    [2024, 4],
    [2025, 1],
    [2025, 2]
  ]) {
    const start = `${y}-${two(q * 3 - 2)}-01`;
    const end = lastDay(y, q * 3);
    const number = `INV-${y}${q}-5581`;
    const gross = invoice({
      id: `ec-${y}-q${q}`,
      supplier: cloud,
      number,
      date: start,
      language: 'en',
      vat: '0',
      facts: ['Agreement: EC-20917', `Service period: ${enDate(start)} to ${enDate(end)}`],
      lines: [
        {
          item: 'Fleet Monitor subscription',
          quantity: '3',
          unit: 'months',
          price: '4800.00',
          net: '14400.00'
        }
      ],
      terms: 'Payable within 30 days.'
    });
    pay(addDays(start, 21), cloud.name, 'K70330', number, gross);
  }
  g = invoice({
    id: 'ec-usage',
    supplier: cloud,
    number: 'INV-20250-6612',
    date: '2025-04-08',
    language: 'en',
    vat: '0',
    facts: ['Agreement: EC-20917', 'Service period: 1 January 2025 to 28 February 2025'],
    lines: [
      { item: 'Additional data volume', quantity: '14', unit: 'GB', price: '9.50', net: '133.00' }
    ],
    terms: 'Payable within 30 days.'
  });
  pay('2025-05-02', cloud.name, 'K70330', 'INV-20250-6612', g);
  key.money.push({
    kind: 'after_termination',
    supplier: cloud.name,
    worth: '19200.00',
    about: 'March, one of three months in Q1 2025, and all of Q2 2025'
  });
  key.traps.push('an invoice sent after the end for time before the end');

  // ---- 4. Freight: the index went down, the price did not ----
  const freight = {
    name: 'Muster Spedition KG',
    street: 'Hafenring 8, 00000 Musterhafen',
    vatId: 'DE000000404'
  };
  paper(
    'ms-vertrag',
    'contract',
    'Transportvertrag TV-882',
    'de',
    `
Transportvertrag
Vertragsnummer: TV-882

zwischen der ${BUYER} (Auftraggeber)
und der ${freight.name}, USt-IdNr. ${freight.vatId} (Spediteur)

§ 1 Leistung
Der Spediteur fährt die Regeltour Musterstadt - Musterhafen nach Abruf.

§ 2 Beginn
Der Vertrag gilt ab dem 01.01.2023 auf unbestimmte Zeit.

§ 3 Preis
Der Preis beträgt 620,00 EUR je Tour. Maßgeblich ist der Tag der Leistung.`,
    `
§ 4 Preisgleitklausel
(1) 40 % des Tourpreises folgen dem Muster-Dieselindex. Ausgangswert ist der Indexstand Oktober 2022 mit 118,0 Punkten.
(2) Der Preis ändert sich jeweils zum 1. Januar, ohne dass es einer Erklärung bedarf, wenn der Index im vorangegangenen Oktober um mindestens 5 % vom Stand der letzten Anpassung abweicht. Das gilt für Erhöhungen und für Senkungen.

§ 5 Zahlung
Rechnungen sind innerhalb von 30 Tagen zahlbar.

Musterhafen, den 28.11.2022
gez. Auftraggeber          gez. Spediteur`
  );
  const tours = [
    31, 28, 33, 30, 29, 34, 27, 22, 31, 35, 32, 24, 30, 29, 33, 31, 28, 32, 26, 21, 30, 34, 31, 23
  ];
  tours.forEach((count, i) => {
    const y = 2024 + Math.floor(i / 12);
    const m = (i % 12) + 1;
    const date = lastDay(y, m);
    const number = `TV${y % 100}${two(m)}-0${340 + i * 7}`;
    const gross = invoice({
      id: `ms-${y}-${two(m)}`,
      supplier: freight,
      number,
      date,
      facts: ['Vertrag: TV-882', `Leistungszeitraum: 01.${two(m)}.${y} bis ${deDate(date)}`],
      lines: [
        {
          item: 'Regeltour Musterstadt - Musterhafen',
          quantity: String(count),
          unit: 'Touren',
          price: '620.00',
          net: cents(mul('620.00', count))
        }
      ],
      terms: 'Zahlbar innerhalb von 30 Tagen.'
    });
    pay(addDays(date, 27), freight.name, 'K70440', number, gross);
  });
  const sumOf = list => list.reduce((a, b) => a + b, 0);
  key.money.push(
    {
      kind: 'unused_index',
      supplier: freight.name,
      worth: cents(mul('16.81', sumOf(tours.slice(0, 12)))),
      about: '603.19 instead of 620.00 in 2024'
    },
    {
      kind: 'unused_index',
      supplier: freight.name,
      worth: cents(mul('29.63', sumOf(tours.slice(12)))),
      about: '590.37 instead of 620.00 in 2025'
    }
  );

  // ---- 5. Temporary staff: things that look wrong and are not ----
  const staff = {
    name: 'Beispiel Personalservice GmbH',
    street: 'Marktplatz 2, 00000 Beispielstadt',
    vatId: 'DE000000505'
  };
  paper(
    'bp-vertrag',
    'contract',
    'Überlassungsvertrag BP-77',
    'de',
    `
Rahmenvertrag zur Arbeitnehmerüberlassung
Vertragsnummer: BP-77

zwischen der ${BUYER} (Entleiher)
und der ${staff.name}, USt-IdNr. ${staff.vatId} (Verleiher)

§ 1 Der Vertrag gilt ab dem 01.03.2024.
§ 2 Der Stundensatz für Helfer Montage beträgt 27,80 EUR. Maßgeblich ist der Tag der Leistung.
§ 3 Rechnungen sind innerhalb von 21 Tagen ohne Abzug zahlbar.

Beispielstadt, den 19.02.2024
gez. Entleiher          gez. Verleiher`
  );
  const staffInvoice = (id, number, y, m, hours) =>
    invoice({
      id,
      supplier: staff,
      number,
      date: lastDay(y, m),
      facts: [
        'Vertrag: BP-77',
        `Leistungszeitraum: 01.${two(m)}.${y} bis ${deDate(lastDay(y, m))}`
      ],
      lines: [
        {
          item: 'Helfer Montage',
          quantity: String(hours),
          unit: 'Stunden',
          price: '27.80',
          net: cents(mul('27.80', hours))
        }
      ],
      terms: 'Zahlbar innerhalb von 21 Tagen ohne Abzug.'
    });
  g = staffInvoice('bp-01', 'BP/2024/0418', 2024, 4, 312);
  pay('2024-05-17', staff.name, 'K70550', 'BP/2024/0418', g);
  pay('2024-05-24', staff.name, 'K70550', 'BP/2024/0418', g);
  pay('2024-06-11', staff.name, 'K70550', 'Rueckzahlung Doppelzahlung BP/2024/0418', g, 'in');
  g = staffInvoice('bp-02', 'BP/2024/0522', 2024, 5, 640);
  pay('2024-06-18', staff.name, 'K70550', 'BP/2024/0522 Teil 1', '10000.00');
  pay('2024-07-02', staff.name, 'K70550', 'BP/2024/0522 Teil 2', sub(g, '10000.00'));
  const h3 = staffInvoice('bp-03', 'BP/2024/0631', 2024, 6, 288);
  pay('2024-07-19', staff.name, 'K70550', 'BP/2024/0631', h3);
  pay('2024-07-26', staff.name, 'K70550', 'BP/2024/0631', h3);
  const h4 = staffInvoice('bp-04', 'BP/2024/0744', 2024, 7, 351);
  pay('2024-08-20', staff.name, 'K70550', 'BP/2024/0744 abzgl. Ueberzahlung', sub(h4, h3));
  key.traps.push(
    'a double payment that was paid back',
    'an invoice paid in two parts',
    'a double payment set off against the next invoice'
  );

  // ---- 6. IT supplier: contradicting papers, a cancelled invoice, an index to ask for ----
  const systems = {
    name: 'Muster Systemhaus GmbH',
    street: 'Technikallee 19, 00000 Musterstadt',
    vatId: 'DE000000606'
  };
  paper(
    'sy-vertrag',
    'contract',
    'Servicevertrag IT-3310',
    'de',
    `
Servicevertrag
Vertragsnummer: IT-3310

zwischen der ${BUYER} (Kunde)
und der ${systems.name}, USt-IdNr. ${systems.vatId} (Systemhaus)

§ 1 Der Vertrag gilt ab dem 01.01.2024.
§ 2 Die Wartung der Serverräume kostet 1.450,00 EUR je Quartal. Einsätze vor Ort kosten 96,00 EUR je Stunde.
§ 3 Es gilt der Preis am Tag der Leistung.
§ 4 Fällt der Muster-Technikindex gegenüber dem Stand Oktober 2023 von 109,0 Punkten zum Oktober eines Jahres um mindestens 4 %, kann der Kunde für die Zukunft ab dem 1. Januar eine Senkung des Wartungspreises im gleichen Verhältnis verlangen.

Musterstadt, den 14.12.2023
gez. Kunde          gez. Systemhaus`
  );
  const twoPapers = (id, title, price) =>
    paper(
      id,
      'amendment',
      title,
      'de',
      `
${title}
zum Servicevertrag IT-3310

zwischen der ${BUYER} und der ${systems.name}

Der Stundensatz für Einsätze vor Ort beträgt ab dem 01.01.2025 ${price} EUR je Stunde.

Musterstadt, den 12.12.2024
gez. Kunde          gez. Systemhaus`
    );
  twoPapers('sy-nachtrag-a', 'Ergänzung A', '92,00');
  twoPapers('sy-nachtrag-b', 'Ergänzung B', '99,00');
  const systemInvoice = (id, number, date, facts, item, quantity, unit, price) =>
    invoice({
      id,
      supplier: systems,
      number,
      date,
      facts: ['Vertrag: IT-3310', ...facts],
      lines: [{ item, quantity, unit, price, net: cents(mul(price, quantity)) }],
      terms: 'Zahlbar innerhalb von 30 Tagen.'
    });
  for (const [y, q] of [
    [2024, 1],
    [2024, 2],
    [2024, 3],
    [2024, 4],
    [2025, 1],
    [2025, 2],
    [2025, 3],
    [2025, 4]
  ]) {
    const end = lastDay(y, q * 3);
    const number = `SY${y}${q}0${70 + q}`;
    g = systemInvoice(
      `sy-w-${y}-${q}`,
      number,
      end,
      [`Leistungszeitraum: 01.${two(q * 3 - 2)}.${y} bis ${deDate(end)}`],
      'Wartung der Serverräume',
      '1',
      'Quartal',
      '1450.00'
    );
    pay(addDays(end, 20), systems.name, 'K70660', number, g);
  }
  g = systemInvoice(
    'sy-e-1',
    'SY240918',
    '2024-09-20',
    ['Lieferdatum: 18.09.2024', 'Lieferschein: E-5512'],
    'Einsatz vor Ort',
    '11',
    'Stunden',
    '96.00'
  );
  invoice({
    id: 'sy-storno',
    supplier: systems,
    number: 'SG240077',
    date: '2024-10-02',
    title: 'Gutschrift',
    facts: [
      'Vertrag: IT-3310',
      'Storno zu Rechnung: SY240918',
      'Grund: falsche Kostenstelle, neue Rechnung folgt'
    ],
    lines: [
      {
        item: 'Storno Einsatz vor Ort',
        quantity: '11',
        unit: 'Stunden',
        price: '96.00',
        net: '1056.00'
      }
    ],
    terms: 'Der Betrag wird mit der stornierten Rechnung verrechnet.'
  });
  g = systemInvoice(
    'sy-e-1b',
    'SY240993',
    '2024-10-02',
    ['Lieferdatum: 18.09.2024', 'Lieferschein: E-5512'],
    'Einsatz vor Ort',
    '11',
    'Stunden',
    '96.00'
  );
  pay('2024-10-28', systems.name, 'K70660', 'SY240993', g);
  g = systemInvoice(
    'sy-e-2',
    'SY250307',
    '2025-03-14',
    ['Lieferdatum: 12.03.2025', 'Lieferschein: E-5790'],
    'Einsatz vor Ort',
    '16',
    'Stunden',
    '99.00'
  );
  pay('2025-04-09', systems.name, 'K70660', 'SY250307', g);
  key.traps.push(
    'an invoice that was cancelled and written again',
    'two signed papers with different prices',
    'an index that lowers the price only on request'
  );

  rows.sort((a, b) => a.date.localeCompare(b.date));
  // A closing run after the year, so that 2025 counts as over.
  const payments = {
    title: 'Payment export 2024 and 2025',
    rows: rows.map((row, i) => ({ row: i + 1, ...row }))
  };
  const indexes = [
    {
      id: 'diesel',
      name: 'Muster-Dieselindex',
      source: 'Made-up index',
      values: { '2022-10': '118.0', '2023-10': '110.0', '2024-10': '103.9', '2025-10': '104.4' }
    },
    {
      id: 'tech',
      name: 'Muster-Technikindex',
      source: 'Made-up index',
      values: { '2023-10': '109.0', '2024-10': '103.2', '2025-10': '102.8' }
    }
  ];
  return { company: BUYER, documents, payments, indexes, key };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = path.resolve(process.argv[2]);
  const { key, ...sample } = buildSample();
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'archive.json'), JSON.stringify(sample, null, 1));
  fs.writeFileSync(path.join(folder, 'key.json'), JSON.stringify(key, null, 1));
  console.log(sample.documents.length, 'documents', sample.payments.rows.length, 'payments');
}
