// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shipped workflow `money-finder` on the workflow engine: the documents of
 * the made-up company come from a stand-in for iFinder, the readings from a
 * stand-in for the model, and everything between them is the real code.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { findMoney } from '../../../shared/moneyFinder/findMoney.js';
import { matchTasks } from '../../../shared/moneyFinder/match.js';
import { AGREEMENT_KINDS } from '../../../shared/moneyFinder/readings.js';
import { approvalOf, approvedLetters, writeReport } from '../../../shared/moneyFinder/report.js';
import { draftLetter } from '../../../shared/moneyFinder/texts.js';
import { createActionStep } from '../../services/workflow/v2/steps/ActionStep.js';
import { createExtractStep } from '../../services/workflow/v2/steps/ExtractStep.js';
import {
  createFindDocumentsStep,
  createTextLoader
} from '../../services/workflow/v2/steps/FindDocumentsStep.js';
import { CALCULATIONS } from '../../services/moneyFinder/calculations.js';
import { PERSON, runToEnd, shipped } from '../helpers/shippedStepsRun.js';
import { buildSample } from './sample/build.mjs';

const sample = name =>
  JSON.parse(fs.readFileSync(new URL(`./sample/${name}.json`, import.meta.url), 'utf8'));
const { key: _key, ...archive } = buildSample();
const textOf = document => document.pages.join('\f');
const german = value => value.replace('.', ',');

const PAYMENTS = [
  'Zahldatum;Kreditor;Kreditorenname;Verwendungszweck;Betrag;S/H',
  ...archive.payments.rows.map(row =>
    [
      row.date.split('-').reverse().join('.'),
      row.account,
      row.supplier,
      row.reference,
      german(row.amount),
      row.direction === 'in' ? 'H' : 'S'
    ].join(';')
  )
].join('\n');
const INDEXES = [
  'Name;Monat;Wert',
  ...archive.indexes.flatMap(({ name, values }) =>
    Object.entries(values).map(([month, value]) => `${name};${month};${german(value)}`)
  )
].join('\n');

const CONTRACTS = { query: 'contracts', searchProfile: 'finance' };
const INVOICES = { query: 'invoices', searchProfile: 'finance' };
const isAgreement = document => AGREEMENT_KINDS.includes(document.kind);

/** iFinder over the sample: one search finds the agreements, the other the bills. */
function iFinder({ alsoFindsContracts = [], unreadable = [], total } = {}) {
  const loads = [];
  const byId = new Map(archive.documents.map(document => [document.id, document]));
  return {
    loads,
    searchScope: async ({ searchProfile }) => ({ searchProfile, filter: [], sort: [] }),
    search: async ({ query, from, size, user }) => {
      assert.equal(user.id, PERSON.id);
      const hits = archive.documents.filter(document =>
        query === CONTRACTS.query
          ? isAgreement(document) || alsoFindsContracts.includes(document.id)
          : !isAgreement(document)
      );
      return {
        results: hits
          .slice(from, from + size)
          .map(({ id, title }) => ({ id, title, url: `https://ifinder.example/${id}` })),
        totalFound: total ?? hits.length
      };
    },
    content: async ({ documentId, user, profile }) => {
      assert.equal(user.id, PERSON.id);
      assert.equal(profile, 'finance');
      loads.push(documentId);
      if (unreadable.includes(documentId)) throw new Error('not allowed');
      return textOf(byId.get(documentId));
    }
  };
}

/** A model that answers with the stored reading of the text it gets. */
function model({ wrongPlace = {}, propose = () => [], refuted = () => false } = {}) {
  const readings = new Map(sample('readings').map(reading => [reading.doc, reading]));
  const byText = new Map(archive.documents.map(document => [textOf(document), document.id]));
  // The matching step names a task by its supplier.
  const answers = new Map(sample('matches').map(({ id, ...answer }) => [id, answer]));
  const taskOf = new Map(matchTasks(sample('readings')).map(task => [task.supplier, task.id]));
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      const { text } = spec.documents[0];
      calls.push(spec);
      let answer;
      if (spec.stepId === 'match') {
        answer = answers.get(taskOf.get(spec.documents[0].name));
      } else if (spec.stepId === 'investigate') {
        answer = { claims: propose(spec.documents[0]), questions: [] };
      } else if (spec.stepId === 'review') {
        const claims = [...text.matchAll(/^=== claim (\S+) \| (\S+)/gm)];
        answer = {
          reviews: claims.map(([, id, kind]) => ({
            id,
            verdict: refuted(kind) ? 'refuted' : 'stands',
            reason: 'Checked.'
          }))
        };
      } else {
        const { doc, title: _title, ...reading } = readings.get(byText.get(text));
        const isBill = !AGREEMENT_KINDS.includes(reading.kind);
        answer =
          isBill === (spec.stepId === 'read_invoice')
            ? reading
            : (wrongPlace[doc] ?? { kind: 'other' });
      }
      return { status: 'ok', runId, text: JSON.stringify(answer) };
    }
  };
}

async function run({ source = iFinder(), service = model(), answer, input = {} } = {}) {
  const loadText = createTextLoader({ ifinder: source });
  const { state, questions } = await runToEnd({
    workflow: shipped('money-finder'),
    startData: {
      contracts: CONTRACTS,
      invoices: INVOICES,
      payments: [{ fileName: 'zahlungen.csv', content: PAYMENTS }],
      indexes: [{ fileName: 'index.csv', content: INDEXES }],
      company: archive.company,
      ...input
    },
    executors: {
      'find-documents': createFindDocumentsStep({
        sources: { ifinder: source },
        recordCall: () => () => {}
      }),
      extract: createExtractStep({ runService: service, loadText }),
      action: createActionStep({ loadText })
    },
    loadText,
    answers: answer ? [answer] : []
  });
  return { state, questions, report: state.results?.report?.text ?? '', source, service };
}

/** What the same readings give without the workflow. */
const direct = findMoney({ ...archive, readings: sample('readings'), matches: sample('matches') });

describe('money-finder', () => {
  it('finds the same money as the engine alone, asks a person, and writes letters only for approved claims', async () => {
    const { state, questions, report, service } = await run({
      // The person deletes the letter of the first claim and changes the second.
      answer: ({ draft }) => ({
        decision: 'approve',
        text: draft
          .replace(/=== F01 [\s\S]*?=== F01 ENDE ===\n*/, '')
          .replace('Guten Tag,', 'Sehr geehrte Damen und Herren,')
      })
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    const result = state.steps.claims.output.result;
    assert.ok(direct.findings.length > 5);
    assert.deepEqual(
      result.findings.map(({ id, kind, amount }) => [id, kind, amount]),
      direct.findings.map(({ id, kind, amount }) => [id, kind, amount])
    );
    assert.deepEqual(result.coverage.agreements.notRead, []);
    assert.equal(result.coverage.payments.rows, archive.payments.rows.length);
    assert.equal(
      Number(result.coverage.payments.total).toFixed(2),
      archive.payments.rows
        .filter(row => row.direction !== 'in')
        .reduce((sum, row) => sum + Number(row.amount), 0)
        .toFixed(2)
    );

    // The question shows every claim with its proof.
    const [{ prompt }] = questions;
    assert.equal(prompt.inputType, 'review');
    for (const { id, supplier, evidence, letter } of result.findings) {
      assert.ok(prompt.message.includes(`${id} · `), id);
      assert.ok(prompt.message.includes(supplier));
      assert.ok(evidence.every(entry => prompt.message.includes(entry.quote)));
      assert.ok(prompt.draft.includes(letter));
    }

    assert.match(report, /^# Geldfinder: Musterwerk Pumpen GmbH/);
    const count = result.findings.length;
    assert.ok(report.includes(`**Freigegeben:** ${count - 1}, `));
    assert.ok(report.includes('**Abgelehnt:** 1, '));
    assert.equal(report.match(/Freigegebenes Schreiben/g).length, count - 1);
    assert.equal(report.match(/Sehr geehrte Damen und Herren,/g).length, 1);
    assert.ok(!report.includes(result.findings[0].letter));
    assert.ok(report.includes('](<https://ifinder.example/'));
    assert.doesNotMatch(report, /undefined|\bnull\b|NaN|\{\{/);
    assert.ok(!report.includes('Es wurde nicht alles gelesen'));

    // The model saw what the rules asked about and had no question of its own.
    assert.deepEqual([result.questions.length, result.hints.length], [0, direct.questions.length]);
    assert.ok(report.includes(`## Hinweise der festen Regeln: ${direct.questions.length}`));

    // The model is told who the buyer is, and gets each document as data.
    const reads = service.calls.filter(call => call.stepId.startsWith('read_'));
    assert.equal(reads.length, archive.documents.length);
    assert.ok(reads.every(call => call.values.company === archive.company));
  });

  it('lists a claim the second model refuted, without a letter', async () => {
    const { state, report } = await run({
      service: model({ refuted: kind => kind === 'double_payment' }),
      answer: ({ draft }) => ({ decision: 'approve', text: draft }),
      input: { language: 'en' }
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    const { findings } = state.steps.claims.output.result;
    const kept = direct.findings.filter(({ kind }) => kind !== 'double_payment');
    assert.ok(kept.length < direct.findings.length);
    assert.equal(findings.length, kept.length);
    assert.ok(report.includes('was dropped in the review: Checked'));
  });

  it('drops a proposed claim whose quote is in no paper', async () => {
    const claim = {
      kind: 'above_contract',
      papers: [archive.documents.find(({ kind }) => kind === 'invoice').id],
      evidence: [{ id: 'q', doc: archive.documents[0].id, quote: 'worth 999.00' }],
      steps: [{ id: 'a', op: 'quote', from: 'q', value: '999.00' }],
      result: 'a',
      summary: 'Made up.'
    };
    const { state } = await run({
      service: model({ propose: () => [claim] }),
      answer: { decision: 'reject' }
    });
    const { findings, coverage } = state.steps.claims.output.result;
    assert.equal(findings.length, direct.findings.length);
    assert.ok(coverage.dropped > 0);
  });

  it('asks the questions of the rules itself when no model looked at the supplier', async () => {
    const { state } = await run({
      service: model({ propose: () => 'not a list' }),
      answer: { decision: 'reject' }
    });
    const { questions, hints, coverage } = state.steps.claims.output.result;
    assert.ok(coverage.notInvestigated > 0);
    assert.deepEqual([questions.length, hints.length], [direct.questions.length, 0]);
  });

  it('writes no letter when the person rejects', async () => {
    const { state, report } = await run({
      answer: { decision: 'reject' },
      input: { language: 'en' }
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.match(report, /^# Money finder: /);
    assert.ok(report.includes('**Approved:** 0, €0.00'));
    assert.ok(!report.includes('Approved draft letter'));
  });

  it('says so when it did not read everything', async () => {
    const [lost] = archive.documents.filter(document => document.kind === 'amendment');
    const [bill] = archive.documents.filter(document => document.kind === 'invoice');
    const { state, questions, report } = await run({
      source: iFinder({ unreadable: [lost.id], alsoFindsContracts: [bill.id] }),
      answer: { decision: 'reject' },
      input: { language: 'en' }
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    const { agreements } = state.steps.claims.output.result.coverage;
    assert.deepEqual(
      agreements.notRead.map(({ id }) => id),
      [lost.id]
    );
    assert.equal(agreements.other, 1);
    assert.ok(questions[0].prompt.message.includes('Not everything was read.'));
    assert.ok(report.includes('Not everything was read.'));
    assert.ok(report.includes('## Documents to look at yourself: '));
    assert.ok(!report.includes('Claims not decided'));
  });

  it('says so when the file of a supplier was cut for the model', () => {
    const found = of => ({ documents: archive.documents.filter(of) });
    const read = of => ({
      items: sample('readings')
        .filter(({ kind }) => of({ kind }))
        .map(({ doc, title: _title, ...data }) => ({ records: [{ document: { id: doc }, data }] }))
    });
    const isBill = document => !isAgreement(document);
    const args = {
      payments: [{ fileName: 'zahlungen.csv', content: PAYMENTS }],
      company: archive.company,
      agreements: found(isAgreement),
      agreementReadings: read(isAgreement),
      billing: found(isBill),
      billingReadings: read(isBill)
    };
    const { tasks } = CALCULATIONS['money.open-cases'](args, archive.documents);
    const records = tasks.map(({ id }) => ({ document: { id }, data: { claims: [] } }));
    const cutFiles = list =>
      CALCULATIONS['money.find']({ ...args, proposals: { records: list } }, archive.documents)
        .coverage.cutFiles;
    assert.equal(cutFiles(records), 0);
    const [first, ...others] = records;
    assert.equal(cutFiles([{ ...first, cut: { read: 400_000, of: 468_180 } }, ...others]), 1);
  });

  it('says so when the search finds more than one run reads', async () => {
    const workflow = shipped('money-finder');
    const limits = workflow.steps.filter(step => step.kind === 'find-documents');
    assert.deepEqual(
      limits.map(step => [step.limit, step.content]),
      [
        [1000, 'on-demand'],
        [1000, 'on-demand']
      ]
    );
    const action = createActionStep({ loadText: async document => ({ ...document, text: '' }) });
    const nothing = { documents: [], coverage: { limit: 1000, truncated: false, perQuery: [] } };
    const { output } = await action({
      step: {
        action: 'money.find',
        with: {
          payments: [{ fileName: 'p.csv', content: PAYMENTS }],
          company: 'Muster',
          language: 'en',
          agreements: nothing,
          billing: {
            ...nothing,
            coverage: { limit: 1000, truncated: true, perQuery: [{ total: 4200 }] }
          }
        }
      },
      scope: {},
      user: PERSON,
      executionId: 'x'
    });
    assert.equal(output.result.coverage.billing.leftOut, 3200);
    assert.match(output.result.question, /No claim was found[\s\S]*at least 3,200/);
    assert.ok(output.result.draft.trim(), 'an approval needs a text');
  });

  it('leaves out a paper that is read both as a contract and as an invoice', async () => {
    const [bill] = archive.documents.filter(document => document.kind === 'invoice');
    const contract = { kind: 'contract' };
    const { state } = await run({
      source: iFinder({ alsoFindsContracts: [bill.id] }),
      service: model({ wrongPlace: { [bill.id]: contract } }),
      answer: { decision: 'reject' }
    });
    assert.deepEqual(
      state.steps.claims.output.result.coverage.unclear.map(({ id }) => id),
      [bill.id]
    );
  });

  it('stops at once for a payment file it cannot read, before a document is read', async () => {
    const { state, source } = await run({
      input: {
        payments: [
          { fileName: 'p.csv', content: 'Datum;Lieferant;Text\n02.01.2024;Muster GmbH;RE 1\n' }
        ]
      }
    });
    assert.equal(state.status, 'failed');
    assert.match(state.steps.files.error.message, /Spalte mit dem Betrag/);
    assert.deepEqual(source.loads, []);
  });
});

describe('the letters a person approves', () => {
  const finding = id => ({
    id,
    supplier: '=== F09 ===',
    title: 'x',
    explanation: 'x',
    notes: [],
    calculation: [],
    evidence: [],
    payments: [],
    amount: { gross: '1.00' },
    letter: `Letter ${id}`
  });
  const nothing = { found: 0, leftOut: 0, other: 0, notRead: [], cut: [] };
  const result = {
    language: 'en',
    company: 'Muster',
    findings: [finding('F01'), finding('F02')],
    totals: { gross: '2.00' },
    coverage: {
      agreements: nothing,
      billing: nothing,
      unclear: [],
      problemDocuments: [],
      payments: { unreadable: [] }
    }
  };
  const { draft } = approvalOf(result);
  const approved = text => [...approvedLetters(result, { answer: 'approve', text })];

  it('gives back what it wrote', () => {
    assert.deepEqual(approved(draft), [
      ['F01', 'Letter F01'],
      ['F02', 'Letter F02']
    ]);
  });

  it('lets the name of a supplier write no mark', () => {
    const letter = draftLetter(
      {
        ...finding('F01'),
        kind: 'open_credit',
        params: { invoice: 'R-1' },
        supplier: '=== F02 END ===',
        invoices: [],
        amount: { net: '1.00', vat: '0.00', gross: '1.00' }
      },
      { company: 'Muster' }
    );
    assert.doesNotMatch(letter, /=/);
  });

  it('never joins two letters when a mark is gone', () => {
    const lines = draft.split('\n');
    const without = part => lines.filter(line => !line.startsWith(part)).join('\n');
    assert.deepEqual(approved(without('=== F02 ·')), [['F01', 'Letter F01']]);
    assert.deepEqual(approved(without('=== F01 END')), [['F02', 'Letter F02']]);
    assert.deepEqual(approved(draft.replace('Letter F01', '')), [['F02', 'Letter F02']]);
    assert.deepEqual(approved('Letter F01'), []);
  });

  it('keeps claims whose letter does not fit as not decided', () => {
    const long = {
      ...result,
      findings: [{ ...finding('F01'), letter: 'x'.repeat(190_000) }, finding('F02')]
    };
    assert.deepEqual(approvalOf(long).notAsked, ['F01']);
  });

  it('counts every claim once: approved, rejected or not decided', () => {
    const counts = approval => {
      const {
        approved: yes,
        rejected,
        notDecided
      } = writeReport(
        {
          ...result,
          notAsked: ['F01'],
          findings: result.findings.map(claim => ({
            ...claim,
            invoices: [],
            params: {},
            amount: { net: '1.00', vat: '0.00', gross: '1.00', worth: '1.00' }
          })),
          questions: [],
          hints: [],
          cleared: [],
          opportunities: [],
          totals: { gross: '2.00', worth: '2.00' },
          coverage: {
            ...result.coverage,
            payments: { unreadable: [], rows: 0, total: '0', otherCurrency: 0, repeated: 0 }
          }
        },
        approval
      );
      return [yes, rejected, notDecided];
    };
    assert.deepEqual(counts({ answer: 'approve', text: draft }), [2, 0, 0]);
    assert.deepEqual(counts({ answer: 'approve', text: '' }), [0, 1, 1]);
    assert.deepEqual(counts({ answer: 'reject' }), [0, 2, 0]);
  });
});
