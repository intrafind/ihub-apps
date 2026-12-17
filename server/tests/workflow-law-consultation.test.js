// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The law consultation rebuilt on the new steps (#3774, slice F PR 65):
 * `law-consultation-upload` and `law-consultation-ifinder`, shipped next to
 * the legacy workflows they rebuild.
 *
 * - Both are version 2 workflows of the step kinds only, and the legacy ones
 *   stay as they are.
 * - Both run to their report on the new engine, on the synthetic statements
 *   and the synthetic iFinder result set of the legacy goldens, with the
 *   answers those goldens script.
 * - The five differences #3786 accepts as fixes show: a cut text says so,
 *   rows count from 1, the judge sees every query so far, an answer that does
 *   not match is asked for again, and no file gives "0 of 0".
 * - A document without text reaches no model; one that cannot be loaded does
 *   not fail the search.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';
import { WorkflowStatus } from '../services/workflow/StateManager.js';
import { renderTemplate } from '../services/templating/renderTemplate.js';
import { STATEMENT_ANSWERS, extraction } from './golden/surfaces/statementAnswers.js';
import {
  FOCUS,
  UPLOAD_ANSWERS,
  ifinderAnswersByTitle,
  resultSetSource,
  runRebuilt,
  runUpload,
  scriptedJudge,
  scriptedRunService,
  shippedWorkflow,
  uploadedStatements
} from './golden/surfaces/lawConsultationRebuilt.js';

const DEFAULTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../defaults/workflows'
);
const REBUILT = ['law-consultation-upload', 'law-consultation-ifinder'];
const LEGACY = ['stellungnahmen-review-v2', 'stellungnahmen-review-ifinder-v2'];

describe('the rebuilt law consultation as shipped', () => {
  for (const id of REBUILT) {
    it(`${id} is a version 2 workflow of the step kinds only`, () => {
      const workflow = shippedWorkflow(id);
      const parsed = workflowConfigSchema.safeParse(workflow);
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
      assert.equal(workflow.schemaVersion, 2);
      assert.equal(workflow.nodes, undefined);
      for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
      assert.deepEqual(workflow.results, { report: 'steps.report.output.artifact' });
    });
  }

  it('ships next to the legacy workflows, which keep their nodes', () => {
    for (const id of LEGACY) {
      const legacy = JSON.parse(fs.readFileSync(path.join(DEFAULTS, `${id}.json`), 'utf8'));
      assert.equal(legacy.schemaVersion, undefined);
      assert.ok(legacy.nodes.length > 0);
    }
  });
});

describe('law-consultation-upload', () => {
  it('reads every statement with text once and writes one table per statement', async () => {
    const documents = await uploadedStatements();
    const { record, report } = await runUpload(documents);
    assert.equal(record.status, WorkflowStatus.COMPLETED);
    assert.deepEqual(record.steps, ['start', 'extract', 'report']);
    // The scan and the empty file have no text: no model reads them
    assert.deepEqual(
      record.modelCalls.map(call => call.document),
      [
        '01-verband-der-musterkassen.pdf',
        '02-musterkammer-nord.docx',
        '04-arbeitsgemeinschaft-lang.pdf',
        '06-buendnis-umlaute-tabelle.docx'
      ]
    );
    assert.deepEqual(
      {
        documents: record.coverage.documents,
        read: record.coverage.read,
        empty: record.coverage.empty,
        cut: record.coverage.cut
      },
      { documents: 6, read: 4, empty: 2, cut: 1 }
    );
    assert.match(report, /\*\*Dokumente ausgewertet:\*\* 4 von 6/);
    assert.match(report, /\*\*Datei:\*\* `01-verband-der-musterkassen\.pdf`/);
    assert.match(report, /\*\*Autor:\*\* Bündnis für Ärztinnen, Ärzte und Pflegekräfte/);
  });

  it('says that a long statement was cut, and counts rows from 1', async () => {
    const { record, report } = await runUpload(await uploadedStatements());
    const long = record.records.find(entry => entry.document.startsWith('04-'));
    assert.equal(long.cut.read, 50000);
    assert.ok(long.cut.of > 50000);
    assert.match(report, /Volltext gekürzt: nur die ersten 50000 von \d+ Zeichen ausgewertet/);
    assert.match(report, /\n\| 1 \| § 12 Abs\. 2 MLNG \|/);
    assert.match(report, /\n\| 2 \| § 14 MLNG \|/);
    assert.doesNotMatch(report, /\n\| 0 \|/);
  });

  it('asks again for an answer that does not match, inside the step', async () => {
    const documents = [
      { fileName: 'kurz.txt', fileType: 'text/plain', content: 'Wir fordern mehr Zeit.' }
    ];
    const answers = ['not json', STATEMENT_ANSWERS[1]];
    const runService = scriptedRunService(answers);
    const { record } = await runRebuilt({
      workflow: shippedWorkflow('law-consultation-upload'),
      startData: { documents, focus: FOCUS },
      runService
    });
    assert.equal(record.status, WorkflowStatus.COMPLETED);
    assert.deepEqual(
      runService.calls.map(call => call.segment),
      ['step:extract:1', 'step:extract:1:2']
    );
    assert.equal(record.records.length, 1);
    assert.equal(record.coverage.invalid, 0);
  });

  it('gives a report of 0 of 0 when no file is uploaded', async () => {
    const runService = scriptedRunService([]);
    const { record, report } = await runRebuilt({
      workflow: shippedWorkflow('law-consultation-upload'),
      startData: { focus: FOCUS },
      runService
    });
    assert.equal(record.status, WorkflowStatus.COMPLETED);
    assert.equal(runService.calls.length, 0);
    assert.match(report, /\*\*Dokumente ausgewertet:\*\* 0 von 0/);
  });

  it('keeps answers for every readable statement of the legacy golden', () => {
    assert.equal(Object.keys(UPLOAD_ANSWERS).length, 5);
    assert.ok(Object.values(UPLOAD_ANSWERS).every(answer => typeof answer === 'string'));
  });
});

describe('law-consultation-ifinder', () => {
  it('searches with the focus, refines once, and reports each statement found', async () => {
    const source = resultSetSource();
    const { judge, seen } = scriptedJudge();
    const runService = scriptedRunService(ifinderAnswersByTitle());
    const { record, report } = await runRebuilt({
      workflow: shippedWorkflow('law-consultation-ifinder'),
      startData: { focus: FOCUS },
      runService,
      source,
      judge
    });
    assert.equal(record.status, WorkflowStatus.COMPLETED, record.error);
    assert.deepEqual(record.steps, ['start', 'find', 'extract', 'report']);
    // The defaults of the Start step reach the search
    assert.equal(source.searches[0].profile, 'searchprofile-standard');
    assert.deepEqual(source.searches[0].filters, [
      'sourceLocations.label:bmg',
      'sourceLocations.label:Public'
    ]);
    // The judge sees every query so far, each round
    assert.deepEqual(seen, [
      { round: 1, queries: [FOCUS] },
      { round: 2, queries: [FOCUS, 'Härtefallregelung', 'Übergangsregelung § 20 MLNG'] }
    ]);
    assert.deepEqual(
      record.modelCalls.map(call => call.document),
      [
        'Stellungnahme zum Entwurf des MLNG',
        'Stellungnahme zum Entwurf des MLNG, ausführliche Fassung',
        'Stellungnahme der Musterkammer Nord',
        'Änderungsvorschläge im Überblick'
      ]
    );
    assert.match(report, /4 Treffer aus 3 Suchanfragen in 2 Prüfrunden/);
    assert.match(report, /\[Stellungnahme der Musterkammer Nord\]\(https:\/\/ifinder\.invalid\//);
    assert.match(report, /Volltext gekürzt: nur die ersten 50000 von/);
    // iFinder cuts the text and appends a marker: the notice names the length
    // of the whole statement, not of the cut text with its marker.
    const [, total] = report.match(/nur die ersten 50000 von (\d+) Zeichen/);
    assert.ok(Number(total) > 50023, `the whole length, not 50023: ${total}`);
  });

  it('goes on past a document it cannot load and one without text', async () => {
    const { judge } = scriptedJudge([['*'], []]);
    const runService = scriptedRunService(ifinderAnswersByTitle());
    const { record, report } = await runRebuilt({
      workflow: shippedWorkflow('law-consultation-ifinder'),
      startData: { focus: FOCUS },
      runService,
      source: resultSetSource(),
      judge
    });
    assert.equal(record.status, WorkflowStatus.COMPLETED, record.error);
    assert.equal(record.search.documents, 6);
    assert.equal(record.search.unreadable, 1);
    // The scan and the document that could not be loaded reach no model
    assert.equal(record.coverage.empty, 2);
    assert.equal(runService.calls.length, 4);
    assert.match(report, /1 Treffer konnten nicht geladen werden/);
    assert.match(report, /\*\*Ohne lesbaren Text:\*\* 2/);
  });
});

describe('the report template', () => {
  it('numbers the rows of a list from 1 with @number, from 0 with @index', () => {
    const text = renderTemplate(
      '{{#each rows}}{{@number}}/{{@index}} {{this}};{{/each}}',
      { rows: ['a', 'b'] },
      { opaqueValues: true }
    );
    assert.equal(text, '1/0 a;2/1 b;');
  });

  it('an answer of the legacy golden fits the schema of the rebuilt Extract step', () => {
    const schema = shippedWorkflow('law-consultation-upload').steps.find(
      step => step.kind === 'extract'
    ).schema;
    const answer = JSON.parse(extraction({ organisation: 'X', title: 'Y' }));
    for (const field of schema.required) assert.ok(Object.hasOwn(answer, field), field);
  });
});
