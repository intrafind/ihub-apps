// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Loops, branches and actions in a planned agent's plan (slice G "G5"): a
 * loop whose action asks for a person asks once and lists every item; the
 * approval covers exactly those items and that action; a loop with more
 * items than one approval covers asks first whether to go on with the first
 * ones; a no stops the run; a branch runs the arm of the answer; a loop of a
 * fixed workflow keeps asking per call.
 *
 * Run: node --test server/tests/agents/planLoops.test.js
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../../services/workflow/StateManager.js';
import { startControllerRun } from '../../services/run/controllerRun.js';
import { WorkflowEngineV2, answeredEntry } from '../../services/workflow/v2/engine.js';
import { DefinitionStore } from '../../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../../services/workflow/v2/stepState.js';
import { executorFor } from '../../services/workflow/v2/steps/executors.js';
import { valuesOf } from '../../services/workflow/v2/steps/AgentStep.js';
import {
  ITEM_PARKED,
  coverageFor,
  coverageOf,
  itemsPrompt
} from '../../services/workflow/v2/loopApproval.js';
import {
  buildPlanDefinition,
  checkModelPlan,
  planContextOf,
  planToolGrantOf
} from '../../services/agents/planMode.js';

const USER = { id: 'ada', name: 'Ada' };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const AGENT_ID = `agt_${'c'.repeat(32)}`;
const TOOLS = Object.freeze({
  webSearch: true,
  integrations: [{ id: 'mail', actions: ['send'] }]
});

/** A plan that lists suppliers, then mails each of them. */
function loopPlan({ body = null } = {}) {
  return {
    doneCriteria: ['Every supplier got the request'],
    steps: [
      { id: 'list', title: 'List suppliers', kind: 'agent', instructions: 'List them' },
      {
        id: 'each',
        title: 'Ask each supplier',
        kind: 'loop',
        over: 'list',
        steps: body ?? [
          {
            id: 'send',
            title: 'Send the request',
            kind: 'action',
            tool: 'mail:send',
            with: { to: { from: 'item' }, subject: 'Price request' }
          }
        ]
      },
      { id: 'report', title: 'Report', kind: 'agent', instructions: 'Report', uses: ['each'] }
    ]
  };
}

/** A small interaction service in memory. */
function memoryInteractions() {
  const all = new Map();
  return {
    all,
    async get(id) {
      return all.get(id) ?? null;
    },
    async raise(interaction) {
      const stored = { ...interaction, status: 'pending' };
      all.set(interaction.id, stored);
      return stored;
    }
  };
}

async function withEngine(
  fn,
  { items = ['Acme', 'Globex', 'Initech'], approval = true, failOnce = [] } = {}
) {
  const failing = new Set(failOnce);
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-plan-loops-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const calls = [];
  const asked = [];
  const interactions = memoryInteractions();
  try {
    const repository = new WorkflowStateRepository({
      documents: provider.documents,
      locks: provider.locks,
      logger: quiet
    });
    const stateManager = new StateManager({ repository });
    const definitions = new DefinitionStore({ documents: () => provider.documents });
    const stepStates = new StepStateStore({ documents: () => provider.documents });
    const engine = new WorkflowEngineV2({
      stateManager,
      definitions,
      stepStates,
      jobs: async () => null,
      events: { emit: () => {} },
      ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
      registry: () => ({ updateStatus: () => {} }),
      controller: async () => ({ startControllerRun }),
      interactions: async () => interactions,
      actionApproval: async (_executionId, { action }) => {
        asked.push(action);
        return { needsApproval: approval, title: 'Mail: Send' };
      },
      executorFor: kind => {
        if (kind === 'ask-person') return async ({ step }) => ({ wait: { question: step.id } });
        if (kind === 'check') {
          return async () => ({
            output: { verdict: 'pass', criteria: [], value: 'ok', revised: false, rounds: [] }
          });
        }
        if (kind === 'agent-step') {
          return async ({ step, scope }) => ({
            output: {
              text: `${step.id} done${scope.item ? ` for ${scope.item}` : ''}`,
              sources: [],
              ...(step.outputSchema ? { data: { items } } : {})
            }
          });
        }
        if (kind === 'action') {
          return async ({ step, scope, approval: given = null }) => {
            if (!given) {
              return { wait: { kind: 'approval', prompt: { message: 'Run it?' } } };
            }
            const args = valuesOf(step.with, scope);
            if (failing.delete(args.to)) throw new Error('The mail server did not answer');
            calls.push({ args, approval: given });
            return { output: { result: 'sent', text: 'sent' } };
          };
        }
        return executorFor(kind);
      },
      evidence: async () => {}
    });
    await fn({ engine, repository, calls, asked, interactions, definitions });
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** Answer the open question of a step, as the interaction service and the resume do. */
async function answer(engine, interactions, stepId, value) {
  for (const question of interactions.all.values()) {
    if (question.status === 'pending') question.status = 'answered';
  }
  await engine.resume(engine.lastStarted, { stepId, answer: value });
}

/** Start a plan as a planned agent's run. */
async function startPlan(engine, plan, { approval = null } = {}) {
  const agent = {
    id: AGENT_ID,
    content: {
      name: 'Buyer',
      goal: 'Get prices',
      mode: 'planned',
      tools: TOOLS,
      ...(approval ? { planApproval: approval } : {})
    }
  };
  const checked = checkModelPlan(plan, { grant: planToolGrantOf(TOOLS) });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const context = planContextOf({ agent, plan: checked.plan });
  const workflow = buildPlanDefinition(checked.plan, context, { name: 'Buyer' });
  const started = await engine.start(workflow, {}, { user: USER, planned: true, plan: context });
  engine.lastStarted = started.executionId;
  return started;
}

describe('a loop of a plan whose action asks for a person', () => {
  it('asks once, listing every item, and runs the action for each after one yes', async () => {
    await withEngine(async ({ engine, repository, calls, interactions }) => {
      const started = await startPlan(engine, loopPlan());
      await engine.settled(started.executionId);
      const paused = await repository.read(started.executionId);
      assert.equal(paused.status, WorkflowStatus.PAUSED);
      assert.equal(paused.steps.each.status, 'waiting');
      assert.equal(calls.length, 0, 'nothing is sent before the approval');
      const [question] = [...interactions.all.values()];
      assert.match(question.prompt.title, /Approve the loop "Ask each supplier"/);
      assert.match(question.prompt.message, /"Mail: Send" once for each of these 3 items/);
      assert.match(question.prompt.message, /1\. Acme\n2\. Globex\n3\. Initech/);
      assert.equal(interactions.all.size, 1, 'one card for the whole loop');

      await answer(engine, interactions, 'each', 'yes');
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(
        calls.map(call => call.args.to),
        ['Acme', 'Globex', 'Initech']
      );
      assert.ok(calls.every(call => call.approval.interactionId === question.id));
      assert.equal(interactions.all.size, 1, 'no card per item');
    });
  });

  it('sends nothing twice when a run is started again after an item failed', async () => {
    await withEngine(
      async ({ engine, repository, calls, interactions }) => {
        const started = await startPlan(engine, loopPlan());
        await engine.settled(started.executionId);
        await answer(engine, interactions, 'each', 'yes');
        await engine.settled(started.executionId);
        const failed = await repository.read(started.executionId);
        assert.equal(failed.status, WorkflowStatus.FAILED);
        assert.deepEqual(
          calls.map(call => call.args.to),
          ['Acme']
        );
        await engine.resumeFromTerminated(started.executionId, { user: USER });
        await engine.settled(started.executionId);
        const done = await repository.read(started.executionId);
        assert.equal(done.status, WorkflowStatus.COMPLETED);
        assert.deepEqual(
          calls.map(call => call.args.to),
          ['Acme', 'Globex', 'Initech'],
          'Acme got one mail'
        );
        assert.equal(interactions.all.size, 1, 'the approval of the loop still holds');
      },
      { failOnce: ['Globex'] }
    );
  });

  it('keeps the finished items of a loop through the answer to its approval', () => {
    const items = { 0: { status: 'completed', steps: {} } };
    const next = answeredEntry(
      {
        status: 'waiting',
        startedAt: 't0',
        wait: { kind: 'approval', interactionId: 'q1' },
        gate: { purpose: 'items', count: 3 },
        items
      },
      'yes',
      'q1',
      't1'
    );
    assert.equal(next.status, 'pending');
    assert.equal(next.startedAt, 't0');
    assert.deepEqual(next.items, items);
  });

  it('stops the run without sending anything when the loop is not approved', async () => {
    await withEngine(async ({ engine, repository, calls, interactions }) => {
      const started = await startPlan(engine, loopPlan());
      await engine.settled(started.executionId);
      await answer(engine, interactions, 'each', 'no');
      await engine.settled(started.executionId);
      const state = await repository.read(started.executionId);
      assert.equal(state.status, WorkflowStatus.FAILED);
      assert.equal(state.errors.at(-1).code, 'STEP_ACTION_NOT_APPROVED');
      assert.equal(calls.length, 0);
    });
  });

  it('asks first whether to go on with the first items when there are more than one approval covers', async () => {
    const items = Array.from({ length: 201 }, (_, index) => `Supplier ${index + 1}`);
    await withEngine(
      async ({ engine, repository, calls, interactions }) => {
        const started = await startPlan(engine, loopPlan());
        await engine.settled(started.executionId);
        const [tooMany] = [...interactions.all.values()];
        assert.match(tooMany.prompt.message, /for 201 items\. One approval covers at most 200/);
        assert.deepEqual(
          tooMany.prompt.options.map(option => option.value),
          ['first', 'stop']
        );
        await answer(engine, interactions, 'each', 'first');
        await engine.settled(started.executionId);
        const approval = [...interactions.all.values()].at(-1);
        assert.notEqual(approval.id, tooMany.id);
        assert.match(approval.prompt.message, /each of these 200 items/);
        assert.equal(calls.length, 0, 'still nothing sent');
        await answer(engine, interactions, 'each', 'yes');
        await engine.settled(started.executionId);
        assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.COMPLETED);
        assert.equal(calls.length, 200);
      },
      { items }
    );
  });

  it('stops when the owner chooses to stop a loop with too many items', async () => {
    const items = Array.from({ length: 201 }, (_, index) => `S${index}`);
    await withEngine(
      async ({ engine, repository, calls, interactions }) => {
        const started = await startPlan(engine, loopPlan());
        await engine.settled(started.executionId);
        await answer(engine, interactions, 'each', 'stop');
        await engine.settled(started.executionId);
        const state = await repository.read(started.executionId);
        assert.equal(state.status, WorkflowStatus.FAILED);
        assert.equal(state.errors.at(-1).code, 'PLAN_LOOP_TOO_LARGE');
        assert.equal(calls.length, 0);
      },
      { items }
    );
  });

  it('asks nothing when the action does not ask for a person', async () => {
    await withEngine(
      async ({ engine, repository, interactions }) => {
        const started = await startPlan(engine, loopPlan());
        await engine.settled(started.executionId);
        const state = await repository.read(started.executionId);
        // Each call asks on its own, as its policy says: the loop did not ask.
        assert.equal(state.status, WorkflowStatus.PAUSED);
        const titles = [...interactions.all.values()].map(question => question.prompt.title);
        assert.equal(titles.length, 3);
        assert.ok(titles.every(title => !/Approve the loop/.test(title)));
        assert.equal(state.steps.each.items['0'].status, 'waiting');
      },
      { approval: false }
    );
  });
});

describe('what a loop approval covers', () => {
  const step = { id: 'send', kind: 'action', action: 'mail:send', with: { to: { ref: 'item' } } };
  const coverage = coverageOf({
    items: ['Acme', 'Globex'],
    actions: [step],
    interactionId: 'q1',
    approvedAt: '2026-12-19T00:00:00.000Z'
  });

  it('is exactly the items shown and the action as approved', () => {
    assert.equal(coverageFor(coverage, step, 'Acme'), 'covered');
    assert.equal(coverageFor(coverage, step, 'Initech'), 'parked', 'an item not shown');
    assert.equal(coverageFor(coverage, step, 'Acme '), 'parked', 'an item that changed');
    assert.equal(
      coverageFor(coverage, { ...step, with: { to: 'boss@example.com' } }, 'Acme'),
      'parked',
      'arguments that changed'
    );
    assert.equal(coverageFor(coverage, { ...step, id: 'other' }, 'Acme'), null);
    assert.equal(coverageFor(null, step, 'Acme'), null);
  });

  it('holds back an item that is not covered, and the other items go on', async () => {
    await withEngine(async ({ engine, repository, calls }) => {
      const started = await startPlan(engine, loopPlan());
      await engine.settled(started.executionId);
      // The approval stored for two of the three items only.
      const narrowed = coverageOf({
        items: ['Acme', 'Initech'],
        actions: [
          {
            id: 'send',
            action: 'mail:send',
            with: { to: { ref: 'item' }, subject: 'Price request' }
          }
        ],
        interactionId: 'q-narrow',
        approvedAt: '2026-12-19T00:00:00.000Z'
      });
      // What a resume writes, with the narrower approval in place of the answer.
      const written = await engine.stepStates.changeLatest(
        started.executionId,
        steps => ({ ...steps, each: { status: 'pending', loopApproval: narrowed } }),
        { fallback: {}, ownerId: USER.id }
      );
      await engine.stateManager.update(started.executionId, {
        status: WorkflowStatus.RUNNING,
        steps: written.steps
      });
      await engine._continue(started.executionId, await repository.read(started.executionId));
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.deepEqual(
        calls.map(call => call.args.to),
        ['Acme', 'Initech']
      );
      const failed = done.steps.each.output.failed;
      assert.equal(failed.length, 1);
      assert.equal(failed[0].item, 'Globex');
      assert.equal(failed[0].error.code, ITEM_PARKED);
    });
  });

  it('lists every item on the card, cut to a short label', () => {
    const prompt = itemsPrompt({
      actions: ['Mail: Send'],
      items: ['A', { name: 'B' }, 'x'.repeat(300)],
      language: 'de'
    });
    assert.match(prompt.message, /„?"Mail: Send"/);
    assert.match(prompt.message, /1\. A\n2\. B\n3\. x{99}…/);
    assert.equal(prompt.options[0].label, 'Für diese 3 Einträge ausführen');
    assert.equal(prompt.count, 3);
  });

  it('names and counts only the items that fit on the card', () => {
    const items = Array.from({ length: 200 }, (_, index) => `${index + 1} ${'y'.repeat(90)}`);
    const prompt = itemsPrompt({ actions: ['Mail: Send'], items });
    assert.ok(prompt.count < 200, 'not every item fits');
    assert.ok(prompt.message.length <= 9500);
    assert.match(prompt.message, new RegExp(`each of these ${prompt.count} items`));
    assert.match(prompt.message, new RegExp(`\\n${prompt.count}\\. ${prompt.count} y+$`));
    assert.equal(prompt.options[0].label, `Run it for these ${prompt.count} items`);
  });
});

describe('a branch of a plan', () => {
  const plan = {
    doneCriteria: ['Done'],
    steps: [
      {
        id: 'region',
        title: 'Region',
        kind: 'ask',
        question: 'Which region?',
        answer: 'choice',
        options: ['EU', 'US']
      },
      {
        id: 'pick',
        title: 'Pick',
        kind: 'branch',
        when: { step: 'region', equals: 'EU' },
        ifTrue: ['eu'],
        ifFalse: ['us']
      },
      { id: 'eu', title: 'EU', kind: 'agent', instructions: 'EU' },
      { id: 'us', title: 'US', kind: 'agent', instructions: 'US' },
      { id: 'write', title: 'Write', kind: 'agent', instructions: 'Write' }
    ]
  };

  it('runs the arm of the answer, then the steps after it', async () => {
    await withEngine(async ({ engine, repository }) => {
      const started = await startPlan(engine, plan);
      await engine.settled(started.executionId);
      await engine.resume(started.executionId, { stepId: 'region', answer: 'US' });
      await engine.settled(started.executionId);
      const state = await repository.read(started.executionId);
      assert.equal(state.status, WorkflowStatus.COMPLETED);
      assert.equal(state.steps.eu.status, 'skipped');
      assert.equal(state.steps.us.status, 'completed');
      assert.equal(state.steps.write.status, 'completed');
    });
  });
});

describe('a branch on a yes/no question', () => {
  const plan = {
    doneCriteria: ['Done'],
    steps: [
      { id: 'tone', title: 'Formal?', kind: 'ask', question: 'Formal?', answer: 'confirm' },
      {
        id: 'which',
        title: 'Which tone',
        kind: 'branch',
        when: { step: 'tone', equals: true },
        ifTrue: ['formal'],
        ifFalse: ['friendly']
      },
      { id: 'formal', title: 'Formal', kind: 'agent', instructions: 'Formal' },
      { id: 'friendly', title: 'Friendly', kind: 'agent', instructions: 'Friendly' },
      { id: 'write', title: 'Write', kind: 'agent', instructions: 'Write' }
    ]
  };

  for (const [given, taken, skipped] of [
    ['yes', 'formal', 'friendly'],
    [true, 'formal', 'friendly'],
    ['no', 'friendly', 'formal'],
    [false, 'friendly', 'formal']
  ]) {
    it(`takes the ${taken} arm for the answer ${JSON.stringify(given)}`, async () => {
      await withEngine(async ({ engine, repository }) => {
        const started = await startPlan(engine, plan);
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, { stepId: 'tone', answer: given });
        await engine.settled(started.executionId);
        const state = await repository.read(started.executionId);
        assert.equal(state.status, WorkflowStatus.COMPLETED);
        assert.equal(state.steps[taken].status, 'completed');
        assert.equal(state.steps[skipped].status, 'skipped');
      });
    });
  }
});

describe('a loop of a fixed workflow', () => {
  it('keeps asking per call: the one approval is for plans an agent wrote', async () => {
    await withEngine(async ({ engine, repository, interactions, asked }) => {
      const workflow = {
        id: 'fixed',
        schemaVersion: 2,
        name: 'Fixed',
        steps: [
          { id: 'start', kind: 'start' },
          {
            id: 'list',
            kind: 'agent-step',
            instructions: 'List',
            outputSchema: { type: 'object' }
          },
          { id: 'each', kind: 'for-each', items: 'steps.list.output.data.items' },
          {
            id: 'send',
            kind: 'action',
            parent: 'each',
            action: 'mail:send',
            with: { to: { ref: 'item' } }
          }
        ]
      };
      const started = await engine.start(workflow, {}, { user: USER });
      await engine.settled(started.executionId);
      const state = await repository.read(started.executionId);
      assert.equal(state.steps.each.items['0'].status, 'waiting');
      assert.equal(interactions.all.size, 3, 'one question per call');
      assert.match([...interactions.all.values()][0].prompt.message, /Run it\?/);
      assert.deepEqual(asked, [], 'the engine did not look for a loop approval');
    });
  });
});
