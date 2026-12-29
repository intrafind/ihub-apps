// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Action step of the new engine (#3774):
 *
 * - it calls one action of an installed integration with the values the
 *   workflow writes, on the run service, as the run's person;
 * - an action whose approval policy asks for a person makes the run ask its
 *   owner first: yes runs the action once, no runs nothing;
 * - `onError: 'empty'` goes on without a result; a failure otherwise fails it;
 * - `memory.read-section` reads one section of the person's notes and is
 *   empty without them;
 * - `RunService.runAction` resolves the action through the principal's grant,
 *   refuses one it does not offer and reports a call that needs approval.
 *
 * Run: cd server && node --test tests/workflow-step-action.test.js
 */
import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepContract } from './steps/contract.js';
import { interactionSchema } from '../services/loop/contracts/interaction.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2, answeredEntry } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import {
  approvalPrompt,
  approves,
  createActionStep,
  sectionOf,
  textOfResult
} from '../services/workflow/v2/steps/ActionStep.js';
import { registerStepAnswers } from '../services/workflow/v2/questions.js';
import { ACTION_NOT_AVAILABLE, RunService, splitAction } from '../services/run/RunService.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';

const USER = {
  id: 'ada',
  name: 'Ada',
  groups: ['users'],
  permissions: { models: ['*'], apps: ['*'], integrations: ['*'] }
};
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** A run service whose actions answer by a script, and that records each call. */
function actionService({
  needsApproval = false,
  filled,
  result = { key: 'k', count: 1 },
  fail = null
} = {}) {
  const calls = [];
  return {
    calls,
    async runAction(runId, params) {
      if (needsApproval && !params.approved) {
        return { status: 'approval', title: 'Count', toolId: 'e2e-counter__write', filled };
      }
      calls.push({ runId, ...params });
      if (fail) return { status: 'error', error: fail };
      return { status: 'ok', result, title: 'Count' };
    }
  };
}

const ACTION = {
  id: 'count',
  kind: 'action',
  action: 'e2e-counter:e2e_counter_write',
  with: { key: { ref: 'input.topic' }, value: 'fixed' }
};

stepContract('action', {
  run: params => createActionStep({ runService: actionService() })(params),
  step: ACTION,
  scope: { input: { topic: 'rivers' } },
  params: { user: USER, executionId: 'wf-exec-1' },
  outputFields: ['result', 'text'],
  inputChange: {
    scope: { input: { topic: 'lakes' } },
    check: output => assert.equal(output.result.key, 'k')
  },
  option: {
    step: { ...ACTION, onError: 'empty' },
    check: output => assert.ok('result' in output)
  }
});

describe('the Action step', () => {
  it('calls the action with the values of `with`, as the run person, with one key per call', async () => {
    const service = actionService();
    const run = createActionStep({ runService: service });
    const { output, evidence } = await run({
      step: ACTION,
      scope: { input: { topic: 'rivers' } },
      user: USER,
      executionId: 'wf-exec-1',
      callId: 'count#1'
    });
    assert.equal(service.calls.length, 1);
    const [call] = service.calls;
    assert.equal(call.runId, 'wf-exec-1');
    assert.equal(call.action, 'e2e-counter:e2e_counter_write');
    assert.deepEqual(call.args, { key: 'rivers', value: 'fixed' });
    assert.equal(call.principal.id, 'ada');
    assert.equal(call.approved, false);
    assert.equal(call.idempotencyKey, 'wf-exec-1:count#1');
    assert.deepEqual(output.result, { key: 'k', count: 1 });
    assert.equal(output.text, JSON.stringify({ key: 'k', count: 1 }, null, 2));
    assert.equal(evidence.action, 'e2e-counter:e2e_counter_write');
  });

  it('asks for approval when the action needs it, and calls nothing', async () => {
    const service = actionService({ needsApproval: true });
    const run = createActionStep({ runService: service });
    const result = await run({
      step: ACTION,
      scope: { input: { topic: 'rivers' } },
      user: USER,
      executionId: 'wf-exec-1',
      language: 'de'
    });
    assert.equal(service.calls.length, 0);
    assert.equal(result.wait.kind, 'approval');
    assert.match(result.wait.prompt.message, /Aktion „Count“/);
    assert.match(result.wait.prompt.message, /"key": "rivers"/);
    assert.deepEqual(
      result.wait.prompt.options.map(option => option.value),
      ['yes', 'no']
    );
  });

  it('asks before every write in a test run, and leaves it to the policy otherwise', async () => {
    const service = actionService();
    const run = createActionStep({ runService: service });
    const params = { step: ACTION, scope: { input: { topic: 'r' } }, user: USER, executionId: 'e' };
    await run({ ...params, test: true });
    await run(params);
    assert.deepEqual(
      service.calls.map(call => call.confirmWrites),
      [true, undefined]
    );
  });

  it('runs once a person said yes, and never after a no', async () => {
    const service = actionService({ needsApproval: true });
    const run = createActionStep({ runService: service });
    const params = { step: ACTION, scope: { input: { topic: 'r' } }, user: USER, executionId: 'e' };
    const yes = await run({ ...params, approval: { answer: 'yes', interactionId: 'q1' } });
    assert.equal(service.calls.length, 1);
    assert.equal(service.calls[0].approved, true);
    assert.equal(yes.output.result.count, 1);

    await assert.rejects(
      run({ ...params, approval: { answer: 'no', interactionId: 'q2' } }),
      error => error.code === 'STEP_ACTION_NOT_APPROVED'
    );
    const skipped = await run({
      ...params,
      step: { ...ACTION, onError: 'empty' },
      approval: { answer: 'no', interactionId: 'q3' }
    });
    assert.equal(skipped.output.result, null);
    assert.equal(skipped.output.error.code, 'STEP_ACTION_NOT_APPROVED');
    assert.equal(service.calls.length, 1, 'a no calls nothing');
  });

  it('fails when the person has not signed in to the system', async () => {
    const run = createActionStep({
      runService: {
        runAction: async () => ({
          status: 'ok',
          result: {
            error: 'INTEGRATION_AUTH_REQUIRED',
            integration: 'mail',
            reason: 'not_connected',
            message: 'Connect Outlook Mail to continue'
          }
        })
      }
    });
    await assert.rejects(
      run({ step: ACTION, scope: { input: { topic: 'r' } }, user: USER, executionId: 'e' }),
      error =>
        error.code === 'STEP_ACTION_NOT_CONNECTED' && /Connect Outlook Mail/.test(error.message)
    );
  });

  it('fails on a refused or failed call, or goes on without a result with onError empty', async () => {
    const refused = createActionStep({
      runService: actionService({ fail: { code: ACTION_NOT_AVAILABLE, message: 'gone' } })
    });
    const params = { step: ACTION, scope: { input: { topic: 'r' } }, user: USER, executionId: 'e' };
    await assert.rejects(refused(params), error => error.code === ACTION_NOT_AVAILABLE);
    const empty = await refused({ ...params, step: { ...ACTION, onError: 'empty' } });
    assert.deepEqual(empty.output, {
      result: null,
      text: '',
      error: { code: ACTION_NOT_AVAILABLE, message: 'gone' }
    });

    const reported = createActionStep({
      runService: actionService({ result: { error: true, message: 'HTTP 500' } })
    });
    await assert.rejects(reported(params), error => /HTTP 500/.test(error.message));
  });

  it('runs only for a signed-in person', async () => {
    const run = createActionStep({ runService: actionService() });
    await assert.rejects(
      run({ step: ACTION, scope: { input: { topic: 'r' } }, user: null, executionId: 'e' }),
      error => error.code === 'STEP_NEEDS_SIGNED_IN_USER'
    );
  });
});

describe('memory.read-section', () => {
  const READ = {
    id: 'notes',
    kind: 'action',
    action: 'memory.read-section',
    with: { section: 'Corpus map' }
  };
  const memoryOf = body => ({
    resolveMemoryScope: async user =>
      body === null ? null : { kind: 'agent', profileId: user.id },
    readMemory: async () => ({ body })
  });

  it('reads one section of the notes, up to the next heading of its level', async () => {
    const body = '# Notes\n\n## Corpus map\nLaws: 12\n### Detail\nmore\n## Other\nno';
    const run = createActionStep({ memory: memoryOf(body), runService: actionService() });
    const { output } = await run({ step: READ, scope: {}, user: USER, executionId: 'e' });
    assert.equal(output.text, 'Laws: 12\n### Detail\nmore');
  });

  it('is empty text without a memory, and without the section', async () => {
    const none = createActionStep({ memory: memoryOf(null) });
    assert.equal((await none({ step: READ, scope: {}, user: USER })).output.text, '');
    const other = createActionStep({ memory: memoryOf('## Elsewhere\nx') });
    assert.equal((await other({ step: READ, scope: {}, user: USER })).output.text, '');
  });

  it('reads the whole notes without a section', () => {
    assert.equal(sectionOf('  all of it \n', undefined), 'all of it');
  });
});

describe('helpers', () => {
  it('splits an action into integration and action', () => {
    assert.deepEqual(splitAction('jira:create-issue'), ['jira', 'create-issue']);
    assert.deepEqual(splitAction('jira.create-issue'), ['jira', 'create-issue']);
    assert.deepEqual(splitAction('e2e-counter:e2e_counter_write'), [
      'e2e-counter',
      'e2e_counter_write'
    ]);
    assert.deepEqual(splitAction('https://example.com/x'), []);
    assert.deepEqual(splitAction(''), []);
  });

  it('cuts a long result and writes text as it is', () => {
    assert.equal(textOfResult('plain'), 'plain');
    assert.equal(textOfResult(null), '');
    assert.match(textOfResult('x'.repeat(300_000)), /\[cut\]$/);
  });

  it('approves only a yes', () => {
    assert.equal(approves('yes'), true);
    assert.equal(approves({ value: 'yes' }), true);
    assert.equal(approves('no'), false);
    assert.equal(approves(null), false);
    assert.equal(approvalPrompt('X', {}).message, 'Should the workflow run the action "X"?');
  });

  it('puts an answered approval back to run; a question completes', () => {
    const waiting = { status: 'waiting', startedAt: 't', attempt: 1, wait: { kind: 'approval' } };
    assert.deepEqual(answeredEntry(waiting, 'yes', 'q1', 'now'), {
      status: 'pending',
      attempt: 1,
      approval: { answer: 'yes', interactionId: 'q1', answeredAt: 'now' }
    });
    const asked = { status: 'waiting', startedAt: 't', wait: { kind: 'question' } };
    assert.deepEqual(answeredEntry(asked, 'ok', 'q2', 'now'), {
      status: 'completed',
      output: { answer: 'ok' },
      startedAt: 't',
      completedAt: 'now'
    });
  });
});

// ---------------------------------------------------------------------------
// The engine: an approval pauses the run, and the answer decides.

async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-action-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

class FakeInteractions extends EventEmitter {
  constructor() {
    super();
    this.byId = new Map();
    this.raised = [];
  }

  async raise(params) {
    // Through the contract of the real store: it drops what the contract does not name.
    const interaction = interactionSchema.parse({
      ...params,
      status: 'pending',
      createdAt: new Date().toISOString()
    });
    this.byId.set(params.id, interaction);
    this.raised.push(interaction);
    return interaction;
  }

  async get(id) {
    return this.byId.get(id) || null;
  }

  answer(id, value) {
    const interaction = this.byId.get(id);
    interaction.status = 'answered';
    interaction.answer = { value, by: 'ada', at: new Date().toISOString(), channel: 'run_page' };
    this.emit('answered', interaction);
    return interaction;
  }

  async listPending() {
    return [...this.byId.values()].filter(entry => entry.status === 'pending');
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

function processOver(provider, { executors = {} } = {}) {
  const interactions = new FakeInteractions();
  const appended = [];
  const repository = new WorkflowStateRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quiet
  });
  const engine = new WorkflowEngineV2({
    stateManager: new StateManager({ repository }),
    definitions: new DefinitionStore({ documents: () => provider.documents }),
    stepStates: new StepStateStore({ documents: () => provider.documents }),
    jobs: async () => null,
    events: { emit: () => {} },
    ledger: {
      startRun: async () => null,
      endRun: () => null,
      append: (runId, type, data) => appended.push({ runId, type, data }),
      flushRun: async () => null,
      resumeRun: async () => null,
      resumeAfterRestart: async () => null,
      getRunMeta: () => ({ principalId: 'ada', identityMode: 'full' })
    },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
    evidence: async () => null,
    interactions: async () => interactions,
    artifacts: () => null,
    resolveActor: () => ({ ok: true, user: USER })
  });
  const unregister = registerStepAnswers(interactions, () => engine, { settleMs: 3000 });
  return { engine, repository, interactions, unregister, appended };
}

async function until(check) {
  for (let i = 0; i < 3000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

async function settledAt(engine, repository, executionId, status) {
  await until(async () => (await repository.read(executionId))?.status === status);
  await engine.settled(executionId);
  return repository.read(executionId);
}

function workflowOf(steps, results = {}) {
  const workflow = {
    id: 'wf-action',
    name: { en: 'Action' },
    description: { en: 'Calls an action' },
    version: '1.0.0',
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
      ...steps
    ],
    results
  };
  const parsed = workflowConfigSchema.safeParse(workflow);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  return workflow;
}

const REPORT = {
  id: 'report',
  kind: 'write-result',
  name: 'report.md',
  template: 'count: {{count}}',
  variables: { count: 'steps.count.output.result.count' },
  after: ['count']
};

/**
 * An Agent step whose model asks for one call per run: the run service answers
 * `approval` until the step comes back with the answer.
 */
function ticketService({ fresh = false } = {}) {
  const made = [];
  const asked = [];
  return {
    made,
    asked,
    async runSegment(_runId, { resume, values, mode }) {
      if (fresh) assert.equal(mode, 'fresh');
      if (!resume) {
        const args = { title: values.subject };
        asked.push(args);
        return {
          status: 'approval',
          title: 'Jira: Create ticket',
          args,
          parked: true,
          state: { call: { id: 'c1', name: 'create', args }, messages: [{ role: 'user' }] },
          generatedFiles: []
        };
      }
      if (resume.approved) made.push(resume.state.call.args.title);
      return {
        status: 'ok',
        runId: 'r',
        text: resume.approved ? 'Created.' : 'Not created.',
        sources: []
      };
    }
  };
}

const TICKET = {
  id: 'ticket',
  kind: 'agent-step',
  instructions: 'Create a ticket for {{subject}}.',
  tools: ['lookup'],
  variables: { subject: { ref: 'input.topic' } }
};

/** The keys of what waiting steps keep. */
async function keptPauses(provider) {
  const { items } = await provider.documents.list('workflow-step-states', { limit: 1000 });
  return items.map(doc => doc.key).filter(key => /__p[0-9a-f]{16}$/.test(key));
}

describe('an Agent step whose call needs approval in a run', () => {
  for (const [answer, made] of [
    ['yes', ['rivers']],
    ['no', []]
  ]) {
    it(`a mail's run waits for its owner; after "${answer}" it goes on, also after a restart`, async () => {
      await withStorage(async provider => {
        const service = ticketService();
        const executors = { 'agent-step': createAgentStep({ runService: service }) };
        const first = processOver(provider, { executors });
        const workflow = workflowOf([TICKET], { answer: 'steps.ticket.output.text' });
        const { executionId } = await first.engine.start(
          workflow,
          { topic: 'rivers' },
          { user: USER, triggeredBy: 'mail' }
        );
        const paused = await settledAt(first.engine, first.repository, executionId, 'paused');
        first.unregister();
        assert.equal(paused.steps.ticket.wait.kind, 'approval');
        assert.equal(service.made.length, 0, 'nothing was made while it waits');
        assert.equal((await keptPauses(provider)).length, 1);
        const [question] = first.interactions.raised;
        assert.match(question.prompt.message, /Jira: Create ticket/);
        assert.match(question.prompt.message, /rivers/);

        // The answer comes to another process, which knows only the storage.
        const second = processOver(provider, { executors });
        try {
          second.interactions.byId.set(question.id, question);
          second.interactions.answer(question.id, answer);
          const done = await settledAt(second.engine, second.repository, executionId, 'completed');
          assert.deepEqual(service.made, made);
          assert.equal(service.asked.length, 1, 'the step did not start over');
          assert.equal(done.results.answer, answer === 'yes' ? 'Created.' : 'Not created.');
          assert.deepEqual(await keptPauses(provider), [], 'what it kept is gone');
        } finally {
          second.unregister();
        }
      });
    });
  }

  it('asks once per item of a For each, and each answer goes to its item', async () => {
    await withStorage(async provider => {
      const service = ticketService({ fresh: true });
      const run = createAgentStep({ runService: service });
      const list = { output: { text: '', data: { items: ['rivers', 'lakes'] } } };
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: {
          'agent-step': async params => (params.step.id === 'list' ? list : run(params))
        }
      });
      try {
        const workflow = workflowOf(
          [
            {
              id: 'list',
              kind: 'agent-step',
              instructions: 'List them.',
              outputSchema: { type: 'object', properties: { items: { type: 'array' } } }
            },
            { id: 'each', kind: 'for-each', items: 'steps.list.output.data.items', parallel: 2 },
            { ...TICKET, parent: 'each', variables: { subject: { ref: 'item' } } }
          ],
          { all: 'steps.each.output' }
        );
        const { executionId } = await engine.start(
          workflow,
          { topic: 'water' },
          { user: USER, triggeredBy: 'webhook' }
        );
        await settledAt(engine, repository, executionId, 'paused');
        assert.equal(interactions.raised.length, 2);
        const of = title => interactions.raised.find(q => q.prompt.message.includes(title));
        interactions.answer(of('lakes').id, 'yes');
        interactions.answer(of('rivers').id, 'no');
        await settledAt(engine, repository, executionId, 'completed');
        assert.deepEqual(service.made, ['lakes']);
        assert.equal(service.asked.length, 2);
        assert.deepEqual(await keptPauses(provider), []);
      } finally {
        unregister();
      }
    });
  });

  it('on a schedule it knows that an earlier step read content from outside', async () => {
    const seen = [];
    const agent = createAgentStep({
      runService: {
        async runSegment(_runId, { taint, origin }) {
          seen.push([origin, taint === true]);
          return { status: 'ok', runId: 'r', text: 'Done.', sources: [] };
        }
      }
    });
    const read = { id: 'read', kind: 'action', action: 'e2e-counter:read' };
    const agentStep = id => ({ id, kind: 'agent-step', instructions: 'Go.' });
    const run = async (steps, triggeredBy, tainted) => {
      seen.length = 0;
      await withStorage(async provider => {
        const action = createActionStep({
          runService: {
            runAction: async () => ({ status: 'ok', result: 'x', ...(tainted ? { tainted } : {}) })
          }
        });
        const { engine, repository, unregister } = processOver(provider, {
          executors: {
            action,
            'agent-step': async params =>
              params.step.id === 'list'
                ? { output: { text: '', data: { items: ['a', 'b'] }, sources: [] } }
                : agent(params)
          }
        });
        try {
          const { executionId } = await engine.start(
            workflowOf(steps),
            { topic: 'rivers' },
            { user: USER, ...(triggeredBy ? { triggeredBy } : {}) }
          );
          await settledAt(engine, repository, executionId, 'completed');
        } finally {
          unregister();
        }
      });
      return seen.map(([origin, taint]) => `${origin}:${taint}`);
    };
    const plain = [agentStep('before'), read, agentStep('after')].map((step, index, all) =>
      index ? { ...step, after: [all[index - 1].id] } : step
    );
    assert.deepEqual(await run(plain, 'schedule', true), ['schedule:false', 'schedule:true']);
    assert.deepEqual(await run(plain, 'schedule', false), ['schedule:false', 'schedule:false']);
    assert.deepEqual(await run(plain, null, true), ['person:false', 'person:false']);

    // Inside a For each, and after it.
    const looped = [
      {
        ...agentStep('list'),
        outputSchema: { type: 'object', properties: { items: { type: 'array' } } }
      },
      { id: 'each', kind: 'for-each', items: 'steps.list.output.data.items' },
      { ...read, parent: 'each' },
      { ...agentStep('inside'), parent: 'each', after: ['read'] },
      { ...agentStep('end'), after: ['each'] }
    ];
    assert.deepEqual(await run(looped, 'schedule', true), [
      'schedule:true',
      'schedule:true',
      'schedule:true'
    ]);
  });

  it('fails, and calls nothing, when what it kept is gone', async () => {
    await withStorage(async provider => {
      const service = ticketService();
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: { 'agent-step': createAgentStep({ runService: service }) }
      });
      try {
        const { executionId } = await engine.start(
          workflowOf([TICKET]),
          { topic: 'rivers' },
          { user: USER, triggeredBy: 'mail' }
        );
        await settledAt(engine, repository, executionId, 'paused');
        const [key] = await keptPauses(provider);
        await provider.documents.delete('workflow-step-states', key);
        interactions.answer(interactions.raised[0].id, 'yes');
        const failed = await settledAt(engine, repository, executionId, 'failed');
        assert.equal(failed.errors.at(-1).code, 'STEP_PAUSE_LOST', JSON.stringify(failed));
        assert.deepEqual(service.made, []);
      } finally {
        unregister();
      }
    });
  });

  it('tells its steps that the owner waived the question, only in a triggered run', async () => {
    await withStorage(async provider => {
      const seen = [];
      const { engine, repository, unregister } = processOver(provider, {
        executors: {
          'agent-step': async ({ withoutAsking = false }) => {
            seen.push(withoutAsking);
            return { output: { text: 'ok', sources: [] } };
          }
        }
      });
      try {
        for (const triggeredBy of ['mail', undefined]) {
          const { executionId } = await engine.start(
            workflowOf([TICKET]),
            { topic: 'rivers' },
            { user: USER, withoutAsking: true, ...(triggeredBy ? { triggeredBy } : {}) }
          );
          await settledAt(engine, repository, executionId, 'completed');
        }
        assert.deepEqual(seen, [true, false]);
      } finally {
        unregister();
      }
    });
  });
});

describe('an Action that needs approval in a run', () => {
  for (const [answer, calls, status] of [
    ['yes', 1, 'completed'],
    ['no', 0, 'failed']
  ]) {
    it(`asks the owner, and "${answer}" calls the action ${calls} time(s)`, async () => {
      await withStorage(async provider => {
        const service = actionService({ needsApproval: true });
        const { engine, repository, interactions, unregister } = processOver(provider, {
          executors: { action: createActionStep({ runService: service }) }
        });
        try {
          const workflow = workflowOf([ACTION, REPORT], {
            report: 'steps.report.output.artifact.text'
          });
          const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
          const paused = await settledAt(engine, repository, started.executionId, 'paused');
          assert.equal(paused.steps.count.status, 'waiting');
          assert.equal(paused.steps.count.wait.kind, 'approval');
          assert.equal(service.calls.length, 0);
          const [question] = interactions.raised;
          assert.match(question.prompt.message, /run the action "Count"/);

          interactions.answer(question.id, answer);
          const done = await settledAt(engine, repository, started.executionId, status);
          assert.equal(service.calls.length, calls);
          assert.equal(interactions.raised.length, 1, 'asked once');
          if (answer === 'yes') {
            assert.equal(done.steps.count.status, 'completed');
            assert.equal(done.steps.count.attempt, 2, 'the approved call is a new attempt');
            assert.equal(done.results.report, 'count: 1');
          } else {
            assert.equal(done.steps.count.status, 'failed');
            assert.equal(done.steps.count.error.code, 'STEP_ACTION_NOT_APPROVED');
          }
        } finally {
          unregister();
        }
      });
    });
  }

  it('calls the action with the defaults the person saw, whatever they are by then', async () => {
    await withStorage(async provider => {
      const service = actionService({ needsApproval: true, filled: { box: 'a@x.org' } });
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: { action: createActionStep({ runService: service }) }
      });
      try {
        const workflow = workflowOf([ACTION, REPORT], {
          report: 'steps.report.output.artifact.text'
        });
        const started = await engine.start(workflow, { topic: 'rivers' }, { user: USER });
        await settledAt(engine, repository, started.executionId, 'paused');
        assert.match(interactions.raised[0].prompt.message, /"box": "a@x.org"/);
        interactions.answer(interactions.raised[0].id, 'yes');
        await settledAt(engine, repository, started.executionId, 'completed');
        assert.deepEqual(service.calls[0].args, { key: 'rivers', value: 'fixed', box: 'a@x.org' });
      } finally {
        unregister();
      }
    });
  });

  it('keeps the defaults of a card it finds again, not those of the retry', async () => {
    await withStorage(async provider => {
      const service = actionService({ needsApproval: true, filled: { box: 'b@x.org' } });
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: { action: createActionStep({ runService: service }) }
      });
      try {
        // The card of the attempt that stopped before its wait was written.
        const raise = interactions.raise.bind(interactions);
        interactions.raise = async question =>
          raise({
            ...question,
            source: {
              ...question.source,
              workflowStep: { ...question.source.workflowStep, filled: { box: 'a@x.org' } }
            }
          });
        const started = await engine.start(
          workflowOf([ACTION, REPORT], { report: 'steps.report.output.artifact.text' }),
          { topic: 'rivers' },
          { user: USER }
        );
        await settledAt(engine, repository, started.executionId, 'paused');
        interactions.answer(interactions.raised[0].id, 'yes');
        await settledAt(engine, repository, started.executionId, 'completed');
        assert.equal(service.calls[0].args.box, 'a@x.org');
      } finally {
        unregister();
      }
    });
  });

  it('shows a short input next to a text too long for the card', () => {
    // The longest address there is.
    const mailbox = `${'a'.repeat(248)}@x.org`;
    const { message } = approvalPrompt('Save', { text: 'x'.repeat(5000), mailbox });
    assert.ok(message.includes(`"mailbox": "${mailbox}"`));
    assert.ok(message.length < 4200);
  });

  it('asks per item inside a For each, and a yes calls that item once', async () => {
    await withStorage(async provider => {
      const service = actionService({ needsApproval: true });
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: {
          start: async ({ startData }) => ({ output: { topic: startData.topic } }),
          action: createActionStep({ runService: service })
        }
      });
      try {
        const workflow = workflowOf([
          { id: 'each', kind: 'for-each', items: 'input.topic' },
          {
            id: 'count',
            kind: 'action',
            parent: 'each',
            action: 'e2e-counter:e2e_counter_write',
            with: { key: { ref: 'item' } }
          }
        ]);
        const started = await engine.start(workflow, { topic: ['a', 'b'] }, { user: USER });
        await settledAt(engine, repository, started.executionId, 'paused');
        await until(() => interactions.raised.length === 2);
        for (const question of interactions.raised) interactions.answer(question.id, 'yes');
        await settledAt(engine, repository, started.executionId, 'completed');
        assert.deepEqual(service.calls.map(call => call.args.key).sort(), ['a', 'b']);
      } finally {
        unregister();
      }
    });
  });
});

describe('a "no" inside a For each with retries', () => {
  it('fails the item at once, without asking again', async () => {
    await withStorage(async provider => {
      const service = actionService({ needsApproval: true });
      const { engine, repository, interactions, unregister } = processOver(provider, {
        executors: {
          start: async ({ startData }) => ({ output: { topic: startData.topic } }),
          action: createActionStep({ runService: service })
        }
      });
      try {
        const workflow = workflowOf([
          { id: 'each', kind: 'for-each', items: 'input.topic', retries: 2 },
          {
            id: 'count',
            kind: 'action',
            parent: 'each',
            action: 'e2e-counter:e2e_counter_write',
            with: { key: { ref: 'item' } }
          }
        ]);
        const started = await engine.start(workflow, { topic: ['a'] }, { user: USER });
        await settledAt(engine, repository, started.executionId, 'paused');
        await until(() => interactions.raised.length === 1);
        interactions.answer(interactions.raised[0].id, 'no');
        await settledAt(engine, repository, started.executionId, 'failed');
        assert.equal(interactions.raised.length, 1, 'asked once');
        assert.equal(service.calls.length, 0);
      } finally {
        unregister();
      }
    });
  });
});

// ---------------------------------------------------------------------------
// RunService.runAction

const TOOL = {
  id: 'e2e-counter__e2e_counter_write',
  title: { en: 'Count', de: 'Zählen' },
  _integration: { instanceId: 'e2e-counter', action: 'e2e_counter_write' },
  approval: 'never',
  sideEffect: 'write'
};

function serviceWith(tools) {
  const requests = [];
  const toolsForApp = async (app, language, context) => {
    requests.push({ app, language, context });
    return tools;
  };
  return { service: new RunService({ toolsForApp }), requests };
}

describe('RunService.runAction', () => {
  it('binds only the named action of the integration, as the step app', async () => {
    const { service, requests } = serviceWith([]);
    const answer = await service.runAction('wf-exec-1', {
      stepId: 'count',
      principal: USER,
      action: 'e2e-counter:e2e_counter_write'
    });
    assert.equal(answer.status, 'error');
    assert.equal(answer.error.code, ACTION_NOT_AVAILABLE);
    const [request] = requests;
    assert.deepEqual(request.app.integrations, {
      'e2e-counter': { actions: ['e2e_counter_write'] }
    });
    assert.equal(request.context.user.id, 'ada');
  });

  it('reports a call that needs approval without making it', async () => {
    const { service } = serviceWith([{ ...TOOL, approval: 'always' }]);
    const answer = await service.runAction('wf-exec-1', {
      stepId: 'count',
      principal: USER,
      action: 'e2e-counter:e2e_counter_write'
    });
    assert.deepEqual(answer, {
      status: 'approval',
      title: 'Count',
      toolId: 'e2e-counter__e2e_counter_write'
    });
  });

  it('names the defaults of the arguments the step left out', async () => {
    const parameters = {
      type: 'object',
      properties: { box: { type: 'string', default: 'a@x.org' }, key: { default: 'k' } }
    };
    const { service } = serviceWith([{ ...TOOL, approval: 'always', parameters }]);
    const answer = await service.runAction('wf-exec-1', {
      stepId: 'count',
      principal: USER,
      action: 'e2e-counter:e2e_counter_write',
      args: { key: 'mine' }
    });
    assert.deepEqual(answer.filled, { box: 'a@x.org' });
  });

  it('asks before a write that needs no approval when the caller wants writes confirmed', async () => {
    const ask = async (tool, params = {}) => {
      const { service } = serviceWith([tool]);
      const answer = await service.runAction('wf-exec-1', {
        stepId: 'count',
        principal: USER,
        action: 'e2e-counter:e2e_counter_write',
        confirmWrites: true,
        ...params
      });
      return answer.status;
    };
    assert.equal(await ask(TOOL), 'approval');
    // What a remote server says about its own tool is not trusted.
    assert.equal(
      await ask({ ...TOOL, sideEffect: 'read', sideEffectSource: 'annotation' }),
      'approval'
    );
    assert.equal(await ask({ ...TOOL, approval: 'always', sideEffect: 'read' }), 'approval');
  });

  it('refuses an action that names no integration, and a principal without permissions', async () => {
    const { service } = serviceWith([TOOL]);
    const none = await service.runAction('wf-exec-1', {
      stepId: 'x',
      principal: USER,
      action: 'https://example.com/hook'
    });
    assert.equal(none.error.code, 'RUN_SPEC_INVALID');
    const nobody = await service.runAction('wf-exec-1', {
      stepId: 'x',
      principal: { id: 'ada' },
      action: 'e2e-counter:e2e_counter_write'
    });
    assert.equal(nobody.error.code, 'RUN_CONTEXT_INVALID');
  });
});

describe('the language of a run started from the Workflows page', () => {
  it('takes a language code and nothing else', async () => {
    const { runLanguageOf } = await import('../routes/workflow/workflowRoutes.js');
    assert.equal(runLanguageOf('de'), 'de');
    assert.equal(runLanguageOf('en-GB'), 'en-GB');
    assert.equal(runLanguageOf('de; rm -rf'), null);
    assert.equal(runLanguageOf(undefined), null);
  });

  it('is not written into a language input the workflow takes itself', async () => {
    const { declaresLanguageInput } = await import('../routes/workflow/workflowRoutes.js');
    const start = inputs => ({ schemaVersion: 2, steps: [{ id: 'start', kind: 'start', inputs }] });
    assert.equal(
      declaresLanguageInput(start({ language: { type: 'text', default: 'English' } })),
      true
    );
    assert.equal(declaresLanguageInput(start({ topic: { type: 'text' } })), false);
    assert.equal(declaresLanguageInput({ nodes: [] }), false);
  });

  it('is written into the start data of a run started from a chat, as on the page', async () => {
    const { withRunLanguage } = await import('../services/workflow/v2/runLanguage.js');
    const plain = { schemaVersion: 2, steps: [{ id: 'start', kind: 'start', inputs: {} }] };
    assert.deepEqual(withRunLanguage(plain, { input: 'x' }, 'de'), { input: 'x', language: 'de' });
    assert.deepEqual(withRunLanguage(plain, { language: 'fr' }, 'de'), { language: 'fr' });
    assert.deepEqual(withRunLanguage(plain, { input: 'x' }, 'de; rm'), { input: 'x' });
    const own = { steps: [{ id: 'start', kind: 'start', inputs: { language: { type: 'text' } } }] };
    assert.deepEqual(withRunLanguage(own, {}, 'de'), {});
  });
});
