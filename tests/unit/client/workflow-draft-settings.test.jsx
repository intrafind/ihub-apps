// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A conversation builds more than the simple steps: Start inputs, questions to
 * a person, checks, branches, actions and structured answers. The draft names
 * what a step reads by title; the editor writes the references, and the result
 * is a workflow the server takes.
 */
import { applyWorkflowDraft } from '../../../client/src/features/workflows/editor/steps/simpleSteps.js';
import { unfinishedSteps } from '../../../client/src/features/workflows/editor/steps/draftSettings.js';
import { normalizeStepWorkflow } from '../../../client/src/features/workflows/editor/steps/stepListModel.js';
import { workflowConfigSchema } from '../../../server/validators/workflowConfigSchema.js';

const starter = (steps = []) =>
  normalizeStepWorkflow({
    id: 'mine',
    version: '1.0.0',
    schemaVersion: 2,
    name: { en: 'Mine' },
    description: { en: 'What it does' },
    steps: [{ id: 'start', kind: 'start' }, ...steps]
  });
const apply = (workflow, steps, rest = {}) =>
  applyWorkflowDraft(workflow, { steps, ...rest }, 'en');
const byTitle = (workflow, title) => workflow.steps.find(step => step.title?.en === title);
const issuesOf = workflow => workflowConfigSchema.safeParse(workflow).error?.issues ?? [];

/** Write a letter, let a person approve it, then send it or note why not. */
const LETTER = [
  { kind: 'assistant', title: 'Write the letter', task: 'Write a letter to the customer.' },
  { kind: 'ask', title: 'Approve the letter', question: 'May I send it?', answer: 'review' },
  {
    kind: 'branch',
    title: 'Approved?',
    if: { from: 'Approve the letter', is: 'approve' },
    yes: [
      {
        kind: 'action',
        title: 'Send it',
        action: 'mail:send',
        with: { to: { from: 'customer' }, body: { from: 'Approve the letter', field: 'text' } }
      }
    ],
    no: [{ kind: 'assistant', title: 'Say why', task: 'Say that nothing was sent.' }]
  }
];
const INPUTS = [{ name: 'customer', type: 'text', label: 'Customer', required: true }];

describe('steps of every kind from a conversation', () => {
  it('builds inputs, an approval, a branch and an action, all connected', () => {
    const { workflow, added, changed } = apply(starter(), LETTER, { inputs: INPUTS });
    expect(issuesOf(workflow)).toEqual([]);
    expect(added).toHaveLength(5);
    expect(changed).toEqual(['start']);
    expect(workflow.steps[0].inputs).toEqual({
      customer: { type: 'text', label: { en: 'Customer' }, required: true }
    });
    const letter = byTitle(workflow, 'Write the letter');
    const ask = byTitle(workflow, 'Approve the letter');
    const branch = byTitle(workflow, 'Approved?');
    const send = byTitle(workflow, 'Send it');
    expect(ask).toMatchObject({
      answer: 'review',
      draft: '{{text}}',
      variables: { text: { ref: `steps.${letter.id}.output.text` } }
    });
    expect(branch.when).toEqual({ equals: [{ ref: `steps.${ask.id}.output.answer` }, 'approve'] });
    expect(branch.ifTrue).toEqual([send.id]);
    expect(branch.ifFalse).toEqual([byTitle(workflow, 'Say why').id]);
    expect(send.with).toEqual({
      to: { ref: 'input.customer' },
      body: { ref: `steps.${ask.id}.output.text` }
    });
    expect(unfinishedSteps(workflow, added)).toEqual([]);
  });

  it('decides on a field of an answer, and turns a branch with steps only for "no"', () => {
    const { workflow } = apply(starter(), [
      {
        kind: 'assistant',
        title: 'Rate it',
        task: 'Rate the risk.',
        fields: [
          { name: 'risk', type: 'choice', options: ['low', 'high'] },
          { name: 'score', type: 'number' },
          { name: 'urgent', type: 'yesno' }
        ]
      },
      {
        kind: 'branch',
        title: 'Low?',
        if: { from: 'rate it', field: 'risk', is: 'LOW' },
        yes: [],
        no: [{ kind: 'assistant', title: 'Warn', task: 'Warn the team.' }]
      },
      {
        kind: 'branch',
        title: 'Urgent?',
        if: { from: 'Rate it', field: 'urgent', is: 'yes' },
        yes: [{ kind: 'assistant', title: 'Hurry', task: 'Hurry.' }],
        no: []
      }
    ]);
    expect(issuesOf(workflow)).toEqual([]);
    const rate = byTitle(workflow, 'Rate it');
    expect(rate.outputSchema).toMatchObject({
      properties: { risk: { enum: ['low', 'high'] }, score: { type: 'number' } },
      required: ['risk', 'score', 'urgent']
    });
    const low = byTitle(workflow, 'Low?');
    expect(low.when).toEqual({
      notEquals: [{ ref: `steps.${rate.id}.output.data.risk` }, 'low']
    });
    expect(low.ifTrue).toEqual([byTitle(workflow, 'Warn').id]);
    expect(low.ifFalse).toBeUndefined();
    expect(byTitle(workflow, 'Urgent?').when).toEqual({
      equals: [{ ref: `steps.${rate.id}.output.data.urgent` }, true]
    });
  });

  it('reads the entry inside a For each, and checks the text made there', () => {
    const { workflow } = apply(starter(), [
      { kind: 'find', title: 'Find', lookFor: 'contracts' },
      {
        kind: 'forEach',
        title: 'Each',
        inside: [
          {
            kind: 'extract',
            title: 'Read',
            task: 'Read the end date.',
            fields: [{ name: 'end', type: 'text' }]
          },
          { kind: 'assistant', title: 'Sum', task: 'Sum it up.' },
          { kind: 'check', title: 'Short?', criteria: ['It has two sentences.'] },
          {
            kind: 'branch',
            title: 'If short',
            if: { from: 'Short?' },
            yes: [{ kind: 'assistant', title: 'Praise', task: 'Praise it.' }],
            no: []
          }
        ]
      },
      { kind: 'report', title: 'Report', task: 'Write it.' }
    ]);
    expect(issuesOf(workflow)).toEqual([]);
    expect(byTitle(workflow, 'Read').documents).toBe('item');
    const check = byTitle(workflow, 'Short?');
    expect(check.target).toBe(`steps.${byTitle(workflow, 'Sum').id}.output.text`);
    expect(byTitle(workflow, 'If short').when).toEqual({
      equals: [{ ref: `steps.${check.id}.output.verdict` }, 'pass']
    });
  });

  it('leaves a name that fits nothing above empty, and says which step is not finished', () => {
    const { workflow, added } = apply(starter(), [
      {
        kind: 'branch',
        title: 'Which way?',
        if: { from: 'Later', is: true },
        yes: [{ kind: 'assistant', title: 'Do it', task: 'Do it.' }],
        no: []
      },
      { kind: 'ask', title: 'Later', question: 'Really?', answer: 'confirm' },
      { kind: 'action', title: 'Create a ticket', action: 'jira:create' }
    ]);
    const tools = [
      {
        integration: { instanceId: 'jira', action: 'create' },
        parameters: { properties: { summary: { type: 'string' } }, required: ['summary'] }
      }
    ];
    expect(unfinishedSteps(workflow, added, tools).map(step => step.title.en)).toEqual([
      'Which way?',
      'Create a ticket'
    ]);
  });
});

describe('changing steps that exist in a conversation', () => {
  const built = () => apply(starter(), LETTER, { inputs: INPUTS }).workflow;
  const keepAll = workflow =>
    workflow.steps
      .filter(step => step.kind !== 'start' && !['Send it', 'Say why'].includes(step.title.en))
      .map(({ id }) => ({ id }));

  it('keeps the steps of a branch in their ways when the answer names only the branch', () => {
    const workflow = built();
    const result = apply(workflow, keepAll(workflow));
    expect(result).toMatchObject({ added: [], changed: [], removed: 0 });
    expect(result.workflow).toEqual(workflow);
  });

  it('keeps a step conditional when the answer lists it beside its branch', () => {
    const workflow = built();
    const branch = byTitle(workflow, 'Approved?');
    const all = workflow.steps.filter(step => step.kind !== 'start').map(({ id }) => ({ id }));
    const after = apply(workflow, all).workflow;
    expect(after.steps.find(step => step.id === branch.id)).toMatchObject({
      ifTrue: branch.ifTrue,
      ifFalse: branch.ifFalse
    });
  });

  it('adds a step to one way and leaves the other way alone', () => {
    const workflow = built();
    const branch = byTitle(workflow, 'Approved?');
    const draft = keepAll(workflow).map(item =>
      item.id === branch.id
        ? {
            ...item,
            yes: [{ id: branch.ifTrue[0] }, { kind: 'assistant', title: 'Thank', task: 'Thank.' }]
          }
        : item
    );
    const { workflow: after, changed } = apply(workflow, draft);
    const next = byTitle(after, 'Approved?');
    expect(next.ifTrue).toEqual([branch.ifTrue[0], byTitle(after, 'Thank').id]);
    expect(next.ifFalse).toEqual(branch.ifFalse);
    expect(changed).toEqual([branch.id]);
    expect(issuesOf(after)).toEqual([]);
  });

  it('changes one input of an action and keeps the others', () => {
    const workflow = built();
    const branch = byTitle(workflow, 'Approved?');
    const send = byTitle(workflow, 'Send it');
    const draft = keepAll(workflow).map(item =>
      item.id === branch.id
        ? { ...item, yes: [{ id: send.id, with: { to: 'info@example.com' } }] }
        : item
    );
    const after = byTitle(apply(workflow, draft).workflow, 'Send it');
    expect(after.with).toEqual({ ...send.with, to: 'info@example.com' });
  });

  it('empties a field whose new source is not above, and says so', () => {
    const workflow = built();
    const branch = byTitle(workflow, 'Approved?');
    const send = byTitle(workflow, 'Send it');
    const ask = byTitle(workflow, 'Approve the letter');
    const draft = keepAll(workflow).map(item => {
      if (item.id === ask.id) return { ...item, of: 'Missing' };
      if (item.id !== branch.id) return item;
      const inputs = { to: { from: 'Missing' } };
      return { ...item, if: { from: 'Missing' }, yes: [{ id: send.id, with: inputs }] };
    });
    const { workflow: after, missed } = apply(workflow, draft);
    expect(byTitle(after, 'Send it').with).toEqual({ body: send.with.body });
    expect(byTitle(after, 'Approved?').when).toEqual({ exists: { ref: '' } });
    expect(byTitle(after, 'Approve the letter')).toMatchObject({ draft: '' });
    expect(byTitle(after, 'Approve the letter').variables).toBeUndefined();
    expect(unfinishedSteps(after, [], null, missed).map(step => step.id)).toEqual(
      expect.arrayContaining([ask.id, branch.id, send.id])
    );
  });

  it('reads the current entry when a step names the For each it is in', () => {
    const { workflow, missed } = apply(starter(), [
      { kind: 'find', title: 'Find', lookFor: 'contracts' },
      {
        kind: 'forEach',
        title: 'Each contract',
        inside: [
          { kind: 'check', title: 'Complete?', criteria: ['It is signed.'], of: 'Each contract' },
          {
            kind: 'branch',
            title: 'Long?',
            if: { from: 'Each contract', field: 'title', contains: 'Lease' },
            yes: [{ kind: 'assistant', title: 'Sum up', task: 'Sum it up.' }]
          }
        ]
      }
    ]);
    expect(issuesOf(workflow)).toEqual([]);
    expect(missed).toEqual([]);
    expect(byTitle(workflow, 'Complete?').target).toBe('item');
    expect(byTitle(workflow, 'Long?').when).toEqual({ contains: [{ ref: 'item.title' }, 'Lease'] });
  });

  it('leaves a field empty that the named step cannot give', () => {
    const way = (title, from, field) => ({
      kind: 'branch',
      title,
      if: { from, field, over: 1000 },
      yes: [{ kind: 'assistant', title: `${title} yes`, task: 'x' }]
    });
    const { workflow, missed } = apply(starter(), [
      { kind: 'find', title: 'Find', lookFor: 'invoices' },
      {
        kind: 'extract',
        title: 'Read',
        task: 'Read the amount.',
        fields: [{ name: 'amount', type: 'number' }]
      },
      { kind: 'assistant', title: 'Add up', task: 'Add up.' },
      way('List', 'Read', 'amount'),
      way('Text', 'Add up', 'amount'),
      way('Way', 'List', 'amount')
    ]);
    const empty = ['List', 'Text', 'Way'].map(title => byTitle(workflow, title));
    for (const step of empty) expect(step.when).toEqual({ exists: { ref: '' } });
    expect(missed).toEqual(empty.map(step => step.id));
  });

  it('removes a step the answer left out once its reader reads another one', () => {
    const { workflow } = apply(starter(), [
      { kind: 'assistant', title: 'Write', task: 'Write it.' },
      { kind: 'check', title: 'Good?', criteria: ['It is short.'] }
    ]);
    const check = byTitle(workflow, 'Good?');
    const again = { kind: 'assistant', title: 'Write v2', task: 'Write it better.' };
    const after = apply(workflow, [again, { id: check.id, of: 'Write v2' }]);
    expect(after.removed).toBe(1);
    expect(after.workflow.steps.map(step => step.title?.en)).toEqual([
      undefined,
      'Write v2',
      'Good?'
    ]);
    expect(issuesOf(after.workflow)).toEqual([]);
    // A step that is still read stays.
    expect(apply(workflow, [again, { id: check.id }]).removed).toBe(0);
  });

  it('keeps a step conditional when the answer puts it where it cannot go', () => {
    const { workflow } = apply(starter(), [
      { kind: 'find', title: 'Find', lookFor: 'x' },
      { kind: 'forEach', title: 'Each', inside: [{ kind: 'assistant', title: 'In', task: 'x' }] },
      {
        kind: 'branch',
        title: 'Way',
        if: { from: 'Each' },
        yes: [
          { kind: 'action', title: 'A', action: 'x:y' },
          { kind: 'assistant', title: 'B', task: 'x' }
        ]
      }
    ]);
    const id = title => byTitle(workflow, title).id;
    const { workflow: after } = apply(workflow, [
      { id: id('Find') },
      { id: id('Each'), inside: [{ id: id('In') }, { id: id('A') }] },
      { id: id('Way'), yes: [{ id: id('B') }] }
    ]);
    expect([...byTitle(after, 'Way').ifTrue].sort()).toEqual([id('A'), id('B')].sort());
  });

  it('keeps the connections made by hand when only the inputs change', () => {
    const workflow = starter([
      {
        id: 'sum',
        kind: 'agent-step',
        instructions: 'Sum {{topic}}',
        variables: { topic: { ref: 'input.topic' } }
      }
    ]);
    workflow.steps[0].inputs = { topic: { type: 'text' }, tone: { type: 'text' } };
    const { workflow: after } = applyWorkflowDraft(
      workflow,
      { steps: null, inputs: [{ name: 'more', type: 'text' }] },
      'en',
      null,
      { keepHandWiring: true }
    );
    expect(after.steps[1]).toEqual(workflow.steps[1]);
    expect(Object.keys(after.steps[0].inputs)).toEqual(['topic', 'tone', 'more']);
  });

  it('keeps what else the schema of an answer says', () => {
    const outputSchema = {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
      required: ['a'],
      additionalProperties: false
    };
    const workflow = starter([{ id: 'sum', kind: 'agent-step', instructions: 'x', outputSchema }]);
    const fields = ['a', 'b', 'c'].map(name => ({ name, type: 'text' }));
    const { workflow: after } = apply(workflow, [{ id: 'sum', fields }]);
    expect(after.steps[1].outputSchema).toEqual({
      ...outputSchema,
      properties: { ...outputSchema.properties, c: { type: 'string' } },
      required: ['a', 'c']
    });
  });

  it('finds a new input by the name the answer gave it, also when a later step is called so', () => {
    const { workflow } = apply(
      starter(),
      [
        {
          kind: 'action',
          title: 'Send',
          action: 'mail:send',
          with: { to: { from: 'Customer name' } }
        },
        { kind: 'assistant', title: 'Customer name', task: 'x' },
        {
          kind: 'action',
          title: 'Send again',
          action: 'mail:send',
          with: { to: { from: 'Customer name' } }
        }
      ],
      { inputs: [{ name: 'Customer_name', type: 'text', label: 'Customer' }] }
    );
    const step = byTitle(workflow, 'Customer name');
    expect(byTitle(workflow, 'Send').with).toEqual({ to: { ref: 'input.Customer_name' } });
    expect(byTitle(workflow, 'Send again').with).toEqual({
      to: { ref: `steps.${step.id}.output.text` }
    });
  });

  it('compares a yes or no of an entry with yes', () => {
    const { workflow } = apply(starter(), [
      { kind: 'find', title: 'Find', lookFor: 'x' },
      {
        kind: 'extract',
        title: 'Read',
        task: 'Read it.',
        fields: [{ name: 'urgent', type: 'yesno' }]
      },
      {
        kind: 'forEach',
        title: 'Each',
        inside: [
          {
            kind: 'branch',
            title: 'Urgent?',
            if: { from: 'entry', field: 'data.urgent' },
            yes: [{ kind: 'assistant', title: 'Hurry', task: 'x' }]
          }
        ]
      }
    ]);
    expect(byTitle(workflow, 'Urgent?').when).toEqual({
      equals: [{ ref: 'item.data.urgent' }, true]
    });
  });

  it('changes only the Start inputs when the answer has no steps', () => {
    const workflow = built();
    const result = apply(workflow, null, {
      inputs: [
        { name: 'customer', label: 'Customer name' },
        { name: 'tone', type: 'select', options: ['formal', 'friendly'] }
      ]
    });
    expect(result.changed).toEqual(['start']);
    expect(result.workflow.steps[0].inputs).toEqual({
      customer: { type: 'text', label: { en: 'Customer name' }, required: true },
      tone: { type: 'select', options: ['formal', 'friendly'] }
    });
    expect(issuesOf(result.workflow)).toEqual([]);
  });

  it('gives a step web search and a skill, and takes them away again', () => {
    const workflow = built();
    const letter = byTitle(workflow, 'Write the letter');
    const change = (from, fields) =>
      apply(
        from,
        keepAll(from).map(item => (item.id === letter.id ? { ...item, ...fields } : item))
      ).workflow;
    const given = change(workflow, { tools: ['web-search'], skills: ['tone'] });
    expect(byTitle(given, 'Write the letter')).toMatchObject({
      tools: ['web-search'],
      skills: ['tone']
    });
    const taken = byTitle(change(given, { tools: [], skills: [] }), 'Write the letter');
    expect(taken.tools).toBeUndefined();
    expect(taken.skills).toBeUndefined();
  });
});
