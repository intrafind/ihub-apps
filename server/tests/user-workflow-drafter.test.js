// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Drafting personal workflow steps from plain words (#3774, #3780): the
 * request is checked, the model sees the workflow by titles only, and its
 * answer becomes simple steps or a clear refusal. Nothing is stored.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAFT_FORMAT_LINE,
  DRAFT_STEPS_MAX,
  describeWorkflow,
  draftSteps,
  sanitizeDraft
} from '../services/userWorkflows/workflowDrafter.js';
import { parseStepDraftRequest } from '../routes/userWorkflowRoutes.js';
import { workflowDraftFor } from '../../tests/config/e2e-llm-stub.mjs';

const WORKFLOW = {
  steps: [
    { id: 'start', kind: 'start', inputs: { topics: { type: 'lines' } } },
    { id: 'find', kind: 'find-documents', title: { en: 'Find contracts' }, queries: ['x'] },
    {
      id: 'loop',
      kind: 'for-each',
      title: { en: 'Each contract' },
      items: 'steps.find.output.documents'
    },
    { id: 'sum', kind: 'agent-step', parent: 'loop', instructions: 'secret wiring {{entry}}' }
  ]
};

const MODEL = { id: 'draft-model' };

/** A model client that answers with `content` and records what it was sent. */
function client(content) {
  const calls = [];
  return {
    calls,
    complete: async request => {
      calls.push(request);
      return { content, finishReason: 'stop' };
    }
  };
}

describe('parseStepDraftRequest', () => {
  it('takes the text, the steps, a parent and a language', () => {
    const request = parseStepDraftRequest({
      text: '  summarise each  ',
      workflow: WORKFLOW,
      parent: 'loop',
      language: 'de'
    });
    assert.equal(request.text, 'summarise each');
    assert.equal(request.parent, 'loop');
    assert.equal(request.language, 'de');
    assert.equal(request.workflow.steps.length, 4);
  });

  it('refuses an empty or long text, missing steps and a bad language', () => {
    for (const body of [
      { text: '', workflow: WORKFLOW },
      { text: 'x'.repeat(2001), workflow: WORKFLOW },
      { text: 'x' },
      { text: 'x', workflow: WORKFLOW, language: 'not a language' },
      { text: 'x', workflow: WORKFLOW, parent: 7 }
    ]) {
      assert.throws(() => parseStepDraftRequest(body), { code: 'VALIDATION_FAILED' });
    }
  });
});

describe('describeWorkflow', () => {
  it('names inputs and steps by title and kind, never their wiring', () => {
    const text = describeWorkflow(WORKFLOW, 'en');
    assert.match(text, /Start input "topics" \(lines\)/);
    assert.match(text, /find-documents: Find contracts/);
    assert.match(text, / {2}- agent-step: agent-step/);
    assert.doesNotMatch(text, /secret wiring|steps\.find/);
  });
});

describe('sanitizeDraft', () => {
  it('keeps the simple kinds with their fields and drops the rest', () => {
    const { steps, dropped } = sanitizeDraft({
      steps: [
        { kind: 'find', title: 'Find', lookFor: 'contracts', extra: 'dropped' },
        {
          kind: 'forEach',
          title: 'Each',
          inside: [
            { kind: 'assistant', title: 'Sum', task: 'Summarise it.' },
            { kind: 'report', task: 'no report inside' },
            { kind: 'forEach', inside: [] }
          ]
        },
        { kind: 'write-result', template: '{{x}}' },
        { kind: 'assistant', title: 'Empty' },
        { kind: 'report', title: 'Report', task: 'List the risks.' }
      ]
    });
    assert.deepEqual(steps, [
      { kind: 'find', title: 'Find', lookFor: 'contracts' },
      {
        kind: 'forEach',
        title: 'Each',
        inside: [{ kind: 'assistant', title: 'Sum', task: 'Summarise it.' }]
      },
      { kind: 'report', title: 'Report', task: 'List the risks.' }
    ]);
    assert.equal(dropped, 4);
  });

  it('allows only find and assistant steps when the steps go inside a For each', () => {
    const { steps } = sanitizeDraft(
      {
        steps: [
          { kind: 'report', task: 'x' },
          { kind: 'assistant', task: 'y' }
        ]
      },
      { inside: true }
    );
    assert.deepEqual(steps, [{ kind: 'assistant', title: '', task: 'y' }]);
  });

  it(`adds at most ${DRAFT_STEPS_MAX} steps`, () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: 'assistant', task: `Task ${i}` }));
    assert.equal(sanitizeDraft({ steps: many }).steps.length, DRAFT_STEPS_MAX);
  });
});

describe('draftSteps', () => {
  it('asks the drafting model in the fixed format and returns the steps and the note', async () => {
    const llm = client(
      '```json\n{"steps":[{"kind":"assistant","title":"Sum","task":"Summarise."}],"note":"No email."}\n```'
    );
    const draft = await draftSteps({
      text: 'Summarise and email it',
      workflow: WORKFLOW,
      language: 'en',
      user: { id: 'u' },
      llmClient: llm,
      pickModel: () => MODEL
    });
    assert.deepEqual(draft, {
      steps: [{ kind: 'assistant', title: 'Sum', task: 'Summarise.' }],
      note: 'No email.'
    });
    const [request] = llm.calls;
    assert.equal(request.model, MODEL);
    assert.equal(request.telemetry.purpose, 'workflow-step-draft');
    assert.ok(request.messages[0].content.includes(DRAFT_FORMAT_LINE));
    assert.ok(request.messages[1].content.includes('"""\nSummarise and email it\n"""'));
  });

  it('says where the steps go, and refuses a parent that is no For each', async () => {
    const llm = client('{"steps":[{"kind":"assistant","task":"x"}]}');
    const params = {
      text: 'x',
      workflow: WORKFLOW,
      language: 'en',
      user: {},
      llmClient: llm,
      pickModel: () => MODEL
    };
    await draftSteps({ ...params, parent: 'loop' });
    assert.match(llm.calls[0].messages[1].content, /inside the For each step "Each contract"/);
    await assert.rejects(draftSteps({ ...params, parent: 'find' }), { code: 'VALIDATION_FAILED' });
  });

  it('refuses an answer without usable steps', async () => {
    for (const [content, reason] of [
      ['Sure! Here are your steps.', 'not-json'],
      ['{"steps":[{"kind":"write-result"}]}', 'no-steps']
    ]) {
      await assert.rejects(
        draftSteps({
          text: 'x',
          workflow: WORKFLOW,
          language: 'en',
          user: {},
          llmClient: client(content),
          pickModel: () => MODEL
        }),
        error => error.code === 'WORKFLOW_DRAFT_INVALID_ANSWER' && error.details.reason === reason
      );
    }
  });

  it('works with the e2e model stub', async () => {
    const llm = {
      complete: async request => ({ content: workflowDraftFor({ messages: request.messages }) })
    };
    const draft = await draftSteps({
      text: 'Summarise each contract in two sentences, then send it by email',
      workflow: WORKFLOW,
      language: 'en',
      user: {},
      llmClient: llm,
      pickModel: () => MODEL
    });
    assert.equal(draft.steps[0].kind, 'forEach');
    assert.match(draft.note, /email/);
  });
});
