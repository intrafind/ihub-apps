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
  WORKFLOW_DRAFT_FORMAT_LINE,
  WORKFLOW_STEPS_MAX,
  describeWorkflow,
  draftSteps,
  draftWorkflow,
  outlineWorkflow,
  sanitizeDraft,
  sanitizeWorkflowDraft
} from '../services/userWorkflows/workflowDrafter.js';
import { parseStepDraftRequest, parseWorkflowDraftRequest } from '../routes/userWorkflowRoutes.js';
import { wholeWorkflowDraftFor, workflowDraftFor } from '../../tests/config/e2e-llm-stub.mjs';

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

describe('where documents can be searched', () => {
  const IFINDER = { ifinder: true, project: true };
  const PROJECTS = { ifinder: false, project: true };
  const NOWHERE = { ifinder: false, project: false };
  const find = where => ({ steps: [{ kind: 'find', title: 'F', lookFor: 'x', where }] });

  it('searches in iFinder, in a project on request, and in a project only without iFinder', () => {
    for (const draft of [
      (answer, places) => sanitizeDraft(answer, { places }),
      (answer, places) => sanitizeWorkflowDraft(answer, { steps: [] }, places)
    ]) {
      assert.equal(draft(find(), IFINDER).steps[0].where, undefined);
      assert.equal(draft(find('elsewhere'), IFINDER).steps[0].where, undefined);
      assert.equal(draft(find('project'), IFINDER).steps[0].where, 'project');
      assert.equal(draft(find(), PROJECTS).steps[0].where, 'project');
      assert.equal(
        draft(find('project'), { ifinder: true, project: false }).steps[0].where,
        undefined
      );
      assert.ok(!draft(find(), NOWHERE).steps?.length);
    }
  });

  it('tells the model what can be searched here', async () => {
    const promptWith = async places => {
      const llmClient = client('{"reply":"ok","steps":[{"kind":"assistant","task":"x"}]}');
      const params = { workflow: WORKFLOW, language: 'en', user: {}, llmClient, places };
      const pickModel = () => MODEL;
      await draftWorkflow({ ...params, pickModel, messages: [{ role: 'user', text: 'x' }] });
      await draftSteps({ ...params, pickModel, text: 'x' });
      return llmClient.calls.map(call => call.messages[0].content);
    };
    for (const prompt of await promptWith(IFINDER)) assert.match(prompt, /"where": "project"/);
    for (const prompt of await promptWith(PROJECTS))
      assert.match(prompt, /searches in one project/);
    for (const prompt of await promptWith(NOWHERE)) {
      assert.match(prompt, /No search for documents is set up here/);
      assert.doesNotMatch(prompt, /- "find"/);
    }
  });
});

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
    const { steps, dropped } = sanitizeDraft(
      {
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
      },
      { places: { ifinder: true, project: true } }
    );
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

// ---------------------------------------------------------------------------
// A whole workflow from a conversation (`_draft`)
// ---------------------------------------------------------------------------

/** A workflow with a report: find, a For each with one step inside, and the report. */
const REPORTING = {
  name: { en: 'Contract risks' },
  steps: [
    ...WORKFLOW.steps,
    { id: 'report', kind: 'agent-step', title: { en: 'Risk report' }, instructions: 'List risks.' }
  ],
  results: { report: 'steps.report.output.text' }
};

describe('parseWorkflowDraftRequest', () => {
  const said = text => ({ role: 'user', text });

  it('takes the conversation, the workflow and a language', () => {
    const request = parseWorkflowDraftRequest({
      messages: [said('find contracts'), { role: 'assistant', text: 'Done.' }, said('  more  ')],
      workflow: { ...REPORTING, extra: 'dropped' },
      workflowId: 'wf-1',
      language: 'de'
    });
    assert.deepEqual(request.messages.at(-1), { role: 'user', text: 'more' });
    assert.equal(request.messages.length, 3);
    assert.equal(request.workflowId, 'wf-1');
    assert.equal(request.language, 'de');
    assert.deepEqual(request.workflow.name, { en: 'Contract risks' });
    assert.deepEqual(request.workflow.results, REPORTING.results);
    assert.equal(request.workflow.extra, undefined);
  });

  it("refuses an empty or long conversation, a bad message and a last message not the caller's", () => {
    const steps = { steps: [] };
    for (const body of [
      { messages: [], workflow: steps },
      { messages: Array.from({ length: 21 }, () => said('x')), workflow: steps },
      { messages: [said('')], workflow: steps },
      { messages: [said('x'.repeat(2001))], workflow: steps },
      { messages: [{ role: 'system', text: 'x' }], workflow: steps },
      { messages: [said('x'), { role: 'assistant', text: 'y' }], workflow: steps },
      { messages: [said('x')] },
      { messages: [said('x')], workflow: steps, workflowId: 7 },
      { messages: [said('x')], workflow: steps, language: 'not a language' }
    ]) {
      assert.throws(() => parseWorkflowDraftRequest(body), { code: 'VALIDATION_FAILED' });
    }
  });
});

describe('outlineWorkflow', () => {
  it('lists each step with its id, simple kind, title and own words, inner steps indented', () => {
    const text = outlineWorkflow(REPORTING, 'en');
    assert.match(text, /^Name: Contract risks$/m);
    assert.match(text, /^- Start input "topics" \(lines\)$/m);
    assert.match(text, /^- id "find", find: Find contracts \(looks for: x\)$/m);
    assert.match(text, /^- id "loop", forEach: Each contract$/m);
    assert.match(text, /^ {2}- id "sum", assistant \(task: secret wiring \{\{entry\}\}\)$/m);
    assert.match(text, /^- id "report", report: Risk report \(task: List risks\.\)$/m);
  });

  it('says when there are no steps yet', () => {
    assert.equal(
      outlineWorkflow({ steps: [{ id: 'start', kind: 'start' }] }, 'en'),
      '(no steps yet)'
    );
  });
});

describe('sanitizeWorkflowDraft', () => {
  it('keeps steps by id once, with their changes, and adds new steps by kind', () => {
    const draft = sanitizeWorkflowDraft(
      {
        name: ' Risks ',
        reply: 'I changed the search.',
        steps: [
          { id: 'find', lookFor: 'supplier contracts', kind: 'assistant', task: 'ignored' },
          { id: 'find' },
          {
            id: 'loop',
            inside: [
              { id: 'sum', task: 'Two sentences.' },
              { kind: 'report', task: 'no' }
            ]
          },
          { kind: 'assistant', title: 'Dates', task: 'List the end dates.' },
          { id: 'start' },
          { id: 'sum' },
          { kind: 'send-email', task: 'no' },
          { id: 'report' }
        ]
      },
      REPORTING
    );
    assert.equal(draft.name, 'Risks');
    assert.equal(draft.reply, 'I changed the search.');
    assert.deepEqual(draft.steps, [
      { id: 'find', lookFor: 'supplier contracts' },
      { id: 'loop', inside: [{ id: 'sum', task: 'Two sentences.' }] },
      { kind: 'assistant', title: 'Dates', task: 'List the end dates.' },
      { id: 'report' }
    ]);
  });

  it('never turns a known id into a new step', () => {
    const draft = sanitizeWorkflowDraft(
      {
        steps: [
          { id: 'find' },
          { id: 'find', kind: 'assistant', task: 'A copy?' },
          { id: 'sum', kind: 'assistant', task: 'Moved out of its For each' }
        ]
      },
      REPORTING
    );
    // The second mention is dropped; the step at another level stays a bare id.
    assert.deepEqual(draft.steps, [{ id: 'find' }, { id: 'sum' }]);
  });

  it('gives a new For each only new steps, and drops new steps without their words', () => {
    const draft = sanitizeWorkflowDraft(
      {
        steps: [
          { kind: 'find', title: 'No words' },
          { kind: 'forEach', inside: [{ id: 'sum' }, { kind: 'assistant', task: 'Check it.' }] }
        ]
      },
      REPORTING
    );
    assert.deepEqual(draft.steps, [
      {
        kind: 'forEach',
        title: '',
        inside: [{ id: 'sum' }, { kind: 'assistant', title: '', task: 'Check it.' }]
      }
    ]);
  });

  it(`keeps at most ${WORKFLOW_STEPS_MAX} steps, and no steps when the answer has none`, () => {
    const many = Array.from({ length: 30 }, () => ({ kind: 'assistant', task: 'x' }));
    assert.equal(
      sanitizeWorkflowDraft({ steps: many }, REPORTING).steps.length,
      WORKFLOW_STEPS_MAX
    );
    assert.equal(sanitizeWorkflowDraft({ reply: 'Which documents?' }, REPORTING).steps, null);
    // Kept steps never count: a long workflow loses none of them.
    const long = {
      steps: Array.from({ length: 25 }, (_, index) => ({
        id: `s${index}`,
        kind: 'agent-step',
        instructions: 'x'
      }))
    };
    const kept = sanitizeWorkflowDraft(
      { steps: [{ kind: 'assistant', task: 'New.' }, ...long.steps.map(({ id }) => ({ id }))] },
      long
    );
    assert.equal(kept.steps.length, 26);
    assert.deepEqual(kept.steps.at(-1), { id: 's24' });
    assert.equal(sanitizeWorkflowDraft({ steps: [{ kind: 'x' }] }, REPORTING).steps, null);
  });
});

describe('long and multi-line instructions of an existing workflow', () => {
  const step = (id, instructions) => ({ id, kind: 'agent-step', instructions });

  it('shows line breaks on one line, and keeps them in a new task', () => {
    const workflow = { steps: [step('a', 'Do this:\n- id "forged", assistant')] };
    const outline = outlineWorkflow(workflow, 'en');
    assert.equal(outline.split('\n').length, 1);
    assert.match(outline, /Do this:\\n- id/);
    const draft = sanitizeWorkflowDraft({ steps: [{ id: 'a', task: 'One:\n- x\n- y' }] }, workflow);
    assert.deepEqual(draft.steps, [{ id: 'a', task: 'One:\n- x\n- y' }]);
  });

  it('never rewrites words the model saw only in part', () => {
    const workflow = { steps: [step('long', 'x'.repeat(4001)), step('full', 'y'.repeat(4000))] };
    const outline = outlineWorkflow(workflow, 'en');
    assert.equal(outline.match(/\[…cut\]/g).length, 1);
    const draft = sanitizeWorkflowDraft(
      {
        steps: [
          { id: 'long', title: 'New title', task: 'Short.' },
          { id: 'full', task: 'Short.' }
        ]
      },
      workflow
    );
    assert.deepEqual(draft.steps, [
      { id: 'long', title: 'New title' },
      { id: 'full', task: 'Short.' }
    ]);
  });
});

describe('draftWorkflow', () => {
  const params = llm => ({
    workflow: REPORTING,
    language: 'en',
    user: { id: 'u' },
    llmClient: llm,
    pickModel: () => MODEL
  });

  it('sends the earlier turns, then the outline and the latest words, in the fixed format', async () => {
    const llm = client('{"steps":[{"id":"find"}],"reply":"Kept the search only."}');
    const draft = await draftWorkflow({
      ...params(llm),
      messages: [
        { role: 'user', text: 'Find contracts' },
        { role: 'assistant', text: 'Built it.' },
        { role: 'user', text: 'Drop the rest' }
      ]
    });
    assert.deepEqual(draft.steps, [{ id: 'find' }]);
    assert.equal(draft.reply, 'Kept the search only.');
    const [request] = llm.calls;
    assert.equal(request.telemetry.purpose, 'workflow-draft');
    assert.ok(request.messages[0].content.includes(WORKFLOW_DRAFT_FORMAT_LINE));
    assert.deepEqual(request.messages[1], { role: 'user', content: 'Find contracts' });
    assert.deepEqual(request.messages[2], { role: 'assistant', content: 'Built it.' });
    assert.match(request.messages[3].content, /- id "report", report: Risk report/);
    assert.ok(request.messages[3].content.endsWith('"""\nDrop the rest\n"""'));
  });

  it('refuses an answer with neither steps nor a reply', async () => {
    for (const [content, reason] of [
      ['Here is your workflow.', 'not-json'],
      ['{"steps":[{"kind":"write-result"}]}', 'no-steps']
    ]) {
      await assert.rejects(
        draftWorkflow({ ...params(client(content)), messages: [{ role: 'user', text: 'x' }] }),
        error => error.code === 'WORKFLOW_DRAFT_INVALID_ANSWER' && error.details.reason === reason
      );
    }
  });

  it('works with the e2e model stub: a question, a build, then a change', async () => {
    const llm = {
      complete: async request => ({
        content: wholeWorkflowDraftFor({ messages: request.messages })
      })
    };
    const empty = { steps: [{ id: 'start', kind: 'start' }] };
    const asked = await draftWorkflow({
      ...params(llm),
      workflow: empty,
      messages: [{ role: 'user', text: 'Contracts please' }]
    });
    assert.equal(asked.steps, null);
    assert.match(asked.reply, /Which documents/);

    const built = await draftWorkflow({
      ...params(llm),
      workflow: empty,
      messages: [
        {
          role: 'user',
          text: 'Find all documents about our supplier contracts, summarise each one and write me a report of the risks'
        }
      ]
    });
    assert.deepEqual(
      built.steps.map(step => step.kind),
      ['find', 'forEach', 'report']
    );
    assert.equal(built.steps[0].lookFor, 'our supplier contracts');

    const changed = await draftWorkflow({
      ...params(llm),
      messages: [{ role: 'user', text: 'also list the contract end dates' }]
    });
    assert.deepEqual(changed.steps[1], {
      id: 'loop',
      inside: [
        { id: 'sum' },
        { kind: 'assistant', title: 'Also do this', task: 'also list the contract end dates' }
      ]
    });
    assert.deepEqual(changed.steps.at(-1), { id: 'report' });
  });
});

// ---------------------------------------------------------------------------
// Steps of every kind, and what is set up here
// ---------------------------------------------------------------------------

const CAPABILITIES = {
  webSearch: 'brave',
  webSearchIds: ['brave'],
  actions: [
    {
      id: 'jira:create',
      name: 'Jira: Create issue',
      description: 'Creates an issue.',
      inputs: [
        { name: 'summary', type: 'string', required: true, description: 'The title' },
        { name: 'points', type: 'number', required: false, description: '' }
      ]
    }
  ],
  skills: [{ name: 'house-style', description: 'How we write' }]
};
const PLACES = { ifinder: true, project: false };
const EMPTY = { steps: [{ id: 'start', kind: 'start' }] };

describe('sanitizeWorkflowDraft: steps of every kind', () => {
  const clean = (answer, workflow = EMPTY, capabilities = CAPABILITIES) =>
    sanitizeWorkflowDraft(answer, workflow, PLACES, capabilities);

  it('takes inputs, a question, a check, a branch and an action with their settings', () => {
    const draft = clean({
      inputs: [
        { name: 'Customer name', type: 'text', label: 'Customer', required: true },
        { name: 'tone', type: 'select', options: ['formal', 'formal', 'kind'] },
        { name: 'place', type: 'project' }
      ],
      steps: [
        {
          kind: 'assistant',
          title: 'Write',
          task: 'Write it.',
          tools: ['web-search', 'jira:create', 'jira.create', 'slack:send'],
          skills: ['house-style', 'unknown'],
          fields: [{ name: 'risk level', type: 'choice', options: ['low', 'high'] }, { name: 'x' }]
        },
        { kind: 'ask', title: 'Ok?', question: 'Is {{secret}} ok?', answer: 'approve' },
        {
          kind: 'branch',
          title: 'Way',
          if: { from: 'Ok?', is: 'approve', ref: 'steps.x' },
          yes: [
            {
              kind: 'action',
              title: 'Ticket',
              action: 'jira:create',
              with: { summary: { from: 'Write' }, points: '3', nope: 'x' }
            }
          ],
          no: []
        },
        { kind: 'check', title: 'Good?', criteria: ['It is short.'], of: 'Write' }
      ]
    });
    assert.deepEqual(draft.inputs, [
      { name: 'Customer_name', label: 'Customer', required: true, type: 'text' },
      { name: 'tone', type: 'select', options: ['formal', 'kind'] }
    ]);
    assert.deepEqual(draft.steps, [
      {
        kind: 'assistant',
        title: 'Write',
        task: 'Write it.',
        tools: ['brave', 'jira:create'],
        skills: ['house-style'],
        fields: [{ name: 'risk_level', type: 'choice', options: ['low', 'high'] }]
      },
      { kind: 'ask', title: 'Ok?', question: 'Is  ok?', answer: 'review' },
      {
        kind: 'branch',
        title: 'Way',
        if: { from: 'Ok?', is: 'approve' },
        yes: [
          {
            kind: 'action',
            title: 'Ticket',
            action: 'jira:create',
            with: { summary: { from: 'Write' }, points: 3 }
          }
        ],
        no: []
      },
      { kind: 'check', title: 'Good?', criteria: ['It is short.'], of: 'Write' }
    ]);
    assert.deepEqual(draft.leftOut, [
      { name: 'slack:send', reason: 'action' },
      { name: 'unknown', reason: 'skill' },
      { name: 'nope', reason: 'input' },
      { name: 'place', reason: 'inputType' }
    ]);
  });

  it('leaves out what is not set up, and says what and why', () => {
    const draft = clean(
      {
        steps: [
          { kind: 'send-email', title: 'Mail it' },
          { kind: 'action', title: 'Ticket', action: 'jira:create' },
          { kind: 'assistant', title: 'Look it up', task: 'Look.', tools: ['web-search'] },
          { kind: 'branch', title: 'Empty', if: { from: 'x' }, yes: [], no: [] },
          { kind: 'forEach', title: 'Each', inside: [{ kind: 'report', title: 'R', task: 'x' }] }
        ]
      },
      EMPTY,
      { webSearch: null, webSearchIds: [], actions: [], skills: [] }
    );
    assert.deepEqual(draft.steps, [
      { kind: 'assistant', title: 'Look it up', task: 'Look.' },
      { kind: 'forEach', title: 'Each', inside: [] }
    ]);
    assert.deepEqual(
      draft.leftOut.map(({ name, reason }) => `${name}: ${reason}`),
      [
        'Mail it: kind',
        'jira:create: action',
        'web-search: webSearch',
        'Empty: noWords',
        'R: place'
      ]
    );
  });

  const STORED = {
    steps: [
      { id: 'start', kind: 'start', inputs: { 'topic-1': { type: 'text' } } },
      {
        id: 'write',
        kind: 'agent-step',
        instructions: 'Write.',
        tools: ['brave', 'old:tool'],
        outputSchema: { type: 'object', properties: { list: { type: 'array', items: {} } } }
      },
      {
        id: 'way',
        kind: 'branch',
        when: { and: [{ exists: { ref: 'input.topic-1' } }] },
        ifTrue: ['send']
      },
      {
        id: 'send',
        kind: 'action',
        action: 'jira:create',
        with: { summary: { ref: 'steps.write.output.text' } }
      },
      { id: 'ok', kind: 'ask-person', question: 'Fine?', answer: 'confirm' }
    ]
  };

  it('shows each step with its settings, the steps of a branch below their way', () => {
    assert.equal(
      outlineWorkflow(STORED, 'en', CAPABILITIES),
      [
        '- Start input "topic-1" (text)',
        '- id "write", assistant (task: Write.) [tools: ["web-search","old:tool"], fields: (set by hand, you cannot change it)]',
        '- id "way", branch [if: (set by hand, you cannot change it)]',
        '  yes:',
        '    - id "send", action [action: "jira:create", with: {"summary":{"from":"write","field":"text"}}]',
        '  no: (no steps)',
        '- id "ok", ask (question: Fine?) [answer: "yesno"]'
      ].join('\n')
    );
  });

  it('keeps what a step has, and never changes what was set by hand', () => {
    const draft = clean(
      {
        inputs: [{ name: 'topic-1', type: 'number' }],
        steps: [
          {
            id: 'write',
            tools: ['web-search', 'old:tool'],
            fields: [{ name: 'a', type: 'text' }]
          },
          { id: 'way', title: 'Way', if: { from: 'write' }, yes: [{ id: 'send' }, { id: 'ok' }] }
        ]
      },
      STORED
    );
    assert.deepEqual(draft.steps, [
      { id: 'write' },
      { id: 'way', title: 'Way', yes: [{ id: 'send' }, { id: 'ok' }] }
    ]);
    assert.deepEqual(draft.inputs, []);
    assert.deepEqual(
      draft.leftOut.map(({ reason }) => reason),
      ['byHand', 'byHand', 'inputType']
    );
  });

  it('keeps every tool a step has when the answer adds one', () => {
    const tools = ['brave', 'staan', ...Array.from({ length: 25 }, (_, i) => `old:t${i}`)];
    const workflow = {
      steps: [...EMPTY.steps, { id: 'write', kind: 'agent-step', instructions: 'x', tools }]
    };
    const capabilities = { ...CAPABILITIES, webSearchIds: ['brave', 'staan'] };
    const shown = ['web-search', 'web-search', ...tools.slice(2)];
    const of = list =>
      clean({ steps: [{ id: 'write', tools: list }] }, workflow, capabilities).steps[0];
    assert.deepEqual(of(shown), { id: 'write' });
    assert.deepEqual(of([...shown, 'jira:create']).tools, [...tools, 'jira:create']);
    assert.deepEqual(of(['web-search']).tools, ['brave', 'staan']);
  });

  it('takes an action in the other notation as the same one', () => {
    const workflow = {
      steps: [
        ...EMPTY.steps,
        { id: 'send', kind: 'action', action: 'jira.create', with: { summary: 'Old', points: 2 } }
      ]
    };
    for (const action of ['jira.create', 'jira:create']) {
      const item = { id: 'send', action, with: { summary: 'New', points: 2 } };
      assert.deepEqual(clean({ steps: [item] }, workflow).steps, [
        { id: 'send', with: { summary: 'New' } }
      ]);
    }
  });

  it('names a new action without an id as left out', () => {
    const draft = clean({ steps: [{ kind: 'action', title: 'Send the email' }] });
    assert.deepEqual(draft.leftOut, [{ name: 'Send the email', reason: 'action' }]);
  });

  it('takes no more criteria and options than can be saved', () => {
    const texts = (word, length) => Array.from({ length }, (_, i) => `${word} ${i}`);
    const option = text => ({ value: text, label: { en: text, de: `${text} (de)` } });
    const workflow = {
      steps: [
        ...EMPTY.steps,
        { id: 'check', kind: 'check', criteria: texts('Rule', 15) },
        {
          id: 'ask',
          kind: 'ask-person',
          question: 'Which?',
          answer: 'choice',
          options: texts('Way', 5).map(option)
        }
      ]
    };
    const draft = clean(
      {
        steps: [
          { id: 'check', criteria: texts('Rule', 40) },
          { id: 'ask', options: texts('Way', 40) }
        ]
      },
      workflow
    );
    assert.equal(draft.steps[0].criteria.length, 30);
    assert.equal(draft.steps[1].options.length, 20);
  });

  it('puts a long criterion the model saw only in part back whole', () => {
    const long = `The text ${'names every source '.repeat(40)}`.trim();
    const workflow = { steps: [{ id: 'c', kind: 'check', target: 'input.x', criteria: [long] }] };
    const shown = /criteria: (\[.*\])\]$/.exec(outlineWorkflow(workflow, 'en'))[1];
    const [cut] = JSON.parse(shown);
    assert.match(cut, /\[…cut\]$/);
    const draft = clean({ steps: [{ id: 'c', criteria: [cut, 'It is short.'] }] }, workflow);
    assert.deepEqual(draft.steps[0].criteria, [long, 'It is short.']);
  });

  /** The steps as the model is shown them: each setting of a step by its name. */
  const shownOf = (workflow, id) => {
    const line = outlineWorkflow(workflow, 'en', CAPABILITIES)
      .split('\n')
      .find(entry => entry.includes(`"${id}"`));
    const settings = {};
    for (const field of ['criteria', 'with', 'fields', 'if']) {
      const at = line.indexOf(`${field}: `, line.indexOf(' ['));
      const found = at < 0 ? null : line.slice(at + field.length + 2, -1);
      if (found && !found.startsWith('(')) settings[field] = JSON.parse(found);
    }
    return settings;
  };
  const one = (step, item) =>
    clean({ steps: [{ id: step.id, ...item }] }, { steps: [{ id: 'start', kind: 'start' }, step] });
  const only = step => ({ steps: [{ id: 'start', kind: 'start' }, step] });

  it('changes nothing when the answer repeats what it was shown', () => {
    const long = 'word '.repeat(100).trim();
    const steps = [
      {
        id: 'act',
        kind: 'action',
        action: 'jira:create',
        with: {
          summary: 'First line\nSecond line',
          list: [long, null, { ref: 'input.a' }],
          deep: { a: 1 }
        }
      },
      {
        id: 'agent',
        kind: 'agent-step',
        instructions: 'x',
        outputSchema: { type: 'object', properties: { 'risk-level': { type: 'integer' } } }
      },
      {
        id: 'way',
        kind: 'branch',
        when: { exists: { ref: 'input.a' } },
        ifTrue: []
      }
    ];
    for (const step of steps) {
      const shown = shownOf(only(step), step.id);
      assert.ok(Object.keys(shown).length, step.id);
      assert.deepEqual(one(step, shown).steps, [{ id: step.id }]);
    }
    const question = 'Long? '.repeat(500).trim();
    const ask = { id: 'ask', kind: 'ask-person', question, answer: 'text' };
    assert.deepEqual(one(ask, { question }).steps, [{ id: 'ask' }]);
    assert.equal(one(ask, { question: `${question} Yes?` }).steps[0].question.length, 3004);
  });

  it('keeps the entries of a list that the model saw only in part, or the whole list', () => {
    const long = 'word '.repeat(100).trim();
    const step = list => ({ id: 'act', kind: 'action', action: 'jira:create', with: { list } });
    const capabilities = {
      ...CAPABILITIES,
      actions: [{ id: 'jira:create', name: '', description: '', inputs: null }]
    };
    const change = (list, edit) => {
      const shown = shownOf(only(step(list)), 'act').with.list;
      const item = { id: 'act', with: { list: edit(shown) } };
      return clean({ steps: [item] }, only(step(list)), capabilities);
    };
    assert.deepEqual(change([long, null], shown => [...shown, 'new']).steps[0].with, {
      list: [long, null, 'new']
    });
    for (const [list, edit] of [
      [[{ deep: 1 }, 'a'], shown => [...shown, 'new']],
      [[`${long} one`, `${long} two`], shown => [shown[0]]]
    ]) {
      const draft = change(list, edit);
      assert.equal(draft.steps[0].with, undefined);
      assert.deepEqual(draft.leftOut, [{ name: 'list', reason: 'byHand' }]);
    }
  });

  it('tells two criteria that begin alike apart, or keeps them all', () => {
    const long = 'The text names every source. '.repeat(20);
    const criteria = [`${long}One.`, `${long}Two.`];
    const step = { id: 'c', kind: 'check', target: 'input.x', criteria };
    const shown = shownOf(only(step), 'c').criteria;
    assert.equal(shown[0], shown[1]);
    assert.deepEqual(one(step, { criteria: [...shown, 'Short.'] }).steps[0].criteria, [
      ...criteria,
      'Short.'
    ]);
    const draft = one(step, { criteria: [shown[0], 'Short.'] });
    assert.deepEqual(draft.steps, [{ id: 'c' }]);
    assert.deepEqual(draft.leftOut, [{ name: 'c', reason: 'byHand' }]);
  });

  it('keeps the names of fields, and schemas and conditions the format cannot say', () => {
    const agent = outputSchema => ({
      id: 'a',
      kind: 'agent-step',
      instructions: 'x',
      outputSchema
    });
    const fields = [
      { name: 'risk-level', type: 'text' },
      { name: 'due date', type: 'text' }
    ];
    const named = agent({ type: 'object', properties: { 'risk-level': { type: 'string' } } });
    assert.deepEqual(
      one(named, { fields }).steps[0].fields.map(({ name }) => name),
      ['risk-level', 'due_date']
    );
    for (const schema of [
      { oneOf: [{ type: 'object' }] },
      { type: 'object', properties: { n: { type: 'number', enum: [1, 2] } } }
    ]) {
      const draft = one(agent(schema), { fields });
      assert.deepEqual(draft.steps, [{ id: 'a' }]);
      assert.equal(draft.leftOut[0].reason, 'byHand');
    }
    const way = { id: 'w', kind: 'branch', when: { equals: [{ ref: 'input.a' }, null] } };
    assert.deepEqual(one(way, { if: { from: 'a', is: null } }).steps, [{ id: 'w' }]);
  });

  it('lets steps read a new field by the name the answer gave it', () => {
    const draft = clean({
      steps: [
        {
          kind: 'assistant',
          title: 'Rate',
          task: 'Rate it.',
          fields: [{ name: 'risk-level', type: 'text' }]
        },
        {
          kind: 'branch',
          title: 'Way',
          if: { from: 'Rate', field: 'risk-level', is: 'high' },
          yes: [
            {
              kind: 'action',
              title: 'T',
              action: 'jira:create',
              with: { summary: { from: 'Rate', field: 'risk-level' } }
            }
          ]
        }
      ]
    });
    const [, way] = draft.steps;
    assert.equal(way.if.field, 'risk_level');
    assert.deepEqual(way.yes[0].with, { summary: { from: 'Rate', field: 'risk_level' } });
  });
});

describe('draftWorkflow: what is set up here', () => {
  const ask = async capabilities => {
    const llm = client('{"reply":"Which one?"}');
    await draftWorkflow({
      messages: [{ role: 'user', text: 'Create a Jira issue' }],
      workflow: EMPTY,
      language: 'en',
      user: {},
      llmClient: llm,
      pickModel: () => MODEL,
      places: PLACES,
      ...(capabilities ? { capabilities } : {})
    });
    return llm.calls[0].messages[0].content;
  };

  it('names the actions with their inputs, web search and the skills', async () => {
    const system = await ask(CAPABILITIES);
    assert.match(
      system,
      /"jira:create": Jira: Create issue\. Creates an issue\. Inputs: "summary" \(string, required, The title\); "points" \(number\)\./
    );
    assert.match(system, /"tools": \["web-search"\]/);
    assert.match(system, /"house-style": How we write/);
    assert.doesNotMatch(system, /Not set up here/);
  });

  it('says what is not set up, and offers none of it', async () => {
    const system = await ask(null);
    assert.match(system, /Not set up here: web search, an action of another system .*, skills\./);
    assert.doesNotMatch(system, /- "action": calls/);
  });

  it('shows the actions nearest to what was said when there are many', async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      id: `sys:a${index}`,
      name: `Other thing ${index}`,
      description: '',
      inputs: []
    }));
    const system = await ask({ ...CAPABILITIES, actions: [...many, ...CAPABILITIES.actions] });
    assert.match(system, /"jira:create"/);
    assert.match(system, /\(40 of 201;/);
    assert.equal(system.match(/"sys:a\d+"/g).length, 39);
  });
});
