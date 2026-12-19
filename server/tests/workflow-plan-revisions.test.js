// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whole-plan revisions of a run that writes its own plan (#3788): each change
 * is one create-only revision naming the call that caused it; a repeated call
 * returns the same revision; an invalid change, a change over a limit and a
 * change of a started step store nothing; a change that lost the race answers
 * `VERSION_CONFLICT`; a reader rolls the definition forward to a revision
 * ahead of it; and the engine runs the new plan from its next step.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager, WorkflowStatus } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import {
  DefinitionStore,
  MAX_REASON_CHARS,
  WORKFLOW_DEFINITIONS_NAMESPACE,
  WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
  executionIdOfRevisionKey,
  revisionKeyOf
} from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { diffPlan, startedStatusOf } from '../services/workflow/v2/planAmend.js';
import {
  DEFAULT_PLAN_LIMITS,
  PLAN_LIMIT_CEILINGS,
  planLimits
} from '../services/workflow/v2/planLimits.js';
import { platformConfigSchema } from '../validators/platformConfigSchema.js';

const OWNER = 'ada';
const USER = { id: OWNER, name: 'Ada' };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

const START = { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } };
const write = (id, template, extra = {}) => ({
  id,
  kind: 'write-result',
  name: `${id}.md`,
  template,
  ...extra
});

/** A plan of a start and a report. */
const PLAN = Object.freeze({
  id: 'plan',
  name: { en: 'Plan' },
  schemaVersion: 2,
  steps: [START, write('report', 'first')]
});

async function withStorage(fn) {
  const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-plan-rev-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  try {
    await fn(provider);
  } finally {
    await provider.shutdown();
    await fsp.rm(baseDir, { recursive: true, force: true });
  }
}

/** The code a promise is refused with. */
async function codeOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  return null;
}

async function revisionKeys(provider, executionId) {
  const page = await provider.documents.list(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, {
    prefix: `${executionId}__`,
    includeData: false
  });
  return page.items.map(item => item.key);
}

describe('plan revisions', () => {
  it('stores revision 1 for a planned run and none for a locked one', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('locked-1', PLAN, { ownerId: OWNER });
      await store.create('planned-1', PLAN, { ownerId: OWNER, locked: false });
      assert.deepEqual(await revisionKeys(provider, 'locked-1'), []);
      assert.deepEqual(await revisionKeys(provider, 'planned-1'), ['planned-1__0001']);
      const [first] = await store.revisions('planned-1');
      assert.equal(first.revision, 1);
      assert.equal(first.cause, null);
      const doc = await provider.documents.get(
        WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
        revisionKeyOf('planned-1', 1)
      );
      assert.equal(doc.ownerId, OWNER, 'filed under the owner');
      assert.equal(executionIdOfRevisionKey('planned-1__0001'), 'planned-1');
    });
  });

  it('refuses any change of a locked definition with PLAN_LOCKED', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('locked-1', PLAN, { ownerId: OWNER });
      const code = await codeOf(
        store.amend('locked-1', { steps: [START] }, { cause: { callId: 'c1' } })
      );
      assert.equal(code, 'PLAN_LOCKED');
      assert.equal((await store.get('locked-1')).revision, 1);
    });
  });

  it('keeps why the agent changed the plan, cut to its length', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      await store.amend(
        'run-1',
        { steps: [START, write('report', 'first'), write('extra', 'more')] },
        { cause: { callId: 'call-1', toolId: 'plan_set', reason: '  Found a second source.  ' } }
      );
      assert.deepEqual((await store.revision('run-1', 2)).cause, {
        callId: 'call-1',
        toolId: 'plan_set',
        reason: 'Found a second source.'
      });
      await store.amend(
        'run-1',
        { steps: [START, write('report', 'first')] },
        { cause: { callId: 'call-2', toolId: 'plan_close_step', reason: 'x'.repeat(900) } }
      );
      assert.equal((await store.revision('run-1', 3)).cause.reason.length, MAX_REASON_CHARS);
    });
  });

  it('stores each change as the next revision naming its call, and a repeat as the same one', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const plan = { steps: [START, write('report', 'first'), write('extra', 'more')] };
      const cause = { callId: 'call-7', toolId: 'plan_set' };
      const first = await store.amend('run-1', plan, { cause, expectedRevision: 1 });
      assert.equal(first.revision, 2);
      assert.equal(first.repeated, false);
      assert.deepEqual(first.changes, {
        added: ['extra'],
        changed: [],
        removed: [],
        kept: ['start', 'report']
      });
      const record = await store.get('run-1');
      assert.equal(record.revision, 2);
      assert.deepEqual(
        record.definition.steps.map(step => step.id),
        ['start', 'report', 'extra']
      );
      assert.equal(record.definition.id, 'plan', 'the rest of the definition stays');

      const again = await store.amend('run-1', plan, { cause, expectedRevision: 1 });
      assert.equal(again.revision, 2);
      assert.equal(again.repeated, true);
      assert.deepEqual(await revisionKeys(provider, 'run-1'), ['run-1__0001', 'run-1__0002']);

      const stored = await store.revision('run-1', 2);
      assert.deepEqual(stored.cause, { callId: 'call-7', toolId: 'plan_set' });
      assert.equal(stored.definitionHash, record.definitionHash);

      const same = await store.amend('run-1', plan, { cause: { callId: 'call-8' } });
      assert.equal(same.unchanged, true);
      assert.equal(same.revision, 2);
      assert.equal((await revisionKeys(provider, 'run-1')).length, 2, 'nothing stored');
    });
  });

  it('answers VERSION_CONFLICT for a plan written against an old revision', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      await store.amend(
        'run-1',
        { steps: [START, write('report', 'b')] },
        {
          cause: { callId: 'c1' }
        }
      );
      const error = await store
        .amend(
          'run-1',
          { steps: [START, write('report', 'c')] },
          {
            cause: { callId: 'c2' },
            expectedRevision: 1
          }
        )
        .catch(caught => caught);
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.equal(error.details.revision, 2);
    });
  });

  it('refuses an invalid plan with PLAN_INVALID and a pointer per problem, storing nothing', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const error = await store
        .amend(
          'run-1',
          {
            steps: [START, { id: 'x', kind: 'write-result' }, write('y', 't', { after: ['nope'] })]
          },
          { cause: { callId: 'c1' } }
        )
        .catch(caught => caught);
      assert.equal(error.code, 'PLAN_INVALID');
      assert.equal(error.status, 400);
      const problems = error.details.issues;
      assert.ok(problems.length >= 2);
      assert.ok(problems.every(problem => problem.pointer.startsWith('/steps/')));
      assert.equal((await store.get('run-1')).revision, 1);
      assert.equal((await revisionKeys(provider, 'run-1')).length, 1);
    });
  });

  it('refuses a plan over each limit with PLAN_LIMIT_REACHED', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const limits = { ...DEFAULT_PLAN_LIMITS, maxSteps: 3, maxRevisions: 3 };
      const loop = (extra = {}) => ({
        id: 'each',
        kind: 'for-each',
        items: 'input.topic',
        ...extra
      });
      const body = write('item', 'x', { parent: 'each' });
      const cases = [
        [{ steps: [START, write('a', 'a'), write('b', 'b'), write('c', 'c')] }, 'maxSteps', limits],
        [{ steps: [START, loop(), body] }, 'maxDepth', { ...limits, maxDepth: 1 }],
        [{ steps: [START, loop({ limit: 300 }), body] }, 'maxForEachItems', limits],
        [{ steps: [START, loop({ parallel: 6 }), body] }, 'maxForEachWidth', limits]
      ];
      for (const [plan, limit, given] of cases) {
        const error = await store
          .amend('run-1', plan, { cause: { callId: `c-${limit}` }, limits: given })
          .catch(caught => caught);
        assert.equal(error.code, 'PLAN_LIMIT_REACHED', limit);
        assert.equal(error.details.limit, limit);
      }
      assert.equal((await revisionKeys(provider, 'run-1')).length, 1, 'nothing stored');

      // A For each without a limit gets maxForEachItems.
      const filled = await store.amend(
        'run-1',
        { steps: [START, loop(), body] },
        {
          cause: { callId: 'c-fill' },
          limits
        }
      );
      const each = filled.record.definition.steps.find(step => step.id === 'each');
      assert.equal(each.limit, limits.maxForEachItems);

      await store.amend(
        'run-1',
        { steps: [START, write('r', 'r')] },
        {
          cause: { callId: 'c-3' },
          limits
        }
      );
      const error = await store
        .amend('run-1', { steps: [START, write('r', 'r2')] }, { cause: { callId: 'c-4' }, limits })
        .catch(caught => caught);
      assert.equal(error.code, 'PLAN_LIMIT_REACHED');
      assert.equal(error.details.limit, 'maxRevisions');
    });
  });

  it('keeps started steps: changing or removing one is PLAN_STEP_IMMUTABLE', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      const loop = { id: 'each', kind: 'for-each', items: 'input.topic', limit: 5 };
      const workflow = {
        ...PLAN,
        steps: [START, write('report', 'first'), loop, write('item', 'x', { parent: 'each' })]
      };
      await store.create('run-1', workflow, { ownerId: OWNER, locked: false });
      const stepStates = {
        start: { status: 'completed' },
        report: { status: 'completed' },
        each: { status: 'running' }
      };
      const cause = id => ({ callId: id });
      const changed = await store
        .amend(
          'run-1',
          {
            steps: [START, write('report', 'other'), loop, write('item', 'x', { parent: 'each' })]
          },
          { cause: cause('c1'), stepStates }
        )
        .catch(caught => caught);
      assert.equal(changed.code, 'PLAN_STEP_IMMUTABLE');
      assert.deepEqual(changed.details.steps, [
        { id: 'report', status: 'completed', change: 'changed' }
      ]);

      const removedBody = await store
        .amend(
          'run-1',
          {
            steps: [START, write('report', 'first'), loop, write('item2', 'y', { parent: 'each' })]
          },
          {
            cause: cause('c2'),
            stepStates
          }
        )
        .catch(caught => caught);
      assert.equal(removedBody.code, 'PLAN_STEP_IMMUTABLE', 'a body step has its loop status');
      assert.deepEqual(
        removedBody.details.steps.map(entry => [entry.id, entry.change]),
        [
          ['item', 'removed'],
          ['item2', 'added']
        ]
      );

      // A new body step under the running For each would run for some items only.
      const addedBody = await store
        .amend(
          'run-1',
          {
            steps: [
              START,
              write('report', 'first'),
              loop,
              write('item', 'x', { parent: 'each' }),
              write('cite', 'c', { parent: 'each' })
            ]
          },
          { cause: cause('c2b'), stepStates }
        )
        .catch(caught => caught);
      assert.equal(addedBody.code, 'PLAN_STEP_IMMUTABLE');
      assert.deepEqual(addedBody.details.steps, [
        { id: 'cite', status: 'running', change: 'added' }
      ]);

      // Unchanged started steps and a new open step: allowed.
      const ok = await store.amend(
        'run-1',
        {
          steps: [
            START,
            write('report', 'first'),
            loop,
            write('item', 'x', { parent: 'each' }),
            write('summary', 'done')
          ]
        },
        { cause: cause('c3'), stepStates }
      );
      assert.equal(ok.revision, 2);
      assert.deepEqual(ok.changes.added, ['summary']);
    });
  });

  it('moves an open step under a started For each only as a refused change', () => {
    const loop = { id: 'each', kind: 'for-each', items: 'input.topic', limit: 5 };
    const before = [loop, write('item', 'x', { parent: 'each' }), write('later', 'y')];
    const after = [
      loop,
      write('item', 'x', { parent: 'each' }),
      write('later', 'y', { parent: 'each' })
    ];
    const diff = diffPlan(before, after, { each: { status: 'completed' } });
    assert.deepEqual(diff.immutable, [{ id: 'later', status: 'completed', change: 'changed' }]);
    // Under a For each that has not started, new and moved steps are allowed.
    assert.deepEqual(diffPlan(before, after, {}).immutable, []);
  });

  it('checks the first plan of a planned run as a revision: limits and filled-in defaults', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      const loop = { id: 'each', kind: 'for-each', items: 'input.topic' };
      const body = write('item', 'x', { parent: 'each' });
      const limits = { ...DEFAULT_PLAN_LIMITS, maxSteps: 3 };
      const tooLong = {
        ...PLAN,
        steps: [START, write('a', 'a'), write('b', 'b'), write('c', 'c')]
      };
      const refused = await codeOf(store.create('run-big', tooLong, { locked: false, limits }));
      assert.equal(refused, 'PLAN_LIMIT_REACHED');
      // A locked definition is the workflow as it is: no plan limits.
      await store.create('run-locked', tooLong, { limits });

      await store.create('run-1', { ...PLAN, steps: [START, loop, body] }, { locked: false });
      const first = await store.get('run-1');
      const each = first.definition.steps.find(step => step.id === 'each');
      assert.equal(each.limit, DEFAULT_PLAN_LIMITS.maxForEachItems, 'the default is in revision 1');
      // Sent again unchanged while the For each runs: nothing it started changes.
      const again = await store.amend(
        'run-1',
        { steps: [START, loop, body] },
        { cause: { callId: 'c1' }, stepStates: { each: { status: 'running' } } }
      );
      assert.equal(again.unchanged, true, 'nothing changes, nothing is stored');
      assert.equal(again.revision, 1);
    });
  });

  it('diffs a step the schema fills defaults into as unchanged', () => {
    const before = [{ id: 'each', kind: 'for-each', items: 'input.topic', limit: 5 }];
    const after = structuredClone(before);
    const diff = diffPlan(before, after, { each: { status: 'completed' } });
    assert.deepEqual(diff.kept, ['each']);
    assert.deepEqual(diff.immutable, []);
  });

  it('gives ordered revisions to parallel changes in one process', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          store.amend(
            'run-1',
            { steps: [START, write('report', `v${index}`)] },
            {
              cause: { callId: `c${index}` }
            }
          )
        )
      );
      assert.deepEqual(
        results.map(result => result.revision).sort((a, b) => a - b),
        [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      );
      const revisions = await store.revisions('run-1');
      assert.deepEqual(
        revisions.map(entry => entry.revision),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      );
    });
  });

  it('answers VERSION_CONFLICT when another writer took the revision number, and stores nothing', async () => {
    await withStorage(async provider => {
      const seed = new DefinitionStore({ documents: () => provider.documents });
      await seed.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      // A stalled writer: between its checks and its create, another process
      // stores revision 2.
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop !== 'put') return Reflect.get(target, prop).bind?.(target) ?? target[prop];
          return async (ns, key, data, opts) => {
            if (ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE && key === 'run-1__0002') {
              await target.put(
                ns,
                key,
                { ...data, cause: { callId: 'other' } },
                {
                  ownerId: OWNER,
                  etag: null
                }
              );
            }
            return target.put(ns, key, data, opts);
          };
        }
      });
      const stalled = new DefinitionStore({ documents: () => documents });
      const error = await stalled
        .amend('run-1', { steps: [START, write('report', 'mine')] }, { cause: { callId: 'mine' } })
        .catch(caught => caught);
      assert.equal(error.code, 'VERSION_CONFLICT');
      const doc = await provider.documents.get(
        WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
        'run-1__0002'
      );
      assert.equal(doc.data.cause.callId, 'other', 'the first create won');
    });
  });

  it('rolls the definition forward to a revision ahead of it, and removes revisions with it', async () => {
    await withStorage(async provider => {
      const first = new DefinitionStore({ documents: () => provider.documents });
      await first.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      await first.amend(
        'run-1',
        { steps: [START, write('report', 'two')] },
        {
          cause: { callId: 'c2' }
        }
      );
      // A process stopped after storing revision 3 and before the definition.
      const two = await first.revision('run-1', 2);
      const steps = [START, write('report', 'three')];
      await provider.documents.put(
        WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
        revisionKeyOf('run-1', 3),
        {
          ...two,
          revision: 3,
          definitionHash: 'sha256:three',
          definition: { ...two.definition, steps },
          cause: { callId: 'c3', toolId: null }
        },
        { ownerId: OWNER, etag: null }
      );

      // The restart: a new process reads the definition.
      const second = new DefinitionStore({ documents: () => provider.documents });
      const record = await second.get('run-1');
      assert.equal(record.revision, 3);
      assert.equal(record.definition.steps[1].template, 'three');
      const doc = await provider.documents.get(WORKFLOW_DEFINITIONS_NAMESPACE, 'run-1');
      assert.equal(doc.data.revision, 3, 'the record was written forward');
      assert.equal(doc.ownerId, OWNER);

      assert.equal(await second.remove('run-1'), true);
      assert.deepEqual(await revisionKeys(provider, 'run-1'), []);
    });
  });

  it('never lets a late writer put an older plan over a newer one', async () => {
    await withStorage(async provider => {
      const seed = new DefinitionStore({ documents: () => provider.documents });
      await seed.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      // Writer A stores revision 2, then stalls before its definition write;
      // writer B rolls forward to 2 and stores revision 3 meanwhile.
      let other = null;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop !== 'put') return Reflect.get(target, prop).bind?.(target) ?? target[prop];
          return async (ns, key, data, opts) => {
            if (ns === WORKFLOW_DEFINITIONS_NAMESPACE && data.revision === 2 && !other) {
              other = new DefinitionStore({ documents: () => provider.documents });
              await other.amend(
                'run-1',
                { steps: [START, write('report', 'three')] },
                { cause: { callId: 'b' } }
              );
            }
            return target.put(ns, key, data, opts);
          };
        }
      });
      const late = new DefinitionStore({ documents: () => documents });
      const result = await late.amend(
        'run-1',
        { steps: [START, write('report', 'two')] },
        { cause: { callId: 'a' } }
      );
      assert.equal(result.revision, 2, 'the change of A is stored as revision 2');
      const doc = await provider.documents.get(WORKFLOW_DEFINITIONS_NAMESPACE, 'run-1');
      assert.equal(doc.data.revision, 3, 'revision 3 stays the definition');
      assert.equal((await late.get('run-1')).revision, 3, 'A does not keep the older plan');
    });
  });

  it('answers a replay of an unchanged call the same, also after a later change', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const same = { steps: [START, write('report', 'first')] };
      const first = await store.amend('run-1', same, { cause: { callId: 'same' } });
      assert.equal(first.unchanged, true);
      await store.amend(
        'run-1',
        { steps: [START, write('report', 'two')] },
        { cause: { callId: 'c2' } }
      );
      const replay = await store.amend('run-1', same, { cause: { callId: 'same' } });
      assert.equal(replay.repeated, true);
      assert.equal(replay.revision, 1);
      assert.equal((await store.get('run-1')).definition.steps[1].template, 'two');
    });
  });

  it('never keeps an older plan cached when a later writer came after its write', async () => {
    await withStorage(async provider => {
      const seed = new DefinitionStore({ documents: () => provider.documents });
      await seed.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      let other = null;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop !== 'put') return Reflect.get(target, prop).bind?.(target) ?? target[prop];
          return async (ns, key, data, opts) => {
            const stored = await target.put(ns, key, data, opts);
            // A's write lands; B stores revision 3 before A's call returns.
            if (ns === WORKFLOW_DEFINITIONS_NAMESPACE && data.revision === 2 && !other) {
              other = new DefinitionStore({ documents: () => provider.documents });
              await other.amend(
                'run-1',
                { steps: [START, write('report', 'three')] },
                { cause: { callId: 'b' } }
              );
            }
            return stored;
          };
        }
      });
      const late = new DefinitionStore({ documents: () => documents });
      await late.amend(
        'run-1',
        { steps: [START, write('report', 'two')] },
        { cause: { callId: 'a' } }
      );
      assert.equal((await late.get('run-1')).revision, 3);
    });
  });

  it('keeps the receipts of unchanged calls when the record rolls forward', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      const same = { steps: [START, write('report', 'first')] };
      await store.amend('run-1', same, { cause: { callId: 'same' } });
      // A change stored its revision 2 and stopped before its definition write.
      const one = await store.revision('run-1', 1);
      await provider.documents.put(
        WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
        revisionKeyOf('run-1', 2),
        {
          ...one,
          revision: 2,
          definitionHash: 'sha256:two',
          definition: { ...one.definition, steps: [START, write('report', 'two')] },
          cause: { callId: 'c2', toolId: null }
        },
        { ownerId: OWNER, etag: null }
      );
      const fresh = new DefinitionStore({ documents: () => provider.documents });
      assert.equal((await fresh.get('run-1')).revision, 2);
      const replay = await fresh.amend('run-1', same, { cause: { callId: 'same' } });
      assert.equal(replay.repeated, true);
      assert.deepEqual(await revisionKeys(provider, 'run-1'), ['run-1__0001', 'run-1__0002']);
    });
  });

  it('checks an unchanged call again when another writer changed the plan before its receipt', async () => {
    await withStorage(async provider => {
      const seed = new DefinitionStore({ documents: () => provider.documents });
      await seed.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      let other = null;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop !== 'put') return Reflect.get(target, prop).bind?.(target) ?? target[prop];
          return async (ns, key, data, opts) => {
            if (ns === WORKFLOW_DEFINITIONS_NAMESPACE && data.unchangedCalls && !other) {
              other = new DefinitionStore({ documents: () => provider.documents });
              await other.amend(
                'run-1',
                { steps: [START, write('report', 'two')] },
                { cause: { callId: 'b' } }
              );
            }
            return target.put(ns, key, data, opts);
          };
        }
      });
      const store = new DefinitionStore({ documents: () => documents });
      const result = await store.amend(
        'run-1',
        { steps: [START, write('report', 'first')] },
        { cause: { callId: 'same' } }
      );
      // Against revision 2 the plan is a change: it is stored as revision 3.
      assert.equal(result.unchanged, false);
      assert.equal(result.revision, 3);
    });
  });

  it('keeps the limit a For each had when a resent plan leaves it out', async () => {
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      const loop = { id: 'each', kind: 'for-each', items: 'input.topic' };
      const plan = { ...PLAN, steps: [START, loop, write('item', 'x', { parent: 'each' })] };
      await store.create('run-1', plan, { ownerId: OWNER, locked: false });
      const lower = { ...DEFAULT_PLAN_LIMITS, maxForEachItems: 150 };
      const again = await store.amend(
        'run-1',
        { steps: plan.steps },
        { cause: { callId: 'again' }, limits: { ...lower, maxForEachItems: 250 } }
      );
      assert.equal(again.unchanged, true, 'a higher default changes nothing');
      const each = (await store.get('run-1')).definition.steps.find(step => step.id === 'each');
      assert.equal(each.limit, DEFAULT_PLAN_LIMITS.maxForEachItems);
    });
  });

  it('takes back the definition when its first revision cannot be stored', async () => {
    await withStorage(async provider => {
      let fail = true;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop !== 'put') return Reflect.get(target, prop).bind?.(target) ?? target[prop];
          return async (ns, key, data, opts) => {
            if (ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE && fail) {
              fail = false;
              throw new Error('storage unreachable');
            }
            return target.put(ns, key, data, opts);
          };
        }
      });
      const store = new DefinitionStore({ documents: () => documents });
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }), {
        message: 'storage unreachable'
      });
      const record = await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      assert.equal(record.revision, 1, 'the start can be tried again');
      assert.deepEqual(await revisionKeys(provider, 'run-1'), ['run-1__0001']);
    });
  });

  it('starts again when neither the first revision nor the take-back could be stored', async () => {
    await withStorage(async provider => {
      let failing = true;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop === 'put') {
            return async (ns, key, data, opts) => {
              if (ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE && failing) {
                throw new Error('storage unreachable');
              }
              return target.put(ns, key, data, opts);
            };
          }
          if (prop === 'delete') {
            return async (...args) => {
              if (failing) throw new Error('storage unreachable');
              return target.delete(...args);
            };
          }
          return Reflect.get(target, prop).bind?.(target) ?? target[prop];
        }
      });
      let clock = Date.now();
      const store = new DefinitionStore({ documents: () => documents, now: () => clock });
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }), {
        message: 'storage unreachable'
      });
      failing = false;
      // A start still on its way is left alone.
      assert.equal(
        await codeOf(store.create('run-1', PLAN, { ownerId: OWNER, locked: false })),
        'CONFLICT'
      );
      clock += 2 * 60 * 1000;
      const record = await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      assert.equal(record.revision, 1);
      assert.deepEqual(await revisionKeys(provider, 'run-1'), ['run-1__0001']);
      // A complete definition is still protected.
      assert.equal(
        await codeOf(store.create('run-1', PLAN, { ownerId: OWNER, locked: false })),
        'CONFLICT'
      );
    });
  });

  it('keeps a stalled start from storing its first revision once a retry cleared it', async () => {
    await withStorage(async provider => {
      // The first start stores its definition, then stalls before its first
      // revision; the retry stalls just before it deletes that definition.
      const gates = {};
      const gate = name =>
        new Promise(resolve => {
          gates[name] = resolve;
        });
      const reached = async name => {
        while (!gates[name]) await new Promise(resolve => setImmediate(resolve));
      };
      let firstRevisionWrites = 0;
      let definitionDeletes = 0;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop === 'put') {
            return async (ns, key, data, opts) => {
              if (
                ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE &&
                !data.abandoned &&
                firstRevisionWrites++ === 0
              ) {
                await gate('first');
              }
              return target.put(ns, key, data, opts);
            };
          }
          if (prop === 'delete') {
            return async (ns, ...rest) => {
              if (ns === WORKFLOW_DEFINITIONS_NAMESPACE && definitionDeletes++ === 0) {
                await gate('retry');
              }
              return target.delete(ns, ...rest);
            };
          }
          return Reflect.get(target, prop).bind?.(target) ?? target[prop];
        }
      });
      let clock = Date.now();
      const store = new DefinitionStore({ documents: () => documents, now: () => clock });
      const first = store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      first.catch(() => {});
      await reached('first');
      clock += 2 * 60 * 1000;
      const retry = store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      await reached('retry');
      // The stalled start goes on between the retry's check and its delete:
      // its first revision is refused.
      gates.first();
      await assert.rejects(first);
      gates.retry();
      const record = await retry;
      assert.equal(record.revision, 1);
      const definition = await provider.documents.get(WORKFLOW_DEFINITIONS_NAMESPACE, 'run-1');
      assert.equal(definition.data.createdAt, record.createdAt);
      assert.deepEqual(await revisionKeys(provider, 'run-1'), ['run-1__0001']);
      const revisions = await store.revisions('run-1');
      assert.equal(revisions.length, 1);
      assert.equal(revisions[0].definitionHash, record.definitionHash);
    });
  });

  it('finishes a clear that stopped before it deleted the definition', async () => {
    await withStorage(async provider => {
      let failRevision = true;
      let failDelete = true;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop === 'put') {
            return async (ns, key, data, opts) => {
              if (
                ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE &&
                !data.abandoned &&
                failRevision
              ) {
                throw new Error('storage unreachable');
              }
              return target.put(ns, key, data, opts);
            };
          }
          if (prop === 'delete') {
            return async (...args) => {
              if (failDelete) throw new Error('storage unreachable');
              return target.delete(...args);
            };
          }
          return Reflect.get(target, prop).bind?.(target) ?? target[prop];
        }
      });
      let clock = Date.now();
      const store = new DefinitionStore({ documents: () => documents, now: () => clock });
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }));
      failRevision = false;
      clock += 2 * 60 * 1000;
      // The clear marks the first revision's place, then cannot delete.
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }), {
        message: 'storage unreachable'
      });
      failDelete = false;
      const record = await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      assert.equal(record.revision, 1);
      assert.equal((await store.revisions('run-1')).length, 1);
    });
  });

  it('recovers when a retry stopped after it cleared a start but before its own first revision', async () => {
    await withStorage(async provider => {
      let failFirstRevision = true;
      let failMarkerReplace = false;
      // Which deletes of a definition fail, counted from 1.
      let failingDeletes = new Set([1]);
      let deletes = 0;
      const documents = new Proxy(provider.documents, {
        get(target, prop) {
          if (prop === 'put') {
            return async (ns, key, data, opts) => {
              if (ns === WORKFLOW_DEFINITION_REVISIONS_NAMESPACE && !data.abandoned) {
                if (failFirstRevision) throw new Error('storage unreachable');
                if (failMarkerReplace && typeof opts?.etag === 'string') {
                  throw new Error('storage unreachable');
                }
              }
              return target.put(ns, key, data, opts);
            };
          }
          if (prop === 'delete') {
            return async (ns, ...rest) => {
              if (ns === WORKFLOW_DEFINITIONS_NAMESPACE && failingDeletes.has(++deletes)) {
                throw new Error('storage unreachable');
              }
              return target.delete(ns, ...rest);
            };
          }
          return Reflect.get(target, prop).bind?.(target) ?? target[prop];
        }
      });
      let clock = Date.now();
      const store = new DefinitionStore({ documents: () => documents, now: () => clock });
      // The first start stores neither its first revision nor its take-back.
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }));
      // A retry clears it (delete 2), stores its own definition, then can
      // neither replace the marker nor take back its definition (delete 3).
      failFirstRevision = false;
      failMarkerReplace = true;
      failingDeletes = new Set([1, 3]);
      clock += 2 * 60 * 1000;
      await assert.rejects(store.create('run-1', PLAN, { ownerId: OWNER, locked: false }), {
        message: 'storage unreachable'
      });
      assert.equal(deletes, 3);
      // A later retry recovers once that definition is left behind too.
      failMarkerReplace = false;
      clock += 2 * 60 * 1000;
      const record = await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      assert.equal(record.revision, 1);
      const revisions = await store.revisions('run-1');
      assert.equal(revisions.length, 1);
      assert.equal(revisions[0].definitionHash, record.definitionHash);
    });
  });

  it('takes no first revision for a cleared one when it was stored in time', async () => {
    await withStorage(async provider => {
      let clock = Date.now();
      const store = new DefinitionStore({ documents: () => provider.documents, now: () => clock });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      clock += 2 * 60 * 1000;
      assert.equal(
        await codeOf(store.create('run-1', PLAN, { ownerId: OWNER, locked: false })),
        'CONFLICT'
      );
      assert.equal((await store.revisions('run-1')).length, 1);
    });
  });

  it('counts a For each that waits to go on with finished items as started', () => {
    const loop = { id: 'each', kind: 'for-each', items: 'input.topic', limit: 5 };
    const before = [loop, write('item', 'x', { parent: 'each' })];
    const after = [loop, write('item', 'changed', { parent: 'each' })];
    const resumed = { each: { status: 'pending', items: { 0: { status: 'completed' } } } };
    assert.equal(startedStatusOf(resumed.each), 'started');
    assert.equal(startedStatusOf({ status: 'pending' }), 'pending');
    assert.deepEqual(diffPlan(before, after, resumed).immutable, [
      { id: 'item', status: 'started', change: 'changed' }
    ]);
  });
});

describe('the engine runs a changed plan', () => {
  it('runs a step added while the run waits, and keeps the result of a finished step', async () => {
    await withStorage(async provider => {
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
        executorFor: kind =>
          kind === 'ask-person'
            ? async ({ step }) => ({ wait: { question: step.question } })
            : executorFor(kind),
        evidence: async () => {}
      });
      const ask = { id: 'ask', kind: 'ask-person', question: 'Go on?' };
      const workflow = {
        id: 'planned',
        name: { en: 'Planned' },
        schemaVersion: 2,
        steps: [
          START,
          write('first', 'one {{topic}}', { variables: { topic: 'input.topic' } }),
          ask
        ]
      };
      const started = await engine.start(workflow, { topic: 'tea' }, { user: USER, planned: true });
      await engine.settled(started.executionId);
      const paused = await repository.read(started.executionId);
      assert.equal(paused.status, WorkflowStatus.PAUSED);

      const result = await definitions.amend(
        started.executionId,
        {
          steps: [
            ...workflow.steps,
            write('second', 'two {{answer}}', {
              after: ['ask'],
              variables: { answer: 'steps.ask.output.answer' }
            })
          ],
          results: { text: 'steps.second.output.artifact.text' }
        },
        { cause: { callId: 'c1', toolId: 'plan_set' }, stepStates: paused.steps }
      );
      assert.equal(result.revision, 2);

      await engine.resume(started.executionId, { stepId: 'ask', answer: 'yes' });
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);
      assert.equal(done.status, WorkflowStatus.COMPLETED);
      assert.equal(done.steps.first.output.artifact.text, 'one tea');
      assert.equal(done.results.text, 'two yes');
    });
  });
});

describe('plan limits', () => {
  it('reads platform.workflows.plan within 1 and each ceiling', () => {
    assert.deepEqual(planLimits({}), DEFAULT_PLAN_LIMITS);
    assert.deepEqual(
      planLimits({ workflows: { plan: { maxSteps: 500, maxRevisions: 0, maxDepth: 1 } } }),
      { ...DEFAULT_PLAN_LIMITS, maxSteps: PLAN_LIMIT_CEILINGS.maxSteps, maxDepth: 1 }
    );
  });

  it('cannot be configured above a ceiling', () => {
    for (const [key, ceiling] of Object.entries(PLAN_LIMIT_CEILINGS)) {
      const over = platformConfigSchema.safeParse({ workflows: { plan: { [key]: ceiling + 1 } } });
      assert.equal(over.success, false, key);
      const at = platformConfigSchema.safeParse({ workflows: { plan: { [key]: ceiling } } });
      assert.equal(at.success, true, `${key} at its ceiling`);
    }
  });
});

describe('plan change metric', () => {
  it('counts each change by outcome, with the closed label only', async () => {
    const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
    const counted = [];
    const instrument = name => ({
      add: (value, labels) => name === 'ihub.workflow.plan.amends' && counted.push(labels),
      record: () => {}
    });
    initializeMetrics({
      getMeter: () => ({
        createHistogram: instrument,
        createCounter: instrument,
        createUpDownCounter: instrument,
        createObservableGauge: () => ({ addCallback: () => {} })
      })
    });
    await withStorage(async provider => {
      const store = new DefinitionStore({ documents: () => provider.documents });
      await store.create('run-1', PLAN, { ownerId: OWNER, locked: false });
      await store.create('locked-1', PLAN, { ownerId: OWNER });
      const secret = { steps: [START, write('report', 'Secret supplier list')] };
      await store.amend('run-1', secret, { cause: { callId: 'c1' } });
      await store.amend('run-1', secret, { cause: { callId: 'c1' } });
      await store.amend('run-1', secret, { cause: { callId: 'c2' } });
      await store.amend('locked-1', secret, { cause: { callId: 'c3' } }).catch(() => {});
      await store.amend('run-1', { steps: [] }, { cause: { callId: 'c4' } }).catch(() => {});
    });
    assert.deepEqual(
      counted.map(labels => labels['ihub.plan.outcome']),
      ['stored', 'repeated', 'unchanged', 'locked', 'invalid']
    );
    const allowed = new Set(METRIC_LABEL_KEYS);
    for (const labels of counted) {
      for (const key of Object.keys(labels)) assert.ok(allowed.has(key), key);
      assert.doesNotMatch(JSON.stringify(labels), /Secret|supplier|c1/);
    }
  });
});
