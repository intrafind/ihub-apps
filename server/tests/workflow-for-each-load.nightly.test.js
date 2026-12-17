// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Load of For each (#3788 PR 5): a For each over 200 documents, four at a
 * time, with an Extract stand-in that answers after a few milliseconds. The
 * event loop stays responsive and the heap does not grow with the list: the
 * items are one execution, and their state one entry of its step state.
 *
 * Nightly: it runs for some seconds and measures. It prints its numbers.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';

const ITEMS = 200;
const PARALLEL = 4;
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

describe('For each under load', () => {
  it(`goes through ${ITEMS} documents ${PARALLEL} at a time with a responsive event loop and a flat heap`, async () => {
    const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-load-'));
    const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
    await provider.initialize();
    try {
      const docs = Array.from({ length: ITEMS }, (_, i) => ({
        id: `d${i}`,
        title: `Document ${i}`,
        text: `Text of document ${i}. `.repeat(20)
      }));
      let calls = 0;
      const executors = {
        'find-documents': async () => ({ output: { documents: docs } }),
        extract: async ({ scope }) => {
          calls += 1;
          await new Promise(resolve => setTimeout(resolve, 5));
          return {
            output: {
              records: [{ document: { id: scope.item.id }, data: { claims: 1 } }],
              coverage: { documents: 1, read: 1 },
              tainted: true
            }
          };
        }
      };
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
        ledger: { startRun: async () => {}, endRun: () => {}, append: () => {} },
        registry: () => ({ updateStatus: () => {} }),
        controller: async () => ({ startControllerRun }),
        executorFor: kind => executors[kind] ?? executorFor(kind),
        evidence: async () => {}
      });
      const workflow = {
        id: 'load',
        name: { en: 'Load' },
        schemaVersion: 2,
        steps: [
          { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
          {
            id: 'find',
            kind: 'find-documents',
            source: 'ifinder',
            queries: [{ ref: 'input.topic' }]
          },
          {
            id: 'each',
            kind: 'for-each',
            items: 'steps.find.output.documents',
            parallel: PARALLEL,
            collect: 'steps.extract.output.records'
          },
          {
            id: 'extract',
            kind: 'extract',
            parent: 'each',
            documents: 'item',
            instructions: 'Count the claims',
            schema: { type: 'object' }
          }
        ],
        results: { records: 'steps.each.output.items' }
      };

      global.gc?.();
      const heapBefore = process.memoryUsage().heapUsed;
      const delay = monitorEventLoopDelay({ resolution: 10 });
      delay.enable();
      const startedAt = Date.now();
      const started = await engine.start(workflow, { topic: 'claims' }, { user: { id: 'ada' } });
      await engine.settled(started.executionId);
      const seconds = (Date.now() - startedAt) / 1000;
      delay.disable();
      global.gc?.();
      const heapAfter = process.memoryUsage().heapUsed;

      const state = await repository.read(started.executionId);
      assert.equal(state.status, WorkflowStatus.COMPLETED, JSON.stringify(state.errors));
      assert.equal(calls, ITEMS);
      assert.equal(state.results.records.length, ITEMS);

      const p99 = delay.percentile(99) / 1e6;
      const max = delay.max / 1e6;
      const grownMb = (heapAfter - heapBefore) / 1024 / 1024;
      console.log(
        `For each load: ${ITEMS} items, parallel ${PARALLEL}, ${seconds.toFixed(1)} s, ` +
          `event-loop delay p99 ${p99.toFixed(1)} ms, max ${max.toFixed(1)} ms, heap ${grownMb.toFixed(1)} MB`
      );
      assert.ok(p99 < 100, `event-loop delay p99 ${p99} ms`);
      assert.ok(grownMb < 64, `heap grew ${grownMb} MB`);
    } finally {
      await provider.shutdown();
      await fsp.rm(baseDir, { recursive: true, force: true });
    }
  });
});
