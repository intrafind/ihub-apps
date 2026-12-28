// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A For each whose server dies in the middle of the list (#3788 PR 5, #3777):
 *
 * - The body writes a result for every line of the input, one line at a
 *   time. The server dies when the third item's write has started
 *   (`workflow-item-step-started@3`): its state `running` and its `tool/call`
 *   are on disk.
 * - The next start does not run that write again and does not run the first
 *   two items again: the run needs attention for the third item's call.
 * - "Run again" runs the third item's write once more, then the fourth and
 *   fifth; the execution completes with five results in input order.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CASE_TIMEOUT_MS, SETUP_TIMEOUT_MS, startStack, until } from './harness.mjs';

const KILL_POINT = 'workflow-item-step-started';
const WORKFLOW_ID = 'fault-for-each';

/** Start with five lines; For each adds one to a counter per line, collected in order. */
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'For each', de: 'Für jedes Element' },
  description: { en: 'A fault test workflow.', de: 'Ein Workflow der Fehlertests.' },
  version: '1.0.0',
  schemaVersion: 2,
  enabled: true,
  steps: [
    { id: 'start', kind: 'start', inputs: { lines: { type: 'lines', required: true } } },
    {
      id: 'each',
      kind: 'for-each',
      items: 'input.lines',
      collect: 'steps.note.output.result.key'
    },
    {
      id: 'note',
      kind: 'action',
      parent: 'each',
      action: 'e2e-counter:e2e_counter_write',
      with: { key: { ref: 'item' } }
    }
  ],
  results: { notes: 'steps.each.output.items' }
};

/** Confirm the AI-use notice for the signed-in caller, as the start dialog would. */
async function acknowledgeAiUse(api) {
  const read = await api.get('/api/eu-ai-act/acknowledgements/me');
  if (read.status !== 200) return;
  const { enabled, acknowledged, requiredVersion, textHash } = read.body;
  if (!enabled || acknowledged) return;
  await api.post('/api/eu-ai-act/acknowledgements/me', { version: requiredVersion, textHash });
}

/** The `tool/call` records of the body step on the run's journal on disk. */
const itemCalls = (stack, runId) =>
  stack
    .journal(runId)
    .filter(event => event.type === 'tool/call' && event.data?.name === 'note')
    .map(event => event.data.callId);

describe('a For each whose server dies in the middle of the list', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  before(
    async () => {
      stack = await startStack({
        seed: { features: { workflows: true } },
        killPoint: `${KILL_POINT}@3`
      });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  after(async () => {
    await stack?.stop();
  });

  test(
    'goes on after the finished items; the item in flight needs attention and runs again once',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      const admin = await stack.api();
      const saved = await admin.post('/api/workflows', WORKFLOW);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      await acknowledgeAiUse(admin);
      const started = admin.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
        initialData: { lines: 'one\ntwo\nthree\nfour\nfive' }
      });
      await stack.waitKilledAt(KILL_POINT);
      const response = await started.catch(() => null);
      let runId = response?.body?.executionId ?? null;
      if (!runId) {
        const dir = path.join(stack.contentsPath, 'data', 'workflow-step-states');
        const [file] = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
        runId = file?.replace(/__\d{8}\.json$/, '') ?? null;
      }
      assert.ok(runId, 'the run was stored');
      assert.deepEqual(itemCalls(stack, runId), [
        'each.1.note.1',
        'each.2.note.1',
        'each.3.note.1'
      ]);

      await stack.restart();
      const owner = await stack.api();
      let run = null;
      await until(
        async () => {
          run = await owner.get(`/api/runs/${encodeURIComponent(runId)}`);
          return run.status === 200 && run.body.state === 'needs_attention';
        },
        { what: 'the run to need attention', detail: () => JSON.stringify(run?.body) }
      );
      const [card] = run.body.attention;
      assert.equal(card.callId, 'each.3.note.1');
      assert.deepEqual(
        itemCalls(stack, runId),
        ['each.1.note.1', 'each.2.note.1', 'each.3.note.1'],
        'nothing ran again'
      );

      const again = await owner.post(`/api/runs/${encodeURIComponent(runId)}/_run-again`, {
        callId: card.callId
      });
      assert.equal(again.status, 202, JSON.stringify(again.body));
      let ended = null;
      await until(
        async () => {
          ended = await owner.get(`/api/workflows/executions/${encodeURIComponent(runId)}`);
          return ended.body?.status === 'completed';
        },
        { what: 'the execution to complete', detail: () => JSON.stringify(ended?.body) }
      );
      assert.deepEqual(ended.body.results.notes, ['one', 'two', 'three', 'four', 'five']);
      for (const line of ended.body.results.notes) {
        assert.equal(stack.counter.count(line), 1, `the action ran once for ${line}`);
      }
      assert.deepEqual(itemCalls(stack, runId), [
        'each.1.note.1',
        'each.2.note.1',
        'each.3.note.1',
        'each.3.note.2',
        'each.4.note.1',
        'each.5.note.1'
      ]);
    }
  );
});
