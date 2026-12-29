// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Run a shipped version 2 workflow on the new engine over scratch storage,
 * with stand-in executors for the model steps and an in-memory interaction
 * service that the test answers, as the answer endpoint would.
 *
 * @module tests/helpers/shippedStepsRun
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../../services/workflow/StateManager.js';
import { startControllerRun } from '../../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../../services/workflow/v2/engine.js';
import { DefinitionStore } from '../../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../../services/workflow/v2/stepState.js';
import { executorFor } from '../../services/workflow/v2/steps/executors.js';
import { registerStepAnswers } from '../../services/workflow/v2/questions.js';

const DEFAULTS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../defaults/workflows'
);

/** The person the runs act for. */
export const PERSON = Object.freeze({ id: 'ada', name: 'Ada', permissions: { models: ['*'] } });

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** A shipped workflow as `server/defaults/workflows/` holds it. */
export function shipped(id) {
  return JSON.parse(fs.readFileSync(path.join(DEFAULTS, `${id}.json`), 'utf8'));
}

/** The interaction service, in memory. */
export class FakeInteractions extends EventEmitter {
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
    // The answer to a text to approve: the decision with the text.
    const review = value && typeof value === 'object' && 'decision' in value;
    interaction.answer = {
      ...(review ? { value: value.decision, data: { text: value.text } } : { value }),
      by: 'ada',
      at: new Date().toISOString(),
      channel: 'run_page'
    };
    this.emit('answered', interaction);
  }
}

/** Wait until `check` holds. */
export async function until(check) {
  for (let i = 0; i < 3000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

/**
 * Start a workflow and drive it to its end.
 *
 * @param {Object} params
 * @param {Object} params.workflow
 * @param {Object} params.startData
 * @param {Object<string, Function>} params.executors - Stand-ins by step kind.
 * @param {Array<unknown|Function>} [params.answers] - The answers to the questions, in the order
 *   they are asked; a function gets the question's prompt and returns the answer.
 * @param {Function} [params.loadText] - Loads an on-demand document (`createTextLoader`).
 * @returns {Promise<{state: Object, questions: Object[]}>}
 */
export async function runToEnd({ workflow, startData, executors, answers = [], loadText }) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-shipped-steps-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const interactions = new FakeInteractions();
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
    executorFor: kind => (Object.hasOwn(executors, kind) ? executors[kind] : executorFor(kind)),
    evidence: async () => null,
    interactions: async () => interactions,
    ...(loadText ? { loadText } : {})
  });
  const unregister = registerStepAnswers(interactions, () => engine, { settleMs: 3000 });
  try {
    const started = await engine.start(workflow, startData, { user: PERSON });
    for (const [index, value] of answers.entries()) {
      await until(() => interactions.raised.length > index);
      const { id, prompt } = interactions.raised[index];
      interactions.answer(id, typeof value === 'function' ? value(prompt) : value);
    }
    await until(async () =>
      ['completed', 'failed'].includes((await repository.read(started.executionId))?.status)
    );
    await engine.settled(started.executionId);
    return { state: await repository.read(started.executionId), questions: interactions.raised };
  } finally {
    unregister?.();
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}
