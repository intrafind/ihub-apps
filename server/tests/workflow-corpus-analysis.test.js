// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The corpus analysis rebuilt on the new steps (#3774, slice F PR 70):
 * `corpus-analysis`, shipped next to the four legacy workflows it rebuilds.
 *
 * - It is a version 2 workflow of the step kinds only, and the legacy files
 *   stay as they are.
 * - It runs to its report on the new engine over the synthetic iFinder
 *   result set, with a scripted model: Find documents with a judge round,
 *   Extract data per document with the quotes checked, an Agent step for the
 *   summary, a Check that sends it back once, and Write result.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';
import { WorkflowStatus } from '../services/workflow/StateManager.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { createCheckStep } from '../services/workflow/v2/steps/CheckStep.js';
import { contentOf, readResultSet } from './golden/surfaces/ifinderStandIn.js';
import {
  resultSetSource,
  runRebuilt,
  scriptedJudge,
  shippedWorkflow
} from './golden/surfaces/lawConsultationRebuilt.js';

const DEFAULTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../defaults/workflows'
);
const LEGACY = [
  'corpus-analysis-direct',
  'corpus-analysis-direct-v2',
  'corpus-analysis-decomposed',
  'corpus-analysis-decomposed-v2'
];

const QUESTION = 'Wie bewerten die Verbände die Bezugsdauer und die Meldefrist?';
const TOPICS = ['Bezugsdauer § 12 MLNG', 'Meldefrist § 14 MLNG'];
const FAKE_QUOTE = 'Diesen Satz enthält kein Dokument.';

const SUMMARY = [
  '### Themen',
  'Die Bezugsdauer und die Meldefrist.',
  '### Mehrheitslinie',
  'Die Begrenzung wird abgelehnt.',
  '### Abweichende Positionen',
  'Keine.',
  '### Offene Punkte',
  'Die Übergangsregelung.'
].join('\n\n');
const REVISED = SUMMARY.replace(
  'Die Begrenzung wird abgelehnt.',
  'Die Begrenzung wird abgelehnt (Stellungnahme der Musterkammer Nord).'
);

const grading = met =>
  JSON.stringify({
    criteria: ['sourced', 'answers', 'structure'].map(id => ({
      id,
      met: met[id] !== false,
      reason: met[id] === false ? 'Der Mehrheitslinie fehlt die Quelle.' : 'Erfüllt.'
    }))
  });

/** The first sentence of a document's text, as the model quotes it. */
function firstSentenceOf(document) {
  const text = contentOf(document).replace(/\s+/g, ' ').trim();
  const end = text.search(/[.!?](\s|$)/);
  return end > 20 ? text.slice(0, end + 1) : text.slice(0, 80);
}

/**
 * A run service for every model step of the workflow: Extract data answers
 * per document with one verbatim quote (the first document also with one the
 * document does not hold), the Agent step writes a summary, and the Check
 * fails it once, has it revised and passes the revision.
 */
function scriptedModel({ revisionPasses = true, resultSet = readResultSet() } = {}) {
  const byTitle = new Map(resultSet.documents.map(document => [document.title, document]));
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      calls.push({ segment: spec.segment, document: spec.documents?.[0]?.name ?? null });
      const ok = text => ({ status: 'ok', runId, text });
      if (spec.segment.startsWith('step:extract')) {
        const title = spec.documents[0].name;
        const document = byTitle.get(title);
        if (!document) throw new Error(`No answer for the document "${title}"`);
        const quotes = [firstSentenceOf(document)];
        if (document.id === 'bmg-st-0001') quotes.push(FAKE_QUOTE);
        return ok(
          JSON.stringify({
            keyStatements: [`${title} äußert sich zur Bezugsdauer.`],
            position: 'Lehnt die Begrenzung ab.',
            entities: ['MLNG'],
            quotes
          })
        );
      }
      if (spec.segment === 'step:synthesise') return ok(SUMMARY);
      if (spec.segment === 'step:check:grade:1') return ok(grading({ sourced: false }));
      if (spec.segment === 'step:check:revise:1') return ok(JSON.stringify({ text: REVISED }));
      if (spec.segment === 'step:check:grade:2') {
        return ok(grading(revisionPasses ? {} : { sourced: false }));
      }
      throw new Error(`The script has no answer for ${spec.segment}`);
    }
  };
}

async function runCorpusAnalysis(options) {
  const model = scriptedModel(options);
  const source = resultSetSource();
  const judge = scriptedJudge([['Härtefallregelung', 'Übergangsregelung § 20 MLNG'], []]);
  const { state, report, record } = await runRebuilt({
    workflow: shippedWorkflow('corpus-analysis'),
    startData: { question: QUESTION, topics: TOPICS, profile: 'searchprofile-bmg' },
    runService: model,
    source,
    judge: judge.judge,
    executors: {
      'agent-step': createAgentStep({ runService: model }),
      check: createCheckStep({ runService: model })
    }
  });
  return { state, report, record, model, source, judge };
}

describe('the rebuilt corpus analysis as shipped', () => {
  it('is a version 2 workflow of the step kinds only', () => {
    const workflow = shippedWorkflow('corpus-analysis');
    const parsed = workflowConfigSchema.safeParse(workflow);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.equal(workflow.schemaVersion, 2);
    assert.equal(workflow.nodes, undefined);
    for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
    assert.deepEqual(
      workflow.steps.map(step => step.kind),
      ['start', 'find-documents', 'extract', 'agent-step', 'check', 'write-result']
    );
    assert.deepEqual(workflow.results, { report: 'steps.report.output.artifact' });
    // Callable from a chat, as the legacy workflows are.
    assert.equal(workflow.chatIntegration.enabled, true);
  });

  it('ships next to the four legacy workflows, which keep their nodes', () => {
    for (const id of LEGACY) {
      const legacy = JSON.parse(fs.readFileSync(path.join(DEFAULTS, `${id}.json`), 'utf8'));
      assert.equal(legacy.schemaVersion, undefined, id);
      assert.ok(legacy.nodes.length > 0, id);
    }
  });
});

describe('corpus-analysis', () => {
  it('searches the question and the topics, then the rounds the judge asks for', async () => {
    const { record, source, judge } = await runCorpusAnalysis();
    assert.equal(record.status, WorkflowStatus.COMPLETED, record.error);
    assert.deepEqual(
      source.searches.map(search => search.query),
      [QUESTION, ...TOPICS, 'Härtefallregelung', 'Übergangsregelung § 20 MLNG']
    );
    for (const search of source.searches) assert.equal(search.profile, 'searchprofile-bmg');
    // The judge sees every query so far, the question first.
    assert.deepEqual(judge.seen[0].queries, [QUESTION, ...TOPICS]);
    assert.equal(record.search.documents, 4);
    assert.equal(record.search.rounds, 2);
  });

  it('reads each document found once and counts the quote no document holds', async () => {
    const { record, model } = await runCorpusAnalysis();
    const read = model.calls.filter(call => call.segment.startsWith('step:extract'));
    assert.equal(read.length, 4);
    assert.equal(new Set(read.map(call => call.document)).size, 4);
    assert.equal(record.coverage.documents, 4);
    assert.equal(record.coverage.read, 4);
    assert.equal(record.coverage.quotesUnverified, 1);
  });

  it('has the summary checked, revised once, and writes the report', async () => {
    const { state, report, model } = await runCorpusAnalysis();
    assert.deepEqual(
      model.calls.filter(call => !call.segment.startsWith('step:extract')).map(c => c.segment),
      ['step:synthesise', 'step:check:grade:1', 'step:check:revise:1', 'step:check:grade:2']
    );
    const check = state.steps.check.output;
    assert.equal(check.verdict, 'pass');
    assert.equal(check.revised, true);

    assert.match(report, /^# Korpusanalyse/);
    assert.ok(report.includes(`**Frage:** ${QUESTION}`));
    assert.ok(report.includes('Suchprofil `searchprofile-bmg`: 4 Treffer aus 5 Suchanfragen'));
    assert.ok(report.includes('**Dokumente ausgewertet:** 4 von 4'));
    assert.ok(report.includes('**Zitate, die nicht wörtlich im Dokument stehen:** 1'));
    // The revision is what the report holds, not the first summary.
    assert.ok(report.includes('(Stellungnahme der Musterkammer Nord)'));
    assert.ok(report.includes('_Die Zusammenfassung wurde nach der ersten Prüfung überarbeitet._'));
    assert.ok(report.includes('- ✓ Jede Aussage nennt das Dokument, aus dem sie stammt.'));
    assert.equal((report.match(/^### /gm) || []).length >= 4 + 1 + 4, true);
    assert.ok(report.includes(`„${FAKE_QUOTE}“`));
    assert.ok(!report.includes('{{'));
  });

  it('writes the report with the criteria the summary still misses', async () => {
    const { state, report } = await runCorpusAnalysis({ revisionPasses: false });
    assert.equal(state.status, WorkflowStatus.COMPLETED);
    assert.equal(state.steps.check.output.verdict, 'fail');
    assert.ok(
      report.includes(
        '- ⚠ Jede Aussage nennt das Dokument, aus dem sie stammt. Der Mehrheitslinie fehlt die Quelle.'
      )
    );
    assert.ok(report.includes('- ✓ Sie beantwortet die Frage'));
  });
});
