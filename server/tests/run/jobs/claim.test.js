// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Claiming a job to run it (`services/run/jobs/claim.js`): the principal is
 * rebuilt and the recipe re-authorised at every claim, a wake included; a
 * deleted principal's old jobs are refused while a user who came back runs;
 * old groups of a single-sign-on owner pause an unattended job; a record that
 * does not verify ends the job. A refused claim creates no running epoch, so
 * nothing calls a model: the golden harness's model throws on any call.
 *
 * Run: node --test server/tests/run/jobs/claim.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../../golden/harness.js';
import { JobStore, RUN_JOBS_NAMESPACE } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal, JOB_INTEGRITY } from '../../../services/run/jobs/jobSeal.js';
import {
  claimJob,
  describeEndState,
  END_REASONS,
  isPrincipalStale,
  SIGN_IN_WAIT
} from '../../../services/run/jobs/claim.js';
import { recordDeletedPrincipal } from '../../../services/run/jobs/deletedPrincipals.js';
import { REFUSALS } from '../../../services/run/jobs/lease.js';
import { USER_CLEANUP_STEPS } from '../../../services/userDeletion.js';
import { getChatRepository } from '../../../services/chat/ChatRepository.js';
import { queryAuditLog } from '../../../services/AuditLogService.js';
import { initializeMetrics } from '../../../telemetry/metrics.js';
import { validateAuditEntry } from '../../../validators/auditEntrySchema.js';

const KEY = '12'.repeat(32);
const WORKER = 'boot1:0:301';
const DAY = 24 * 60 * 60 * 1000;

const GROUPS = {
  groups: {
    users: {
      id: 'users',
      permissions: { apps: ['desk'], models: ['gpt-allowed'], prompts: [], integrations: [] }
    }
  }
};

let env;
let documents;
let runs = 0;
const integrity = [];

/** The user records `lookupUser` answers from. */
let users;
const lookupUser = userId =>
  Object.hasOwn(users, userId) ? { found: true, record: users[userId] } : { found: false };

before(async () => {
  env = await startGoldenEnv({
    apps: [{ id: 'desk', name: { en: 'Desk' }, enabled: true }],
    groups: GROUPS,
    platform: { runs: { principalMaxAgeDays: 30 } }
  });
  documents = env.storage.provider.documents;
  await getChatRepository().ensureChat({ chatId: 'chat-ada', ownerId: 'ada', appId: 'desk' });
  await getChatRepository().ensureChat({ chatId: 'chat-bob', ownerId: 'bob', appId: 'desk' });
});

after(async () => {
  await env?.stop();
});

beforeEach(() => {
  users = { ada: { id: 'ada', active: true, internalGroups: ['users'] } };
  env.configCache.setCacheEntry('config/groups.json', structuredClone(GROUPS));
});

function storeOf({ now } = {}) {
  return new JobStore({
    documents,
    seal: createJobSeal({ keySource: () => KEY }),
    now,
    onIntegrity: event => integrity.push(event)
  });
}

/** A queued job of `ada` (a local account unless said otherwise). */
async function job({
  store = storeOf(),
  origin = 'schedule',
  recipe = {},
  principal = {},
  capturedAt,
  ownerId
} = {}) {
  runs += 1;
  const runId = `claim-${runs}`;
  await store.create({
    runId,
    kind: 'scheduled',
    origin,
    recipe: { source: 'task', taskId: 'task-1', appId: 'desk', chatId: 'chat-ada', ...recipe },
    principal: { id: 'ada', groups: ['users'], authMode: 'local', ...principal },
    capturedAt: capturedAt ?? new Date().toISOString(),
    ...(ownerId ? { ownerId } : {})
  });
  return runId;
}

const claim = (runId, extra = {}) =>
  claimJob(runId, { workerId: WORKER, store: storeOf(), lookupUser, documents, ...extra });

describe('a claim that runs a job', () => {
  it('rebuilds the principal against today’s groups and creates the epoch', async () => {
    const runId = await job({ recipe: { modelId: 'gpt-allowed' } });
    const claimed = await claim(runId);
    assert.equal(claimed.ok, true);
    assert.equal(claimed.principal.id, 'ada');
    assert.equal(claimed.principalType, 'user');
    assert.ok(claimed.principal.permissions.apps.has('desk'));
    // Nobody is there: no admin rights for an unattended run.
    assert.equal(claimed.principal.isAdmin, false);
    assert.equal(claimed.handle.epoch, 1);
    assert.equal((await storeOf().read(runId)).state, 'running');
  });

  it('refuses a job whose owner was deactivated while it was queued, and ends it', async () => {
    const runId = await job();
    users.ada.active = false;
    const refused = await claim(runId);
    assert.deepEqual(refused, {
      ok: false,
      code: 'OWNER_DEACTIVATED',
      message: END_REASONS.OWNER_DEACTIVATED,
      ended: true
    });
    const stored = await storeOf().read(runId);
    assert.equal(stored.state, 'failed');
    assert.equal(stored.latest.reason, 'settle');
    assert.equal(stored.latest.endState.code, 'OWNER_DEACTIVATED');
  });

  it('writes nothing when the user records cannot be read, so the next claim decides', async () => {
    const runId = await job();
    const refused = await claim(runId, {
      lookupUser: () => ({ found: false, error: new Error('users.json unreadable') })
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.retry, true);
    assert.equal((await storeOf().read(runId)).state, 'queued');
  });

  it('refuses a program as principal: nothing rebuilds a caller from a record', async () => {
    const store = storeOf();
    runs += 1;
    const runId = `claim-${runs}`;
    await store.create({
      runId,
      kind: 'api',
      origin: 'person',
      recipe: { source: 'api' },
      principal: { id: 'client-1', groups: [], authMode: 'oauth_client_credentials' }
    });
    const refused = await claim(runId, { store });
    assert.equal(refused.code, 'PRINCIPAL_UNRESOLVED');
    assert.equal((await store.read(runId)).state, 'failed');
  });
});

describe('a job that runs as an agent’s service account', () => {
  /** A queued job of the agent `reporter`, stored with the groups it had at submit. */
  async function agentJob({ storedGroups = ['users'], recipe = {}, id = 'agent:reporter' } = {}) {
    runs += 1;
    const runId = `claim-${runs}`;
    await storeOf().create({
      runId,
      kind: 'agent',
      origin: 'schedule',
      recipe: { source: 'agent', agentProfileId: 'reporter', appId: 'desk', ...recipe },
      principalRef: {
        type: 'service',
        id,
        groups: storedGroups,
        capturedAt: new Date().toISOString()
      }
    });
    return runId;
  }

  const profiles = (...list) => env.configCache.setCacheEntry('config/agents.json', list);
  const reporter = (extra = {}) => ({
    id: 'reporter',
    name: { en: 'Reporter' },
    serviceAccount: { groups: ['users'] },
    ...extra
  });

  it('runs on the groups the agent profile has today', async () => {
    profiles(reporter());
    const runId = await agentJob({ storedGroups: [] });
    const claimed = await claim(runId);
    assert.equal(claimed.ok, true);
    assert.equal(claimed.principalType, 'service');
    assert.equal(claimed.principal.id, 'agent:reporter');
    assert.ok(claimed.principal.groups.includes('users'));
    assert.ok(claimed.principal.permissions.apps.has('desk'));
  });

  it('applies groups an admin narrowed after the job was queued', async () => {
    profiles(reporter());
    const runId = await agentJob({ storedGroups: ['users'] });
    profiles(reporter({ serviceAccount: { groups: ['agents'] } }));
    const refused = await claim(runId);
    assert.equal(refused.code, 'APP_ACCESS_DENIED');
    assert.equal(refused.ended, true);
    assert.equal((await storeOf().read(runId)).state, 'failed');
  });

  it('refuses a job of an agent that was disabled or deleted, and ends it', async () => {
    profiles(reporter());
    const disabled = await agentJob();
    const deleted = await agentJob();
    profiles(reporter({ enabled: false }));
    assert.deepEqual(await claim(disabled), {
      ok: false,
      code: 'AGENT_PROFILE_DISABLED',
      message: END_REASONS.AGENT_PROFILE_DISABLED,
      ended: true
    });
    profiles();
    assert.deepEqual(await claim(deleted), {
      ok: false,
      code: 'AGENT_PROFILE_MISSING',
      message: END_REASONS.AGENT_PROFILE_MISSING,
      ended: true
    });
    for (const runId of [disabled, deleted]) {
      assert.equal((await storeOf().read(runId)).state, 'failed');
    }
  });

  it('refuses a record whose account is not the agent it names', async () => {
    profiles(reporter());
    const runId = await agentJob({ id: 'agent:other' });
    const refused = await claim(runId);
    assert.equal(refused.code, 'PRINCIPAL_UNRESOLVED');
    assert.equal(refused.ended, true);
  });

  it('writes nothing while the agent profiles are not loaded, so the next claim decides', async () => {
    profiles(reporter());
    const runId = await agentJob();
    const refused = await claim(runId, { agentProfiles: () => null });
    assert.equal(refused.retry, true);
    assert.equal((await storeOf().read(runId)).state, 'queued');
  });

  it('writes nothing while the profiles hold the empty fallback of a failed load', async () => {
    profiles(reporter());
    const runId = await agentJob();
    const before = await storeOf().read(runId);
    // What boot caches when the agent profiles cannot be loaded: an empty
    // list, marked as a failed load. That is not "the agent was deleted".
    profiles();
    env.configCache.loadFailures.add('config/agents.json');
    try {
      const refused = await claim(runId);
      assert.equal(refused.ok, false);
      assert.equal(refused.code, 'PRINCIPAL_UNRESOLVED');
      assert.equal(refused.retry, true);
      assert.equal(refused.ended, undefined);
      assert.deepEqual(await storeOf().read(runId), before);
    } finally {
      env.configCache.loadFailures.delete('config/agents.json');
    }
  });
});

describe('re-authorising the recipe', () => {
  it('refuses a chat the principal does not own, and one that is gone', async () => {
    for (const chatId of ['chat-bob', 'chat-gone']) {
      const runId = await job({ recipe: { chatId } });
      const refused = await claim(runId);
      assert.equal(refused.code, 'CHAT_ACCESS_DENIED', chatId);
      assert.equal(refused.ended, true);
    }
  });

  it('refuses a model and an integration the groups do not grant', async () => {
    const model = await job({ recipe: { modelId: 'gpt-other' } });
    assert.equal((await claim(model)).code, 'MODEL_ACCESS_DENIED');
    const integration = await job({ recipe: { integrationIds: ['jira-main'] } });
    assert.equal((await claim(integration)).code, 'INTEGRATION_ACCESS_DENIED');
  });

  it('re-authorises a job that waited when it continues: app access removed meanwhile ends it', async () => {
    const runId = await job();
    const started = await claim(runId);
    assert.equal(started.ok, true);
    await storeOf().transition(started.handle, 'wait', {
      waitingOn: { kind: 'interaction', id: 'int-1' }
    });
    assert.equal((await storeOf().read(runId)).state, 'waiting');

    // An admin takes the app away from the group while the run waits.
    const groups = structuredClone(GROUPS);
    groups.groups.users.permissions.apps = [];
    env.configCache.setCacheEntry('config/groups.json', groups);

    const woken = await claim(runId, { reason: 'wake' });
    assert.deepEqual(woken, {
      ok: false,
      code: 'APP_ACCESS_DENIED',
      message: 'The user this run acts for may no longer use its app.',
      ended: true
    });
    const stored = await storeOf().read(runId);
    assert.equal(stored.state, 'failed');
    assert.equal(stored.latest.endState.code, 'APP_ACCESS_DENIED');
    assert.equal(describeEndState(stored.latest.endState.code), woken.message);
    // Nothing runs on afterwards.
    assert.equal((await claim(runId, { reason: 'wake' })).code, REFUSALS.FINAL);
  });

  it('lets the same wake through while access holds', async () => {
    const runId = await job();
    const started = await claim(runId);
    await storeOf().transition(started.handle, 'wait', { waitingOn: { kind: 'interaction' } });
    const woken = await claim(runId, { reason: 'wake' });
    assert.equal(woken.ok, true);
    assert.equal(woken.handle.epoch, 2);
  });
});

describe('a deleted user', () => {
  it('who returns under the same id gets a new job claimed; a job queued before the deletion is refused', async () => {
    users.ada = { id: 'ada', active: true, internalGroups: ['users'] };
    const before = Date.now() - 60_000;
    const queuedBefore = await job();
    // Ada is deleted: the user cleanup removes her jobs and records the time.
    const step = USER_CLEANUP_STEPS.find(entry => entry.name === 'runJobs');
    const outcome = await step.run('ada', {});
    assert.ok(outcome.removed >= 1);
    assert.equal(await documents.get(RUN_JOBS_NAMESPACE, queuedBefore), null);

    // A job that was submitted while the deletion ran: created before it.
    const raced = await job({ store: storeOf({ now: () => before }) });
    const refused = await claim(raced);
    assert.equal(refused.code, 'PRINCIPAL_DELETED');
    assert.equal(refused.ended, true);
    assert.equal((await storeOf().read(raced)).latest.endState.code, 'PRINCIPAL_DELETED');

    // Ada signs in again under the same id and her new job runs.
    const returned = await job({ store: storeOf({ now: () => Date.now() + 1000 }) });
    const claimed = await claim(returned);
    assert.equal(claimed.ok, true);
  });

  it('refuses by any id the job is filed under', async () => {
    const runId = await job({ principal: { id: 'carl' } });
    users.carl = { id: 'carl', active: true, internalGroups: ['users'] };
    await recordDeletedPrincipal('carl', { deletedAt: new Date(Date.now() + 5_000), documents });
    assert.equal((await claim(runId)).code, 'PRINCIPAL_DELETED');
  });

  it('refuses a job when only the owner id it is filed under was deleted, and when only the principal was', async () => {
    users.dana = { id: 'dana', active: true, internalGroups: ['users'] };
    users.erik = { id: 'erik', active: true, internalGroups: ['users'] };
    const byOwner = await job({ principal: { id: 'dana' }, ownerId: 'dana-owner' });
    await recordDeletedPrincipal('dana-owner', {
      deletedAt: new Date(Date.now() + 5_000),
      documents
    });
    assert.equal((await claim(byOwner)).code, 'PRINCIPAL_DELETED');

    const byPrincipal = await job({ principal: { id: 'erik' }, ownerId: 'erik-owner' });
    await recordDeletedPrincipal('erik', { deletedAt: new Date(Date.now() + 5_000), documents });
    assert.equal((await claim(byPrincipal)).code, 'PRINCIPAL_DELETED');
  });

  it('ends a job whose user was deleted while the claim re-authorised it', async () => {
    users.fay = { id: 'fay', active: true, internalGroups: ['users'] };
    const runId = await job({ principal: { id: 'fay' }, recipe: { chatId: undefined } });
    // The cleanup records the deletion after this claim read the record and
    // before it checks the head again.
    const store = new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      pause: async point => {
        if (point === 'claim.afterCreate') {
          await recordDeletedPrincipal('fay', {
            deletedAt: new Date(Date.now() + 5_000),
            documents
          });
        }
      },
      onIntegrity: event => integrity.push(event)
    });
    const refused = await claim(runId, { store });
    assert.deepEqual(refused, {
      ok: false,
      code: 'PRINCIPAL_DELETED',
      message: END_REASONS.PRINCIPAL_DELETED,
      ended: true
    });
    const stored = await storeOf().read(runId);
    assert.equal(stored.state, 'failed');
    assert.equal(stored.latest.endState.code, 'PRINCIPAL_DELETED');
  });
});

describe('old groups of a single-sign-on owner', () => {
  const old = () => new Date(Date.now() - 31 * DAY).toISOString();

  it('pause an unattended job: it waits for a sign-in and runs nothing', async () => {
    const runId = await job({
      principal: { authMode: 'oidc', provider: 'corp' },
      capturedAt: old()
    });
    const paused = await claim(runId);
    assert.deepEqual(paused, {
      ok: false,
      code: 'PRINCIPAL_STALE',
      message: END_REASONS.PRINCIPAL_STALE,
      paused: true
    });
    const stored = await storeOf().read(runId);
    assert.equal(stored.state, 'waiting');
    assert.deepEqual(stored.latest.waitingOn, SIGN_IN_WAIT);
  });

  it('continue once the owner signed in again: the wake brings the new groups, and later wakes keep them', async () => {
    const runId = await job({
      principal: { authMode: 'oidc', provider: 'corp' },
      capturedAt: old()
    });
    assert.equal((await claim(runId)).paused, true);

    // A wake before any sign-in changes nothing and writes nothing.
    assert.deepEqual(await claim(runId, { reason: 'wake' }), {
      ok: false,
      code: 'PRINCIPAL_STALE',
      message: END_REASONS.PRINCIPAL_STALE,
      paused: true
    });
    assert.equal(await storeOf().highestEpoch(runId), 1);

    // Ada signs in; the wake hands over the groups taken then.
    const signedInAt = new Date().toISOString();
    await assert.rejects(
      claim(runId, {
        reason: 'wake',
        principalRefresh: { id: 'bob', groups: ['users'], capturedAt: signedInAt }
      }),
      TypeError
    );
    const woken = await claim(runId, {
      reason: 'wake',
      principalRefresh: { id: 'ada', groups: ['users'], capturedAt: signedInAt }
    });
    assert.equal(woken.ok, true);
    assert.equal(woken.handle.epoch, 2);
    assert.deepEqual(woken.handle.record.principal, { groups: ['users'], capturedAt: signedInAt });
    assert.ok(woken.principal.permissions.apps.has('desk'));

    // It waits again (an approval); the next wake runs on the groups the epoch carries.
    await storeOf().transition(woken.handle, 'wait', { waitingOn: { kind: 'interaction' } });
    const again = await claim(runId, { reason: 'wake' });
    assert.equal(again.ok, true);
    assert.equal(again.handle.epoch, 3);
    assert.equal(again.handle.record.principal.capturedAt, signedInAt);
  });

  it('do not take a sign-in time from the future', async () => {
    const runId = await job({
      principal: { authMode: 'oidc', provider: 'corp' },
      capturedAt: old()
    });
    const future = new Date(Date.now() + DAY).toISOString();
    const refused = await claim(runId, {
      principalRefresh: { id: 'ada', groups: ['users'], capturedAt: future }
    });
    assert.equal(refused.code, 'PRINCIPAL_STALE');
  });

  it('leave a person’s own run, a local account and a switched-off rule alone', () => {
    const head = (origin, authMode) => ({
      origin,
      principalRef: { type: 'user', id: 'ada', authMode, capturedAt: old() }
    });
    const now = Date.now();
    assert.equal(isPrincipalStale(head('schedule', 'oidc'), { now, maxAgeDays: 30 }), true);
    assert.equal(isPrincipalStale(head('schedule', 'proxy'), { now, maxAgeDays: 30 }), true);
    assert.equal(isPrincipalStale(head('person', 'oidc'), { now, maxAgeDays: 30 }), false);
    assert.equal(isPrincipalStale(head('schedule', 'local'), { now, maxAgeDays: 30 }), false);
    assert.equal(isPrincipalStale(head('schedule', 'oidc'), { now, maxAgeDays: 0 }), false);
    assert.equal(isPrincipalStale(head('schedule', 'oidc'), { now, maxAgeDays: 60 }), false);
  });
});

describe('a record that does not verify', () => {
  it('ends the job with JOB_INTEGRITY, reported once, and it is never claimed again', async () => {
    const runId = await job();
    const doc = await documents.get(RUN_JOBS_NAMESPACE, runId);
    await documents.put(RUN_JOBS_NAMESPACE, runId, {
      ...doc.data,
      recipe: { ...doc.data.recipe, chatId: 'chat-bob' }
    });
    integrity.length = 0;
    const refused = await claim(runId);
    assert.deepEqual(refused, {
      ok: false,
      code: JOB_INTEGRITY,
      message: END_REASONS[JOB_INTEGRITY],
      ended: true
    });
    assert.equal(integrity.length, 1);
    assert.equal((await claim(runId)).code, REFUSALS.FINAL);
    assert.equal(integrity.length, 1);
  });

  it('is audited by default and counted as the security event job_integrity, without content', async () => {
    const events = [];
    const counter = { add: (value, labels) => events.push([value, labels]), record() {} };
    initializeMetrics({
      getMeter: () => ({
        createHistogram: () => counter,
        createCounter: name => (name === 'ihub.security.events' ? counter : { add() {} }),
        createUpDownCounter: () => ({ add() {} }),
        createObservableGauge: () => ({ addCallback() {} })
      })
    });
    const runId = await job();
    const doc = await documents.get(RUN_JOBS_NAMESPACE, runId);
    await documents.put(RUN_JOBS_NAMESPACE, runId, { ...doc.data, kind: 'edited' });
    // The store as the product builds it: no report of its own.
    const store = new JobStore({ documents, seal: createJobSeal({ keySource: () => KEY }) });
    const ended = await store.failIntegrity(runId, { workerId: WORKER, record: 'head' });
    assert.equal(ended.ok, true);

    assert.deepEqual(events, [[1, { 'security.event': 'job_integrity' }]]);
    const { entries } = await queryAuditLog({ resource: 'runJob' });
    const entry = entries.find(candidate => candidate.resourceId === runId);
    assert.ok(entry, 'an audit entry for the run');
    assert.equal(entry.action, 'verify');
    assert.equal(entry.result, 'failure');
    assert.deepEqual(entry.details, { code: JOB_INTEGRITY, record: 'head', epoch: ended.epoch });
    assert.equal(JSON.stringify(entry).includes('edited'), false);
    assert.deepEqual(validateAuditEntry(entry), { success: true });
  });
});
