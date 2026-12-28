// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A step of a version 2 workflow that may change something, in flight when
 * its server dies (#3788, #3777): the kill-table row "write step started, no
 * result" of the new workflow engine.
 *
 * - The server dies right after the step's start was on disk (its state
 *   `running`, its `tool/call` on the ledger) and before the step ran
 *   (`workflow-write-step-started`).
 * - The next start picks the execution's job up and does not run the step
 *   again: the run ends as needs attention, and the run names the step's call.
 *   An admin who is not the owner gets no choice; the owner does.
 * - "Run again" runs the step once more under a new call id, and the
 *   execution completes: the counter was written once.
 * - A step that changes nothing outside the run (a written result) runs again
 *   by itself, and the run completes without a person (#4657).
 *
 * The workflow is saved through the API by the admin, who also runs it: the
 * admin is the run's owner here.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CASE_TIMEOUT_MS, SETUP_TIMEOUT_MS, startStack, until } from './harness.mjs';

const KILL_POINT = 'workflow-write-step-started';
const WORKFLOW_ID = 'fault-write-step';

/** Start, then an action that adds one to a counter: the write step. */
const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Write step', de: 'Schreibschritt' },
  description: { en: 'A fault test workflow.', de: 'Ein Workflow der Fehlertests.' },
  version: '1.0.0',
  schemaVersion: 2,
  enabled: true,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'report',
      kind: 'action',
      action: 'e2e-counter:e2e_counter_write',
      with: { key: { ref: 'input.topic' } }
    }
  ],
  results: { count: 'steps.report.output.result.count' }
};

/** The same with a result written from the input: nothing outside the run changes. */
const REPEATABLE = {
  ...WORKFLOW,
  id: 'fault-repeatable-step',
  steps: [
    WORKFLOW.steps[0],
    {
      id: 'report',
      kind: 'write-result',
      name: 'report.md',
      template: '# {{topic}}',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { text: 'steps.report.output.artifact.text' }
};

/** Confirm the AI-use notice for the signed-in caller, as the start dialog would. */
async function acknowledgeAiUse(api) {
  const read = await api.get('/api/eu-ai-act/acknowledgements/me');
  if (read.status !== 200) return;
  const { enabled, acknowledged, requiredVersion, textHash } = read.body;
  if (!enabled || acknowledged) return;
  await api.post('/api/eu-ai-act/acknowledgements/me', { version: requiredVersion, textHash });
}

/** The `tool/call` records of the step on the run's journal on disk. */
const stepCalls = (stack, runId) =>
  stack
    .journal(runId)
    .filter(event => event.type === 'tool/call' && event.data?.name === 'report')
    .map(event => event.data.callId);

/** Wait until the server died at the kill point; returns the id of the run it left. */
async function runKilledAt(stack, started) {
  await stack.waitKilledAt(KILL_POINT);
  const response = await started.catch(() => null);
  // The answer to the start may or may not have left before the server died:
  // the run is then found by the state of its steps on disk.
  let runId = response?.body?.executionId ?? null;
  if (!runId) {
    const dir = path.join(stack.contentsPath, 'data', 'workflow-step-states');
    const [file] = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    runId = file?.replace(/__\d{8}\.json$/, '') ?? null;
  }
  assert.ok(runId, 'the run was stored');
  return runId;
}

describe('a write step of a version 2 workflow whose server dies', () => {
  /** @type {Awaited<ReturnType<typeof startStack>>} */
  let stack;

  beforeEach(
    async () => {
      stack = await startStack({ seed: { features: { workflows: true } }, killPoint: KILL_POINT });
    },
    { timeout: SETUP_TIMEOUT_MS }
  );
  afterEach(async () => {
    await stack?.stop();
  });

  test(
    'is not run again by the server; the run needs attention, and Run again runs it once more',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      const admin = await stack.api();
      const saved = await admin.post('/api/workflows', WORKFLOW);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      await acknowledgeAiUse(admin);
      const started = admin.post(`/api/workflows/${WORKFLOW_ID}/execute`, {
        initialData: { topic: 'Faults' }
      });
      const runId = await runKilledAt(stack, started);
      assert.deepEqual(stepCalls(stack, runId), ['report.1'], 'the start was on disk');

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
      assert.equal(card.callId, 'report.1');
      assert.deepEqual(
        card.actions.map(action => action.id),
        ['leaveAsIs', 'runAgain']
      );
      assert.deepEqual(stepCalls(stack, runId), ['report.1'], 'the server did not run it again');
      const execution = await owner.get(`/api/workflows/executions/${encodeURIComponent(runId)}`);
      assert.equal(execution.body.status, 'failed');
      assert.equal(execution.body.needsAttention, true);
      assert.equal(execution.body.steps.report.status, 'unknown');

      const again = await owner.post(`/api/runs/${encodeURIComponent(runId)}/_run-again`, {
        callId: card.callId
      });
      assert.equal(again.status, 202, JSON.stringify(again.body));
      assert.equal(again.body.runId, runId, 'the same run goes on');
      let ended = null;
      await until(
        async () => {
          ended = await owner.get(`/api/workflows/executions/${encodeURIComponent(runId)}`);
          return ended.body?.status === 'completed';
        },
        { what: 'the execution to complete', detail: () => JSON.stringify(ended?.body) }
      );
      assert.equal(ended.body.results.count, 1);
      assert.equal(stack.counter.count('Faults'), 1, 'the action ran once');
      assert.deepEqual(stepCalls(stack, runId), ['report.1', 'report.2'], 'run again once');
      const second = await owner.post(`/api/runs/${encodeURIComponent(runId)}/_run-again`, {
        callId: card.callId
      });
      assert.equal(second.status, 409, JSON.stringify(second.body));
    }
  );

  test(
    'runs again by itself when it changes nothing outside the run; the run does not fail',
    { timeout: CASE_TIMEOUT_MS },
    async () => {
      const admin = await stack.api();
      const saved = await admin.post('/api/workflows', REPEATABLE);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      await acknowledgeAiUse(admin);
      const started = admin.post(`/api/workflows/${REPEATABLE.id}/execute`, {
        initialData: { topic: 'Faults' }
      });
      const runId = await runKilledAt(stack, started);
      assert.deepEqual(stepCalls(stack, runId), ['report.1'], 'the start was on disk');

      await stack.restart();
      const owner = await stack.api();
      let ended = null;
      await until(
        async () => {
          ended = await owner.get(`/api/workflows/executions/${encodeURIComponent(runId)}`);
          return ['completed', 'failed', 'cancelled'].includes(ended.body?.status);
        },
        { what: 'the execution to end', detail: () => JSON.stringify(ended?.body) }
      );
      assert.equal(ended.body.status, 'completed', JSON.stringify(ended.body));
      assert.equal(ended.body.results.text, '# Faults');
      assert.deepEqual(stepCalls(stack, runId), ['report.1', 'report.2']);
    }
  );
});
