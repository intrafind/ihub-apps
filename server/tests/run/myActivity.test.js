// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `listMyActivity` (`services/run/myActivity.js`), the rows of the Activity
 * page, over stand-ins for each source: what a row says and offers for a run
 * that runs, one whose process shows no progress, one that waits to start, one
 * that is being stopped, a scheduled run, a run that needs attention; and that
 * a record of somebody else is never a row, even when a source hands it out.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listMyActivity } from '../../services/run/myActivity.js';
import { markRunning } from '../../services/delegation/childOutcomes.js';

const ME = { id: 'alice', groups: ['users'] };
const NOW = Date.parse('2026-12-03T10:00:00.000Z');
const at = minutes => new Date(NOW + minutes * 60_000).toISOString();

/** A job as `JobStore.read` returns it. */
function job(runId, { kind = 'chat', ownerId = 'alice', recipe = {}, heartbeatAt = at(-1) } = {}) {
  return {
    runId,
    ownerId,
    head: {
      runId,
      kind,
      recipe,
      principalRef: { type: 'user', id: ownerId },
      createdAt: at(-10)
    },
    latest: { createdAt: at(-9), heartbeatAt, attempt: 1 },
    state: 'running'
  };
}

/**
 * The sources, with what each holds.
 *
 * @param {Object} world
 * @returns {Object} deps of `listMyActivity`
 */
function sourcesOf({
  entries = [],
  jobs = {},
  summaries = [],
  interactions = [],
  chats = {},
  tasks = {},
  taskRuns = {},
  states = {},
  events = {},
  pendingCalls = []
} = {}) {
  return {
    admission: {
      quotaOf: async principalId => ({
        principalId,
        entries: principalId === 'alice' ? entries : []
      })
    },
    jobs: { read: async runId => jobs[runId] || null },
    summaries: {
      listByOwner: async (ownerId, { match }) => ({
        items: summaries.filter(record => record.ownerId === ownerId && match(record))
      })
    },
    interactions: {
      listPending: async (filter = {}) => {
        pendingCalls.push(filter);
        return interactions;
      }
    },
    chats: { getChat: async chatId => chats[chatId] || null },
    tasks: {
      getTask: async taskId => tasks[taskId] || null,
      getRun: async (taskId, runId) => taskRuns[`${taskId}/${runId}`] || null
    },
    readEvents: async runId => events[runId] || [],
    runState: async runId => states[runId] || { state: 'running' }
  };
}

const chat = (chatId, ownerId = 'alice', title = 'Quarterly report') => ({
  id: chatId,
  ownerId,
  appId: 'chat',
  title
});

describe('listMyActivity', () => {
  it('a running workflow run: titled by the workflow, also in every language it has', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'wf-exec-1',
          kind: 'workflow',
          ownerId: 'alice',
          status: 'running',
          startedAt: at(-3),
          workflowId: 'lease-review',
          workflowName: { en: 'Lease review', de: 'Mietvertragsprüfung' }
        }
      ]
    });
    const [row] = (await listMyActivity(ME, deps)).rows;
    assert.equal(row.kind, 'workflow');
    assert.equal(row.title, 'Lease review');
    assert.deepEqual(row.titles, { en: 'Lease review', de: 'Mietvertragsprüfung' });
    assert.deepEqual(row.target, { type: 'workflow', executionId: 'wf-exec-1' });
  });

  it('a running chat answer on the run service: Running, Stop, the chat as target', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-1', state: 'running', kind: 'chat' }],
      jobs: { 'r-1': job('r-1', { recipe: { chatId: 'c-1' } }) },
      chats: { 'c-1': chat('c-1') }
    });
    const { rows, counts } = await listMyActivity(ME, deps);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.section, 'running');
    assert.equal(row.kind, 'chat');
    assert.equal(row.title, 'Quarterly report');
    assert.deepEqual(row.target, { type: 'chat', appId: 'chat', chatId: 'c-1', runId: 'r-1' });
    assert.deepEqual(
      row.actions.map(action => [action.id, action.via]),
      [['stop', { type: 'run', runId: 'r-1' }]]
    );
    assert.equal(row.lastActivityAt, at(-1));
    assert.deepEqual(counts, { needsYou: 0, running: 1 });
  });

  it('a run whose process shows no progress: stalled, with the reason, Check again and Stop', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-1', state: 'running' }],
      jobs: { 'r-1': job('r-1', { recipe: { chatId: 'c-1' }, heartbeatAt: at(-5) }) },
      chats: { 'c-1': chat('c-1') },
      states: { 'r-1': { state: 'running', stalled: true } }
    });
    const [row] = (await listMyActivity(ME, deps)).rows;
    assert.equal(row.stalled, true);
    assert.equal(row.section, 'running');
    assert.equal(row.reason.code, 'STALLED');
    assert.equal(row.reason.labelKey, 'activity.reasons.stalled');
    assert.deepEqual(
      row.actions.map(action => action.id),
      ['retry', 'stop']
    );
    assert.equal(row.lastActivityAt, at(-5), 'the last sign of life is the heartbeat');
  });

  it('a run that waits to start offers no stop; one being stopped says so and offers none', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-q' }, { runId: 'r-s' }],
      jobs: {
        'r-q': job('r-q', { recipe: { chatId: 'c-1' } }),
        'r-s': job('r-s', { recipe: { chatId: 'c-1' } })
      },
      chats: { 'c-1': chat('c-1') },
      states: {
        'r-q': { state: 'queued' },
        'r-s': { state: 'running', cancelRequested: true }
      }
    });
    const rows = (await listMyActivity(ME, deps)).rows;
    const queued = rows.find(row => row.runId === 'r-q');
    const stopping = rows.find(row => row.runId === 'r-s');
    assert.equal(queued.state, 'queued');
    assert.deepEqual(queued.actions, []);
    assert.equal(stopping.stopping, true);
    assert.deepEqual(stopping.actions, []);
  });

  it('counts the runs a run started that have not ended, and lists only the top run', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-1' }, { runId: 'r-child', parentRunId: 'r-1' }],
      jobs: { 'r-1': job('r-1', { recipe: { chatId: 'c-1' } }), 'r-child': job('r-child') },
      chats: { 'c-1': chat('c-1') }
    });
    const rows = (await listMyActivity(ME, deps)).rows;
    assert.deepEqual(
      rows.map(row => row.runId),
      ['r-1']
    );
    assert.equal(rows[0].childCount, 1);
    assert.deepEqual(rows[0].subAgents, []);
  });

  it('lists the sub-agents of a chat answer that work now under it', async () => {
    const unmark = markRunning('r-sub', {
      runId: 'subagent-r-sub-1',
      title: 'Find the travel policy',
      startedAt: '2026-12-14T10:00:00.000Z'
    });
    try {
      const deps = sourcesOf({
        entries: [{ runId: 'r-sub' }],
        jobs: { 'r-sub': job('r-sub', { recipe: { chatId: 'c-1' } }) },
        chats: { 'c-1': chat('c-1') }
      });
      const [row] = (await listMyActivity(ME, deps)).rows;
      assert.deepEqual(row.subAgents, [
        {
          runId: 'subagent-r-sub-1',
          title: 'Find the travel policy',
          state: 'running',
          startedAt: '2026-12-14T10:00:00.000Z'
        }
      ]);
    } finally {
      unmark();
    }
  });

  it('a scheduled run is one row with its task, and its chat answer is folded into it', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'st-1.r1' }],
      jobs: {
        'st-1.r1': job('st-1.r1', {
          kind: 'scheduled',
          recipe: { taskId: 'st-1', taskRunId: 'r1' }
        })
      },
      tasks: { 'st-1': { id: 'st-1', ownerId: 'alice', name: 'Morning digest' } },
      taskRuns: { 'st-1/r1': { id: 'r1', chatId: 'c-t', activeLedgerRunId: 'chat-inner' } },
      summaries: [
        {
          runId: 'chat-inner',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'running',
          refs: { chatId: 'c-t' },
          startedAt: at(-3)
        }
      ],
      chats: { 'c-t': chat('c-t') }
    });
    const rows = (await listMyActivity(ME, deps)).rows;
    assert.deepEqual(
      rows.map(row => row.runId),
      ['st-1.r1']
    );
    assert.equal(rows[0].kind, 'scheduled');
    assert.equal(rows[0].kindLabelKey, 'activity.kinds.scheduled');
    assert.equal(rows[0].title, 'Morning digest');
    assert.deepEqual(rows[0].target, { type: 'task', taskId: 'st-1' });
    assert.equal(rows[0].chatId, 'c-t');
    // The job id is no run the run stop knows: Stop cancels the task run.
    assert.deepEqual(
      rows[0].actions.map(action => [action.id, action.via]),
      [['stop', { type: 'task_run', taskId: 'st-1', taskRunId: 'r1' }]]
    );
  });

  it('a stalled scheduled run: Check again, and Stop through its task run', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'st-1.r1' }, { runId: 'st-2.r1' }],
      jobs: {
        'st-1.r1': job('st-1.r1', {
          kind: 'scheduled',
          recipe: { taskId: 'st-1', taskRunId: 'r1' }
        }),
        // A job that does not name its task run: nothing a stop could reach.
        'st-2.r1': job('st-2.r1', { kind: 'scheduled', recipe: { taskId: 'st-2' } })
      },
      tasks: {
        'st-1': { id: 'st-1', ownerId: 'alice', name: 'Morning digest' },
        'st-2': { id: 'st-2', ownerId: 'alice', name: 'Evening digest' }
      },
      states: {
        'st-1.r1': { state: 'running', stalled: true },
        'st-2.r1': { state: 'running', stalled: true }
      }
    });
    const rows = (await listMyActivity(ME, deps)).rows;
    const stalled = rows.find(row => row.runId === 'st-1.r1');
    assert.equal(stalled.reason.code, 'STALLED');
    assert.deepEqual(
      stalled.actions.map(action => [action.id, action.via ?? null]),
      [
        ['retry', null],
        ['stop', { type: 'task_run', taskId: 'st-1', taskRunId: 'r1' }]
      ]
    );
    const unnamed = rows.find(row => row.runId === 'st-2.r1');
    assert.deepEqual(
      unnamed.actions.map(action => action.id),
      ['retry']
    );
  });

  it('a run that needs attention: Needs you, the reason and action of its card, Open to choose', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'r-na',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'error',
          refs: { chatId: 'c-1', appId: 'chat' },
          startedAt: at(-20),
          updatedAt: at(-19),
          attention: {
            code: 'UNKNOWN_OUTCOME',
            needs: [
              { kind: 'unknown_outcome', callId: 'call-1', toolId: 'send_mail', action: 'send' }
            ]
          }
        }
      ],
      events: {
        'r-na': [
          {
            type: 'tool/call',
            ts: at(-19),
            data: { callId: 'call-1', title: 'Send e-mail', integration: 'Outlook' }
          }
        ]
      },
      chats: { 'c-1': chat('c-1') },
      states: { 'r-na': { state: 'needs_attention' } }
    });
    const [row] = (await listMyActivity(ME, deps)).rows;
    assert.equal(row.section, 'needs_you');
    assert.equal(row.state, 'needs_attention');
    assert.equal(row.reason.code, 'UNKNOWN_OUTCOME');
    assert.equal(row.reason.labelKey, 'needsAttention.reasons.UNKNOWN_OUTCOME');
    assert.deepEqual(row.reason.params, { action: 'Send e-mail' });
    assert.equal(row.expectedAction.labelKey, 'needsAttention.unknownOutcome.expected');
    assert.deepEqual(row.expectedAction.params, { target: 'Outlook' });
    assert.deepEqual(
      row.actions.map(action => [action.id, action.labelKey]),
      [['open', 'activity.actions.openAttention']]
    );
  });

  it('a question of the person: Needs you before Running; an approval group’s is not theirs', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-1' }],
      jobs: { 'r-1': job('r-1', { recipe: { chatId: 'c-1' } }) },
      summaries: [
        {
          runId: 'r-q',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'paused',
          refs: { chatId: 'c-2', appId: 'chat' },
          startedAt: at(-30)
        },
        {
          runId: 'r-g',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'paused',
          refs: { chatId: 'c-2', appId: 'chat' },
          startedAt: at(-31)
        }
      ],
      interactions: [
        {
          id: 'i-1',
          runId: 'r-q',
          kind: 'question',
          createdAt: at(-29),
          source: { chatId: 'c-2', principalId: 'alice', identityMode: 'default' }
        },
        {
          id: 'i-2',
          runId: 'r-g',
          kind: 'approval',
          createdAt: at(-30),
          policy: { approverGroups: ['finance'] },
          source: { chatId: 'c-2', principalId: 'alice', identityMode: 'default' }
        }
      ],
      chats: { 'c-1': chat('c-1'), 'c-2': chat('c-2', 'alice', 'Travel plan') },
      states: { 'r-q': { state: 'waiting' }, 'r-g': { state: 'waiting' } }
    });
    const { rows, counts } = await listMyActivity(ME, deps);
    assert.deepEqual(
      rows.map(row => [row.runId, row.section]),
      [
        ['r-q', 'needs_you'],
        ['r-1', 'running']
      ]
    );
    assert.equal(rows[0].reason.code, 'QUESTION');
    assert.equal(rows[0].expectedAction.labelKey, 'activity.expected.question');
    assert.deepEqual(
      rows[0].actions.map(action => [action.id, action.labelKey]),
      [['open', 'activity.actions.openQuestion']]
    );
    assert.deepEqual(counts, { needsYou: 1, running: 1 });
  });

  // Each source on its own, with no stored chat that could drop the record
  // instead: only the owner check of that source keeps it out.
  it('drops a job of somebody else filed under the caller, with no chat to tell', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-bob' }],
      jobs: { 'r-bob': job('r-bob', { ownerId: 'bob' }) }
    });
    assert.deepEqual((await listMyActivity(ME, deps)).rows, []);
    // The same job as the caller's is a row: the owner check alone decided.
    const mine = sourcesOf({ entries: [{ runId: 'r-bob' }], jobs: { 'r-bob': job('r-bob') } });
    assert.deepEqual(
      (await listMyActivity(ME, mine)).rows.map(row => row.runId),
      ['r-bob']
    );
  });

  it('drops a summary of somebody else a source hands out, with no chat to tell', async () => {
    const bobs = {
      runId: 'r-bob-summary',
      kind: 'chat',
      ownerId: 'bob',
      identityMode: 'default',
      status: 'running',
      refs: {}
    };
    const deps = sourcesOf();
    // The stand-in ignores the owner it is asked for.
    deps.summaries.listByOwner = async (ownerId, { match }) => ({ items: [bobs].filter(match) });
    assert.deepEqual((await listMyActivity(ME, deps)).rows, []);
    const mine = sourcesOf();
    mine.summaries.listByOwner = async (ownerId, { match }) => ({
      items: [{ ...bobs, ownerId: 'alice' }].filter(match)
    });
    assert.deepEqual(
      (await listMyActivity(ME, mine)).rows.map(row => row.runId),
      ['r-bob-summary']
    );
  });

  it('drops a pending interaction of somebody else, with no chat to tell', async () => {
    const bobs = {
      id: 'i-bob',
      runId: 'r-bob-question',
      kind: 'approval',
      createdAt: at(-1),
      source: { principalId: 'bob', identityMode: 'default' }
    };
    // `listPending` hands out every user's interactions.
    const deps = sourcesOf({
      interactions: [bobs],
      states: { 'r-bob-question': { state: 'waiting' } }
    });
    const { rows, counts } = await listMyActivity(ME, deps);
    assert.deepEqual(rows, []);
    assert.deepEqual(counts, { needsYou: 0, running: 0 });
    const mine = sourcesOf({
      interactions: [{ ...bobs, source: { principalId: 'alice', identityMode: 'default' } }],
      states: { 'r-bob-question': { state: 'waiting' } }
    });
    assert.deepEqual(
      (await listMyActivity(ME, mine)).rows.map(row => [row.runId, row.section]),
      [['r-bob-question', 'needs_you']]
    );
  });

  it('reads only the caller’s pending interactions, never every user’s', async () => {
    // An unscoped `listPending()` pages the whole interactions namespace on
    // each badge poll; the list asks per ledger id of the caller instead.
    const pendingCalls = [];
    await listMyActivity(ME, sourcesOf({ pendingCalls }));
    assert.ok(pendingCalls.length > 0);
    for (const filter of pendingCalls) {
      assert.equal(typeof filter.principalId, 'string', 'every read is principal-scoped');
      assert.notEqual(filter.principalId, 'bob');
    }
    assert.ok(pendingCalls.some(filter => filter.principalId === 'alice'));
  });

  it('never makes a row of somebody else’s record, whatever a source hands out', async () => {
    const deps = sourcesOf({
      entries: [{ runId: 'r-bob' }, { runId: 'r-bobchat' }],
      jobs: {
        // Filed under the caller's record, but the job is Bob's.
        'r-bob': job('r-bob', { ownerId: 'bob', recipe: { chatId: 'c-bob' } }),
        // The caller's job in Bob's chat.
        'r-bobchat': job('r-bobchat', { recipe: { chatId: 'c-bob' } })
      },
      summaries: [
        // A source that ignored the owner: a summary of Bob's.
        {
          runId: 'r-bob-summary',
          kind: 'chat',
          ownerId: 'bob',
          identityMode: 'default',
          status: 'running',
          refs: { chatId: 'c-bob' }
        }
      ],
      interactions: [
        {
          id: 'i-bob',
          runId: 'r-bob-question',
          kind: 'question',
          createdAt: at(-1),
          source: { chatId: 'c-bob', principalId: 'bob', identityMode: 'default' }
        }
      ],
      chats: { 'c-bob': chat('c-bob', 'bob', 'Bob’s secret plan') }
    });
    // The stand-in hands out everything to any owner.
    deps.summaries.listByOwner = async (ownerId, { match }) => ({
      items: [
        {
          runId: 'r-bob-summary',
          kind: 'chat',
          ownerId: 'bob',
          identityMode: 'default',
          status: 'running',
          refs: { chatId: 'c-bob' }
        }
      ].filter(match)
    });
    const { rows } = await listMyActivity(ME, deps);
    assert.deepEqual(rows, []);
  });

  it('an approval the taint gate parked says why, under Needs you', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'r-parked',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'paused',
          refs: { chatId: 'c-1', appId: 'chat' },
          startedAt: at(-5)
        }
      ],
      interactions: [
        {
          id: 'i-parked',
          runId: 'r-parked',
          kind: 'approval',
          createdAt: at(-4),
          prompt: { displayData: { reason: { code: 'parked_write' } } },
          source: { chatId: 'c-1', principalId: 'alice', identityMode: 'default' }
        }
      ],
      chats: { 'c-1': chat('c-1') },
      states: { 'r-parked': { state: 'waiting' } }
    });
    const [row] = (await listMyActivity(ME, deps)).rows;
    assert.equal(row.section, 'needs_you');
    assert.equal(row.reason.code, 'PARKED_WRITE');
    assert.equal(row.reason.labelKey, 'activity.reasons.parkedWrite');
    assert.match(row.reason.text, /read content from outside/);
    assert.equal(row.expectedAction.labelKey, 'activity.expected.parkedWrite');
    assert.deepEqual(
      row.actions.map(action => [action.id, action.labelKey]),
      [['open', 'activity.actions.openApproval']]
    );
  });

  it('an approval whose chat is not stored says so and offers Stop instead of a link', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'r-nochat',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'paused',
          refs: { chatId: 'c-gone', appId: 'chat' },
          startedAt: at(-5)
        }
      ],
      interactions: [
        {
          id: 'i-nochat',
          runId: 'r-nochat',
          kind: 'approval',
          createdAt: at(-4),
          source: { chatId: 'c-gone', principalId: 'alice', identityMode: 'default' }
        }
      ],
      states: { 'r-nochat': { state: 'waiting' } }
    });
    const [row] = (await listMyActivity(ME, deps)).rows;
    assert.equal(row.section, 'needs_you');
    assert.equal(row.target, null);
    assert.equal(row.reason.code, 'APPROVAL');
    // Never 'Open it …' with nothing to open.
    assert.equal(row.expectedAction.labelKey, 'activity.expected.noTarget');
    assert.match(row.expectedAction.text, /no longer available/);
    assert.deepEqual(
      row.actions.map(action => [action.id, action.via]),
      [['stop', { type: 'run', runId: 'r-nochat' }]]
    );
  });

  it('leaves out a run that needs a choice when its chat is gone: nothing is left to choose', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'r-na-gone',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'error',
          refs: { chatId: 'c-gone' },
          attention: { code: 'UNKNOWN_OUTCOME', needs: [] }
        }
      ],
      states: { 'r-na-gone': { state: 'needs_attention' } }
    });
    assert.deepEqual((await listMyActivity(ME, deps)).rows, []);
  });

  it('leaves out a run that ended and waits for nobody', async () => {
    const deps = sourcesOf({
      summaries: [
        {
          runId: 'r-paused',
          kind: 'chat',
          ownerId: 'alice',
          identityMode: 'default',
          status: 'paused',
          refs: { chatId: 'c-1' }
        }
      ],
      chats: { 'c-1': chat('c-1') },
      states: { 'r-paused': { state: 'done' } }
    });
    assert.deepEqual((await listMyActivity(ME, deps)).rows, []);
  });
});
