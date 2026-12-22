// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A planned agent's plan on the workflow engine (slice G "G4"): nothing runs
 * before its owner approves the plan; Request changes and Cancel stop the run
 * before the first step; a step changes the plan with `plan_set` and
 * `plan_close_step`, one revision each, and the engine runs the plan as it
 * stands; an approval that does not cover later changes, a run of a fixed
 * definition and a call from another run cannot change it (`PLAN_LOCKED`).
 *
 * Run: node --test server/tests/agents/planRun.test.js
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
import { WorkflowEngineV2 } from '../../services/workflow/v2/engine.js';
import { DefinitionStore } from '../../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../../services/workflow/v2/stepState.js';
import { executorFor } from '../../services/workflow/v2/steps/executors.js';
import { DEFAULT_PLAN_LIMITS } from '../../services/workflow/v2/planLimits.js';
import {
  buildPlanDefinition,
  checkModelPlan,
  PLAN_APPROVAL_STEP_ID,
  PLAN_REAPPROVAL_PREFIX,
  planContextOf,
  planToolGrantOf
} from '../../services/agents/planMode.js';
import { runPlanTool } from '../../services/agents/planTools.js';
import { currentPlanOf } from '../../services/workflow/v2/steps/AgentStep.js';

const USER = { id: 'ada', name: 'Ada' };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const AGENT_ID = `agt_${'b'.repeat(32)}`;

const agentStep = (id, extra = {}) => ({
  id,
  title: id,
  kind: 'agent',
  instructions: `Do ${id}`,
  ...extra
});

const PLAN = Object.freeze({
  doneCriteria: ['It is done'],
  steps: [agentStep('research'), agentStep('second'), agentStep('write')]
});

function agentWith(approval, tools = null) {
  return {
    id: AGENT_ID,
    content: {
      name: 'Scout',
      goal: 'Find things',
      mode: 'planned',
      ...(approval ? { planApproval: approval } : {}),
      tools: tools ?? { webSearch: true }
    }
  };
}

/** An agent that can also send mail and list contacts. */
const TOOLS_WITH_MAIL = Object.freeze({
  webSearch: true,
  integrations: [{ id: 'mail', actions: ['send', 'contacts'] }]
});

async function withEngine(fn, { onAgentStep = null, taintedSteps = [], engineOptions = {} } = {}) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-plan-run-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const ran = [];
  const startedRuns = [];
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
      ledger: {
        startRun: async run => {
          startedRuns.push(run);
        },
        endRun: () => {},
        append: () => {}
      },
      registry: () => ({ updateStatus: () => {} }),
      controller: async () => ({ startControllerRun }),
      executorFor: kind => {
        if (kind === 'ask-person') return async ({ step }) => ({ wait: { question: step.id } });
        if (kind === 'check') {
          return async ({ scope }) => ({
            output: {
              verdict: 'pass',
              criteria: [],
              value: `checked ${scope.steps.write?.output?.text ?? ''}`,
              revised: false,
              rounds: []
            }
          });
        }
        if (kind === 'agent-step') {
          return async params => {
            ran.push({ id: params.step.id, planned: params.planned === true });
            if (onAgentStep) await onAgentStep({ ...params, engine, definitions });
            return {
              output: { text: `${params.step.id} done`, sources: [] },
              // The step's segment read content from outside (`RunService.runSegment`).
              ...(taintedSteps.includes(params.step.id) ? { evidence: { tainted: true } } : {})
            };
          };
        }
        return executorFor(kind);
      },
      evidence: async () => {},
      ...engineOptions
    });
    await fn({ engine, definitions, repository, ran, startedRuns });
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** Start the plan of an agent as a planned run. */
async function startPlan(engine, { approval = null, plan = PLAN, tools = null } = {}) {
  const agent = agentWith(approval, tools);
  const grant = planToolGrantOf(agent.content.tools);
  const checked = checkModelPlan(plan, { grant });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const context = planContextOf({ agent, plan: checked.plan });
  const workflow = buildPlanDefinition(checked.plan, context, { name: 'Scout' });
  return engine.start(workflow, {}, { user: USER, planned: true, plan: context });
}

/** A call of a plan tool from a step of the run. */
function callFromStep(
  executionId,
  toolId,
  args,
  { engine, runId = executionId, n = 1, taint = false, limits = DEFAULT_PLAN_LIMITS }
) {
  return runPlanTool(
    toolId,
    { ...args, chatId: `workflow:${executionId}`, user: USER },
    { run: { runId, taint }, idempotencyKey: `${runId}:call-${n}` },
    { limits, engine, definitions: engine.definitions }
  );
}

describe('the plan approval', () => {
  it('holds every step until the plan is approved, then runs it', async () => {
    await withEngine(async ({ engine, repository, ran }) => {
      const started = await startPlan(engine, {
        approval: { required: true, coversLaterChanges: true }
      });
      await engine.settled(started.executionId);
      const waiting = await repository.read(started.executionId);
      assert.equal(waiting.status, WorkflowStatus.PAUSED);
      assert.deepEqual(ran, [], 'no step ran before the approval');

      await engine.resume(started.executionId, {
        stepId: PLAN_APPROVAL_STEP_ID,
        answer: 'approve'
      });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.deepEqual(
        ran.map(entry => entry.id),
        ['research', 'second', 'write']
      );
      assert.ok(
        ran.every(entry => entry.planned),
        'each step knows it may change the plan'
      );
      assert.equal(done.results.answer, 'checked write done');
    });
  });

  for (const [answer, code] of [
    ['changes', 'PLAN_CHANGES_REQUESTED'],
    ['cancel', 'PLAN_NOT_APPROVED']
  ]) {
    it(`stops before the first step on "${answer}"`, async () => {
      await withEngine(async ({ engine, repository, ran }) => {
        const started = await startPlan(engine, {
          approval: { required: true, coversLaterChanges: true }
        });
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, { stepId: PLAN_APPROVAL_STEP_ID, answer });
        await engine.settled(started.executionId);
        const ended = await repository.read(started.executionId);
        assert.equal(ended.status, WorkflowStatus.CANCELLED, 'the owner’s choice, not a failure');
        assert.equal(ended.cancelReason, code);
        assert.deepEqual(ended.errors || [], []);
        assert.deepEqual(ran, []);
      });
    });
  }
});

describe('a declined plan whose end cannot be stored at once', () => {
  it('is stored as cancelled once the storage takes it', { timeout: 5000 }, async () => {
    await withEngine(
      async ({ engine, repository, ran }) => {
        const started = await startPlan(engine, {
          approval: { required: true, coversLaterChanges: true }
        });
        await engine.settled(started.executionId);
        const write = repository.write.bind(repository);
        let left = 1;
        repository.write = async (id, state, options) => {
          if (state?.status === WorkflowStatus.CANCELLED && left > 0) {
            left -= 1;
            throw new Error('storage unreachable');
          }
          return write(id, state, options);
        };
        await engine.resume(started.executionId, {
          stepId: PLAN_APPROVAL_STEP_ID,
          answer: 'cancel'
        });
        const until = Date.now() + 3000;
        let ended = await repository.read(started.executionId);
        while (ended.status !== WorkflowStatus.CANCELLED && Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, 10));
          ended = await repository.read(started.executionId);
        }
        // The retry still writes after the end is readable; the folder is removed next.
        await engine.settled(started.executionId);
        assert.equal(left, 0, 'the first write failed');
        assert.equal(ended.status, WorkflowStatus.CANCELLED);
        assert.equal(ended.cancelReason, 'PLAN_NOT_APPROVED');
        assert.deepEqual(ran, []);
      },
      { engineOptions: { endRetryDelaysMs: [5, 5] } }
    );
  });
});

describe('a declined plan of a job whose end cannot be stored at once', () => {
  it('ends cancelled with the decline, not failed', async () => {
    await withEngine(async ({ engine, repository, ran }) => {
      const started = await startPlan(engine, {
        approval: { required: true, coversLaterChanges: true }
      });
      await engine.settled(started.executionId);
      const write = repository.write.bind(repository);
      let left = 1;
      repository.write = async (id, state, options) => {
        if (state?.status === WorkflowStatus.CANCELLED && left > 0) {
          left -= 1;
          throw new Error('storage unreachable');
        }
        return write(id, state, options);
      };
      // The job's loop: the end it cannot store is rethrown, as in `runJob`.
      const ctx = engine._contextOf(started.executionId, { job: true });
      const thrown = await engine
        ._declinePlan(ctx, 'PLAN_NOT_APPROVED', 'The owner cancelled the plan.')
        .then(
          () => null,
          error => error
        );
      assert.ok(thrown, 'the first write failed and was rethrown');
      const outcome = await engine._failJob(ctx, thrown);
      const ended = await repository.read(started.executionId);
      assert.equal(ended.status, WorkflowStatus.CANCELLED);
      assert.equal(ended.cancelReason, 'PLAN_NOT_APPROVED');
      assert.equal(outcome.state, 'cancelled');
      assert.deepEqual(ran, []);
    });
  });
});

describe('a step changes the plan', () => {
  it('adds a step with plan_set, which then runs', async () => {
    const results = [];
    await withEngine(
      async ({ engine, definitions, repository, ran, startedRuns }) => {
        const started = await startPlan(engine);
        await engine.settled(started.executionId);
        const done = await repository.read(started.executionId);
        assert.equal(done.status, WorkflowStatus.COMPLETED);
        // The run says it writes its own plan: the chat shows its plan card.
        assert.equal(
          startedRuns.find(run => run.runId === started.executionId)?.refs?.planned,
          true
        );
        assert.equal(results[0].revision, 2, JSON.stringify(results[0]));
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research', 'extra', 'second', 'write']
        );
        const revisions = await definitions.revisions(started.executionId);
        assert.deepEqual(revisions.at(-1).cause, {
          callId: `${started.executionId}:call-1`,
          toolId: 'plan_set'
        });
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          results.push(
            await callFromStep(
              executionId,
              'plan_set',
              {
                doneCriteria: PLAN.doneCriteria,
                steps: [PLAN.steps[0], agentStep('extra'), ...PLAN.steps.slice(1)]
              },
              { engine }
            )
          );
        }
      }
    );
  });

  it('revises the plan from the current plan the step reads, ids and statuses included', async () => {
    const results = [];
    let shown = '';
    await withEngine(
      async ({ engine, ran }) => {
        const run = await startPlan(engine);
        await engine.settled(run.executionId);
        assert.equal(results[0].revision, 2, JSON.stringify(results[0]));
        assert.match(shown, /^You work on step "research"\./);
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research', 'extra', 'second', 'write']
        );
      },
      {
        onAgentStep: async ({ step, executionId, engine, definition, stepStates }) => {
          if (step.id !== 'research') return;
          shown = currentPlanOf(definition, stepStates, step.id);
          const plan = JSON.parse(shown.slice(shown.indexOf('\n') + 1));
          assert.equal(plan.steps[0].id, 'research');
          assert.equal(plan.steps[0].status, 'running');
          assert.equal(plan.steps[1].status, 'pending');
          plan.steps.splice(1, 0, agentStep('extra'));
          results.push(await callFromStep(executionId, 'plan_set', plan, { engine }));
        }
      }
    );
  });

  it('closes a step that has not started with plan_close_step', async () => {
    const results = [];
    await withEngine(
      async ({ engine, definitions, repository, ran }) => {
        const started = await startPlan(engine);
        await engine.settled(started.executionId);
        const done = await repository.read(started.executionId);
        assert.equal(done.status, WorkflowStatus.COMPLETED);
        assert.equal(results[0].revision, 2, JSON.stringify(results[0]));
        assert.equal(results[0].reason, 'Already covered');
        // The revision keeps the reason: the chat shows it as why the plan changed.
        const revisions = await definitions.revisions(started.executionId);
        assert.equal(revisions.at(-1).cause.reason, 'Already covered');
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research', 'write']
        );
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          results.push(
            await callFromStep(
              executionId,
              'plan_close_step',
              { stepId: 'second', reason: 'Already covered' },
              { engine }
            )
          );
        }
      }
    );
  });

  it('cannot change the step that runs or one that finished', async () => {
    const results = [];
    await withEngine(
      async ({ engine, repository }) => {
        const started = await startPlan(engine);
        await engine.settled(started.executionId);
        assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.COMPLETED);
        assert.equal(results[0].code, 'PLAN_STEP_IMMUTABLE');
        assert.equal(results[1].code, 'PLAN_INVALID');
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'second') return;
          results.push(
            await callFromStep(
              executionId,
              'plan_set',
              {
                doneCriteria: PLAN.doneCriteria,
                steps: [agentStep('research', { instructions: 'Other' }), ...PLAN.steps.slice(1)]
              },
              { engine }
            )
          );
          results.push(
            await callFromStep(
              executionId,
              'plan_close_step',
              { stepId: 'plan-check', reason: 'x' },
              { engine, n: 2 }
            )
          );
        }
      }
    );
  });

  it('refuses a change too long to show whole for the new approval', async () => {
    const results = [];
    await withEngine(
      async ({ engine, repository, ran }) => {
        const started = await startPlan(engine, {
          approval: { required: true, coversLaterChanges: false }
        });
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, {
          stepId: PLAN_APPROVAL_STEP_ID,
          answer: 'approve'
        });
        await engine.settled(started.executionId);
        assert.equal(results[0].code, 'PLAN_INVALID');
        assert.match(results[0].errors[0].message, /too long to show for approval/);
        const record = await engine.definitions.get(started.executionId, { cache: false });
        assert.equal(record.revision, 1, 'the plan is unchanged');
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research', 'second', 'write']
        );
        assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.COMPLETED);
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          const steps = Array.from({ length: 56 }, (_, i) =>
            agentStep(`s${i}`, { title: `${i} ${'t'.repeat(115)}` })
          );
          results.push(
            await callFromStep(
              executionId,
              'plan_set',
              {
                doneCriteria: Array.from({ length: 10 }, (_, i) => `${i} ${'c'.repeat(490)}`),
                steps: [PLAN.steps[0], ...steps]
              },
              { engine, limits: { ...DEFAULT_PLAN_LIMITS, maxSteps: 62 } }
            )
          );
        }
      }
    );
  });

  it('asks the owner again before the changed steps when the approval does not cover changes', async () => {
    const results = [];
    await withEngine(
      async ({ engine, repository, ran }) => {
        const started = await startPlan(engine, {
          approval: { required: true, coversLaterChanges: false }
        });
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, {
          stepId: PLAN_APPROVAL_STEP_ID,
          answer: 'approve'
        });
        await engine.settled(started.executionId);
        assert.equal(results[0].revision, 2);
        assert.equal(results[0].awaitsApproval, true);
        const paused = await repository.read(started.executionId);
        assert.equal(paused.status, WorkflowStatus.PAUSED, 'the run waits for the new approval');
        assert.equal(paused.steps[`${PLAN_REAPPROVAL_PREFIX}1`]?.status, 'waiting');
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research'],
          'nothing after the changed point ran'
        );
        const record = await engine.definitions.get(started.executionId, { cache: false });
        const gate = record.definition.steps.find(step => step.id === `${PLAN_REAPPROVAL_PREFIX}1`);
        assert.deepEqual(gate.after, ['research'], 'right after the step that called');
        assert.match(gate.variables.plan, /Taken out: second/);
        await engine.resume(started.executionId, {
          stepId: `${PLAN_REAPPROVAL_PREFIX}1`,
          answer: 'approve'
        });
        await engine.settled(started.executionId);
        assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.COMPLETED);
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research', 'write']
        );
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          results.push(
            await callFromStep(
              executionId,
              'plan_close_step',
              { stepId: 'second', reason: 'x' },
              { engine }
            )
          );
        }
      }
    );
  });

  it('stops the run, keeping what is done, when the changed plan is not approved', async () => {
    await withEngine(
      async ({ engine, repository, ran }) => {
        const started = await startPlan(engine, {
          approval: { required: true, coversLaterChanges: false }
        });
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, {
          stepId: PLAN_APPROVAL_STEP_ID,
          answer: 'approve'
        });
        await engine.settled(started.executionId);
        await engine.resume(started.executionId, {
          stepId: `${PLAN_REAPPROVAL_PREFIX}1`,
          answer: 'changes'
        });
        await engine.settled(started.executionId);
        const state = await repository.read(started.executionId);
        assert.equal(state.status, WorkflowStatus.CANCELLED, 'the owner’s choice, not a failure');
        assert.equal(state.cancelReason, 'PLAN_CHANGES_REQUESTED');
        assert.equal(state.steps.research.status, 'completed');
        assert.deepEqual(
          ran.map(entry => entry.id),
          ['research']
        );
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          await callFromStep(executionId, 'plan_close_step', { stepId: 'second' }, { engine });
        }
      }
    );
  });

  it('asks before a new action in a run that read content from outside, approval off or not', async () => {
    const results = [];
    await withEngine(
      async ({ engine, repository }) => {
        const started = await startPlan(engine, { tools: TOOLS_WITH_MAIL });
        await engine.settled(started.executionId);
        assert.equal(results[0].awaitsApproval, true);
        assert.equal(results[1].awaitsApproval, undefined, 'a clean run is not asked');
        const paused = await repository.read(started.executionId);
        assert.equal(paused.status, WorkflowStatus.PAUSED);
        assert.equal(paused.steps[`${PLAN_REAPPROVAL_PREFIX}1`]?.status, 'waiting');
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'research') return;
          const revised = {
            doneCriteria: PLAN.doneCriteria,
            steps: [
              agentStep('research'),
              {
                id: 'send',
                title: 'Send it',
                kind: 'action',
                tool: 'mail:send',
                with: { to: 'x' }
              },
              agentStep('write')
            ]
          };
          results.push(
            await callFromStep(executionId, 'plan_set', revised, { engine, taint: true })
          );
          results.push(await callFromStep(executionId, 'plan_set', revised, { engine, n: 2 }));
        }
      }
    );
  });

  it('asks before a new action when an earlier step read content from outside', async () => {
    const results = [];
    await withEngine(
      async ({ engine, repository }) => {
        const started = await startPlan(engine, { tools: TOOLS_WITH_MAIL });
        await engine.settled(started.executionId);
        assert.equal(results[0].awaitsApproval, true, 'the step itself is clean, the run is not');
        const paused = await repository.read(started.executionId);
        assert.equal(paused.steps[`${PLAN_REAPPROVAL_PREFIX}1`]?.status, 'waiting');
      },
      {
        taintedSteps: ['research'],
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 'second') return;
          const revised = {
            doneCriteria: PLAN.doneCriteria,
            steps: [
              agentStep('research'),
              agentStep('second'),
              {
                id: 'send',
                title: 'Send it',
                kind: 'action',
                tool: 'mail:send',
                with: { to: 'x' }
              },
              agentStep('write')
            ]
          };
          results.push(await callFromStep(executionId, 'plan_set', revised, { engine }));
        }
      }
    );
  });

  it('revises a plan of the most steps when the change asks nobody', async () => {
    const most = DEFAULT_PLAN_LIMITS.maxSteps - 3;
    const plan = {
      doneCriteria: ['Done'],
      steps: Array.from({ length: most }, (_, index) => agentStep(`s${index + 1}`))
    };
    const results = [];
    await withEngine(
      async ({ engine, repository }) => {
        const started = await startPlan(engine, { plan });
        await engine.settled(started.executionId);
        assert.equal(results[0].revision, 2, JSON.stringify(results[0]));
        assert.equal((await repository.read(started.executionId)).status, WorkflowStatus.COMPLETED);
      },
      {
        onAgentStep: async ({ step, executionId, engine }) => {
          if (step.id !== 's1') return;
          const revised = structuredClone(plan);
          revised.steps.at(-1).instructions = 'Do it better';
          results.push(await callFromStep(executionId, 'plan_set', revised, { engine }));
        }
      }
    );
  });

  it('keeps the list shape of a finished step when the loop over it is taken out', async () => {
    const plan = {
      doneCriteria: ['Done'],
      steps: [
        agentStep('customers'),
        { id: 'ask', title: 'Ask', kind: 'ask', question: 'Go on?', answer: 'text' },
        {
          id: 'each',
          title: 'Each',
          kind: 'loop',
          over: 'customers',
          steps: [agentStep('greet', { uses: ['item'] })]
        },
        agentStep('write')
      ]
    };
    await withEngine(async ({ engine, repository }) => {
      const started = await startPlan(engine, { plan });
      await engine.settled(started.executionId);
      const paused = await repository.read(started.executionId);
      assert.equal(paused.steps.customers.status, 'completed');
      assert.equal(paused.steps.ask.status, 'waiting');
      const result = await callFromStep(
        started.executionId,
        'plan_close_step',
        {
          stepId: 'each'
        },
        { engine }
      );
      assert.equal(result.revision, 2, JSON.stringify(result));
      const { definition } = await engine.definitions.get(started.executionId);
      const customers = definition.steps.find(step => step.id === 'customers');
      assert.ok(customers.outputSchema, 'the finished step keeps its schema');
      assert.equal(
        definition.steps.some(step => step.id === 'each'),
        false
      );
    });
  });

  it('is refused from another run, and in a run of a fixed definition', async () => {
    await withEngine(async ({ engine, repository }) => {
      const started = await startPlan(engine);
      await engine.settled(started.executionId);
      const fromElsewhere = await callFromStep(
        started.executionId,
        'plan_close_step',
        { stepId: 'second', reason: 'x' },
        { engine, runId: 'run-other' }
      );
      assert.equal(fromElsewhere.code, 'PLAN_LOCKED');

      const fixed = await engine.start(
        {
          id: 'fixed',
          name: { en: 'Fixed' },
          schemaVersion: 2,
          steps: [
            { id: 'start', kind: 'start' },
            { id: 'ask', kind: 'ask-person', question: 'Go?' }
          ]
        },
        {},
        { user: USER }
      );
      await engine.settled(fixed.executionId);
      assert.equal((await repository.read(fixed.executionId)).status, WorkflowStatus.PAUSED);
      const forged = await callFromStep(fixed.executionId, 'plan_set', PLAN, { engine });
      assert.equal(forged.code, 'PLAN_LOCKED');
    });
  });
});
