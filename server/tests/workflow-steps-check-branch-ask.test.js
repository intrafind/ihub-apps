// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Check, Branch, Ask a person and the repeat mode of For each on the new
 * engine (#3774, #3788):
 *
 * - Check grades a value against criteria in one answer without tools and
 *   returns `verdict` and `criteria`; the code decides the verdict; check
 *   rounds revise and grade again, never more than two rounds, with exact
 *   model call counts;
 * - Branch evaluates its condition; the arm not taken is skipped, at the top
 *   level and per item inside a For each; a Check routes a Branch;
 * - Ask a person raises one question of the run, pauses it and continues it
 *   with the answer; inside a For each the item waits while the others go on,
 *   and the answer continues at that item without redoing finished ones;
 * - repeat mode runs the body of each item round by round until its
 *   condition holds or `maxRounds` ran; a question inside a round continues
 *   in that round.
 */
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepContract } from './steps/contract.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import {
  GRADE_SCHEMA,
  createCheckStep,
  criteriaOf,
  gradedOf
} from '../services/workflow/v2/steps/CheckStep.js';
import { runBranchStep } from '../services/workflow/v2/steps/BranchStep.js';
import {
  approverGroupsOf,
  promptOf,
  runAskPersonStep
} from '../services/workflow/v2/steps/AskPersonStep.js';
import {
  answerOf,
  checkpointOfQuestion,
  isStepQuestion,
  questionIdOf,
  raiseQuestion,
  registerStepAnswers
} from '../services/workflow/v2/questions.js';
import { bodyOf } from '../services/workflow/v2/forEach.js';
import { skippedAmong } from '../services/workflow/v2/scheduler.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { MAX_CHECK_ROUNDS } from '../validators/workflowStepSchemaV2.js';

const USER = { id: 'ada', name: 'Ada', permissions: { models: ['*'] } };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * A run service whose model grades by a script: `grades[n]` is the list of
 * criteria ids met at the n-th grading (the last one repeats); a revision
 * appends " (revised)".
 */
function gradingService({ grades = [[]], answerFor = null } = {}) {
  const calls = [];
  let graded = 0;
  return {
    calls,
    async runSegment(runId, params) {
      calls.push({ runId, ...params });
      if (params.signal?.aborted) return { status: 'error', aborted: true, error: {} };
      if (answerFor) return answerFor(params);
      if (params.segment.includes(':grade:')) {
        const met = new Set(grades[Math.min(graded, grades.length - 1)]);
        graded += 1;
        const criteria = params.values.criteria.map(({ id }) => ({
          id,
          met: met.has(id),
          reason: met.has(id) ? 'It does.' : 'It does not.'
        }));
        return { status: 'ok', text: JSON.stringify({ criteria }) };
      }
      const text = `${params.documents[0].text} (revised)`;
      return { status: 'ok', text: JSON.stringify({ text }) };
    }
  };
}

const CHECK = {
  id: 'check',
  kind: 'check',
  target: 'steps.draft.output.text',
  criteria: ['Names the river', { id: 'short', text: 'At most two sentences' }]
};

stepContract('check', {
  run: params =>
    createCheckStep({ runService: gradingService({ grades: [['c1', 'short']] }) })(params),
  step: CHECK,
  scope: { steps: { draft: { output: { text: 'The Rhine is long.' } } } },
  params: { user: USER },
  outputFields: ['verdict', 'criteria', 'value', 'revised', 'rounds'],
  inputChange: {
    scope: { steps: { draft: { output: { text: 'The Elbe.' } } } },
    check: output => assert.equal(output.value, 'The Elbe.')
  },
  option: {
    step: { ...CHECK, criteria: ['Names the river'] },
    check: output =>
      assert.deepEqual(
        output.criteria.map(entry => entry.id),
        ['c1']
      )
  }
});

stepContract('branch', {
  run: runBranchStep,
  step: {
    id: 'route',
    kind: 'branch',
    when: { equals: [{ ref: 'steps.check.output.verdict' }, 'pass'] },
    ifTrue: ['publish'],
    ifFalse: ['redo']
  },
  scope: { steps: { check: { output: { verdict: 'pass' } } } },
  outputFields: ['arm'],
  inputChange: {
    scope: { steps: { check: { output: { verdict: 'fail' } } } },
    check: output => assert.equal(output.arm, 'ifFalse')
  },
  option: {
    step: {
      id: 'route',
      kind: 'branch',
      when: { not: { equals: [{ ref: 'steps.check.output.verdict' }, 'pass'] } },
      ifTrue: ['redo']
    },
    check: output => assert.equal(output.arm, 'ifFalse')
  },
  cancelParams: null
});

describe('Check', () => {
  const run = (service, step = CHECK, text = 'The Rhine is long.') =>
    createCheckStep({ runService: service })({
      step,
      scope: { steps: { draft: { output: { text } } } },
      user: USER,
      executionId: 'wf-exec-check'
    });

  it('decides the verdict from the criteria, in the order of the step', async () => {
    const service = gradingService({ grades: [['short']] });
    const { output } = await run(service);
    assert.equal(output.verdict, 'fail');
    assert.deepEqual(
      output.criteria.map(({ id, met }) => [id, met]),
      [
        ['c1', false],
        ['short', true]
      ]
    );
    assert.equal(output.revised, false);
    assert.equal(service.calls.length, 1);
    const [call] = service.calls;
    assert.equal(call.mode, 'structured');
    assert.equal(call.segment, 'step:check:grade:1');
    assert.deepEqual(call.schema, GRADE_SCHEMA);
    assert.equal(call.tools, undefined, 'a Check calls no tools');
    assert.deepEqual(call.documents, [{ name: 'target', text: 'The Rhine is long.' }]);
  });

  it('counts a criterion the grading leaves out as not met', () => {
    const criteria = criteriaOf(['A', 'B']);
    const graded = gradedOf(criteria, { criteria: [{ id: 'c2', met: true, reason: 'ok' }] });
    assert.deepEqual(
      graded.map(({ id, met }) => [id, met]),
      [
        ['c1', false],
        ['c2', true]
      ]
    );
  });

  it('revises and grades again for each round: 2 rounds that keep failing are 5 model calls', async () => {
    const service = gradingService({ grades: [[]] });
    const { output } = await run(service, { ...CHECK, rounds: 2 });
    assert.deepEqual(
      service.calls.map(call => call.segment),
      [
        'step:check:grade:1',
        'step:check:revise:1',
        'step:check:grade:2',
        'step:check:revise:2',
        'step:check:grade:3'
      ]
    );
    assert.equal(output.verdict, 'fail');
    assert.equal(output.value, 'The Rhine is long. (revised) (revised)');
    assert.equal(output.revised, true);
    assert.equal(output.rounds.length, 3);
    // The revision is told which criteria failed and why.
    assert.deepEqual(service.calls[1].values.failed, [
      { text: 'Names the river', reason: 'It does not.' },
      { text: 'At most two sentences', reason: 'It does not.' }
    ]);
  });

  it('stops revising once a grading passes: grade, revise, grade', async () => {
    const service = gradingService({ grades: [['short'], ['c1', 'short']] });
    const { output } = await run(service, { ...CHECK, rounds: 2 });
    assert.equal(service.calls.length, 3);
    assert.equal(output.verdict, 'pass');
    assert.equal(output.value, 'The Rhine is long. (revised)');
  });

  it('never runs more than two rounds, whatever the step says', async () => {
    assert.equal(MAX_CHECK_ROUNDS, 2);
    const service = gradingService({ grades: [[]] });
    await run(service, { ...CHECK, rounds: 9 });
    assert.equal(service.calls.filter(call => call.segment.includes(':grade:')).length, 3);
    assert.equal(service.calls.length, 5);
  });

  it('grades a value that is not a text once and does not revise it', async () => {
    const service = gradingService({ grades: [[]] });
    const { output } = await createCheckStep({ runService: service })({
      step: { ...CHECK, target: 'steps.draft.output.data', rounds: 2 },
      scope: { steps: { draft: { output: { data: { river: 'Rhine' } } } } },
      user: USER,
      executionId: 'wf-exec-check'
    });
    assert.equal(service.calls.length, 1);
    assert.equal(output.verdict, 'fail');
    assert.deepEqual(output.value, { river: 'Rhine' });
  });

  it('names its segments after the item inside a For each', async () => {
    const service = gradingService({ grades: [['c1', 'short']] });
    await createCheckStep({ runService: service })({
      step: CHECK,
      scope: { steps: { draft: { output: { text: 'x' } } } },
      user: USER,
      executionId: 'wf-exec-check',
      loop: { id: 'each', index: 1, round: 2 }
    });
    assert.equal(service.calls[0].segment, 'step:each:2:r2:check:grade:1');
  });

  it('refuses a criterion id used twice, also one a criterion without id gets by its place', () => {
    const steps = criteria => [
      { id: 'draft', kind: 'agent-step', instructions: 'Write' },
      { id: 'check', kind: 'check', target: 'steps.draft.output.text', criteria }
    ];
    const parse = criteria =>
      workflowConfigSchema.safeParse({
        id: 'wf',
        name: { en: 'Steps' },
        description: { en: 'Check' },
        version: '1.0.0',
        schemaVersion: 2,
        steps: [START, ...steps(criteria)]
      });
    assert.equal(parse(['Clear', { id: 'c1', text: 'Short' }]).success, false);
    assert.equal(
      parse([
        { id: 'a', text: 'Clear' },
        { id: 'a', text: 'Short' }
      ]).success,
      false
    );
    assert.equal(parse(['Clear', { id: 'c3', text: 'Short' }]).success, true);
  });

  it('fails without a target, and with an answer that is not a grading', async () => {
    await assert.rejects(run(gradingService(), CHECK, null), { code: 'STEP_INPUT_MISSING' });
    const odd = gradingService({ answerFor: () => ({ status: 'ok', text: '{"verdict":"pass"}' }) });
    await assert.rejects(run(odd), { code: 'STEP_OUTPUT_INVALID' });
  });
});

describe('Ask a person', () => {
  const ASK = {
    id: 'confirm',
    kind: 'ask-person',
    question: 'Is {{title}} relevant?',
    variables: { title: { ref: 'item.title' } },
    answer: 'choice',
    options: [
      { value: 'yes', label: { en: 'Yes', de: 'Ja' } },
      { value: 'no', label: 'No' }
    ]
  };

  it('asks with the values of its variables and the options in the run language', async () => {
    const result = await runAskPersonStep({
      step: ASK,
      scope: { item: { title: 'Doc {{a}}' } },
      language: 'de'
    });
    assert.deepEqual(result.wait, {
      kind: 'question',
      prompt: {
        message: 'Is Doc {{a}} relevant?',
        inputType: 'single_select',
        options: [
          { value: 'yes', label: 'Ja' },
          { value: 'no', label: 'No' }
        ]
      }
    });
    assert.equal(
      promptOf({ id: 'q', kind: 'ask-person', question: 'Go?', answer: 'confirm' }, {}).inputType,
      'confirm'
    );
  });

  it('asks the groups named under approvers, without blanks and repeats', async () => {
    const result = await runAskPersonStep({
      step: {
        id: 'ok',
        kind: 'ask-person',
        question: 'Go?',
        approvers: ['legal', ' legal ', 'board']
      },
      scope: {}
    });
    assert.deepEqual(result.wait.policy, { approverGroups: ['legal', 'board'] });
    assert.deepEqual(approverGroupsOf({ approvers: [] }), []);
    assert.equal(
      (
        await runAskPersonStep({
          step: { id: 'q', kind: 'ask-person', question: 'Go?' },
          scope: {}
        })
      ).wait.policy,
      undefined
    );
  });

  it('hands over a text to approve, filled with its variables', async () => {
    const step = {
      id: 'review',
      kind: 'ask-person',
      question: 'Answer to {{from}}?',
      answer: 'review',
      draft: 'Dear {{from}},\n{{text}}',
      variables: { from: { ref: 'item.from' }, text: { ref: 'item.text' } }
    };
    const prompt = promptOf(step, { item: { from: 'Bob', text: 'see {{x}}' } });
    assert.deepEqual(prompt, {
      message: 'Answer to Bob?',
      inputType: 'review',
      draft: 'Dear Bob,\nsee {{x}}'
    });
  });

  it('passes on a choice its author marks to be confirmed, and the schema takes it', async () => {
    const step = {
      id: 'send',
      kind: 'ask-person',
      question: 'Send the mail to every customer?',
      answer: 'choice',
      options: [
        { value: 'send', label: 'Send', confirm: true },
        { value: 'wait', label: 'Wait' }
      ]
    };
    assert.deepEqual(promptOf(step, {}).options, [
      { value: 'send', label: 'Send', confirm: true },
      { value: 'wait', label: 'Wait' }
    ]);
    const { stepSchemaV2 } = await import('../validators/workflowStepSchemaV2.js');
    assert.equal(stepSchemaV2.safeParse(step).success, true);
    const wrong = { ...step, options: [{ value: 'send', label: 'Send', confirm: 'yes' }] };
    assert.equal(stepSchemaV2.safeParse(wrong).success, false);
    // The raised question keeps the mark: the interaction contract does not strip it.
    const { interactionOptionSchema } = await import('../services/loop/contracts/interaction.js');
    for (const option of promptOf(step, {}).options) {
      assert.deepEqual(interactionOptionSchema.parse(option), option);
    }
  });

  it('names one question per step, item and round', () => {
    const a = questionIdOf('wf-exec-1', { stepId: 'confirm', loopId: 'each', index: 1 });
    assert.equal(a, questionIdOf('wf-exec-1', { stepId: 'confirm', loopId: 'each', index: 1 }));
    assert.notEqual(a, questionIdOf('wf-exec-1', { stepId: 'confirm', loopId: 'each', index: 2 }));
    assert.notEqual(
      a,
      questionIdOf('wf-exec-1', { stepId: 'confirm', loopId: 'each', index: 1, round: 2 })
    );
    assert.match(a, /^int-wfq-[0-9a-f]{40}$/);
    assert.equal(answerOf({ answer: { value: 'yes' } }), 'yes');
    assert.equal(answerOf({ answer: { skipped: true, value: 'x' } }), null);
  });
});

/** Storage over a scratch directory; removed after `fn`. */
async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-ask-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** The interaction service, in memory: `raise`, `get`, and `answer` as the endpoint would. */
class FakeInteractions extends EventEmitter {
  constructor() {
    super();
    this.byId = new Map();
    this.raised = [];
  }

  async raise(params) {
    const interaction = { ...params, status: 'pending', createdAt: new Date().toISOString() };
    this.byId.set(params.id, interaction);
    this.raised.push(interaction);
    return interaction;
  }

  async get(id) {
    return this.byId.get(id) || null;
  }

  answer(id, value, data) {
    const interaction = this.byId.get(id);
    interaction.status = 'answered';
    interaction.answer = {
      value,
      ...(data ? { data } : {}),
      by: 'ada',
      at: new Date().toISOString(),
      channel: 'run_page'
    };
    this.emit('answered', interaction);
    return interaction;
  }

  pending() {
    return [...this.byId.values()].filter(entry => entry.status === 'pending');
  }

  async listPending() {
    return this.pending();
  }

  async cancel(id, reason) {
    const interaction = this.byId.get(id);
    if (interaction?.status !== 'pending') return interaction || null;
    interaction.status = 'cancelled';
    interaction.reason = reason;
    this.emit('cancelled', interaction);
    return interaction;
  }
}

/** One server process over the storage, with its own interaction service. */
function processOver(
  provider,
  { executors = {}, interactions = new FakeInteractions(), settleMs = 3000 } = {}
) {
  const events = [];
  const appended = [];
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const stateManager = new StateManager({ repository });
  const engine = new WorkflowEngineV2({
    stateManager,
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit: (_channel, payload) => events.push(payload) },
    ledger: {
      startRun: async () => null,
      endRun: () => null,
      append: (runId, type, data) => appended.push({ runId, type, data }),
      flushRun: async () => null,
      resumeRun: async () => null,
      resumeAfterRestart: async () => null,
      getRunMeta: () => ({ principalId: 'ada', identityMode: 'clear' })
    },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
    evidence: async () => null,
    interactions: async () => interactions
  });
  const unregister = registerStepAnswers(
    interactions,
    () => engine,
    settleMs === null ? {} : { settleMs }
  );
  return { engine, events, repository, interactions, unregister, appended };
}

/** Wait until `check` holds, yielding to the event loop. */
async function until(check) {
  for (let i = 0; i < 3000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

/** Wait until the execution has ended or paused, and its loop returned. */
async function settledAt(engine, repository, executionId, status) {
  await until(async () => (await repository.read(executionId))?.status === status);
  await engine.settled(executionId);
  return repository.read(executionId);
}

const START = {
  id: 'start',
  kind: 'start',
  inputs: { topic: { type: 'text', required: true } }
};

function workflowOf(steps, results = {}) {
  const workflow = {
    id: 'wf',
    name: { en: 'Steps' },
    description: { en: 'Check, Branch, Ask a person' },
    version: '1.0.0',
    schemaVersion: 2,
    steps: [START, ...steps],
    results
  };
  const parsed = workflowConfigSchema.safeParse(workflow);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  return workflow;
}

const written = (id, template, variables = {}) => ({
  id,
  kind: 'write-result',
  name: `${id}.md`,
  template,
  variables
});

describe('Check routes a Branch; the arm not taken is skipped', () => {
  for (const [grades, taken, skipped] of [
    [[['c1']], 'publish', 'redo'],
    [[[]], 'redo', 'publish']
  ]) {
    it(`a ${taken === 'publish' ? 'passing' : 'failing'} Check runs "${taken}"`, async () => {
      await withStorage(async provider => {
        const service = gradingService({ grades });
        const { engine, repository } = processOver(provider, {
          executors: {
            'agent-step': async () => ({ output: { text: 'The Rhine.' } }),
            check: createCheckStep({ runService: service })
          }
        });
        const workflow = workflowOf(
          [
            { id: 'draft', kind: 'agent-step', instructions: 'Write about {{topic}}' },
            { id: 'check', kind: 'check', target: 'steps.draft.output.text', criteria: ['River'] },
            {
              id: 'route',
              kind: 'branch',
              when: { equals: [{ ref: 'steps.check.output.verdict' }, 'pass'] },
              ifTrue: ['publish'],
              ifFalse: ['redo']
            },
            written('publish', '{{text}}', { text: 'steps.check.output.value' }),
            written('redo', 'again'),
            { ...written('done', 'done'), after: ['publish', 'redo'] }
          ],
          { done: 'steps.done.output.artifact.text' }
        );
        const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
        const done = await settledAt(engine, repository, started.executionId, 'completed');
        assert.equal(done.steps.check.output.verdict, taken === 'publish' ? 'pass' : 'fail');
        assert.equal(done.steps.route.output.arm, taken === 'publish' ? 'ifTrue' : 'ifFalse');
        assert.equal(done.steps[taken].status, 'completed');
        assert.equal(done.steps[skipped].status, 'skipped');
        // The join after the Branch runs.
        assert.equal(done.steps.done.status, 'completed');
        assert.equal(service.calls.length, 1);
      });
    });
  }
});

describe('Branch inside a For each, per item', () => {
  it('orders the arm after its Branch and skips the other arm for each item', async () => {
    const workflow = workflowOf([
      {
        id: 'each',
        kind: 'for-each',
        items: 'input.topic',
        collect: 'steps.label.output.artifact.text'
      },
      { ...written('big', 'big {{n}}', { n: 'item' }), parent: 'each' },
      { ...written('small', 'small {{n}}', { n: 'item' }), parent: 'each' },
      {
        id: 'size',
        kind: 'branch',
        parent: 'each',
        when: { greater: [{ ref: 'item' }, 2] },
        ifTrue: ['big'],
        ifFalse: ['small']
      },
      { ...written('label', 'done', {}), parent: 'each', after: ['big', 'small'] }
    ]);
    assert.deepEqual(
      bodyOf(workflow, 'each').map(step => step.id),
      ['size', 'big', 'small', 'label']
    );
    const body = bodyOf(workflow, 'each');
    assert.deepEqual(
      skippedAmong(body, { size: { status: 'completed', output: { arm: 'ifTrue' } } }),
      ['small']
    );

    await withStorage(async provider => {
      const { engine, repository } = processOver(provider, {
        executors: { start: async ({ startData }) => ({ output: { topic: startData.topic } }) }
      });
      const started = await engine.start(workflow, { topic: [1, 3] }, { user: USER });
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.each.output.count, {
        total: 2,
        processed: 2,
        failed: 0,
        skipped: 0
      });
      const items = done.steps.each.output.items;
      assert.deepEqual(items, ['done', 'done']);
    });
  });
});

describe('Ask a person pauses and continues the run', () => {
  it('raises one question, pauses, and the answer becomes the step output', async () => {
    await withStorage(async provider => {
      const { engine, repository, interactions } = processOver(provider);
      const workflow = workflowOf(
        [
          {
            id: 'confirm',
            kind: 'ask-person',
            question: 'Write about {{topic}}?',
            variables: { topic: { ref: 'input.topic' } },
            answer: 'confirm'
          },
          written('report', 'answer: {{a}}', { a: 'steps.confirm.output.answer' })
        ],
        { report: 'steps.report.output.artifact.text' }
      );
      const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
      const paused = await settledAt(engine, repository, started.executionId, 'paused');
      assert.equal(paused.steps.confirm.status, 'waiting');
      const [question] = interactions.raised;
      assert.equal(paused.steps.confirm.wait.interactionId, question.id);
      assert.equal(question.runId, started.executionId);
      assert.equal(question.kind, 'question');
      assert.equal(question.prompt.message, 'Write about rivers?');
      assert.equal(question.prompt.inputType, 'confirm');
      assert.equal(question.policy, undefined, 'no approver groups: only the owner answers');
      assert.deepEqual(question.source.workflowStep, { stepId: 'confirm' });
      assert.equal(question.source.principalId, 'ada');
      assert.equal(question.source.checkpointId, undefined, 'not a legacy checkpoint');
      assert.ok(isStepQuestion(question));

      interactions.answer(question.id, true);
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.confirm.output, { answer: true });
      assert.equal(done.results.report, 'answer: true');
      assert.equal(interactions.raised.length, 1);
    });
  });

  it('a text to approve gives the text the person approved, or none when rejected', async () => {
    await withStorage(async provider => {
      const { engine, repository, interactions } = processOver(provider);
      const workflow = workflowOf(
        [
          {
            id: 'review',
            kind: 'ask-person',
            question: 'Save this answer?',
            answer: 'review',
            draft: 'About {{topic}}',
            variables: { topic: { ref: 'input.topic' } },
            approvers: ['support']
          },
          written('report', '{{a}}: {{t}}', {
            a: 'steps.review.output.answer',
            t: 'steps.review.output.text'
          })
        ],
        { report: 'steps.report.output.artifact.text' }
      );
      for (const [value, data, output] of [
        ['approve', { text: 'About big rivers' }, { answer: 'approve', text: 'About big rivers' }],
        ['reject', { text: 'ignored' }, { answer: 'reject', text: null }]
      ]) {
        const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
        await settledAt(engine, repository, started.executionId, 'paused');
        const question = interactions.raised.at(-1);
        assert.equal(question.prompt.draft, 'About rivers');
        assert.equal(checkpointOfQuestion(question).draft, 'About rivers');
        interactions.answer(question.id, value, data);
        const done = await settledAt(engine, repository, started.executionId, 'completed');
        assert.deepEqual(done.steps.review.output, output);
      }
    });
  });

  it('a step with approvers raises its question for those groups', async () => {
    await withStorage(async provider => {
      const { engine, repository, interactions } = processOver(provider);
      const workflow = workflowOf(
        [
          {
            id: 'confirm',
            kind: 'ask-person',
            question: 'Send it?',
            answer: 'confirm',
            approvers: ['legal']
          },
          written('report', 'answer: {{a}}', { a: 'steps.confirm.output.answer' })
        ],
        { report: 'steps.report.output.artifact.text' }
      );
      const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
      await settledAt(engine, repository, started.executionId, 'paused');
      const [question] = interactions.raised;
      assert.deepEqual(question.policy, { approverGroups: ['legal'] });
      assert.deepEqual(checkpointOfQuestion(question).approverGroups, ['legal']);
      interactions.answer(question.id, true);
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.equal(done.results.report, 'answer: true');
    });
  });

  it('continues after a restart while it waited, without asking again', async () => {
    await withStorage(async provider => {
      const interactions = new FakeInteractions();
      const a = processOver(provider, { interactions });
      const workflow = workflowOf([
        { id: 'confirm', kind: 'ask-person', question: 'Go?' },
        written('report', '{{a}}', { a: 'steps.confirm.output.answer' })
      ]);
      const started = await a.engine.start(workflow, { topic: 'x' }, { user: USER });
      await settledAt(a.engine, a.repository, started.executionId, 'paused');
      a.unregister();

      // Another process answers.
      const b = processOver(provider, { interactions });
      await b.engine.resumeFromCheckpoint(null, started.executionId);
      interactions.answer(interactions.raised[0].id, 'yes');
      const done = await settledAt(b.engine, b.repository, started.executionId, 'completed');
      assert.equal(done.steps.report.output.artifact.text, 'yes');
      assert.equal(interactions.raised.length, 1);
    });
  });
});

/** A body step stand-in that counts the items it ran for and waits `delays[item]` ms. */
function countingStep({ delays = {} } = {}) {
  const calls = [];
  const run = async ({ scope }) => {
    calls.push({ item: scope.item, round: scope.round });
    await new Promise(resolve => setTimeout(resolve, delays[scope.item] ?? 1));
    return { output: { text: `read ${scope.item}${scope.round ? ` r${scope.round}` : ''}` } };
  };
  return { run, calls };
}

/** For each over the topic list: read, then ask only for item `b`, then write. */
function askingLoop({ parallel = 1, repeat = null } = {}) {
  const workflow = workflowOf([
    {
      id: 'each',
      kind: 'for-each',
      items: 'input.topic',
      parallel,
      ...(repeat ? { repeat } : {}),
      collect: 'steps.note.output.artifact.text'
    },
    { id: 'read', kind: 'agent-step', parent: 'each', instructions: 'Read {{x}}' },
    {
      id: 'needs',
      kind: 'branch',
      parent: 'each',
      when: { equals: [{ ref: 'item' }, 'b'] },
      ifTrue: ['confirm']
    },
    {
      id: 'confirm',
      kind: 'ask-person',
      parent: 'each',
      question: 'Keep {{x}}?',
      variables: { x: { ref: 'item' } },
      answer: 'text',
      after: ['read']
    },
    {
      ...written('note', '{{text}}', { text: 'steps.read.output.text' }),
      parent: 'each',
      after: ['confirm', 'needs']
    }
  ]);
  return workflow;
}

const listStart = async ({ startData }) => ({ output: { topic: startData.topic } });

describe('Ask a person inside a For each', () => {
  it('the question appears for item 2; the answer continues at item 2 and nothing is redone', async () => {
    await withStorage(async provider => {
      const read = countingStep();
      const { engine, repository, interactions } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run }
      });
      const started = await engine.start(askingLoop(), { topic: ['a', 'b', 'c'] }, { user: USER });
      const paused = await settledAt(engine, repository, started.executionId, 'paused');
      assert.equal(paused.steps.each.status, 'waiting');
      const items = paused.steps.each.items;
      assert.equal(items['0'].status, 'completed');
      assert.equal(items['0'].steps.confirm.status, 'skipped');
      assert.equal(items['1'].status, 'waiting');
      assert.equal(items['1'].steps.confirm.status, 'waiting');
      // The item that asks does not hold up the next one.
      assert.equal(items['2'].status, 'completed');
      const [question] = interactions.raised;
      assert.equal(question.prompt.message, 'Keep b?');
      assert.equal(question.prompt.title, 'Ask a person (item 2 of 3)');
      assert.deepEqual(question.source.workflowStep, {
        stepId: 'confirm',
        loopId: 'each',
        index: 1
      });
      assert.equal(question.source.nodeId, 'each');

      interactions.answer(question.id, 'keep it');
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.each.output.items, ['read a', 'read b', 'read c']);
      // Every item was read once: the answer did not redo item 1 or item 2's read.
      assert.deepEqual(
        read.calls.map(call => call.item),
        ['a', 'b', 'c']
      );
      assert.equal(interactions.raised.length, 1);
    });
  });

  it('the other items go on while one item waits', async () => {
    await withStorage(async provider => {
      const read = countingStep({ delays: { a: 30, c: 30, d: 30 } });
      const { engine, repository, interactions } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run }
      });
      const started = await engine.start(
        askingLoop({ parallel: 2 }),
        { topic: ['a', 'b', 'c', 'd'] },
        { user: USER }
      );
      const paused = await settledAt(engine, repository, started.executionId, 'paused');
      const items = paused.steps.each.items;
      assert.deepEqual(
        ['0', '1', '2', '3'].map(key => items[key].status),
        ['completed', 'waiting', 'completed', 'completed']
      );
      interactions.answer(interactions.raised[0].id, 'yes');
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.each.output.items, ['read a', 'read b', 'read c', 'read d']);
      assert.equal(read.calls.length, 4);
    });
  });

  it('takes an answer given while the other items still run, without pausing', async () => {
    await withStorage(async provider => {
      const read = countingStep({ delays: { a: 1, c: 400 } });
      const { engine, repository, interactions } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run }
      });
      const started = await engine.start(
        askingLoop({ parallel: 2 }),
        { topic: ['a', 'b', 'c'] },
        { user: USER }
      );
      await until(() => interactions.raised.length === 1);
      interactions.answer(interactions.raised[0].id, 'yes');
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.each.output.items, ['read a', 'read b', 'read c']);
      assert.equal(read.calls.length, 3);
    });
  });
});

describe('an answer outlives the interaction service', () => {
  it('continues the For each when the answered question was dropped while other items ran', async () => {
    await withStorage(async provider => {
      // Item c runs longer than an answer used to wait for the pause (1.5 s).
      const read = countingStep({ delays: { a: 1, c: 2000 } });
      // The service drops a settled question after a while; here at once.
      const interactions = new FakeInteractions();
      interactions.on('answered', interaction => {
        setImmediate(() => interactions.byId.delete(interaction.id));
      });
      const { engine, repository } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run },
        interactions,
        settleMs: null
      });
      const started = await engine.start(
        askingLoop({ parallel: 2 }),
        { topic: ['a', 'b', 'c'] },
        { user: USER }
      );
      await until(() => interactions.raised.length === 1);
      interactions.answer(interactions.raised[0].id, 'yes');
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(done.steps.each.output.items, ['read a', 'read b', 'read c']);
      assert.equal(done.steps.each.items, undefined);
    });
  });
});

describe('the questions of a run that ends', () => {
  const asking = () =>
    workflowOf(
      [
        { id: 'confirm', kind: 'ask-person', question: 'Go on?', answer: 'confirm' },
        written('report', 'answer: {{a}}', { a: 'steps.confirm.output.answer' })
      ],
      { report: 'steps.report.output.artifact.text' }
    );

  it('a cancelled run cancels its open question', async () => {
    await withStorage(async provider => {
      const { engine, repository, interactions } = processOver(provider);
      const started = await engine.start(asking(), { topic: 'rivers' }, { user: USER });
      await settledAt(engine, repository, started.executionId, 'paused');
      assert.equal(interactions.pending().length, 1);
      await engine.cancel(started.executionId);
      assert.equal(interactions.pending().length, 0);
      assert.equal(interactions.raised[0].status, 'cancelled');
      assert.equal(interactions.raised[0].reason, 'run_cancelled');
    });
  });

  it('the ledger names the answered question when the run goes on', async () => {
    await withStorage(async provider => {
      const { engine, repository, interactions, appended } = processOver(provider);
      const started = await engine.start(asking(), { topic: 'rivers' }, { user: USER });
      await settledAt(engine, repository, started.executionId, 'paused');
      const [question] = interactions.raised;
      interactions.answer(question.id, true);
      await settledAt(engine, repository, started.executionId, 'completed');
      const resumed = appended.filter(entry => entry.type === 'run/resumed');
      assert.deepEqual(
        resumed.map(entry => entry.data),
        [{ interactionId: question.id }]
      );
    });
  });

  it('a question asked again after its earlier one was settled gets a new id', async () => {
    const interactions = new FakeInteractions();
    const at = { stepId: 'confirm' };
    const first = await raiseQuestion({
      interactions,
      executionId: 'wf-1',
      at,
      title: 'Ask',
      prompt: { message: 'Go on?' }
    });
    assert.equal(
      (await raiseQuestion({ interactions, executionId: 'wf-1', at, title: 'Ask', prompt: {} })).id,
      first.id,
      'an open question is the same question'
    );
    await interactions.cancel(first.id, 'run_failed');
    const again = await raiseQuestion({
      interactions,
      executionId: 'wf-1',
      at,
      title: 'Ask',
      prompt: { message: 'Go on?' }
    });
    assert.equal(again.id, `${first.id}-2`);
    assert.equal(again.status, 'pending');
  });
});

describe('repeat mode of For each', () => {
  it('runs the body round by round until the condition holds, reading the round before', async () => {
    await withStorage(async provider => {
      const seen = [];
      const { engine, repository } = processOver(provider, {
        executors: {
          start: listStart,
          'agent-step': async ({ scope }) => {
            seen.push([scope.item, scope.round, scope.previous?.draft?.output?.n ?? null]);
            return { output: { n: (scope.previous?.draft?.output?.n ?? 0) + 1 } };
          }
        }
      });
      const workflow = workflowOf([
        {
          id: 'each',
          kind: 'for-each',
          items: 'input.topic',
          repeat: {
            maxRounds: 5,
            until: { greater: [{ ref: 'steps.draft.output.n' }, 2] }
          },
          collect: 'steps.draft.output.n'
        },
        { id: 'draft', kind: 'agent-step', parent: 'each', instructions: 'Improve' }
      ]);
      const started = await engine.start(workflow, { topic: ['x'] }, { user: USER });
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(seen, [
        ['x', 1, null],
        ['x', 2, 1],
        ['x', 3, 2]
      ]);
      assert.deepEqual(done.steps.each.output.items, [3]);
      assert.deepEqual(done.steps.each.output.rounds, [3]);
    });
  });

  it('stops after maxRounds when the condition never holds', async () => {
    await withStorage(async provider => {
      const read = countingStep();
      const { engine, repository } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run }
      });
      const workflow = workflowOf([
        {
          id: 'each',
          kind: 'for-each',
          items: 'input.topic',
          repeat: { maxRounds: 2, until: { equals: [{ ref: 'round' }, 99] } }
        },
        { id: 'draft', kind: 'agent-step', parent: 'each', instructions: 'Improve' }
      ]);
      const started = await engine.start(workflow, { topic: ['x', 'y'] }, { user: USER });
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.equal(read.calls.length, 4);
      assert.deepEqual(done.steps.each.output.rounds, [2, 2]);
      assert.deepEqual(done.steps.each.output.items, [
        { text: 'read x r2' },
        { text: 'read y r2' }
      ]);
    });
  });

  it('a question in round 2 continues in round 2; round 1 is not redone', async () => {
    await withStorage(async provider => {
      const read = countingStep();
      const { engine, repository, interactions } = processOver(provider, {
        executors: { start: listStart, 'agent-step': read.run }
      });
      const workflow = workflowOf([
        {
          id: 'each',
          kind: 'for-each',
          items: 'input.topic',
          repeat: { maxRounds: 3, until: { exists: { ref: 'steps.confirm.output.answer' } } }
        },
        { id: 'read', kind: 'agent-step', parent: 'each', instructions: 'Read' },
        {
          id: 'late',
          kind: 'branch',
          parent: 'each',
          when: { equals: [{ ref: 'round' }, 2] },
          ifTrue: ['confirm']
        },
        {
          id: 'confirm',
          kind: 'ask-person',
          parent: 'each',
          question: 'Good enough?',
          after: ['read']
        }
      ]);
      const started = await engine.start(workflow, { topic: ['b'] }, { user: USER });
      const paused = await settledAt(engine, repository, started.executionId, 'paused');
      assert.equal(paused.steps.each.items['0'].round, 2);
      const [question] = interactions.raised;
      assert.deepEqual(question.source.workflowStep, {
        stepId: 'confirm',
        loopId: 'each',
        index: 0,
        round: 2
      });
      interactions.answer(question.id, 'yes');
      const done = await settledAt(engine, repository, started.executionId, 'completed');
      assert.deepEqual(
        read.calls.map(call => call.round),
        [1, 2]
      );
      assert.deepEqual(done.steps.each.output.rounds, [2]);
      assert.equal(interactions.raised.length, 1);
    });
  });
});
