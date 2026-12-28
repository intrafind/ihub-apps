// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run view of the new workflow steps (#3774): what the server sends for
 * it. The progress row and failed-items list of a For each come from the plan
 * (`v2/plan.js`), and which steps a chat lists is the server's call
 * (`chatStepOf`, `chatVisible`), never the client's by node type.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ITEM_LABEL_CHARS,
  MAX_PLAN_FAILED_ITEMS,
  isChatVisibleStep,
  itemLabelOf,
  loopProgressOf,
  planOf
} from '../services/workflow/v2/plan.js';
import { buildReplayStepsFromState, chatStepOf } from '../services/workflow/chatBridge.js';
import { buildWorkflowSteps } from '../../shared/run/runActivity.js';

/** Start, Find documents, a For each with one Extract, then a report. */
const DEFINITION = {
  id: 'claims',
  name: { en: 'Claims', de: 'Aussagen' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    { id: 'find', kind: 'find-documents', source: 'ifinder', queries: [{ ref: 'inputs.topic' }] },
    { id: 'each', kind: 'for-each', items: 'steps.find.output.documents', onItemError: 'skip' },
    {
      id: 'extract',
      kind: 'extract',
      parent: 'each',
      title: { en: 'Read the claims', de: 'Aussagen lesen' },
      documents: 'item',
      instructions: 'Find the claims',
      schema: { type: 'object' }
    },
    { id: 'report', kind: 'write-result', name: 'report.md', template: 'x' }
  ]
};

const RECORD = { revision: 1, definitionHash: 'sha256:abc', definition: DEFINITION };
const STEPS_BY_ID = new Map(DEFINITION.steps.map(step => [step.id, step]));

/** A running For each over `total` items: `done` finished, `failed` of them failed, `running` more. */
function runningEntry({ total, done, failed, running = 0, waiting = 0, cut }) {
  const items = {};
  let index = 0;
  for (let i = 0; i < done - failed; i += 1, index += 1) {
    items[String(index)] = { status: 'completed', steps: {} };
  }
  for (let i = 0; i < failed; i += 1, index += 1) {
    items[String(index)] = {
      status: 'failed',
      step: 'extract',
      label: `Document ${index + 1}`,
      error: { code: 'STEP_INPUT_INVALID', message: `no text in ${index + 1}` }
    };
  }
  for (let i = 0; i < running; i += 1, index += 1) items[String(index)] = { status: 'running' };
  for (let i = 0; i < waiting; i += 1, index += 1) items[String(index)] = { status: 'waiting' };
  return { status: 'running', total, ...(cut ? { cut } : {}), items };
}

describe('the plan of a For each over 240 documents', () => {
  it('sends one progress row and the failed items, not a row per item', () => {
    const plan = planOf(RECORD, {
      steps: {
        start: { status: 'completed' },
        find: { status: 'completed' },
        each: runningEntry({ total: 240, done: 180, failed: 3, running: 2, waiting: 1, cut: 10 })
      }
    });
    assert.equal(plan.steps.length, DEFINITION.steps.length);
    const each = plan.steps.find(step => step.id === 'each');
    assert.deepEqual(each.progress, {
      total: 240,
      done: 180,
      failed: 3,
      running: 2,
      waiting: 1,
      skipped: 10
    });
    assert.deepEqual(each.failedItems[0], {
      number: 178,
      label: 'Document 178',
      step: 'extract',
      stepTitle: 'Read the claims',
      code: 'STEP_INPUT_INVALID',
      message: 'no text in 178'
    });
    assert.deepEqual(
      each.failedItems.map(item => item.number),
      [178, 179, 180]
    );
    assert.equal(each.failedItemsMore, 0);
    // The body step carries no progress of its own.
    assert.equal(plan.steps.find(step => step.id === 'extract').progress, undefined);
  });

  it('titles the failed step in the language of the reader', () => {
    const result = loopProgressOf(
      runningEntry({ total: 5, done: 1, failed: 1 }),
      STEPS_BY_ID,
      'de'
    );
    assert.equal(result.failedItems[0].stepTitle, 'Aussagen lesen');
  });

  it(`lists at most ${MAX_PLAN_FAILED_ITEMS} failed items and counts the rest`, () => {
    const result = loopProgressOf(
      runningEntry({ total: 240, done: 150, failed: 150 }),
      STEPS_BY_ID,
      'en'
    );
    assert.equal(result.progress.failed, 150);
    assert.equal(result.failedItems.length, MAX_PLAN_FAILED_ITEMS);
    assert.equal(result.failedItemsMore, 50);
    assert.equal(result.failedItems[0].number, 1);
  });

  it('reads an ended For each from its output', () => {
    const result = loopProgressOf(
      {
        status: 'completed',
        output: {
          items: [],
          count: { total: 250, processed: 240, failed: 1, skipped: 10 },
          failed: [
            {
              item: { id: 'd7', title: 'Statement of the city' },
              index: 6,
              step: 'extract',
              error: { code: 'STEP_FAILED', message: 'The model did not answer' }
            }
          ]
        }
      },
      STEPS_BY_ID,
      'en'
    );
    assert.deepEqual(result.progress, {
      total: 240,
      done: 240,
      failed: 1,
      running: 0,
      waiting: 0,
      skipped: 10
    });
    assert.equal(result.failedItems[0].number, 7);
    assert.equal(result.failedItems[0].label, 'Statement of the city');
  });

  it('has no progress before the For each listed its items', () => {
    assert.equal(loopProgressOf(undefined, STEPS_BY_ID), null);
    assert.equal(loopProgressOf({ status: 'pending' }, STEPS_BY_ID), null);
    const each = planOf(RECORD, { steps: {} }).steps.find(step => step.id === 'each');
    assert.equal(each.progress, undefined);
  });

  it('cuts a long error message', () => {
    const entry = runningEntry({ total: 1, done: 1, failed: 1 });
    entry.items['0'].error.message = 'x'.repeat(2000);
    const result = loopProgressOf(entry, STEPS_BY_ID);
    assert.equal(result.failedItems[0].message.length, 500);
  });
});

describe('a For each that repeats one item until it holds', () => {
  // "Checked task" on k3s01: round 3 of at most 6 showed as "0 of 1 done",
  // with both body steps "running".
  const record = {
    revision: 1,
    definitionHash: 'h',
    definition: {
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'rounds', kind: 'for-each', items: 'input.task', repeat: { maxRounds: 6 } },
        { id: 'work', kind: 'agent-step', parent: 'rounds' },
        { id: 'review', kind: 'agent-step', parent: 'rounds' }
      ]
    }
  };
  const state = {
    steps: {
      start: { status: 'completed' },
      rounds: {
        status: 'running',
        total: 1,
        items: { 0: { status: 'running', round: 3, steps: { work: { status: 'running' } } } }
      }
    }
  };

  it('says the round and shows each body step with its own status', () => {
    const plan = planOf(record, state);
    const byId = id => plan.steps.find(step => step.id === id);
    assert.equal(byId('rounds').progress.round, 3);
    assert.equal(byId('rounds').progress.maxRounds, 6);
    assert.equal(byId('work').status, 'running');
    assert.equal(byId('review').status, 'pending');
  });

  it('keeps the For each status for its body steps over many items', () => {
    const many = structuredClone(state);
    many.steps.rounds.total = 2;
    const plan = planOf(record, many);
    assert.equal(plan.steps.find(step => step.id === 'review').status, 'running');
    assert.equal(plan.steps.find(step => step.id === 'rounds').progress.round, undefined);
  });
});

describe('the label of an item', () => {
  it('takes a short text, a number or the first naming field', () => {
    assert.equal(itemLabelOf('  a   claim\nhere '), 'a claim here');
    assert.equal(itemLabelOf(42), '42');
    assert.equal(itemLabelOf({ id: 'd1', title: 'Report 2024' }), 'Report 2024');
    assert.equal(itemLabelOf({ fileName: 'a.pdf', id: 'd1' }), 'a.pdf');
    assert.equal(itemLabelOf({ id: 'd1' }), 'd1');
  });

  it('is null when nothing names the item', () => {
    assert.equal(itemLabelOf(null), null);
    assert.equal(itemLabelOf([1, 2]), null);
    assert.equal(itemLabelOf({ text: 'long body' }), null);
    assert.equal(itemLabelOf('   '), null);
  });

  it(`is at most ${MAX_ITEM_LABEL_CHARS} characters`, () => {
    const label = itemLabelOf('y'.repeat(500));
    assert.equal(label.length, MAX_ITEM_LABEL_CHARS);
    assert.ok(label.endsWith('…'));
  });
});

describe('the steps a chat shows, decided by the server', () => {
  it('a version 2 workflow hides its Start only', () => {
    assert.equal(isChatVisibleStep({ kind: 'start' }), false);
    assert.equal(isChatVisibleStep({ kind: 'for-each' }), true);
    const plan = planOf(RECORD, { steps: {} });
    assert.deepEqual(
      plan.steps.map(step => [step.id, step.chatVisible]),
      [
        ['start', false],
        ['find', true],
        ['each', true],
        ['extract', true],
        ['report', true]
      ]
    );
    assert.deepEqual(chatStepOf(DEFINITION, 'extract', 'de'), {
      nodeName: 'Aussagen lesen',
      nodeType: 'extract',
      chatVisible: true
    });
    assert.equal(chatStepOf(DEFINITION, 'start').chatVisible, false);
    assert.equal(chatStepOf(DEFINITION, 'missing'), null);
  });

  it('an old workflow hides its start and end nodes and a node its admin hid', () => {
    const legacy = {
      id: 'old',
      nodes: [
        { id: 'start', type: 'start', name: { en: 'Start' } },
        { id: 'ask', type: 'agent', name: { en: 'Ask', de: 'Fragen' } },
        { id: 'quiet', type: 'agent', name: 'Quiet', config: { chatVisible: false } },
        { id: 'end', type: 'end', name: 'Done' }
      ]
    };
    assert.deepEqual(chatStepOf(legacy, 'ask', 'de'), {
      nodeName: 'Fragen',
      nodeType: 'agent',
      chatVisible: true
    });
    assert.equal(chatStepOf(legacy, 'start').chatVisible, false);
    assert.equal(chatStepOf(legacy, 'end').chatVisible, false);
    assert.deepEqual(chatStepOf(legacy, 'quiet'), {
      nodeName: 'Quiet',
      nodeType: 'agent',
      chatVisible: false,
      hiddenByAdmin: true
    });
  });

  it('a chat that reconnects gets the visible steps only, for both engines', () => {
    const replay = buildReplayStepsFromState(
      {
        executionId: 'e1',
        completedNodes: ['start', 'find'],
        currentNodes: ['each']
      },
      DEFINITION,
      'en'
    );
    assert.deepEqual(replay, [
      {
        nodeId: 'find',
        nodeName: 'Find documents',
        nodeType: 'find-documents',
        chatVisible: true,
        status: 'completed',
        executionId: 'e1'
      },
      {
        nodeId: 'each',
        nodeName: 'For each',
        nodeType: 'for-each',
        chatVisible: true,
        status: 'running',
        executionId: 'e1'
      }
    ]);
  });
});

describe('the chat step list of a step that reports its progress', () => {
  const entry = (nodeId, nodeName, status) => ({
    kind: 'progress/node',
    nodeId,
    nodeName,
    nodeType: 'for-each',
    status,
    progress: { workflowName: 'Claims', chatVisible: true }
  });

  it('keeps one row per step id however often it reports', () => {
    const progress = [entry('find', 'Find documents', 'running')];
    progress.push(entry('find', 'Find documents', 'completed'));
    progress.push(entry('each', 'For each', 'running'));
    for (let done = 1; done <= 240; done += 1) {
      progress.push(entry('each', `For each: ${done} of 240 done`, 'running'));
    }
    progress.push(entry('each', 'For each', 'completed'));
    const steps = buildWorkflowSteps({ progress });
    assert.deepEqual(
      steps.map(step => [step.nodeId, step.nodeName, step.status]),
      [
        ['find', 'Find documents', 'completed'],
        ['each', 'For each', 'completed']
      ]
    );
  });

  it('moves a step that starts again to the end, so the running one is last', () => {
    const steps = buildWorkflowSteps({
      progress: [
        entry('thinker', 'Thinker', 'running'),
        entry('thinker', 'Thinker', 'completed'),
        entry('check', 'Check', 'running'),
        entry('check', 'Check', 'completed'),
        // A legacy cycle: the same node starts again in round 2.
        entry('thinker', 'Thinker', 'running')
      ]
    });
    assert.deepEqual(
      steps.map(step => [step.nodeId, step.status]),
      [
        ['check', 'completed'],
        ['thinker', 'running']
      ]
    );
  });

  it('still appends a step without an id, as the old engine sends them', () => {
    const steps = buildWorkflowSteps({
      progress: [
        { kind: 'progress/node', nodeName: 'Document 1', status: 'running' },
        { kind: 'progress/node', nodeName: 'Document 2', status: 'running' }
      ]
    });
    assert.deepEqual(
      steps.map(step => [step.nodeName, step.status]),
      [
        ['Document 1', 'completed'],
        ['Document 2', 'running']
      ]
    );
  });
});
