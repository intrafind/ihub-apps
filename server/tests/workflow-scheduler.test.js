// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The derived order of the new workflow engine (#3788 PR 3,
 * `services/workflow/v2/scheduler.js`): a step waits for the Start step, the steps it reads,
 * the steps its `after` names and the Branch whose arm it is in; a step in
 * an arm that was not taken, or that reads a skipped step, is skipped; a step
 * that only waits for a skipped one still runs. The stored definition has no
 * edges and no `assign`.
 *
 * Run: node --test server/tests/workflow-scheduler.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  allSettled,
  dependencyMapOf,
  readySteps,
  skippedSteps
} from '../services/workflow/v2/scheduler.js';
import { definitionOf } from '../services/workflow/v2/DefinitionStore.js';
import { recoverSteps } from '../services/workflow/v2/engine.js';

const done = output => ({ status: 'completed', output });

/** Listed out of order on purpose: `summary` comes first but reads both others. */
const OUT_OF_ORDER = {
  id: 'ordered',
  schemaVersion: 2,
  steps: [
    {
      id: 'summary',
      kind: 'write-result',
      name: 's.md',
      template: '{{a}} {{b}}',
      variables: { a: 'steps.find.output.text', b: 'steps.extra.output.text' }
    },
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    { id: 'find', kind: 'find-documents', queries: ['input.topic'] },
    { id: 'extra', kind: 'find-documents', queries: ['input.topic'], after: ['find'] }
  ]
};

/** A Branch with one step in each arm, a reader of the true arm and a join after both. */
const BRANCHING = {
  id: 'branching',
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: {} },
    {
      id: 'route',
      kind: 'branch',
      when: { op: 'eq', left: 'input.mode', right: 'deep' },
      ifTrue: ['deep'],
      ifFalse: ['quick']
    },
    { id: 'deep', kind: 'find-documents', queries: ['input.mode'] },
    { id: 'quick', kind: 'find-documents', queries: ['input.mode'] },
    {
      id: 'reader',
      kind: 'write-result',
      name: 'r.md',
      template: '{{x}}',
      variables: { x: 'steps.deep.output.text' }
    },
    {
      id: 'join',
      kind: 'write-result',
      name: 'j.md',
      template: 'done',
      variables: {},
      after: ['deep', 'quick']
    }
  ]
};

describe('the order of the steps is derived from the references', () => {
  it('a step waits for what it reads and for its after list, not for its place in the list', () => {
    const deps = dependencyMapOf(OUT_OF_ORDER);
    assert.deepEqual([...deps.get('summary').all].sort(), ['extra', 'find', 'start']);
    assert.deepEqual([...deps.get('summary').reads].sort(), ['extra', 'find']);
    assert.deepEqual([...deps.get('extra').all].sort(), ['find', 'start']);
    assert.deepEqual([...deps.get('start').all], [], 'the Start step waits for nothing');
    assert.deepEqual([...deps.get('extra').reads], [], 'after orders and reads nothing');

    assert.deepEqual(readySteps(OUT_OF_ORDER, {}), ['start']);
    let steps = { start: done({ topic: 'x' }) };
    assert.deepEqual(readySteps(OUT_OF_ORDER, steps), ['find']);
    steps = { ...steps, find: done({ text: 'a' }) };
    assert.deepEqual(readySteps(OUT_OF_ORDER, steps), ['extra']);
    steps = { ...steps, extra: done({ text: 'b' }) };
    assert.deepEqual(readySteps(OUT_OF_ORDER, steps), ['summary']);
    assert.equal(allSettled(OUT_OF_ORDER, steps), false);
    steps = { ...steps, summary: done({}) };
    assert.deepEqual(readySteps(OUT_OF_ORDER, steps), []);
    assert.equal(allSettled(OUT_OF_ORDER, steps), true);
  });

  it('nothing is ready while a step it depends on runs, waits, failed or is unknown', () => {
    for (const status of ['running', 'waiting', 'failed', 'unknown']) {
      const steps = { start: done({}), find: { status } };
      assert.deepEqual(readySteps(OUT_OF_ORDER, steps), [], status);
    }
  });

  it('the stored definition has no edges and no assign', () => {
    const stored = definitionOf({ ...BRANCHING, edges: [{ from: 'a' }], assign: { x: 1 } });
    assert.equal('edges' in stored, false);
    assert.equal('assign' in stored, false);
    for (const step of stored.steps) assert.equal('assign' in step, false);
  });
});

describe('a For each waits for what its body reads', () => {
  it('runs after a top-level step that only its body step reads', () => {
    const definition = {
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'each', kind: 'for-each', items: 'input.lines' },
        {
          id: 'note',
          kind: 'agent-step',
          parent: 'each',
          variables: { s: { ref: 'steps.summary.output.text' } }
        },
        { id: 'summary', kind: 'agent-step', instructions: 'Sum up' }
      ]
    };
    const deps = dependencyMapOf(definition);
    assert.ok(deps.get('each').all.has('summary'));
    assert.deepEqual(readySteps(definition, { start: { status: 'completed' } }), ['summary']);
  });
});

describe('skipped steps', () => {
  it('the arm a Branch did not take is skipped, with its readers; the join after both runs', () => {
    let steps = { start: done({ mode: 'deep' }) };
    assert.deepEqual(readySteps(BRANCHING, steps), ['route']);
    assert.deepEqual(skippedSteps(BRANCHING, steps), []);

    steps = { ...steps, route: done({ arm: 'ifFalse' }) };
    assert.deepEqual(skippedSteps(BRANCHING, steps), ['deep', 'reader']);
    for (const id of ['deep', 'reader']) steps[id] = { status: 'skipped' };
    assert.deepEqual(readySteps(BRANCHING, steps), ['quick']);
    steps.quick = done({ text: 'q' });
    assert.deepEqual(readySteps(BRANCHING, steps), ['join']);
  });

  it('the true arm runs and the false arm is skipped', () => {
    const steps = { start: done({}), route: done({ arm: 'ifTrue' }) };
    assert.deepEqual(skippedSteps(BRANCHING, steps), ['quick']);
  });

  it('a step that reads both arms runs with the arm taken; one that reads a single arm does not', () => {
    const joining = {
      ...BRANCHING,
      steps: [
        ...BRANCHING.steps,
        {
          id: 'merge',
          kind: 'write-result',
          name: 'm.md',
          template: '{{a}}{{b}}',
          variables: { a: 'steps.deep.output.text', b: 'steps.quick.output.text' }
        }
      ]
    };
    const steps = {
      start: done({ mode: 'x' }),
      route: done({ arm: 'ifFalse' }),
      deep: { status: 'skipped' },
      reader: { status: 'skipped' }
    };
    assert.deepEqual(skippedSteps(joining, steps), []);
    assert.deepEqual(readySteps(joining, steps), ['quick']);
    steps.quick = done({ text: 'q' });
    assert.ok(readySteps(joining, steps).includes('merge'));
    // Neither arm ran: nothing to read.
    const none = { start: done({}), route: { status: 'skipped' } };
    assert.ok(skippedSteps(joining, none).includes('merge'));
  });

  it('a Branch that was skipped skips both of its arms', () => {
    const steps = { start: done({}), route: { status: 'skipped' } };
    assert.deepEqual(skippedSteps(BRANCHING, steps), ['deep', 'quick', 'reader']);
  });
});

describe('steps found running when an execution is taken up', () => {
  it('a step that changes nothing runs again; one that may change something gets the status unknown', () => {
    const send = { id: 'send', kind: 'action', action: 'mail:send', with: {} };
    const definition = { ...OUT_OF_ORDER, steps: [...OUT_OF_ORDER.steps, send] };
    const { steps, unknown, repeated } = recoverSteps(definition, {
      start: done({}),
      find: { status: 'running', startedAt: 't' },
      summary: { status: 'running', callId: 'summary.1', attempt: 1, startedAt: 't' },
      send: { status: 'running', callId: 'send.1', attempt: 1, startedAt: 't' }
    });
    assert.deepEqual(steps.find, { status: 'pending' });
    assert.deepEqual(steps.summary, { status: 'pending', attempt: 1 });
    assert.equal(steps.send.status, 'unknown');
    assert.equal(steps.send.callId, 'send.1');
    assert.deepEqual(unknown, [
      {
        kind: 'unknown_outcome',
        callId: 'send.1',
        toolId: 'workflow-step.action',
        action: 'send'
      }
    ]);
    assert.deepEqual(
      repeated.map(({ step, callId }) => [step.id, callId]),
      [['summary', 'summary.1']]
    );
  });
});
