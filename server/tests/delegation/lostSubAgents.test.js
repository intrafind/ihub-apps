// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A restart tells the chat what was lost (#4667), on the real run service,
 * chat store, artifact store, event queue and registry; only the model is
 * scripted (`helpers/appRunEnv.js`):
 *
 * - a background sub-agent is kept in storage while it works and forgotten
 *   when it ended;
 * - one whose process ended gets one report with the reason `restart`, its
 *   row says why it stopped, and its chat is woken once, however often the
 *   server looks;
 * - one whose process lives, or whose end is recorded, gets none;
 * - at a shutdown a sub-agent ends with what it has and reports itself.
 *
 * Run: node --test server/tests/delegation/lostSubAgents.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// The environment first: it isolates the contents directory before the server loads.
import { startAppRunEnv } from '../helpers/appRunEnv.js';
import { turn } from '../helpers/scriptedModel.js';
import { RunService } from '../../services/run/RunService.js';
import { createRunContext, withToolGrant } from '../../services/run/RunContext.js';
import {
  _backgroundEnded,
  _resetDelegationState,
  childChatIdOf,
  childRunIdOf,
  delegate,
  endBackgroundAtShutdown
} from '../../services/delegation/childRun.js';
import { _resetBackground, cancelBackground } from '../../services/delegation/background.js';
import { getBackgroundRegistry } from '../../services/delegation/backgroundRegistry.js';
import { lostReportIdOf, reportLostSubAgents } from '../../services/delegation/lostSubAgents.js';
import { ReportWakeSource } from '../../services/delegation/reportWake.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { getArtifactRepository } from '../../services/artifacts/ArtifactRepository.js';
import { resolveChatOwner } from '../../services/chat/chatOwner.js';
import {
  EVENT_SEAL_INFO,
  EventQueue,
  getEventQueue,
  setEventQueueForTests
} from '../../services/run/events/EventQueue.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import { workerIdOf } from '../../services/run/jobs/JobStore.js';

const TASK = 'Read every supplier contract of 2025 and report which ones end this year.';
const REPORT = [
  '## Findings',
  'Three contracts end this year.',
  '## Evidence',
  'The contracts folder.',
  '## Open questions',
  'None.',
  '## Not done',
  'Nothing.'
].join('\n\n');

/** The worker of the server start before this one: its process is gone. */
const EARLIER_WORKER = 'earlier-boot:0:4711';

let env;
let service;
let user;
let app;
let parentChatId = 0;

before(async () => {
  env = await startAppRunEnv({
    features: { subAgents: true },
    platform: { runs: { chatJobs: true, subAgents: { background: true } } }
  });
  service = new RunService({ chatService: env.chatService });
  setEventQueueForTests(
    new EventQueue({
      seal: createRecordSeal({
        info: EVENT_SEAL_INFO,
        kinds: ['event', 'claim'],
        keySource: () => 'd5'.repeat(32)
      })
    })
  );
  user = env.user('u1', ['users']);
  app = env.configCache.getApps().data.find(entry => entry.id === 'specialist');
});

after(async () => {
  setEventQueueForTests(null);
  await env?.stop();
});

beforeEach(() => {
  env.reset();
  _resetDelegationState();
  _resetBackground();
});

async function parentTurn() {
  parentChatId += 1;
  const chatId = `lost-parent-chat-${parentChatId}`;
  const owner = await resolveChatOwner(user);
  await getChatRepository().ensureChat({ chatId, ownerId: owner.id, appId: app.id });
  const runId = `lost-chat-run-${parentChatId}`;
  const run = withToolGrant(createRunContext({ principal: user, origin: 'person' }), ['delegate'], {
    runId
  });
  return { chatId, run, runId, ownerId: owner.id, childRunId: childRunIdOf(runId, 'call-1') };
}

const callDelegate = ({ chatId, run, runId }, args = {}) =>
  delegate(
    { task: TASK, appConfig: app, chatId, language: 'en', user, background: true, ...args },
    { run, idempotencyKey: `${runId}:call-1` },
    { runService: service, background: { canUse: () => true } }
  );

const reportsOf = async chatId =>
  (await getEventQueue().entries(chatId, { type: 'delegate.report' })).map(entry => entry.event);

const entriesOf = async chatId =>
  (await getBackgroundRegistry().all()).filter(entry => entry.chatId === chatId);

const delegateOf = async childRunId =>
  (await getChatRepository().getChat(childChatIdOf(childRunId))).delegate;

/** The look of a server that started after the sub-agent's process ended. */
const afterRestart = (overrides = {}) =>
  reportLostSubAgents({
    workerId: workerIdOf({ bootId: 'later-boot' }),
    groundOf: async workerId => (workerId === EARLIER_WORKER ? 'exited' : null),
    isRunning: () => false,
    ...overrides
  });

/** A sub-agent that works, kept as one of the server start before this one. */
async function workingBeforeRestart(t) {
  const model = env.script(t, [turn.hang()]);
  const parent = await parentTurn();
  await callDelegate(parent);
  await model.waitForCall(1);
  const [entry] = await entriesOf(parent.chatId);
  await getBackgroundRegistry().add(parent.ownerId, { ...entry, workerId: EARLIER_WORKER });
  // The process of this test still runs it: stop it when the test is over.
  t.after(async () => {
    cancelBackground(parent.chatId, parent.childRunId);
    await _backgroundEnded(parent.childRunId);
  });
  return parent;
}

describe('a background sub-agent in the registry', () => {
  it('is kept while it works, without its task, and forgotten when it ended', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    await callDelegate(parent);
    await model.waitForCall(1);

    const [entry, ...more] = await entriesOf(parent.chatId);
    assert.equal(more.length, 0);
    assert.equal(entry.runId, parent.childRunId);
    assert.equal(entry.parentRunId, parent.runId);
    assert.equal(entry.ownerId, parent.ownerId);
    assert.equal(entry.workerId, workerIdOf());
    assert.equal(entry.generation, 1);
    assert.equal(entry.owner.id, user.id);
    assert.ok(entry.until > Date.now());
    assert.ok(!JSON.stringify(entry).includes('supplier'), 'no task text in the registry');

    cancelBackground(parent.chatId, parent.childRunId);
    await _backgroundEnded(parent.childRunId);
    assert.deepEqual(await entriesOf(parent.chatId), []);
  });
});

describe('a restart with a background sub-agent', () => {
  it('gives one report and one wake, and the row says why it stopped', async t => {
    const parent = await workingBeforeRestart(t);

    assert.deepEqual(await afterRestart(), { reported: 1, forgotten: 0 });

    const [event, ...more] = await reportsOf(parent.chatId);
    assert.equal(more.length, 0);
    assert.equal(event.id, lostReportIdOf(parent.childRunId));
    assert.equal(event.origin, 'child_report');
    assert.equal(event.taint, true);
    assert.equal(event.generation, 1);
    assert.equal(event.runId, parent.runId);
    assert.equal(event.ownerId, parent.ownerId);
    assert.equal(event.payload.fields.child, parent.childRunId);
    assert.equal(event.payload.fields.state, 'stopped');
    assert.equal(event.payload.owner.id, user.id);
    assert.match(event.payload.text, /The server was restarted before the sub-agent finished/);

    const record = await delegateOf(parent.childRunId);
    assert.equal(record.state, 'stopped');
    assert.equal(record.reason, 'restart');
    assert.equal(record.background, true);
    assert.ok(record.endedAt);
    const artifacts = await getArtifactRepository().list({ type: 'chat', id: parent.chatId });
    assert.equal(artifacts.length, 1, 'the report is stored in the chat');
    assert.equal(record.reportId, artifacts[0].id);
    assert.deepEqual(await entriesOf(parent.chatId), []);

    // The server looks again: nothing more.
    assert.deepEqual(await afterRestart(), { reported: 0, forgotten: 0 });
    assert.equal((await reportsOf(parent.chatId)).length, 1);
  });

  it('wakes the chat once through the report wake source', async t => {
    const parent = await workingBeforeRestart(t);
    const submits = [];
    const source = new ReportWakeSource({
      executor: () => ({
        store: { read: async () => null },
        submit: async spec => {
          submits.push(spec);
          return { runId: spec.runId, created: true };
        },
        poke: () => null
      }),
      configured: () => true,
      platform: () => env.configCache.getPlatform(),
      lost: deps => afterRestart(deps)
    });

    await source.rebuild({ now: Date.now(), reason: 'owner' });
    await source.runDue({ now: Date.now() });
    await source.rebuild({ now: Date.now(), reason: 'interval' });
    await source.runDue({ now: Date.now() });

    const woken = submits.filter(spec => spec.chatId === parent.chatId);
    assert.equal(woken.length, 1, 'one wake');
    assert.equal(woken[0].principalRef.id, user.id);
    assert.equal((await reportsOf(parent.chatId)).length, 1, 'one report');
  });

  it('writes the report again after a look that stopped before the row was set', async t => {
    const parent = await workingBeforeRestart(t);
    const chats = getChatRepository();
    let fail = true;
    const failing = {
      getChat: id => chats.getChat(id),
      recordDelegate: (...args) => {
        if (fail) throw new Error('storage');
        return chats.recordDelegate(...args);
      }
    };
    assert.deepEqual(await afterRestart({ chats: failing }), { reported: 0, forgotten: 0 });
    fail = false;
    assert.deepEqual(await afterRestart({ chats: failing }), { reported: 1, forgotten: 0 });
    assert.equal((await reportsOf(parent.chatId)).length, 1, 'still one report');
    assert.equal((await delegateOf(parent.childRunId)).reason, 'restart');
  });

  it('reports nothing for a sub-agent whose process lives', async t => {
    const parent = await workingBeforeRestart(t);
    assert.deepEqual(await afterRestart({ groundOf: async () => null }), {
      reported: 0,
      forgotten: 0
    });
    assert.deepEqual(await reportsOf(parent.chatId), []);
    assert.equal((await entriesOf(parent.chatId)).length, 1);
  });

  it('reports one whose time is over, whatever is known of its process', async t => {
    const parent = await workingBeforeRestart(t);
    const [entry] = await entriesOf(parent.chatId);
    assert.deepEqual(await afterRestart({ groundOf: async () => null, now: entry.until + 1 }), {
      reported: 1,
      forgotten: 0
    });
    assert.equal((await delegateOf(parent.childRunId)).reason, 'restart');
  });

  it('forgets an entry whose sub-agent recorded its end', async t => {
    env.script(t, [turn.text(REPORT)]);
    const parent = await parentTurn();
    await callDelegate(parent);
    await _backgroundEnded(parent.childRunId);
    assert.equal((await reportsOf(parent.chatId)).length, 1);
    // Its process ended after the report and before the entry was removed.
    await getBackgroundRegistry().add(parent.ownerId, {
      runId: parent.childRunId,
      chatId: parent.chatId,
      parentRunId: parent.runId,
      generation: 1,
      workerId: EARLIER_WORKER,
      until: Date.now() + 60000
    });

    assert.deepEqual(await afterRestart(), { reported: 0, forgotten: 1 });
    assert.equal((await reportsOf(parent.chatId)).length, 1);
    assert.equal((await delegateOf(parent.childRunId)).state, 'completed');
    assert.deepEqual(await entriesOf(parent.chatId), []);
  });
});

describe('a shutdown with a background sub-agent', () => {
  it('ends it with what it has, and it reports itself with the reason restart', async t => {
    const model = env.script(t, [turn.hang()]);
    const parent = await parentTurn();
    await callDelegate(parent);
    await model.waitForCall(1);

    assert.deepEqual(await endBackgroundAtShutdown(), { stopped: 1, reported: 1 });

    const [event, ...more] = await reportsOf(parent.chatId);
    assert.equal(more.length, 0);
    assert.equal(event.payload.fields.state, 'stopped');
    assert.match(event.payload.text, /The server was restarted before the sub-agent finished/);
    const record = await delegateOf(parent.childRunId);
    assert.equal(record.state, 'stopped');
    assert.equal(record.reason, 'restart');
    assert.deepEqual(await entriesOf(parent.chatId), []);
    // The next start finds nothing to report.
    assert.deepEqual(await afterRestart(), { reported: 0, forgotten: 0 });
  });

  it('has nothing to wait for when no sub-agent works', async () => {
    assert.deepEqual(await endBackgroundAtShutdown({ graceMs: 10 }), { stopped: 0, reported: 0 });
  });
});
