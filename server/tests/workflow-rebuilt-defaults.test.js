// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The default workflows `approval-workflow`, `knowledge-qa` and
 * `document-analysis` (#3774, slice F PR 72).
 *
 * Each is a version 2 workflow of the step kinds only and runs to its result
 * on the new engine with a scripted model. And no shipped workflow is made of
 * nodes and edges any more (#3784).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { createExtractStep } from '../services/workflow/v2/steps/ExtractStep.js';
import { createFindDocumentsStep } from '../services/workflow/v2/steps/FindDocumentsStep.js';
import { runToEnd, shipped } from './helpers/shippedStepsRun.js';

const REBUILT = ['approval-workflow', 'knowledge-qa', 'document-analysis'];
const DEFAULTS = new URL('../defaults/workflows/', import.meta.url);

/** A run service that answers each call with `answer(spec)` and records it. */
function scripted(answer) {
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      calls.push(spec);
      return { status: 'ok', runId, text: answer(spec, calls) };
    }
  };
}

describe('the rebuilt defaults as shipped', () => {
  for (const id of REBUILT) {
    it(`${id} is a version 2 workflow of the step kinds only`, () => {
      const workflow = shipped(id);
      const parsed = workflowConfigSchema.safeParse(workflow);
      assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
      assert.equal(workflow.schemaVersion, 2);
      assert.equal(workflow.nodes, undefined);
      for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
    });
  }

  it('every shipped workflow is made of steps and named like its file', () => {
    for (const file of fs.readdirSync(DEFAULTS)) {
      const workflow = shipped(file.replace(/\.json$/, ''));
      assert.equal(workflow.schemaVersion, 2, file);
      assert.equal(`${workflow.id}.json`, file);
    }
  });
});

describe('approval-workflow', () => {
  const model = () =>
    scripted((spec, calls) => {
      if (spec.stepId === 'research') {
        const round = calls.filter(call => call.stepId === 'research').length;
        return `Key points on lakes, version ${round}.`;
      }
      if (spec.stepId === 'summarize') return `Summary of: ${spec.values.research}`;
      throw new Error(`No answer for ${spec.stepId}`);
    });

  it('revises with the feedback, then summarizes what was approved', async () => {
    const service = model();
    const { state, questions } = await runToEnd({
      workflow: shipped('approval-workflow'),
      startData: { topic: 'Lakes' },
      executors: { 'agent-step': createAgentStep({ runService: service }) },
      answers: ['revise', 'Add the depth.', 'approve']
    });
    assert.equal(state.status, 'completed');
    assert.match(questions[0].prompt.message, /Key points on lakes, version 1\./);
    assert.deepEqual(
      questions[0].prompt.options.map(option => option.value),
      ['approve', 'reject', 'revise']
    );
    assert.match(questions[2].prompt.message, /version 2/);
    const research = service.calls.filter(call => call.stepId === 'research');
    assert.equal(research[1].values.feedback, 'Add the depth.');
    assert.equal(research[1].values.earlier, 'Key points on lakes, version 1.');
    for (const call of research) assert.deepEqual(call.tools, ['web-search']);
    assert.equal(
      state.results.summary.text,
      '# Lakes\n\nSummary of: Key points on lakes, version 2.\n'
    );
  });

  it('summarizes the research as it is when a revision is asked in the last round', async () => {
    const service = model();
    const { state, questions } = await runToEnd({
      workflow: shipped('approval-workflow'),
      startData: { topic: 'Lakes' },
      executors: { 'agent-step': createAgentStep({ runService: service }) },
      answers: ['revise', 'Add the depth.', 'revise', 'Add the fish.', 'revise']
    });
    assert.equal(state.status, 'completed');
    // Two revisions ask what to change; the third answer asks nothing more.
    assert.equal(questions.length, 5);
    assert.match(questions[4].prompt.message, /round 3 of at most 3/);
    assert.equal(service.calls.filter(call => call.stepId === 'research').length, 3);
    assert.equal(
      state.results.summary.text,
      '# Lakes\n\nSummary of: Key points on lakes, version 3.\n'
    );
  });

  it('writes no summary when the research is rejected', async () => {
    const service = model();
    const { state } = await runToEnd({
      workflow: shipped('approval-workflow'),
      startData: { topic: 'Lakes' },
      executors: { 'agent-step': createAgentStep({ runService: service }) },
      answers: ['reject']
    });
    assert.equal(state.status, 'completed');
    assert.equal(service.calls.filter(call => call.stepId === 'summarize').length, 0);
    assert.equal(state.results.summary.text, '# Lakes\n\n_The research was not approved._\n');
  });
});

describe('knowledge-qa', () => {
  it('searches the documentation and the FAQ, and answers from both', async () => {
    const searched = [];
    const project = {
      open: async ({ project: id }) => ({ id }),
      search: async ({ query, opened, from = 0, size }) => {
        searched.push([opened.id, query]);
        const results = [{ id: `${opened.id}-1`, title: `${opened.id} page` }];
        return { results: results.slice(from, from + size), totalFound: results.length };
      },
      content: async ({ documentId }) => ({ text: `Text of ${documentId}.` })
    };
    const service = scripted(spec => {
      assert.equal(spec.stepId, 'answer');
      return `Answer from ${spec.values.documentation[0].title} and ${spec.values.faq[0].title}.`;
    });
    const { state } = await runToEnd({
      workflow: shipped('knowledge-qa'),
      startData: { question: 'How do I add a model?' },
      executors: {
        'find-documents': createFindDocumentsStep({ sources: { project } }),
        'agent-step': createAgentStep({ runService: service })
      }
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.deepEqual(searched.sort(), [
      ['faq', 'How do I add a model?'],
      ['ihub-documentation', 'How do I add a model?']
    ]);
    assert.equal(service.calls[0].values.documentation[0].text, 'Text of ihub-documentation-1.');
    assert.equal(state.results.answer.text, 'Answer from ihub-documentation page and faq page.\n');
  });
});

describe('document-analysis', () => {
  it('extracts the findings of the upload and writes the report', async () => {
    const text = 'The contract ends on 31 March 2027. Either party may terminate it in writing.';
    const service = scripted(spec => {
      if (spec.stepId === 'extract') {
        return JSON.stringify({
          documentType: 'contract',
          keyFindings: [
            { finding: 'It ends in March 2027.', quote: 'The contract ends on 31 March 2027.' },
            { finding: 'It renews itself.', quote: 'The contract renews automatically.' }
          ],
          importantDates: ['31 March 2027: the end'],
          entities: [],
          risks: [],
          analysis: 'A short contract.'
        });
      }
      if (spec.stepId === 'report') {
        return `Report (${spec.values.focus}): ${spec.values.records[0].data.documentType}.`;
      }
      throw new Error(`No answer for ${spec.stepId}`);
    });
    const { state } = await runToEnd({
      workflow: shipped('document-analysis'),
      startData: {
        document: [{ fileName: 'contract.txt', fileType: 'text/plain', content: text }],
        focus: 'legal'
      },
      executors: {
        extract: createExtractStep({ runService: service }),
        'agent-step': createAgentStep({ runService: service })
      }
    });
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.equal(service.calls[0].documents[0].name, 'contract.txt');
    assert.equal(state.steps.extract.output.coverage.quotesUnverified, 1);
    assert.equal(
      state.results.report.text,
      'Report (legal): contract.\n\n> ⚠ _Quotes not found word for word in the document: 1._\n'
    );
  });
});
