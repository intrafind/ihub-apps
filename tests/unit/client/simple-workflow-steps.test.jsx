// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The simple steps of a personal workflow (#3774, #3780): the editor writes
 * every reference from the list order, so a person never picks one, and the
 * result is a version 2 workflow the server accepts.
 */

import {
  addSimpleStep,
  applyDraftSteps,
  applyWorkflowDraft,
  isReportStep,
  PICKED_SEARCH_LIMIT,
  SIMPLE_CHOICES,
  duplicateSimpleStep,
  unwireSimpleSteps,
  wireSimpleSteps
} from '../../../client/src/features/workflows/editor/steps/simpleSteps.js';
import {
  moveStep,
  normalizeStepWorkflow,
  removeStep,
  updateStep
} from '../../../client/src/features/workflows/editor/steps/stepListModel.js';
import { workflowConfigSchema } from '../../../server/validators/workflowConfigSchema.js';

const choice = key => SIMPLE_CHOICES.find(entry => entry.key === key);

const starter = () =>
  normalizeStepWorkflow({
    id: 'mine',
    version: '1.0.0',
    schemaVersion: 2,
    name: { en: 'Contract risks' },
    description: { en: 'Find, summarise, report' },
    steps: [{ id: 'start', kind: 'start' }]
  });

/** Adds a simple step and returns the workflow and the new id. */
function add(workflow, key, parent = null) {
  const result = addSimpleStep(workflow, choice(key), parent);
  if (result.error) throw new Error(JSON.stringify(result.error));
  return result;
}

const byId = (workflow, id) => workflow.steps.find(step => step.id === id);

/** Find documents, for each document a summary, a report: the product owner's example. */
function contractWorkflow() {
  let { workflow, id: find } = add(starter(), 'find');
  workflow = updateStep(workflow, find, {
    ...byId(workflow, find),
    queries: ['supplier contract']
  });
  let loop;
  ({ workflow, id: loop } = add(workflow, 'forEach'));
  let summary;
  ({ workflow, id: summary } = add(workflow, 'assistant', loop));
  workflow = updateStep(workflow, summary, {
    ...byId(workflow, summary),
    instructions: 'Summarise the contract in three bullets.'
  });
  let report;
  ({ workflow, id: report } = add(workflow, 'report'));
  workflow = updateStep(workflow, report, {
    ...byId(workflow, report),
    instructions: 'Write a report of the risks.'
  });
  return { workflow: wireSimpleSteps(workflow), find, loop, summary, report };
}

describe('simple workflow steps', () => {
  it('wires the For each, the summary inside it and the report from the list order', () => {
    const { workflow, find, loop, summary, report } = contractWorkflow();
    expect(byId(workflow, find)).toMatchObject({ content: 'full', limit: 20 });
    expect(byId(workflow, loop).items).toBe(`steps.${find}.output.documents`);
    expect(byId(workflow, loop).collect).toBe(`steps.${summary}.output.text`);
    // Each run of the summary gets its one document, never the whole list.
    expect(byId(workflow, summary).variables).toEqual({ entry: { ref: 'item' } });
    // The report gets the collected summaries, not the documents again.
    expect(byId(workflow, report).variables).toEqual({
      [loop]: { ref: `steps.${loop}.output.items` }
    });
    expect(workflow.results).toEqual({ report: `steps.${report}.output.text` });
    expect(isReportStep(workflow, byId(workflow, report))).toBe(true);
    expect(isReportStep(workflow, byId(workflow, summary))).toBe(false);
  });

  it('gives a workflow the server accepts', () => {
    const { workflow } = contractWorkflow();
    const parsed = workflowConfigSchema.safeParse(workflow);
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it('reads the Start inputs and goes through a list input', () => {
    let workflow = starter();
    workflow = updateStep(workflow, 'start', {
      id: 'start',
      kind: 'start',
      inputs: { topics: { type: 'lines' }, tone: { type: 'text' } }
    });
    let loop;
    ({ workflow, id: loop } = add(workflow, 'forEach'));
    const { workflow: next, id: note } = add(workflow, 'assistant', loop);
    expect(byId(next, loop).items).toBe('input.topics');
    // The entry first, the list the For each goes through not at all.
    expect(Object.keys(byId(next, note).variables)).toEqual(['entry', 'tone']);
  });

  it('hands a picked search to Find documents, not to the assistant', () => {
    let workflow = starter();
    workflow = updateStep(workflow, 'start', {
      id: 'start',
      kind: 'start',
      inputs: { scope: { type: 'search' }, tone: { type: 'text' } }
    });
    let find;
    ({ workflow, id: find } = add(workflow, 'find'));
    workflow = updateStep(workflow, find, {
      ...byId(workflow, find),
      search: { ref: 'input.scope' }
    });
    let report;
    ({ workflow, id: report } = add(workflow, 'report'));
    workflow = updateStep(workflow, report, { ...byId(workflow, report), instructions: 'Sum up.' });
    workflow = wireSimpleSteps(workflow);
    expect(Object.keys(byId(workflow, report).variables)).not.toContain('scope');
    const { queries, ...withoutWords } = byId(workflow, find);
    expect(queries).toBeDefined();
    const parsed = workflowConfigSchema.safeParse(updateStep(workflow, find, withoutWords));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it('gives later steps the text a person approved, an answer and the result of an action', () => {
    let workflow = starter();
    let draft;
    ({ workflow, id: draft } = add(workflow, 'assistant'));
    workflow = {
      ...workflow,
      steps: [
        ...workflow.steps,
        {
          id: 'ok',
          kind: 'ask-person',
          question: 'Fine?',
          answer: 'review',
          text: `steps.${draft}.output.text`
        },
        { id: 'who', kind: 'ask-person', question: 'For whom?', answer: 'text' },
        { id: 'call', kind: 'action', action: 'crm:read', with: {} }
      ]
    };
    const { workflow: next, id: report } = add(workflow, 'report');
    expect(byId(next, report).variables).toMatchObject({
      approved_ok: { ref: 'steps.ok.output.text' },
      who: { ref: 'steps.who.output.answer' },
      call: { ref: 'steps.call.output.result' }
    });
  });

  it('collects the approved text of a For each, not the draft', () => {
    const { workflow, loop, summary } = contractWorkflow();
    const at = workflow.steps.findIndex(step => step.id === summary) + 1;
    const next = wireSimpleSteps({
      ...workflow,
      steps: workflow.steps.toSpliced(at, 0, {
        id: 'ok',
        kind: 'ask-person',
        parent: loop,
        question: 'Fine?',
        answer: 'review',
        text: `steps.${summary}.output.text`
      })
    });
    expect(byId(next, loop).collect).toBe('steps.ok.output.text');
  });

  it('gives what a step in a Branch arm makes only to steps of the same arm', () => {
    const ask = id => ({ id, kind: 'ask-person', question: id, answer: 'text' });
    const agent = id => ({ id, kind: 'agent-step', instructions: id });
    const workflow = wireSimpleSteps({
      ...starter(),
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'route', kind: 'branch', when: {}, ifTrue: ['a', 'inArm'], ifFalse: ['b'] },
        ask('a'),
        agent('inArm'),
        ask('b'),
        agent('after')
      ]
    });
    expect(Object.keys(byId(workflow, 'inArm').variables)).toEqual(['a']);
    expect(byId(workflow, 'after').variables).toBeUndefined();
  });

  it('searches in the project picked at the start where iFinder is not set up', () => {
    const places = { ifinder: false, project: true };
    const first = addSimpleStep(starter(), choice('find'), null, places);
    expect(byId(first.workflow, first.id)).toMatchObject({
      source: 'project',
      project: { ref: 'input.project' }
    });
    expect(byId(first.workflow, 'start').inputs).toEqual({
      project: { type: 'project', label: { en: 'Project', de: 'Projekt' }, required: true }
    });
    // A second one reads the same project, and no assistant is given the project itself.
    const second = addSimpleStep(first.workflow, choice('find'), null, places);
    expect(Object.keys(byId(second.workflow, 'start').inputs)).toEqual(['project']);
    const last = add(second.workflow, 'assistant');
    expect(byId(last.workflow, last.id).variables).not.toHaveProperty('project');
    const drafted = { kind: 'find', title: 'Find', lookFor: 'risks', where: 'project' };
    for (const { workflow } of [
      applyDraftSteps(starter(), [drafted]),
      applyWorkflowDraft(starter(), { steps: [drafted] })
    ]) {
      const step = workflow.steps.find(entry => entry.kind === 'find-documents');
      expect(step).toMatchObject({
        project: { ref: 'input.project' },
        queries: ['risks'],
        limit: PICKED_SEARCH_LIMIT
      });
      const parsed = workflowConfigSchema.safeParse(workflow);
      expect(parsed.error?.issues ?? []).toEqual([]);
    }
  });

  it('makes the copy of a report a report too', () => {
    const { workflow, report } = contractWorkflow();
    const { workflow: next, id: copy } = duplicateSimpleStep(workflow, report);
    expect(isReportStep(next, byId(next, copy))).toBe(true);
    expect(next.results).toEqual({
      report: `steps.${report}.output.text`,
      report_2: `steps.${copy}.output.text`
    });
  });

  it('keeps the references of a step wired by hand', () => {
    let workflow = starter();
    workflow = updateStep(workflow, 'start', {
      id: 'start',
      kind: 'start',
      inputs: { topics: { type: 'lines' }, other: { type: 'lines' } }
    });
    let loop;
    ({ workflow, id: loop } = add(workflow, 'forEach'));
    let note;
    ({ workflow, id: note } = add(workflow, 'assistant', loop));
    const handWired = {
      ...workflow,
      steps: workflow.steps.map(step => {
        if (step.id === loop) return { ...step, items: 'input.topics' };
        if (step.id === note) return { ...step, variables: { topic: { ref: 'item' } } };
        return step;
      })
    };
    const rewired = wireSimpleSteps(unwireSimpleSteps(handWired));
    expect(byId(rewired, loop).items).toBe('input.topics');
    expect(byId(rewired, note).variables).toEqual({ topic: { ref: 'item' } });
  });

  it('leaves a For each with nothing to go through empty, to be flagged', () => {
    const { workflow, id } = add(starter(), 'forEach');
    expect(byId(workflow, id).items).toBe('');
  });

  it('rewires when a step moves or goes', () => {
    const { workflow, find, loop, report } = contractWorkflow();
    const withoutFind = wireSimpleSteps(removeStep(unwireSimpleSteps(workflow), find).workflow);
    expect(byId(withoutFind, loop).items).toBe('');
    expect(Object.keys(byId(withoutFind, report).variables)).toEqual([loop]);

    const moved = moveStep(unwireSimpleSteps(workflow), report, -1);
    expect(moved.error).toBeUndefined();
    const rewired = wireSimpleSteps(moved.workflow);
    expect(byId(rewired, report).variables).toEqual({
      [find]: { ref: `steps.${find}.output.documents` }
    });
    expect(rewired.steps.map(step => step.id).indexOf(report)).toBeLessThan(
      rewired.steps.map(step => step.id).indexOf(loop)
    );
  });

  it('returns the same workflow when nothing changes', () => {
    const { workflow } = contractWorkflow();
    expect(wireSimpleSteps(workflow)).toBe(workflow);
  });

  it('adds drafted steps, a For each with its steps inside, wired like steps added by hand', () => {
    const { workflow, ids } = applyDraftSteps(
      starter(),
      [
        { kind: 'find', title: 'Find contracts', lookFor: 'supplier contract' },
        {
          kind: 'forEach',
          title: 'Each contract',
          inside: [{ kind: 'assistant', title: 'Summarise', task: 'Summarise it.' }]
        },
        { kind: 'report', title: 'Risks', task: 'List the risks.' },
        { kind: 'write-result', task: 'ignored' }
      ],
      null,
      'de'
    );
    expect(ids).toHaveLength(4);
    const [find, loop, summary, report] = ids.map(id => byId(workflow, id));
    expect(find).toMatchObject({ title: { de: 'Find contracts' }, queries: ['supplier contract'] });
    expect(loop.items).toBe(`steps.${find.id}.output.documents`);
    expect(summary).toMatchObject({ parent: loop.id, instructions: 'Summarise it.' });
    expect(summary.variables.entry).toEqual({ ref: 'item' });
    expect(isReportStep(workflow, report)).toBe(true);
    expect(workflowConfigSchema.safeParse(workflow).error?.issues ?? []).toEqual([]);
  });
});

describe('a whole workflow drafted in a conversation', () => {
  const firstAnswer = {
    name: 'Supplier contract risks',
    description: 'Finds the supplier contracts and reports their risks.',
    reply: 'I built 3 steps.',
    steps: [
      { kind: 'find', title: 'Find contracts', lookFor: 'supplier contracts' },
      {
        kind: 'forEach',
        title: 'Each contract',
        inside: [{ kind: 'assistant', title: 'Summarise', task: 'Summarise it.' }]
      },
      { kind: 'report', title: 'Risks', task: 'Write a report of the risks.' }
    ]
  };

  it('builds the steps, the name and the description of an empty workflow', () => {
    const { workflow, added, changed, removed } = applyWorkflowDraft(starter(), firstAnswer, 'en');
    expect(added).toEqual(['find_documents', 'for_each', 'agent_step', 'agent_step_2']);
    expect(changed).toEqual([]);
    expect(removed).toBe(0);
    expect(workflow.name).toEqual({ en: 'Supplier contract risks' });
    expect(workflow.description).toEqual({ en: firstAnswer.description });
    const [, find, loop, summary, report] = workflow.steps;
    expect(find).toMatchObject({ queries: ['supplier contracts'], content: 'full', limit: 20 });
    expect(loop.items).toBe(`steps.${find.id}.output.documents`);
    expect(summary).toMatchObject({ parent: loop.id, instructions: 'Summarise it.' });
    expect(isReportStep(workflow, report)).toBe(true);
    expect(workflowConfigSchema.safeParse(workflow).error?.issues ?? []).toEqual([]);
  });

  it("keeps the person's own changes, applies the changes asked for and adds new steps", () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    // The person changes the summary by hand between two messages.
    const edited = updateStep(built, 'agent_step', {
      ...byId(built, 'agent_step'),
      instructions: 'Summarise it in two sentences.'
    });
    const { workflow, added, changed, removed } = applyWorkflowDraft(
      edited,
      {
        reply: 'I added the end dates.',
        steps: [
          { id: 'find_documents', lookFor: 'supplier contracts 2026' },
          {
            id: 'for_each',
            inside: [
              { id: 'agent_step' },
              { kind: 'assistant', title: 'End date', task: 'Find the end date.' }
            ]
          },
          { id: 'agent_step_2' }
        ]
      },
      'en'
    );
    expect(changed).toEqual(['find_documents']);
    expect(added).toEqual(['agent_step_3']);
    expect(removed).toBe(0);
    expect(workflow.name).toEqual(built.name);
    expect(byId(workflow, 'agent_step').instructions).toBe('Summarise it in two sentences.');
    expect(byId(workflow, 'find_documents').queries).toEqual(['supplier contracts 2026']);
    expect(byId(workflow, 'agent_step_3')).toMatchObject({ parent: 'for_each' });
    // The For each now collects the answers of its new last step.
    expect(byId(workflow, 'for_each').collect).toBe('steps.agent_step_3.output.text');
    expect(workflowConfigSchema.safeParse(workflow).error?.issues ?? []).toEqual([]);
  });

  it('removes the steps the answer leaves out, with their results, and keeps a For each body', () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    const { workflow, removed } = applyWorkflowDraft(
      built,
      { steps: [{ id: 'find_documents' }, { id: 'for_each' }] },
      'en'
    );
    expect(removed).toBe(1);
    expect(workflow.steps.map(step => step.id)).toEqual([
      'start',
      'find_documents',
      'for_each',
      'agent_step'
    ]);
    expect(workflow.results).toBeUndefined();
  });

  it('keeps a step the person added while the answer was on its way', () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    const sent = built.steps;
    // Added by hand after the request was sent: the model never saw it.
    const { workflow: later, id: extra } = add(built, 'assistant');
    const { workflow, removed } = applyWorkflowDraft(
      later,
      { steps: [{ id: 'find_documents' }, { id: 'for_each' }] },
      'en',
      sent
    );
    expect(removed).toBe(1);
    expect(workflow.steps.map(step => step.id)).toEqual([
      'start',
      'find_documents',
      'for_each',
      'agent_step',
      extra
    ]);
  });

  it('keeps a For each that has a step added meanwhile, and a step a kept step reads', () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    const sent = built.steps;
    // Added inside the For each while the answer was on its way.
    const { workflow: later, id: inner } = add(built, 'assistant', 'for_each');
    const answer = { steps: [{ id: 'find_documents' }, { id: 'agent_step_2' }] };
    const { workflow } = applyWorkflowDraft(later, answer, 'en', sent);
    expect(byId(workflow, 'for_each')).toBeDefined();
    expect(byId(workflow, inner)).toMatchObject({ parent: 'for_each' });
    // A step wired by hand to the Find documents step keeps it.
    const extract = {
      id: 'extract',
      kind: 'extract',
      documents: 'steps.find_documents.output.documents',
      instructions: 'Take the end date.',
      schema: { type: 'object', properties: { end: { type: 'string' } } }
    };
    const withExtract = { ...built, steps: [...built.steps, extract] };
    const kept = applyWorkflowDraft(withExtract, { steps: [{ id: 'extract' }] }, 'en');
    expect(byId(kept.workflow, 'find_documents')).toBeDefined();
    expect(kept.workflow.steps.map(step => step.id).indexOf('find_documents')).toBeLessThan(
      kept.workflow.steps.map(step => step.id).indexOf('extract')
    );
  });

  it('keeps a step the answer put at another level where it was', () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    const { workflow, removed } = applyWorkflowDraft(
      built,
      { steps: [{ id: 'find_documents' }, { id: 'agent_step' }, { id: 'agent_step_2' }] },
      'en'
    );
    expect(removed).toBe(0);
    expect(byId(workflow, 'agent_step')).toMatchObject({ parent: 'for_each' });
  });

  it('keeps the connections an admin set by hand, and wires only the new step', () => {
    const admin = {
      id: 'digest',
      name: { en: 'Digest', de: 'Überblick' },
      description: { en: 'A digest' },
      version: '1.0.0',
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start', inputs: { topic: { type: 'text' }, tone: { type: 'text' } } },
        { id: 'find', kind: 'find-documents', source: 'ifinder', queries: ['a', 'b'] },
        // Reads one of the two inputs, and no documents: the simple wiring would give it all.
        {
          id: 'sum',
          kind: 'agent-step',
          instructions: 'Summarise.',
          variables: { topic: { ref: 'input.topic' } }
        },
        { id: 'route', kind: 'branch', when: { exists: { ref: 'input.tone' } }, ifTrue: ['tone'] },
        { id: 'tone', kind: 'agent-step', instructions: 'Change the tone.' }
      ]
    };
    const { workflow, added, changed, removed } = applyWorkflowDraft(
      admin,
      {
        name: 'Übersicht',
        steps: [
          { id: 'find', lookFor: 'a; b' },
          { id: 'sum', task: 'Summarise in one line.' },
          { id: 'route', yes: [] },
          { kind: 'assistant', title: 'Dates', task: 'List the dates.' }
        ]
      },
      'de',
      null,
      { keepHandWiring: true, keepLanguages: true }
    );
    expect({ added, changed, removed }).toEqual({
      added: ['agent_step'],
      changed: ['sum', 'route'],
      removed: 1
    });
    expect(workflow.name).toEqual({ en: 'Digest', de: 'Übersicht' });
    expect(byId(workflow, 'find').queries).toEqual(['a', 'b']);
    expect(byId(workflow, 'sum')).toMatchObject({
      instructions: 'Summarise in one line.',
      variables: { topic: { ref: 'input.topic' } }
    });
    expect(Object.keys(byId(workflow, 'sum').variables)).toEqual(['topic']);
    // The Branch no longer names the step that is gone.
    expect(byId(workflow, 'route').ifTrue).toEqual([]);
    expect(Object.keys(byId(workflow, 'agent_step').variables)).toEqual(
      expect.arrayContaining(['find', 'topic', 'tone'])
    );
  });

  it('changes nothing but the name when the answer has no steps', () => {
    const built = applyWorkflowDraft(starter(), firstAnswer, 'en').workflow;
    const result = applyWorkflowDraft(built, { steps: null, reply: 'Which ones?' }, 'en');
    expect(result.workflow).toBe(built);
    expect(result.added).toEqual([]);
  });
});
