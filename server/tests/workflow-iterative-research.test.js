// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Research with a person in the loop, rebuilt on the new steps (#3774, slice
 * F PR 71): `iterative-research`, shipped next to `iterative-research-human`.
 *
 * - It is a version 2 workflow of the step kinds only, and the legacy file
 *   stays as it is.
 * - It runs on the new engine with a scripted model: the person starts the
 *   research with the plan or sends it back with what to change, as the
 *   legacy plan checkpoint did; the plan's topics go through a For each in
 *   repeat mode; after each round the person includes
 *   the findings or has the topic researched further, and says what is
 *   missing; the next round reads the findings and that answer; the report
 *   is written from the findings the person included.
 * - The research step searches the web with the platform's web search.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { STEP_KINDS } from '../services/workflow/v2/steps/index.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { registerStepAnswers } from '../services/workflow/v2/questions.js';

const DEFAULTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../defaults/workflows'
);
const USER = { id: 'ada', name: 'Ada', permissions: { models: ['*'] } };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const TASK = 'What do European cities do against heat in summer?';

const shipped = id => JSON.parse(fs.readFileSync(path.join(DEFAULTS, `${id}.json`), 'utf8'));

/** The interaction service, in memory, as the answer endpoint drives it. */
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

  async listPending() {
    return [...this.byId.values()].filter(entry => entry.status === 'pending');
  }

  async cancel(id) {
    return this.byId.get(id) || null;
  }

  answer(id, value) {
    const interaction = this.byId.get(id);
    interaction.status = 'answered';
    interaction.answer = { value, by: 'ada', at: new Date().toISOString(), channel: 'run_page' };
    this.emit('answered', interaction);
  }
}

/** The model: a plan of two topics, findings per topic and round, and a report. */
function scriptedModel() {
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      calls.push(spec);
      const ok = text => ({ status: 'ok', runId, text });
      if (spec.stepId === 'plan') {
        if (spec.values.feedback) {
          return ok(JSON.stringify({ topics: ['Roofs'], approach: spec.values.feedback }));
        }
        return ok(JSON.stringify({ topics: ['Shade', 'Water'], approach: 'City reports.' }));
      }
      // The second call of a step with tools and a schema restates the answer.
      if (spec.segment?.endsWith(':shape')) return ok(spec.values.answer);
      if (spec.stepId === 'investigate') {
        const round = spec.values.findings ? 2 : 1;
        return ok(
          JSON.stringify({
            summary: `${spec.values.topic}, round ${round}.`,
            keyFacts: [`${spec.values.topic} fact ${round}`],
            sources: [`https://example.org/${spec.values.topic.toLowerCase()}/${round}`]
          })
        );
      }
      if (spec.stepId === 'write')
        return ok(`# Heat\n\nFrom ${spec.values.findings.length} topics.`);
      throw new Error(`No answer for ${spec.stepId}`);
    }
  };
}

async function withEngine(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-iterative-research-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const interactions = new FakeInteractions();
  const model = scriptedModel();
  const agent = createAgentStep({ runService: model });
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
      append: () => null,
      flushRun: async () => null,
      resumeRun: async () => null,
      resumeAfterRestart: async () => null,
      getRunMeta: () => ({ principalId: 'ada', identityMode: 'clear' })
    },
    registry: () => ({ updateStatus: () => {} }),
    controller: async () => ({ startControllerRun }),
    executorFor: kind => (kind === 'agent-step' ? agent : executorFor(kind)),
    evidence: async () => null,
    interactions: async () => interactions
  });
  const unregister = registerStepAnswers(interactions, () => engine, { settleMs: 3000 });
  try {
    await fn({ engine, repository, interactions, model });
  } finally {
    unregister?.();
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

async function until(check) {
  for (let i = 0; i < 3000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

/** Wait for the next question, answer it and return it. */
async function answerNext(interactions, asked, value) {
  await until(() => interactions.raised.length > asked);
  const question = interactions.raised[asked];
  interactions.answer(question.id, value);
  return question;
}

describe('the rebuilt iterative research as shipped', () => {
  it('is a version 2 workflow of the step kinds only, next to the legacy file', () => {
    const workflow = shipped('iterative-research');
    const parsed = workflowConfigSchema.safeParse(workflow);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.equal(workflow.schemaVersion, 2);
    for (const step of workflow.steps) assert.ok(STEP_KINDS.includes(step.kind), step.kind);
    const research = workflow.steps.find(step => step.id === 'research');
    assert.equal(research.repeat.maxRounds, 3);
    assert.equal(research.items, 'steps.planning.output.items.0.topics');
    assert.equal(workflow.steps.find(step => step.id === 'planning').repeat.maxRounds, 3);
    assert.deepEqual(workflow.steps.find(step => step.id === 'investigate').tools, ['web-search']);
    assert.deepEqual(workflow.results, { report: 'steps.report.output.artifact' });

    const legacy = shipped('iterative-research-human');
    assert.equal(legacy.schemaVersion, undefined);
    assert.ok(legacy.nodes.length > 0);
  });
});

describe('iterative-research', () => {
  it('asks after each round, researches a topic again with the answer, and reports', async () => {
    await withEngine(async ({ engine, repository, interactions, model }) => {
      const started = await engine.start(
        shipped('iterative-research'),
        { task: TASK },
        { user: USER }
      );
      // The plan: start the research with it.
      const plan = await answerNext(interactions, 0, 'approve');
      assert.match(plan.prompt.message, /^Research plan for ".+" \(round 1 of at most 3\)/);
      assert.match(plan.prompt.message, /- Shade\n- Water\n/);
      assert.match(plan.prompt.message, /Approach: City reports\./);
      assert.deepEqual(
        plan.prompt.options.map(option => option.value),
        ['approve', 'revise']
      );
      // Shade, round 1: include.
      const first = await answerNext(interactions, 1, 'include');
      assert.match(first.prompt.message, /^Findings on "Shade" \(round 1 of at most 3\)/);
      assert.match(first.prompt.message, /- Shade fact 1/);
      assert.match(first.prompt.message, /- https:\/\/example\.org\/shade\/1/);
      assert.deepEqual(
        first.prompt.options.map(option => option.value),
        ['include', 'more']
      );
      // Water, round 1: research further, and say what is missing.
      await answerNext(interactions, 2, 'more');
      const missing = await answerNext(interactions, 3, 'Look at the costs.');
      assert.equal(missing.prompt.message, 'What should the next round on "Water" look at?');
      // Water, round 2: include.
      const second = await answerNext(interactions, 4, 'include');
      assert.match(second.prompt.message, /round 2 of at most 3/);

      await until(async () => (await repository.read(started.executionId))?.status === 'completed');
      await engine.settled(started.executionId);
      const state = await repository.read(started.executionId);

      const researched = model.calls.filter(
        call => call.stepId === 'investigate' && !call.segment.endsWith(':shape')
      );
      // The schema comes in a second call without tools, so the first one searches.
      const shaped = model.calls.filter(call => call.segment?.endsWith(':shape'));
      assert.equal(shaped.length, researched.length);
      for (const call of researched) assert.equal(call.schema, null);
      for (const call of shaped) {
        assert.equal(call.mode, 'structured');
        assert.ok(call.schema);
      }
      assert.deepEqual(
        researched.map(call => [call.values.topic, call.values.feedback ?? null]),
        [
          ['Shade', null],
          ['Water', null],
          ['Water', 'Look at the costs.']
        ]
      );
      // The second round reads the first round's findings, and searches the web.
      assert.equal(researched[2].values.findings.summary, 'Water, round 1.');
      for (const call of researched) assert.deepEqual(call.tools, ['web-search']);

      assert.deepEqual(
        state.steps.research.output.items.map(item => item.summary),
        ['Shade, round 1.', 'Water, round 2.']
      );
      assert.deepEqual(state.steps.research.output.rounds, [1, 2]);
      assert.equal(state.results.report.name, 'research-report.md');
      assert.equal(state.results.report.text, '# Heat\n\nFrom 2 topics.\n');
    });
  });
  it('revises the plan with what the person asks for before it researches', async () => {
    await withEngine(async ({ engine, repository, interactions, model }) => {
      const started = await engine.start(
        shipped('iterative-research'),
        { task: TASK },
        { user: USER }
      );
      await answerNext(interactions, 0, 'revise');
      const change = await answerNext(interactions, 1, 'Only green roofs.');
      assert.match(change.prompt.message, /^What should the revised plan for ".+" change\?$/);
      const revised = await answerNext(interactions, 2, 'approve');
      assert.match(revised.prompt.message, /\(round 2 of at most 3\)/);
      assert.match(revised.prompt.message, /- Roofs\n/);
      const roofs = await answerNext(interactions, 3, 'include');
      assert.match(roofs.prompt.message, /^Findings on "Roofs"/);

      await until(async () => (await repository.read(started.executionId))?.status === 'completed');
      await engine.settled(started.executionId);
      const state = await repository.read(started.executionId);

      const plans = model.calls.filter(call => call.stepId === 'plan');
      assert.equal(plans.length, 2);
      assert.equal(plans[0].values.earlier, undefined);
      assert.deepEqual(plans[1].values.earlier.topics, ['Shade', 'Water']);
      assert.equal(plans[1].values.feedback, 'Only green roofs.');
      const researched = model.calls.filter(
        call => call.stepId === 'investigate' && !call.segment.endsWith(':shape')
      );
      assert.deepEqual(
        researched.map(call => [call.values.topic, call.values.approach]),
        [['Roofs', 'Only green roofs.']]
      );
      assert.equal(state.status, 'completed');
      assert.equal(state.results.report.text, '# Heat\n\nFrom 1 topics.\n');
    });
  });
});
