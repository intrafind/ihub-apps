// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The money finder on the made-up company: the planted money is found to the
 * cent, the traps are left alone, and a finding that was tampered with does
 * not pass the second calculation. The readings come from a model that saw the
 * papers and not the answers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildSample } from './sample/build.mjs';
import { findMoney } from '../../../shared/moneyFinder/findMoney.js';
import { caseFiles, investigateText } from '../../../shared/moneyFinder/investigate.js';
import { verifyFinding } from '../../../shared/moneyFinder/verify.js';
import { draftLetter, explain, sentence, stepLabel } from '../../../shared/moneyFinder/texts.js';
import { Calculation } from '../../../shared/moneyFinder/calculation.js';
import { cents, div } from '../../../shared/moneyFinder/decimal.js';
import {
  datesIn,
  holdsNegative,
  holdsNumber,
  datesInYear,
  locate,
  monthsIn
} from '../../../shared/moneyFinder/quotes.js';
import { mentions } from '../../../shared/moneyFinder/names.js';

const read = name => JSON.parse(fs.readFileSync(new URL(`./sample/${name}.json`, import.meta.url)));
const { key, ...archive } = buildSample();
const run = (readings = read('readings'), extra = {}) =>
  findMoney({ ...archive, readings, matches: read('matches'), ...extra });
const result = run();

describe('money finder: the sample company', () => {
  it('finds the planted money and nothing else', () => {
    const sums = list => {
      const out = {};
      for (const { kind, supplier, worth } of list) {
        out[`${supplier}|${kind}`] = Number(
          ((out[`${supplier}|${kind}`] ?? 0) + Number(worth)).toFixed(2)
        );
      }
      return out;
    };
    assert.deepEqual(
      sums(result.findings.map(f => ({ ...f, worth: f.amount.worth }))),
      sums(key.money)
    );
    assert.deepEqual(result.problems, []);
  });

  it('asks instead of claiming when two signed papers contradict each other', () => {
    assert.deepEqual(
      result.questions.map(q => q.code),
      ['price_two_prices']
    );
  });

  it('gives the reason for what looks wrong and is not', () => {
    const codes = new Set(result.cleared.map(c => c.code));
    for (const code of [
      'refunded',
      'part_payments',
      'set_off',
      'cancelled_and_billed_again',
      'billed_later_for_time_before_end',
      'new_price_agreed',
      'paid_too_late_for_discount',
      'regular_invoices'
    ]) {
      assert.ok(codes.has(code), code);
    }
    assert.deepEqual(
      result.opportunities.map(o => o.code),
      ['index_on_request']
    );
  });

  it('gets the same result when somebody else calculates', () => {
    for (const finding of result.findings)
      assert.ok(verifyFinding(finding, archive).ok, finding.id);
  });

  it('does not accept a changed amount, quote or payment', () => {
    const change = edit => {
      const finding = structuredClone(result.findings.find(f => f.kind === 'double_payment'));
      edit(finding);
      return verifyFinding(finding, archive).ok;
    };
    assert.equal(
      change(() => {}),
      true
    );
    assert.equal(
      change(f => {
        f.calculation.at(-1).value = '2558.51';
      }),
      false
    );
    assert.equal(
      change(f => {
        f.evidence[0].quote += ' x';
      }),
      false
    );
    assert.equal(
      change(f => {
        f.calculation[0].source.payment = 1;
      }),
      false
    );
    assert.equal(
      change(f => {
        f.amount.gross = '9999.00';
      }),
      false
    );
  });

  it('writes every text in both languages without a gap', () => {
    for (const lang of ['en', 'de']) {
      for (const finding of result.findings) {
        const letter = draftLetter(finding, { company: archive.company, lang });
        for (const text of [
          letter,
          explain(finding, lang),
          ...finding.calculation.map(s => stepLabel(s, lang))
        ]) {
          assert.doesNotMatch(text, /undefined|null|NaN|\{\w+\}/);
          assert.ok(text.length > 1);
        }
      }
      for (const entry of [...result.questions, ...result.cleared, ...result.opportunities]) {
        assert.notEqual(sentence(entry, lang), entry.code);
        assert.doesNotMatch(sentence(entry, lang), /undefined|\{\w+\}/);
      }
    }
  });
});

describe('money finder: reading mistakes never become a claim', () => {
  it('drops a price whose quote does not hold it', () => {
    const readings = read('readings');
    const amendment = readings.find(r => r.doc === 'kb-nachtrag-1');
    amendment.prices[0].price = '1890.00';
    const changed = run(readings);
    assert.equal(changed.problems[0].code, 'number_not_in_quote');
    assert.ok(
      !changed.findings.some(f => f.kind === 'above_contract' && f.supplier.startsWith('Klarblick'))
    );
  });

  it('drops a quote that is not in the paper', () => {
    const readings = read('readings');
    readings.find(r => r.doc === 'ec-termination').terminatedFor.quote =
      'The Agreement ended on 28 February 2025.';
    const changed = run(readings);
    assert.equal(changed.problems[0].code, 'quote_not_found');
    assert.ok(!changed.findings.some(f => f.kind === 'after_termination'));
  });
});

describe('money finder: scans on which much is not readable', () => {
  // The same numbers on every run, so that a failure can be repeated.
  const randomFrom = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const without = (value, share, random) => {
    if (Array.isArray(value)) return value.map(part => without(part, share, random));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => ['doc', 'kind'].includes(key) || random() >= share)
        .map(([key, part]) => [key, without(part, share, random)])
    );
  };
  const readings = read('readings');

  it('ends every run, whatever fact is missing, and proves what it claims', () => {
    const fields = new Set(readings.flatMap(Object.keys).filter(k => !['doc', 'kind'].includes(k)));
    const damaged = [...fields].map(field =>
      readings.map(reading => ({ ...reading, [field]: undefined }))
    );
    const random = randomFrom(7);
    for (let i = 0; i < 40; i++) damaged.push(without(readings, [0.03, 0.1, 0.3][i % 3], random));
    for (const some of damaged) {
      const { findings, readings: used, ...rest } = run(some);
      caseFiles(archive, used, { findings, readings: used, ...rest }).files.map(investigateText);
      for (const finding of findings) assert.ok(verifyFinding(finding, archive).ok, finding.kind);
    }
  });

  it('calls an invoice without a readable number by the title of its paper', () => {
    const { findings } = run(readings.map(reading => ({ ...reading, number: undefined })));
    const titles = new Set(archive.documents.map(document => document.title));
    assert.ok(findings.flatMap(f => f.invoices).every(invoice => titles.has(invoice.number)));
  });
});

describe('money finder: parts', () => {
  it('rounds half a cent away from zero', () => {
    assert.equal(cents('1.005'), '1.01');
    assert.equal(cents('-1.005'), '-1.01');
    assert.equal(cents(div('1', '3')), '0.33');
  });

  it('reads German and English numbers', () => {
    assert.ok(holdsNumber('1.234,50 EUR', '1234.5'));
    assert.ok(holdsNumber('EUR 1,234.50', '1234.50'));
    assert.ok(holdsNumber('Menge 2 340,00', '340'));
    assert.ok(!holdsNumber('1.234,50 EUR', '234.50'));
    assert.ok(holdsNumber('0.2845 EUR/kWh', '0.2845') && holdsNumber('0,2845', '0.2845'));
    assert.ok(!holdsNumber('0.2845', '0.284') && !holdsNumber('0.2845', '5'));
  });

  it('reads dates in words and digits', () => {
    assert.deepEqual(datesIn('ab dem 1. Januar 2025'), ['2025-01-01']);
    assert.deepEqual(datesIn('28 February 2025'), ['2025-02-28']);
    assert.deepEqual(datesIn('am 03.06.2024'), ['2024-06-03']);
  });

  it('reads a minus only on the number it stands at', () => {
    for (const text of ['Total 100.00 -12.50', 'Rabatt −€ 12,50', '12,50- EUR', 'Less: - 12.50'])
      assert.ok(holdsNegative(text, '-12.50'), text);
    for (const text of ['RE-100', '2024-05 100,00', '5 - 100', '100.00 -12.50'])
      assert.ok(!holdsNegative(text, '-100'), text);
  });

  it('reads the months of a clause', () => {
    const months = text => [...monthsIn(text)].sort((a, b) => a - b);
    assert.deepEqual(months('zum 1. Januar nach dem Septemberindex'), [1, 9]);
    assert.deepEqual(months('The price may change on 01.07., level of 10/2023'), [7, 10]);
    assert.equal(months('the middle month of the quarter before').length, 12);
  });

  it('finds a quote across a line break, and only word for word', () => {
    const document = { pages: ['a', 'Der Preis\n  beträgt 5 EUR.'] };
    assert.deepEqual(locate(document, { quote: 'Der Preis beträgt 5 EUR' }), {
      page: 2,
      start: 0,
      end: 25
    });
    assert.equal(locate(document, { quote: 'der Preis beträgt' }), null);
  });

  it('takes no part of a number that is grouped with spaces', () => {
    const paper = text => ({ pages: [text] });
    assert.equal(locate(paper('Price 1 250.00 EUR'), { quote: '250.00' }), null);
    assert.equal(locate(paper('Price 1\u202f250.00 EUR'), { quote: '250.00' }), null);
    assert.equal(locate(paper('Price 1 250.00 EUR'), { quote: 'Price 1' }), null);
    assert.ok(locate(paper('Price 1 250.00 EUR'), { quote: 'Price 1 250.00' }));
    assert.ok(locate(paper('7     250   1.00'), { quote: '250 1.00' }));
  });

  it('keeps every place of a quantity', () => {
    const calc = new Calculation();
    const small = calc.product(calc.input('2', 'x'), calc.input('0.003', 'x'), 'x');
    assert.equal(calc.steps.at(-1).value, '0.006');
    assert.ok(small);
  });

  it('reads a span of days without the rest of its month', () => {
    const days = text => [...datesInYear(text, 2025)];
    assert.ok(days('10. bis 20. Mai').includes('2025-05-10'));
    assert.ok(!days('from 10 May to 20 May').includes('2025-05-31'));
    assert.ok(days('for May').includes('2025-05-31'));
  });

  it('finds an invoice number in a payment text, whole and not in part', () => {
    assert.ok(mentions('RE KB 2024 0317 v. 31.03.', 'KB-2024-0317'));
    assert.ok(!mentions('KB-2024-03171', 'KB-2024-0317'));
  });
});
