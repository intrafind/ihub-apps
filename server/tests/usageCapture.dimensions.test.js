// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a model call came from (#3781): the usage record of every call names
 * the origin of its work, the agent, the scheduled task and what started a
 * scheduled run (`orig`, `agt`, `task`, `trg`).
 *
 * - the record builder writes the fields when they are valid and leaves them
 *   out otherwise, and a record without them is what was written before;
 * - the scopes add up: an inner scope wins for what it sets, an outer one
 *   keeps the rest; a run context says interactive, scheduled or sub-agent;
 * - the ids are fingerprints in `anonymous` tracking mode, with their own
 *   prefixes (`agt_…`, `task_…`), never a user's `usr_…`;
 * - on the real run service: a person's app run is `interactive`, and a run
 *   another run started is `sub-agent`, one record per model call under the
 *   parent's user and app (the budget is counted from the same capture,
 *   `usageCapture.central.test.js`).
 *
 * Run: node --test server/tests/usageCapture.dimensions.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { startAppRunEnv, USAGE } from './helpers/appRunEnv.js';
import { turn } from './helpers/scriptedModel.js';
import { buildCallRecord } from '../services/usage/callRecord.js';
import {
  USAGE_ORIGINS,
  currentUsageAttribution,
  usageAttributionOfRun,
  withUsageAttribution
} from '../services/usage/usageAttribution.js';
import { resolveRunIds } from '../services/usage/usageRecorder.js';
import { fingerprint, fingerprintRunId } from '../services/UserFingerprint.js';
import { RunService, appRunSpec } from '../services/run/RunService.js';
import { HeadlessHost } from '../services/run/hosts/HeadlessHost.js';
import { childRunContext, withToolGrant } from '../services/run/RunContext.js';
import { requestRunContext, scheduledRunContext } from '../services/run/principalResolver.js';

const base = {
  surface: 'chat',
  uid: 'u1',
  appId: 'desk',
  modelId: 'm1',
  provider: 'openai',
  usage: { promptTokens: 4, completionTokens: 2, source: 'provider' },
  outcome: 'ok'
};

describe('the call record', () => {
  it('writes origin, agent, task and trigger when they are valid', () => {
    const record = buildCallRecord({
      ...base,
      origin: 'scheduled',
      agentId: 'agent-1',
      taskId: 'st-1',
      trigger: 'catch-up'
    });
    assert.equal(record.orig, 'scheduled');
    assert.equal(record.agt, 'agent-1');
    assert.equal(record.task, 'st-1');
    assert.equal(record.trg, 'catch-up');
  });

  it('leaves them out where they do not apply or are not known; the rest is as before', () => {
    const before = buildCallRecord({ ...base, ts: '2026-11-30T00:00:00.000Z' });
    const after = buildCallRecord({
      ...base,
      ts: '2026-11-30T00:00:00.000Z',
      origin: 'robot',
      trigger: 'cron',
      agentId: null,
      taskId: ''
    });
    assert.deepEqual(after, before);
    for (const key of ['orig', 'agt', 'task', 'trg']) assert.equal(key in before, false, key);
  });

  it('knows the five origins of #3781', () => {
    assert.deepEqual(USAGE_ORIGINS, [
      'interactive',
      'sub-agent',
      'scheduled',
      'trigger',
      'follow-up'
    ]);
  });
});

describe('the attribution scope', () => {
  it('adds up: an inner scope wins for what it sets, the outer one keeps the rest', async () => {
    assert.deepEqual(currentUsageAttribution(), {});
    await withUsageAttribution(
      { origin: 'scheduled', taskId: 'st-1', trigger: 'manual' },
      async () => {
        await withUsageAttribution(
          { origin: 'scheduled', taskId: 'st-1', agentId: 'a-1' },
          async () => {
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(currentUsageAttribution(), {
              origin: 'scheduled',
              taskId: 'st-1',
              trigger: 'manual',
              agentId: 'a-1'
            });
          }
        );
        assert.equal(currentUsageAttribution().agentId, undefined);
      }
    );
    assert.deepEqual(currentUsageAttribution(), {});
  });

  it('drops what it does not know', () => {
    withUsageAttribution({ origin: 'robot', taskId: 'bad id with spaces', trigger: 'cron' }, () => {
      assert.deepEqual(currentUsageAttribution(), {});
    });
  });

  it('reads a run context: a person, a scheduled run, a run another run started', () => {
    const principal = { id: 'u1', groups: ['users'], permissions: { apps: new Set() } };
    const person = requestRunContext(principal, {}).context;
    assert.deepEqual(usageAttributionOfRun(person), { origin: 'interactive' });
    const scheduled = scheduledRunContext(principal, { taskId: 'st-9', runId: 'r-1' }).context;
    assert.deepEqual(usageAttributionOfRun(scheduled), { origin: 'scheduled', taskId: 'st-9' });
    const child = childRunContext(withToolGrant(person, [], { runId: 'chat-p-1' }));
    assert.deepEqual(usageAttributionOfRun(child), { origin: 'sub-agent' });
    assert.deepEqual(usageAttributionOfRun(null), {});
  });
});

describe('the ids in the tracking modes', () => {
  const deps = {
    fingerprint: async value => `usr_fp(${value})`,
    fingerprintConversation: null,
    fingerprintRunId: async (kind, value) => `${kind}_fp(${value})`
  };

  it('are kept as they are in identified mode only', async () => {
    assert.deepEqual(
      await resolveRunIds({ agentId: 'a-1', taskId: 'st-1', mode: 'identified' }, deps),
      { agentId: 'a-1', taskId: 'st-1' }
    );
  });

  it('are one-way fingerprints in anonymous and pseudonymous mode', async () => {
    // A plain task id names its owner through the task's admin page, which
    // pseudonymous mode must not allow: each conversation is its own user there.
    for (const mode of ['anonymous', 'pseudonymous']) {
      assert.deepEqual(await resolveRunIds({ agentId: 'a-1', taskId: 'st-1', mode }, deps), {
        agentId: 'agent_fp(a-1)',
        taskId: 'task_fp(st-1)'
      });
    }
    assert.deepEqual(await resolveRunIds({ mode: 'anonymous' }, deps), {
      agentId: null,
      taskId: null
    });
  });

  it('have their own prefixes, never read as a user or a conversation', async () => {
    const ids = await resolveRunIds({ agentId: 'a-1', taskId: 'st-1', mode: 'anonymous' });
    assert.match(ids.agentId, /^agt_[0-9a-f]{16}$/);
    assert.match(ids.taskId, /^task_[0-9a-f]{16}$/);
    assert.notEqual(
      (await fingerprintRunId('task', 'u-same')).slice(5),
      (await fingerprint('u-same')).slice(4),
      'the same string as a user and as a task gives two fingerprints'
    );
    assert.equal(await fingerprintRunId('task', 'st-1'), ids.taskId, 'deterministic');
    await assert.rejects(fingerprintRunId('user', 'x'), TypeError);
  });
});

describe('on the run service', () => {
  let env;
  let service;
  let user;

  before(async () => {
    env = await startAppRunEnv();
    service = new RunService({ chatService: env.chatService });
    user = env.user('u1', ['users']);
  });

  after(async () => {
    await env?.stop();
  });

  const runApp = context =>
    service.run(
      appRunSpec({
        context,
        appId: 'specialist',
        messages: [{ role: 'user', content: 'How do I file a claim?' }],
        language: 'en'
      }),
      new HeadlessHost()
    );

  /** The records written while `fn` ran. */
  const recordsOf = async fn => {
    const before = (await env.usageRecords()).length;
    await fn();
    await env.settle();
    return (await env.usageRecords()).slice(before);
  };

  it("a person's app run is interactive", async t => {
    env.script(t, [turn.text('File it online.', { usage: USAGE })]);
    const records = await recordsOf(() => runApp(requestRunContext(user, {}).context));
    assert.equal(records.length, 1);
    assert.equal(records[0].orig, 'interactive');
    assert.equal(records[0].app, 'specialist');
  });

  it("a run another run started is a sub-agent's: one record per call, under the parent's user", async t => {
    env.script(t, [
      turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { usage: USAGE }),
      turn.text('Record A-1 is open.', { usage: USAGE })
    ]);
    const parent = withToolGrant(requestRunContext(user, {}).context, [], {
      runId: 'chat-parent-1'
    });
    const records = await recordsOf(() => runApp(childRunContext(parent)));
    assert.equal(records.length, 2, 'two model calls, two records: counted once');
    assert.deepEqual(
      records.map(record => [record.orig, record.app, record.pt, record.ct]),
      [
        ['sub-agent', 'specialist', USAGE.prompt_tokens, USAGE.completion_tokens],
        ['sub-agent', 'specialist', USAGE.prompt_tokens, USAGE.completion_tokens]
      ]
    );
  });
});
