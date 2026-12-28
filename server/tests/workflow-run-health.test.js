// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * New-engine workflow runs for administrators (`services/workflow/v2/runHealth.js`):
 * the rows Admin → Runs lists as the kind "Workflow", the "Failed or stuck"
 * filter, the cursor from the jobs into the workflow runs, and the health per
 * workflow on Admin → Workflows. Also that a run's summary keeps the code of
 * its failure, never its message.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_STUCK_MS,
  isWorkflowV2Summary,
  workflowHealthOf,
  workflowRunItemOf,
  workflowUseOf,
  workflowRunStateOf
} from '../services/workflow/v2/runHealth.js';
import { FAILURE_CATEGORIES, failureCategoryOf } from '../services/run/failureCategory.js';
import { listAdminRuns, listFiltersOf } from '../routes/admin/runs.js';
import { failureCodeOf, normalizeRunSummary } from '../services/runtime/RunSummaryRepository.js';

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const minutes = n => n * 60_000;
const iso = ms => new Date(ms).toISOString();

function summary(fields = {}) {
  return normalizeRunSummary({
    runId: 'wf-exec-1',
    kind: 'workflow',
    ownerId: 'alice',
    refs: { engine: 'v2', workflowId: 'lease-review', definitionHash: 'sha256:abc' },
    workflowId: 'lease-review',
    workflowName: { en: 'Lease review', de: 'Mietvertragsprüfung' },
    status: 'completed',
    startedAt: iso(NOW - minutes(10)),
    updatedAt: iso(NOW - minutes(4)),
    endedAt: iso(NOW - minutes(4)),
    ...fields
  });
}

/** A job store with no jobs, and an admission with no entries. */
const emptyDeps = (workflowRuns, extra = {}) => ({
  store: { listRunIds: async () => ({ runIds: [], nextCursor: null }), read: async () => null },
  admission: { snapshot: async () => ({ quotas: [] }) },
  workflowRuns: async () => workflowRuns,
  now: NOW,
  ...extra
});

describe('failureCategoryOf', () => {
  it('sorts codes into a closed set of categories', () => {
    assert.equal(failureCategoryOf('SOURCE_GONE'), 'input');
    assert.equal(failureCategoryOf('CONTENT_FILTER'), 'model');
    for (const code of ['MODEL_UNAVAILABLE', 'RATE_LIMITED', 'SERVICE_UNAVAILABLE', 'NETWORK']) {
      assert.equal(failureCategoryOf(code), 'model_unavailable', code);
    }
    for (const code of ['FORBIDDEN', 'AUTH_FAILED', 'PERMISSION_REVOKED']) {
      assert.equal(failureCategoryOf(code), 'no_access', code);
    }
    assert.equal(failureCategoryOf('STEP_SOURCE_GONE'), 'input');
    assert.equal(failureCategoryOf('STEP_ACTION_NOT_CONNECTED'), 'no_access');
    assert.equal(failureCategoryOf('STEP_ACTION_FAILED'), 'tool');
    assert.equal(failureCategoryOf('RUN_LIMIT_REACHED'), 'limit');
    assert.equal(failureCategoryOf('TOOL_FAILED'), 'tool');
    assert.equal(failureCategoryOf('BUDGET_EXHAUSTED'), 'limit');
    assert.equal(failureCategoryOf('LEASE_LOST'), 'server');
    assert.equal(failureCategoryOf('UNKNOWN_OUTCOME'), 'needs_attention');
    assert.equal(failureCategoryOf('STEP_FAILED'), 'step');
    assert.equal(failureCategoryOf(null), null);
    for (const code of ['SOURCE_GONE', 'X', 'TOOL_FAILED', 'QUOTA']) {
      assert.ok(FAILURE_CATEGORIES.includes(failureCategoryOf(code)));
    }
  });
});

describe('the failure code of a run summary', () => {
  it('keeps a code and drops anything that is not one, such as a message', () => {
    assert.equal(failureCodeOf('STEP_FAILED'), 'STEP_FAILED');
    assert.equal(failureCodeOf('The step "Read" failed: no access'), null);
    assert.equal(failureCodeOf(42), null);
    assert.equal(
      normalizeRunSummary({ runId: 'r', failureCode: 'SOURCE_GONE' }).failureCode,
      'SOURCE_GONE'
    );
    assert.equal(normalizeRunSummary({ runId: 'r' }).failureCode, null);
  });
});

describe('workflowRunItemOf', () => {
  it('is a row of Admin → Runs with the workflow and no job details', async () => {
    const s = summary();
    const item = workflowRunItemOf(s, await workflowRunStateOf(s), { now: NOW });
    assert.equal(item.kind, 'workflow');
    assert.equal(item.state, 'done');
    assert.equal(item.workflowId, 'lease-review');
    assert.deepEqual(item.workflowName, { en: 'Lease review', de: 'Mietvertragsprüfung' });
    assert.deepEqual(item.principal, { type: 'user', id: 'alice' });
    assert.equal(item.worker, null);
    assert.equal(item.failureCategory, null);
    assert.equal(item.stalled, false);
  });

  it('names the category of a failure, never its message', async () => {
    const s = normalizeRunSummary({
      ...summary({ status: 'error', finishReason: 'error', failureCode: 'SOURCE_FORBIDDEN' }),
      failure: {
        stepId: 'find',
        stepKind: 'find-documents',
        stepTitle: { en: 'Find the leases', de: 'Mietverträge finden' },
        requestId: 'req-1',
        message: 'no access to lease-ada.pdf'
      }
    });
    const item = workflowRunItemOf(s, await workflowRunStateOf(s), { now: NOW });
    assert.equal(item.state, 'failed');
    assert.equal(item.failureCategory, 'input');
    // What the admin looks further with: the code, the step and the request.
    assert.equal(item.failureCode, 'SOURCE_FORBIDDEN');
    assert.equal(item.failure.stepId, 'find');
    assert.equal(item.failure.stepTitle.en, 'Find the leases');
    assert.equal(item.failure.requestId, 'req-1');
    assert.ok(!JSON.stringify(item).includes('lease-ada.pdf'));
  });

  it('is stuck when it runs and showed no progress for 30 minutes', async () => {
    const quiet = summary({
      status: 'running',
      endedAt: null,
      updatedAt: iso(NOW - WORKFLOW_STUCK_MS - 1000)
    });
    const busy = summary({ status: 'running', endedAt: null, updatedAt: iso(NOW - minutes(1)) });
    assert.equal(
      workflowRunItemOf(quiet, await workflowRunStateOf(quiet), { now: NOW }).stalled,
      true
    );
    assert.equal(
      workflowRunItemOf(busy, await workflowRunStateOf(busy), { now: NOW }).stalled,
      false
    );
  });

  it('tells runs of the new engine from other runs', () => {
    assert.equal(isWorkflowV2Summary(summary()), true);
    assert.equal(isWorkflowV2Summary(summary({ refs: {} })), false);
    assert.equal(isWorkflowV2Summary(summary({ kind: 'chat' })), false);
  });
});

describe('GET /api/admin/runs with workflow runs (listAdminRuns)', () => {
  const runs = [
    summary({ runId: 'wf-exec-a' }),
    summary({ runId: 'wf-exec-b', status: 'error', failureCode: 'STEP_FAILED' }),
    summary({
      runId: 'wf-exec-c',
      workflowId: 'other',
      refs: { engine: 'v2', workflowId: 'other' }
    }),
    summary({
      runId: 'wf-exec-d',
      status: 'running',
      endedAt: null,
      updatedAt: iso(NOW - minutes(45))
    })
  ];

  it('lists them after the jobs as the kind workflow', async () => {
    const page = await listAdminRuns({ filters: listFiltersOf({}), limit: 50 }, emptyDeps(runs));
    assert.deepEqual(
      page.items.map(item => [item.runId, item.kind]),
      runs.map(run => [run.runId, 'workflow'])
    );
    assert.equal(page.nextCursor, null);
  });

  it('leaves them out for another kind, and the jobs out for the kind workflow', async () => {
    const reads = [];
    const deps = emptyDeps(runs, {
      store: {
        listRunIds: async () => {
          reads.push('jobs');
          return { runIds: [], nextCursor: null };
        },
        read: async () => null
      }
    });
    const chat = await listAdminRuns({ filters: listFiltersOf({ kind: 'chat' }), limit: 50 }, deps);
    assert.equal(chat.items.length, 0);
    assert.deepEqual(reads, ['jobs']);
    const workflows = await listAdminRuns(
      { filters: listFiltersOf({ kind: 'workflow' }), limit: 50 },
      deps
    );
    assert.equal(workflows.items.length, 4);
    assert.deepEqual(reads, ['jobs']);
  });

  it('filters by workflow, by failed or stuck, and by user', async () => {
    const byWorkflow = await listAdminRuns(
      { filters: listFiltersOf({ workflow: 'other' }), limit: 50 },
      emptyDeps(runs)
    );
    assert.deepEqual(
      byWorkflow.items.map(item => item.runId),
      ['wf-exec-c']
    );
    const trouble = await listAdminRuns(
      { filters: listFiltersOf({ failedOrStuck: 'true' }), limit: 50 },
      emptyDeps(runs)
    );
    assert.deepEqual(
      trouble.items.map(item => item.runId),
      ['wf-exec-b', 'wf-exec-d']
    );
    const bob = await listAdminRuns(
      { filters: listFiltersOf({ user: 'bob' }), limit: 50 },
      emptyDeps(runs)
    );
    assert.equal(bob.items.length, 0);
  });

  it('pages through them with the cursor, from the jobs into the workflow runs', async () => {
    const job = {
      runId: 'job-1',
      ownerId: 'alice',
      head: { runId: 'job-1', kind: 'chat', createdAt: iso(NOW - minutes(2)) },
      latest: null
    };
    const deps = emptyDeps(runs, {
      store: {
        listRunIds: async () => ({ runIds: ['job-1'], nextCursor: null }),
        read: async () => job
      }
    });
    const seen = [];
    let cursor;
    do {
      const page = await listAdminRuns({ filters: listFiltersOf({}), limit: 2, cursor }, deps);
      seen.push(...page.items.map(item => item.runId));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, ['job-1', 'wf-exec-a', 'wf-exec-b', 'wf-exec-c', 'wf-exec-d']);
  });

  it('lists a run that has a workflow job once, from its summary', async () => {
    const job = {
      runId: 'wf-exec-a',
      ownerId: 'alice',
      head: { runId: 'wf-exec-a', kind: 'workflow', createdAt: iso(NOW - minutes(10)) },
      latest: null
    };
    const deps = emptyDeps(runs, {
      store: {
        listRunIds: async () => ({ runIds: ['wf-exec-a'], nextCursor: null }),
        read: async () => job
      }
    });
    const page = await listAdminRuns({ filters: listFiltersOf({}), limit: 50 }, deps);
    assert.deepEqual(
      page.items.map(item => item.runId),
      ['wf-exec-a', 'wf-exec-b', 'wf-exec-c', 'wf-exec-d']
    );
    assert.equal(page.items[0].workflowId, 'lease-review');
  });

  it('reads the registry words failed and cancelled as the ledger does', async () => {
    const lost = summary({ runId: 'wf-exec-lost', status: 'failed' });
    const page = await listAdminRuns(
      { filters: listFiltersOf({ failedOrStuck: 'true' }), limit: 50 },
      emptyDeps([lost, summary({ runId: 'wf-exec-stop', status: 'cancelled' })])
    );
    assert.deepEqual(
      page.items.map(item => [item.runId, item.state]),
      [['wf-exec-lost', 'failed']]
    );
    const [entry] = workflowHealthOf([lost], { now: NOW });
    assert.equal(entry.failed, 1);
  });

  it('refuses a filter value it does not know', () => {
    assert.throws(() => listFiltersOf({ failedOrStuck: 'yes' }), { code: 'VALIDATION_FAILED' });
    assert.throws(() => listFiltersOf({ workflow: 'a b' }), { code: 'VALIDATION_FAILED' });
  });
});

describe('workflowHealthOf', () => {
  it('counts runs, the share that failed, the median duration and the last failure in 30 days', () => {
    const at = m => iso(NOW - minutes(m));
    const health = workflowHealthOf(
      [
        summary({ runId: 'a', startedAt: at(100), endedAt: at(98) }),
        summary({ runId: 'b', startedAt: at(90), endedAt: at(86) }),
        summary({
          runId: 'c',
          startedAt: at(80),
          endedAt: at(74),
          status: 'error',
          failureCode: 'SOURCE_GONE'
        }),
        summary({
          runId: 'd',
          startedAt: at(70),
          endedAt: at(69),
          status: 'error',
          failureCode: 'TOOL_FAILED'
        }),
        // Older than 30 days: not counted.
        summary({ runId: 'e', startedAt: at(60 * 24 * 31), endedAt: at(60 * 24 * 31 - 1) }),
        summary({
          runId: 'f',
          workflowId: 'other',
          refs: { engine: 'v2' },
          startedAt: at(5),
          endedAt: null,
          status: 'running'
        })
      ],
      { now: NOW }
    );
    assert.deepEqual(health, [
      {
        workflowId: 'lease-review',
        runs: 4,
        failed: 2,
        failedShare: 0.5,
        medianDurationSeconds: 180,
        lastFailure: { category: 'tool', at: at(69) }
      },
      {
        workflowId: 'other',
        runs: 1,
        failed: 0,
        failedShare: 0,
        medianDurationSeconds: null,
        lastFailure: null
      }
    ]);
  });

  it('leaves out test runs from the editor', () => {
    const tests = summary({ status: 'error', source: 'test' });
    assert.deepEqual(workflowHealthOf([tests], { now: NOW }), []);
  });

  it('counts a run that needs its owner as failed', () => {
    const [entry] = workflowHealthOf(
      [
        summary({
          status: 'error',
          attention: {
            code: 'UNKNOWN_OUTCOME',
            needs: [{ kind: 'unknown_outcome', callId: 's1.1' }]
          }
        })
      ],
      { now: NOW }
    );
    assert.equal(entry.failed, 1);
    assert.equal(entry.lastFailure.category, 'needs_attention');
  });
});

describe('workflowUseOf', () => {
  it('counts workflows, people, finished runs and the median wait for a person', () => {
    const use = workflowUseOf(
      [
        summary({ runId: 'a', waits: [60, 600] }),
        summary({ runId: 'b', ownerId: 'bob', workflowId: 'other', waits: [120] }),
        summary({ runId: 'c', status: 'error' }),
        // Runs still: started, neither ended nor finished.
        summary({ runId: 'd', status: 'running', endedAt: null }),
        // Its owner did not run it, but it is a run of the workflow.
        summary({ runId: 'e', ownerId: 'carol', source: 'schedule' })
      ],
      { now: NOW }
    );
    assert.deepEqual(use, {
      workflows: 2,
      people: 2,
      runs: 5,
      ended: 4,
      finished: 3,
      finishedShare: 0.75,
      medianWaitSeconds: 120
    });
  });

  it('leaves out tests, plans of agents and runs before the 30 days', () => {
    const old = iso(NOW - 31 * 24 * 60 * minutes(1));
    const use = workflowUseOf(
      [
        summary({ runId: 'a', source: 'test', waits: [5] }),
        summary({ runId: 'b', workflowId: 'agent-plan-1' }),
        summary({ runId: 'c', startedAt: old, endedAt: old })
      ],
      { now: NOW }
    );
    assert.equal(use.runs, 0);
    assert.equal(use.finishedShare, null);
    assert.equal(use.medianWaitSeconds, null);
  });

  it('a run that needs its owner to choose has ended without finishing', () => {
    const attention = { code: 'CALL_OUTCOME_UNKNOWN', needs: [{ kind: 'call' }] };
    const use = workflowUseOf([summary({ attention })], { now: NOW });
    assert.deepEqual([use.ended, use.finished], [1, 0]);
  });
});
