// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The rules of the money finder one by one, on papers of a few lines: what is
 * claimed, what is only asked, and what is left alone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { findMoney } from '../../../shared/moneyFinder/findMoney.js';
import { assignPayments } from '../../../shared/moneyFinder/payees.js';
import { companyKey } from '../../../shared/moneyFinder/names.js';
import { matchTasks } from '../../../shared/moneyFinder/match.js';
import { checkReading } from '../../../shared/moneyFinder/readings.js';
import { verifyFinding } from '../../../shared/moneyFinder/verify.js';
import { draftLetter, explain, sentence, stepLabel } from '../../../shared/moneyFinder/texts.js';

const SUPPLIER = 'Muster Dienst GmbH';
const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' '
  );

/** Papers whose text is the list of their facts, so every quote stands in its paper. */
function archive() {
  const documents = [];
  const readings = [];
  const rows = [];
  const fact = value => ({ value, quote: `is ${value} here`, page: 1 });
  const add = (doc, kind, facts) => {
    const named = facts.supplier !== null;
    const reading = { doc, kind, ...(named && { supplier: fact(SUPPLIER) }) };
    const text = [named ? `is ${SUPPLIER} here` : 'signed by A. Muster'];
    const wordsOf = ({ adjustMonth, referenceMonth }) =>
      `on 1 ${MONTHS[adjustMonth - 1]} by the index of ${MONTHS[referenceMonth - 1]}`;
    const group = value => {
      const quote = `with ${Object.values(value)
        .flat()
        .map(v => (typeof v === 'object' ? wordsOf(v) : v))
        .join(' ; ')} end`;
      text.push(quote);
      return { ...value, quote, page: 1 };
    };
    for (const [name, value] of Object.entries(facts)) {
      if (value === null) continue;
      if (Array.isArray(value)) reading[name] = value.map(group);
      else if (typeof value === 'object') reading[name] = group(value);
      else {
        reading[name] = fact(value);
        text.push(reading[name].quote);
      }
    }
    documents.push({ id: doc, kind, title: doc, pages: [text.join('\n')] });
    readings.push(reading);
  };
  const self = {
    contract: (doc, facts) => (add(doc, 'contract', { date: '2023-12-01', ...facts }), self),
    paper: (doc, kind, facts) => (add(doc, kind, facts), self),
    /** An invoice of one line without VAT. */
    invoice: (number, date, net, facts = {}, line = {}) => {
      add(facts.doc ?? `i-${number}`, facts.kind ?? 'invoice', {
        number,
        date,
        net,
        gross: net,
        lines: [{ item: 'Service', quantity: '1', price: net, net, ...line }],
        ...Object.fromEntries(Object.entries(facts).filter(([k]) => !['doc', 'kind'].includes(k)))
      });
      return self;
    },
    pay: (date, amount, reference, direction = 'out') => {
      rows.push({
        row: rows.length + 1,
        date,
        supplier: SUPPLIER,
        account: 'K1',
        reference,
        amount,
        currency: 'EUR',
        direction
      });
      return self;
    },
    run: (answer, indexes = []) => {
      const input = { documents, payments: { rows }, indexes };
      const [task] = matchTasks(readings);
      const matches = answer ? [{ id: task.id, ...answer(task) }] : [];
      const result = findMoney({ ...input, readings, matches });
      assert.deepEqual(result.problems, []);
      for (const finding of result.findings) {
        const check = verifyFinding(finding, input);
        assert.ok(check.ok, JSON.stringify(check));
        for (const lang of ['en', 'de']) {
          const texts = [
            explain(finding, lang),
            draftLetter(finding, { company: 'Musterwerk', lang }),
            ...finding.calculation.map(step => stepLabel(step, lang))
          ];
          for (const text of texts) assert.doesNotMatch(text, /undefined|NaN|\{\w+\}/);
        }
      }
      for (const entry of [...result.questions, ...result.cleared, ...result.opportunities])
        for (const lang of ['en', 'de'])
          assert.doesNotMatch(sentence(entry, lang), /undefined|\{\w+\}|_/, entry.code);
      return {
        claims: result.findings.map(f => [f.kind, f.amount.worth]),
        asks: result.questions.map(q => q.code),
        clears: result.cleared.map(c => c.code)
      };
    }
  };
  return self;
}

const period = (from, to) => ({ period: { periodFrom: from, periodTo: to } });

describe('money finder: payments without a clean number', () => {
  it('takes money that came back without a number as the refund', () => {
    const { claims, clears } = archive()
      .invoice('RE-24-0930', '2024-09-01', '1234.50')
      .pay('2024-09-20', '1234.50', 'RE-24-0930')
      .pay('2024-10-02', '1234.50', 'RE-24-0930')
      .pay('2024-11-05', '1234.50', 'Rueckzahlung', 'in')
      .run();
    assert.deepEqual(claims, []);
    assert.ok(clears.includes('refunded'));
  });

  it('asks when money came back and the sum does not fit', () => {
    const { claims, asks } = archive()
      .invoice('RE-24-0930', '2024-09-01', '1234.50')
      .pay('2024-09-20', '1234.50', 'RE-24-0930')
      .pay('2024-10-02', '1234.50', 'RE-24-0930')
      .pay('2024-11-05', '1500.00', 'Rueckzahlung', 'in')
      .run();
    assert.deepEqual(claims, []);
    assert.deepEqual(asks, ['maybe_refunded']);
  });

  it('asks when the credit notes are more than an invoice nobody paid', () => {
    const credit = net => ({ doc: `c-${net}`, kind: 'credit_note', creditFor: 'RE-1' });
    const { claims, asks } = archive()
      .invoice('RE-1', '2024-09-01', '100.00')
      .invoice('GS-1', '2024-09-05', '30.00', credit('30'))
      .invoice('GS-2', '2024-09-08', '100.00', credit('100'))
      .pay('2024-10-02', '55.00', 'Rueckzahlung', 'in')
      .run();
    assert.deepEqual([claims, asks], [[], ['credits_above_invoice']]);
  });

  it('reads a credit note printed with a minus like one without', () => {
    const run = sign =>
      archive()
        .invoice('RE-1', '2024-09-01', '1000.00')
        .invoice(
          'GS-1',
          '2024-09-05',
          `${sign}200.00`,
          { kind: 'credit_note', creditFor: 'RE-1' },
          { price: `${sign}200.00` }
        )
        .pay('2024-09-20', '1000.00', 'RE-1')
        .run().claims;
    assert.deepEqual(run('-'), [['open_credit', '200.00']]);
    assert.deepEqual(run('-'), run(''));
  });

  it('gives an account that two suppliers share to neither, whatever the order', () => {
    const suppliers = [{ name: 'A' }, { name: 'B' }].map(s => ({ ...s, readings: [] }));
    const byName = new Map(suppliers.map(s => [s.name.toLowerCase(), s]));
    const rows = ['A', 'B', 'A', 'bank'].map((supplier, row) => ({
      row,
      supplier,
      account: 'DE00 1234 5678',
      reference: '',
      amount: '1.00'
    }));
    assert.deepEqual(assignPayments(rows, suppliers, byName).strays, [rows[3]]);
  });

  it('takes a name that two suppliers have for neither, but the number of an invoice', () => {
    const reading = number => ({ kind: 'invoice', number: { value: number } });
    const suppliers = ['RE-100200', 'KX-300400'].map(number => ({
      name: 'Muster GmbH',
      readings: [reading(number)]
    }));
    const byName = new Map([[companyKey('Muster GmbH'), suppliers[1]]]);
    const row = (n, reference) => ({
      row: n,
      supplier: 'Muster GmbH',
      account: '',
      reference,
      amount: '1.00'
    });
    const rows = [row(1, 'RE-100200'), row(2, 'rent')];
    const { strays } = assignPayments(rows, suppliers, byName);
    assert.deepEqual(strays, [rows[1]]);
  });

  it('matches short numbers when the sum fits', () => {
    const { claims, asks } = archive()
      .invoice('RE-24-3407', '2024-09-01', '100.00')
      .invoice('RE-24-3421', '2024-09-03', '200.00')
      .pay('2024-09-20', '300.00', '3407+3421')
      .run();
    assert.deepEqual([claims, asks], [[], []]);
  });

  it('claims a second payment only when its text means the same invoice', () => {
    const paid = () =>
      archive()
        .invoice('RE-25-0531', '2025-05-31', '28701.13', period('2025-05-01', '2025-05-31'))
        .pay('2025-06-18', '28701.13', 'RE-25-0531');
    assert.deepEqual(paid().pay('2025-07-03', '28701.13', 'Rg. 0531').run().claims, [
      ['double_payment', '28701.13']
    ]);
    // It can be for an invoice that is missing in the archive.
    for (const text of ['Mai', 'Miete Juni 2025', 'RG 2025-632', '']) {
      const { claims, asks } = paid().pay('2025-07-03', '28701.13', text).run();
      assert.deepEqual([claims, asks], [[], ['payment_without_invoice']], text);
    }
    // Another invoice number of this supplier: perhaps an invoice that is missing.
    const other = paid().pay('2025-07-03', '28701.13', 'RE-25-0630').run();
    assert.deepEqual(other.claims, []);
    assert.deepEqual(other.asks, ['payment_for_unknown_invoice']);
    // The same sum every month.
    const monthly = paid()
      .invoice('RE-25-0430', '2025-04-30', '28701.13', period('2025-04-01', '2025-04-30'))
      .pay('2025-05-18', '28701.13', 'RE-25-0430')
      .pay('2025-07-03', '28701.13', 'Mai')
      .run();
    assert.deepEqual(monthly.claims, []);
    assert.deepEqual(monthly.asks, ['payment_without_invoice']);
  });
});

describe('money finder: what was paid for several invoices', () => {
  const twice = () =>
    archive()
      .invoice('RE-1001', '2024-09-01', '100.00')
      .invoice('RE-1002', '2024-09-02', '250.00')
      .pay('2024-09-10', '100.00', 'RE-1001')
      .pay('2024-09-10', '250.00', 'RE-1002')
      .pay('2024-09-20', '100.00', 'RE-1001')
      .pay('2024-09-20', '250.00', 'RE-1002');

  it('shares a refund out when the sum says how', () => {
    const { claims, asks } = twice().pay('2024-10-01', '350.00', 'RE-1001 RE-1002', 'in').run();
    assert.deepEqual([claims, asks], [[], []]);
  });

  it('asks when the sum does not say how', () => {
    const { claims, asks } = twice().pay('2024-10-01', '300.00', 'RE-1001 RE-1002', 'in').run();
    assert.deepEqual(claims, []);
    assert.ok(asks.length >= 1);
  });

  it('claims nothing above the contract on an invoice paid in part', () => {
    const { claims, asks } = archive()
      .contract('c', { prices: [{ item: 'Service', price: '10.00' }] })
      .invoice('RE-1', '2025-03-01', '1200.00', {}, { quantity: '100', price: '12.00' })
      .pay('2025-03-10', '1000.00', 'RE-1')
      .run();
    assert.deepEqual([claims, asks], [[], ['paid_in_part']]);
  });
});

describe('money finder: credits', () => {
  it('takes the discount off a credit on a discounted invoice', () => {
    const { claims } = archive()
      .contract('c', { cashDiscount: { percent: '2', days: '10' } })
      .invoice('RE-1001', '2024-09-01', '1000.00')
      .invoice('GS-1', '2024-09-15', '500.00', { kind: 'credit_note', creditFor: 'RE-1001' })
      .pay('2024-09-05', '980.00', 'RE-1001')
      .run();
    assert.deepEqual(claims, [['open_credit', '490.00']]);
  });

  it('asks about a credit note that names no invoice', () => {
    const { claims, asks } = archive()
      .invoice('GS-1', '2024-09-15', '500.00', { kind: 'credit_note' })
      .run();
    assert.deepEqual([claims, asks], [[], ['credit_not_used']]);
  });
});

describe('money finder: the same supply twice', () => {
  const lines = (...all) => ({
    lines: all.map(([item, net, deliveryNote]) => ({
      item,
      quantity: '1',
      price: net,
      net,
      deliveryNote
    }))
  });
  it('finds one delivery again on a collective invoice', () => {
    const { claims } = archive()
      .invoice('RE-3560', '2025-03-01', '900.00', lines(['Business Laptop', '900.00', 'LS 91204']))
      .invoice(
        'RE-3633',
        '2025-03-31',
        '1300.00',
        lines(['Business Laptop', '900.00', 'LS-91204'], ['Dock', '400.00', 'LS 91300'])
      )
      .pay('2025-03-10', '900.00', 'RE-3560')
      .pay('2025-04-10', '1300.00', 'RE-3633')
      .run();
    assert.deepEqual(claims, [['double_invoice', '900.00']]);
  });

  it('takes off what was credited on the second invoice', () => {
    const { claims } = archive()
      .invoice('RE-3560', '2025-03-01', '900.00', lines(['Laptop', '900.00', 'LS 91204']))
      .invoice('RE-3633', '2025-03-31', '900.00', lines(['Laptop', '900.00', 'LS 91204']))
      .invoice('GS-1', '2025-04-15', '300.00', { kind: 'credit_note', creditFor: 'RE-3633' })
      .pay('2025-03-10', '900.00', 'RE-3560')
      .pay('2025-04-10', '900.00', 'RE-3633')
      .run();
    const sum = claims.reduce((all, [, worth]) => all + Number(worth), 0);
    assert.equal(sum, 900);
  });

  it('asks when two articles of one price stand on one delivery note', () => {
    const run = (first, second) => {
      const line = extra => ({
        lines: [
          { quantity: '1', price: '500.00', net: '500.00', deliveryNote: 'LS 4711', ...extra }
        ]
      });
      const { claims, asks } = archive()
        .invoice('RE-1', '2025-03-01', '500.00', line(first))
        .invoice('RE-2', '2025-03-05', '500.00', line(second))
        .pay('2025-03-10', '500.00', 'RE-1')
        .pay('2025-03-10', '500.00', 'RE-2')
        .run();
      return [claims, asks];
    };
    const left = { item: 'Hinge left' };
    const right = { item: 'Hinge right' };
    assert.deepEqual(run(left, right), [[], ['maybe_same_supply']]);
    assert.deepEqual(run({ ...left, sku: 'SL-1' }, { ...right, sku: 'SR-2' })[0], []);
  });

  it('leaves the same service at two sites alone', () => {
    const at = site => ({ site, ...period('2024-04-01', '2024-04-30') });
    const { claims } = archive()
      .invoice('RE-1', '2024-05-01', '900.00', at('Werk Nord'))
      .invoice('RE-2', '2024-05-01', '900.00', at('Werk Süd'))
      .pay('2024-05-10', '900.00', 'RE-1')
      .pay('2024-05-10', '900.00', 'RE-2')
      .run();
    assert.deepEqual(claims, []);
  });
});

describe('money finder: the end of a contract', () => {
  const quarter = (contract, extra = {}, facts = {}) =>
    archive()
      .contract('c', contract)
      .paper('t', 'termination', { date: '2025-01-10', terminatedFor: '2025-04-30', ...extra })
      .invoice('RE-4001', '2025-04-01', '14550.00', {
        ...period('2025-04-01', '2025-06-30'),
        ...facts
      })
      .pay('2025-04-20', '14550.00', 'RE-4001');

  it('claims whole months when the contract ended with a month', () => {
    assert.deepEqual(quarter({}).run().claims, [['after_termination', '9700.00']]);
  });

  it('claims only for the site that ended, and asks when the site is not named', () => {
    const scope = { scope: 'Standort Nord' };
    const nord = quarter({}, scope, { site: 'Nord' }).run(task => ({
      papers: [],
      bills: task.bills.map(b => ({
        key: b.key,
        contract: 'c',
        scopes: ['Standort Nord'],
        items: []
      }))
    }));
    assert.deepEqual(nord.claims, [['after_termination', '9700.00']]);
    const south = quarter({}, scope, { site: 'Süd' }).run();
    assert.deepEqual([south.claims, south.asks], [[], []]);
    const open = quarter({}, scope).run();
    assert.deepEqual([open.claims, open.asks], [[], ['after_end_site_open']]);
  });

  it('asks when a line for the ended site was read without its amount', () => {
    const later = period('2025-05-01', '2025-05-31');
    const { claims, asks } = archive()
      .contract('c', {})
      .paper('t', 'termination', {
        date: '2025-01-10',
        terminatedFor: '2025-04-30',
        scope: 'Hall 2'
      })
      .invoice('RE-1', '2025-06-01', '500.00', {
        ...later,
        lines: [{ item: 'Hall 1', net: '500.00' }, { item: 'Hall 2' }]
      })
      .pay('2025-06-10', '500.00', 'RE-1')
      .run(({ bills: [{ key }] }) => ({
        papers: [],
        bills: [
          {
            key,
            contract: 'c',
            scopes: [],
            items: [{ invoiceItem: 'Hall 2', agreedItems: [], scopes: ['Hall 2'] }]
          }
        ]
      }));
    assert.deepEqual([claims, asks], [[], ['invoice_total_unreadable']]);
  });

  it('only asks when the contract ran out and the work went on', () => {
    const { claims, asks } = archive()
      .contract('c', { endDate: '2025-03-31' })
      .invoice('RE-1', '2025-05-01', '900.00', period('2025-04-01', '2025-04-30'))
      .pay('2025-05-10', '900.00', 'RE-1')
      .run();
    assert.deepEqual([claims, asks], [[], ['after_fixed_end']]);
  });

  it('asks which contract a termination is for when there are two', () => {
    const papers = () =>
      archive()
        .contract('c1', {})
        .contract('c2', { date: '2024-02-01' })
        .paper('t', 'termination', { date: '2025-01-10', terminatedFor: '2025-04-30' })
        .invoice('RE-1', '2025-06-01', '900.00', period('2025-05-01', '2025-05-31'))
        .pay('2025-06-10', '900.00', 'RE-1');
    assert.deepEqual(papers().run().claims, []);
    assert.deepEqual(papers().run().asks, ['paper_without_contract']);
    const linked = papers().run(task => ({
      papers: [{ doc: 't', contract: 'c1' }],
      bills: task.bills.map(b => ({ key: b.key, contract: 'c1', scopes: [], items: [] }))
    }));
    assert.deepEqual(linked.claims, [['after_termination', '900.00']]);
  });
});

describe('money finder: agreed prices', () => {
  const billed = (contract, line, extra = a => a) =>
    extra(archive().contract('c', contract))
      .invoice('RE-1', '2025-03-01', line.net, {}, line)
      .pay('2025-03-10', line.net, 'RE-1')
      .run();

  it('claims only what is above the yearly limit for price rises', () => {
    const contract = {
      prices: [{ item: 'Service', price: '12.00' }],
      priceCap: { percent: '3' }
    };
    const notice = a =>
      a.paper('n', 'price_list', {
        date: '2024-11-20',
        effectiveFrom: '2025-01-01',
        prices: [{ item: 'Service', price: '12.90' }]
      });
    const line = { quantity: '100', price: '12.90', net: '1290.00' };
    assert.deepEqual(billed(contract, line, notice).claims, [['above_contract', '54.00']]);
    const small = { quantity: '100', price: '12.30', net: '1230.00' };
    assert.deepEqual(billed(contract, small).asks, ['raised_without_notice']);
    assert.deepEqual(billed(contract, small, notice).clears, ['raised_within_cap']);
  });

  it('keeps the places of a small unit price', () => {
    const contract = {
      prices: [{ item: 'Service', price: '0.2845' }],
      priceCap: { percent: '1' }
    };
    const line = price => ({
      quantity: '10000',
      price,
      net: String(Number(price) * 10000).concat('.00')
    });
    assert.deepEqual(billed(contract, line('0.2873')).asks, ['raised_without_notice']);
    assert.deepEqual(billed(contract, line('0.2973')).claims, [['above_contract', '100.00']]);
  });

  it('counts a price limit only from the day it starts', () => {
    const line = { quantity: '100', price: '12.90', net: '1290.00' };
    const { claims } = archive()
      .contract('c', { prices: [{ item: 'Service', price: '12.00' }] })
      .paper('a', 'amendment', { date: '2025-02-01', agreed: true, priceCap: { percent: '3' } })
      .invoice('RE-1', '2025-01-05', '1290.00', {}, line)
      .invoice('RE-2', '2025-03-05', '1290.00', {}, line)
      .pay('2025-01-10', '1290.00', 'RE-1')
      .pay('2025-03-10', '1290.00', 'RE-2')
      .run();
    assert.deepEqual(claims, [
      ['above_contract', '90.00'],
      ['above_contract', '54.00']
    ]);
  });

  it('checks a supplier whose only agreement is a price list, also after the matching', () => {
    const { claims } = archive()
      .paper('p', 'price_list', {
        date: '2024-01-01',
        prices: [{ item: 'Service', price: '10.00' }]
      })
      .invoice('RE-1', '2025-03-01', '1200.00', {}, { quantity: '100', price: '12.00' })
      .pay('2025-03-10', '1200.00', 'RE-1')
      .run(({ bills }) => ({
        papers: [],
        bills: bills.map(({ key }) => ({ key, scopes: [], items: [] }))
      }));
    assert.deepEqual(claims, [['above_contract', '200.00']]);
  });

  it('uses an amendment that names only people, and says so when nobody knows whose it is', () => {
    const contract = { contractNumber: 'SSP-08', prices: [{ item: 'Service', price: '31.50' }] };
    const line = { quantity: '100', price: '33.10', net: '3310.00' };
    const amendment = facts => a =>
      a.paper('n', 'amendment', {
        supplier: null,
        date: '2024-05-14',
        prices: [{ item: 'Service', price: '33.10' }],
        ...facts
      });
    assert.deepEqual(billed(contract, line).claims, [['above_contract', '160.00']]);
    assert.deepEqual(billed(contract, line, amendment({ contractNumber: 'SSP-08' })).clears, [
      'new_price_agreed'
    ]);
    assert.deepEqual(billed(contract, line, amendment({ contractDate: '2023-12-01' })).claims, []);
    assert.deepEqual(billed(contract, line, amendment({})).asks, ['paper_without_supplier']);
  });

  it('knows that "more than 400" does not hold for 400', () => {
    const contract = {
      prices: [
        { item: 'Service', price: '41.00' },
        { item: 'Service', price: '38.50', moreThan: '400' }
      ]
    };
    assert.deepEqual(
      billed(contract, { quantity: '400', price: '41.00', net: '16400.00' }).claims,
      []
    );
    assert.deepEqual(
      billed(contract, { quantity: '436', price: '41.00', net: '17876.00' }).claims,
      [['above_contract', '1090.00']]
    );
  });

  it('asks when a price is for one site and the invoice names none', () => {
    const { claims, asks } = billed({}, { price: '90.00', net: '90.00' }, a =>
      a.paper('n', 'amendment', {
        date: '2024-05-01',
        scope: 'Werk Nord',
        prices: [{ item: 'Service', price: '80.00' }]
      })
    );
    assert.deepEqual([claims, asks], [[], ['price_site_open']]);
  });
});

describe('money finder: discounts', () => {
  const terms = { percent: '2', days: '14' };
  const paid = (cashDiscount, facts = {}, contract = {}) =>
    archive()
      .contract('c', { cashDiscount: { ...terms, ...cashDiscount }, ...contract })
      .invoice('RE-1001', '2024-09-01', '10000.00', facts)
      .pay('2024-09-14', '10000.00', 'RE-1001');

  it('counts the days from where the contract says', () => {
    assert.deepEqual(paid({}).run().claims, [['missed_discount', '200.00']]);
    const from = { from: 'delivery' };
    assert.deepEqual(paid(from, { deliveryDate: '2024-08-20' }).run().claims, []);
    assert.deepEqual(paid(from).run().asks, ['discount_start_unknown']);
  });

  it('gives no discount while an older invoice is overdue, when the contract says so', () => {
    const rule = { notWhileOverdue: true };
    assert.deepEqual(paid(rule).run().asks, ['discount_overdue_unknown']);
    const due = { paymentDays: '30' };
    assert.deepEqual(paid(rule, {}, due).run().claims, [['missed_discount', '200.00']]);
    const late = paid(rule, {}, due)
      .invoice('RE-0900', '2024-07-20', '500.00')
      .pay('2024-09-30', '500.00', 'RE-0900')
      .run();
    assert.deepEqual(late.claims, []);
    assert.ok(late.clears.includes('discount_not_while_overdue'));
  });
});

describe('money finder: a discount and other payments', () => {
  const contract = { cashDiscount: { percent: '2', days: '14' } };
  const paid = amount =>
    archive()
      .contract('c', contract)
      .invoice('RE-1001', '2024-09-01', '10000.00')
      .pay('2024-09-14', '10000.00', 'RE-1001')
      .pay('2024-10-14', amount, 'RE-1001', 'in')
      .run();

  it('claims no discount on money that came back', () => {
    assert.deepEqual(paid('10000.00').claims, []);
    const part = paid('4000.00');
    assert.deepEqual([part.claims, part.asks], [[], ['discount_with_refund']]);
  });

  it('does not count a discount that was taken too late as owed to the buyer', () => {
    const { claims } = archive()
      .contract('c', contract)
      .invoice('RE-1001', '2024-09-01', '10000.00')
      .pay('2024-11-14', '9800.00', 'RE-1001')
      .run();
    assert.deepEqual(claims, []);
  });
});

describe('money finder: index clauses', () => {
  const series = [
    {
      id: 'ix1',
      name: 'Testindex',
      values: { '2022-09': '100', '2023-09': '110', '2024-04': '99', '2024-09': '99' }
    }
  ];
  const clause = {
    index: 'Testindex',
    direction: 'both',
    trigger: 'automatic',
    thresholdPercent: '5'
  };
  const run = (extra, date = '2025-02-01', indexes = series) =>
    archive()
      .contract('c', {
        date: '2024-01-15',
        prices: [{ item: 'Service', price: '1000.00' }],
        indexClause: { ...clause, ...extra }
      })
      .invoice('RE-1', date, '1000.00', { deliveryDate: date })
      .pay('2025-03-10', '1000.00', 'RE-1')
      .run(null, indexes);
  const january = { reviews: [{ adjustMonth: 1, referenceMonth: 9 }] };

  it('takes the starting level from the index when the clause names a month', () => {
    assert.deepEqual(run({ baseMonth: '2023-09', ...january }).claims, [
      ['unused_index', '100.00']
    ]);
  });

  it('uses a clause only from the day it starts', () => {
    const { claims } = archive()
      .contract('c', {
        date: '2024-01-15',
        prices: [{ item: 'Service', price: '1000.00' }]
      })
      .paper('a', 'amendment', {
        date: '2024-02-01',
        effectiveFrom: '2025-06-01',
        indexClause: { ...clause, baseMonth: '2023-09', ...january }
      })
      .invoice('RE-1', '2025-02-01', '1000.00', { deliveryDate: '2025-02-01' })
      .pay('2025-03-10', '1000.00', 'RE-1')
      .run(null, series);
    assert.deepEqual(claims, []);
  });

  it('compares with the year before when the clause says so', () => {
    assert.deepEqual(run({ compare: 'year_before', ...january }).claims, [
      ['unused_index', '100.00']
    ]);
  });

  it('knows several review days in a year', () => {
    const reviews = [
      { adjustMonth: 1, referenceMonth: 9 },
      { adjustMonth: 7, referenceMonth: 4 }
    ];
    assert.deepEqual(run({ baseMonth: '2023-09', reviews }, '2024-08-01').claims, [
      ['unused_index', '100.00']
    ]);
  });

  it('keeps the places of a small price and the step for a quantity', () => {
    const { claims } = archive()
      .contract('c', {
        date: '2024-01-15',
        prices: [
          { item: 'Service', price: '0.2845' },
          { item: 'Service', price: '0.2445', moreThan: '40000' }
        ],
        indexClause: { ...clause, baseMonth: '2023-09', ...january }
      })
      .invoice('RE-1', '2025-02-01', '2845.00', {}, { quantity: '10000', price: '0.2845' })
      .invoice('RE-2', '2025-02-03', '12225.00', {}, { quantity: '50000', price: '0.2445' })
      .pay('2025-03-10', '2845.00', 'RE-1')
      .pay('2025-03-10', '12225.00', 'RE-2')
      .run(null, series);
    // 0.2845 falls by 10 % to 0.2561, and 0.2445 to 0.2201.
    assert.deepEqual(claims, [
      ['unused_index', '1220.00'],
      ['unused_index', '284.00']
    ]);
  });

  it('asks when a month of the clause is not in its words', () => {
    const { reading, problems } = checkReading(
      { id: 'c', pages: ['Prices follow the Testindex each January.'] },
      {
        kind: 'contract',
        indexClause: {
          index: 'Testindex',
          ...january,
          quote: 'Prices follow the Testindex each January.'
        }
      }
    );
    assert.deepEqual(reading.indexClause.reviews, []);
    assert.deepEqual(
      problems.map(p => p.code),
      ['month_not_in_quote']
    );
  });

  it('claims nothing when the clause only allows talks, and asks when it is not complete', () => {
    const talks = run({ baseMonth: '2023-09', trigger: 'negotiation', ...january });
    assert.deepEqual([talks.claims, talks.clears], [[], ['index_only_talks']]);
    const open = run({ baseMonth: '2023-09' });
    assert.deepEqual([open.claims, open.asks], [[], ['index_index_month_missing']]);
  });
});

describe('money finder: matching', () => {
  it('gives the same tasks for the same readings and refuses names that contradict a number', () => {
    const is = value => ({ value, quote: value, page: 1 });
    const paper = (doc, kind, number) => ({
      doc,
      kind,
      supplier: is(SUPPLIER),
      contractNumber: is(number)
    });
    const readings = [
      paper('c1', 'contract', 'A-1'),
      paper('c2', 'contract', 'B-2'),
      { ...paper('i1', 'invoice', 'A-1'), lines: [] }
    ];
    assert.deepEqual(matchTasks(readings), matchTasks(structuredClone(readings)));
    const result = findMoney({
      documents: readings.map(r => ({ id: r.doc, title: r.doc, pages: [`${SUPPLIER} A-1 B-2`] })),
      readings: readings.map(r => structuredClone(r)),
      payments: { rows: [] },
      matches: [{ id: 'm1', papers: null, bills: [{ key: 'b1', contract: 'c2', items: 'x' }] }]
    });
    assert.ok(!result.readings.some(r => r.kind === 'invoice' && r.contractDoc));
  });
});
