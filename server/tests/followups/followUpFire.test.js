// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Follow-ups that came due become runs (`followups/followUpFire.js`): fired
 * once under the chat's run claim, cancelled when late or when the chat is
 * gone, and completed by another process when the one that fired stopped.
 *
 * Run: node --test server/tests/followups/followUpFire.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import { EVENT_SEAL_INFO, EventQueue } from '../../services/run/events/EventQueue.js';
import { WakeCounter } from '../../services/run/events/wakeLimits.js';
import { ChatRunClaims } from '../../services/chat/chatRunClaim.js';
import {
  announceEventWritten,
  onEventWritten,
  resetEventAnnounceForTests
} from '../../services/run/events/eventAnnounce.js';
import {
  FOLLOWUP_END_CODES,
  FollowUpSource,
  MAX_ATTEMPTS,
  STALE_CLAIM_MS,
  followUpJobSpec,
  followUpRunId,
  runOfEvent
} from '../../services/followups/followUpFire.js';

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => 'ef'.repeat(32)
});

const DUE = Date.parse('2026-12-14T09:00:00.000Z');
const PLATFORM = { runs: { chatJobs: true }, followUps: { maxLatenessMinutes: 60 } };
const OWNER = Object.freeze({
  type: 'user',
  id: 'ada',
  authMode: 'local',
  provider: null,
  groups: ['users'],
  recorded: true,
  capturedAt: '2026-12-13T10:00:00.000Z'
});

let scratch;
let clock;
let queue;
let claims;
let chats;
let executor;
let chatCount = 0;

/** A run executor that records what it is asked: admission, jobs, pokes. */
function fakeExecutor() {
  const entries = new Map();
  const jobs = new Map();
  const submits = [];
  return {
    entries,
    jobs,
    submits,
    refuse: false,
    admission: {
      async quotaOf() {
        return { entries: [...entries.values()] };
      },
      async markQueued(_principalId, runId) {
        const entry = entries.get(runId);
        if (!entry) return { ok: false, code: 'RUN_QUEUE_FULL' };
        entry.state = 'queued';
        return { ok: true };
      }
    },
    store: {
      async read(runId) {
        const job = jobs.get(runId);
        return job ? { runId, head: job.head, headMissing: false, state: job.state } : null;
      }
    },
    async submit(spec) {
      submits.push(spec);
      if (this.refuse) {
        const error = new Error('full');
        error.code = 'RUN_QUEUE_FULL';
        throw error;
      }
      entries.set(spec.runId, { runId: spec.runId, state: 'queued' });
      if (!jobs.has(spec.runId)) jobs.set(spec.runId, { head: spec, state: 'queued' });
      return { runId: spec.runId, created: true };
    },
    poke() {
      return null;
    }
  };
}

function source(overrides = {}) {
  return new FollowUpSource({
    queue,
    claims,
    chats: { getChat: async id => chats.get(id) || null },
    executor: () => executor,
    wakes: overrides.wakes || new WakeCounter({ now: () => clock }),
    configured: () => true,
    agents: overrides.agents,
    platform: () => overrides.platform || PLATFORM
  });
}

/** A chat of Ada's with a pending follow-up due at {@link DUE}. */
async function followUp(fields = {}) {
  chatCount += 1;
  const chat = { id: `chat-fire-${chatCount}`, ownerId: 'ada', appId: 'chat', modelId: 'gpt' };
  chats.set(chat.id, chat);
  const event = await queue.create({
    chatId: chat.id,
    ownerId: 'ada',
    type: 'followup',
    origin: 'followup',
    by: 'ada',
    generation: 1,
    payload: { text: 'Check the ticket.', fields: { timezone: 'Europe/Berlin' }, owner: OWNER },
    dueAt: new Date(DUE).toISOString(),
    ...fields
  });
  return { chat, event };
}

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-followup-fire-' });
});

after(async () => {
  await scratch?.stop();
});

beforeEach(() => {
  clock = DUE + 1_000;
  chats = new Map();
  executor = fakeExecutor();
  queue = new EventQueue({ documents: scratch.documents, seal, now: () => clock });
  claims = new ChatRunClaims({
    documents: scratch.documents,
    workerId: 'boot:0:1',
    groundOf: async () => null,
    readJob: async runId => executor.store.read(runId),
    readEventClaim: key => queue.readClaim({ key }),
    now: () => clock
  });
});

/** An agent store with one paused agent. */
const PAUSED_AGENT = 'agt_0123456789abcdef0123456789abcdef';
const pausedAgents = {
  isAvailable: () => true,
  get: async id =>
    id === PAUSED_AGENT
      ? { id, pause: { pausedAt: '2026-12-14T08:00:00.000Z', reason: 'x' } }
      : null
};

describe('firing a due follow-up', () => {
  it('ends cancelled while the agent of its chat is paused', async () => {
    const { chat } = await followUp();
    chats.set(chat.id, { ...chat, appId: PAUSED_AGENT });
    await source({ agents: pausedAgents }).runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'cancelled');
    assert.equal(entry.claim.reason, 'AGENT_PAUSED');
  });

  it('admits one job in the unattended pool and marks the event consumed', async () => {
    const { chat, event } = await followUp();
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 1);
    const spec = executor.submits[0];
    assert.equal(spec.runId, followUpRunId(event.id, 1, 1));
    assert.equal(spec.origin, 'followup');
    assert.equal(spec.pool, 'unattended');
    assert.deepEqual(spec.recipe, {
      source: 'event',
      appId: 'chat',
      chatId: chat.id,
      eventId: event.id,
      modelId: 'gpt'
    });
    assert.equal(spec.principalRef.id, 'ada');
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'consumed');
    assert.equal(entry.claim.outcome, 'fire');
    assert.equal(entry.claim.doneRunId, spec.runId);
    // The chat's run claim belongs to the event.
    const top = await claims.highest(chat.id);
    assert.equal(top.data.eventKey, event.key);
    assert.equal(top.data.origin, 'followup');
  });

  it('waits while it is not due', async () => {
    const { chat } = await followUp();
    clock = DUE - 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal((await queue.entries(chat.id))[0].state, 'pending');
  });

  it('leaves the follow-up pending while the chat has a run, and fires it after', async () => {
    const { chat } = await followUp();
    const person = await claims.claim({ chatId: chat.id, runId: 'chat-person', ownerId: 'ada' });
    assert.equal(person.ok, true);
    const fire = source();
    await fire.runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal((await queue.entries(chat.id))[0].state, 'pending');
    await claims.end(chat.id, 'chat-person');
    await fire.runDue({ now: clock });
    assert.equal(executor.submits.length, 1);
  });

  it('runs nothing when a cancel came first', async () => {
    const { chat, event } = await followUp();
    const fire = source();
    // The list was taken before the cancel.
    await fire.runDue({ now: DUE - 1_000 });
    await queue.claim(event, { outcome: 'cancel', by: 'ada' });
    await fire.runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'cancelled');
    // The chat is free again.
    assert.equal((await claims.state(chat.id)).busy, false);
  });

  it('cancels a follow-up more than maxLatenessMinutes late, with the reason', async () => {
    const { chat } = await followUp();
    clock = DUE + 61 * 60_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'cancelled');
    assert.equal(entry.claim.reason, FOLLOWUP_END_CODES.LATE);
  });

  it('fires a follow-up missed during an outage that is still within the bound', async () => {
    await followUp();
    clock = DUE + 59 * 60_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 1);
  });

  it('cancels a follow-up whose chat is gone or no longer the owner’s', async () => {
    const gone = await followUp();
    chats.delete(gone.chat.id);
    const moved = await followUp();
    chats.set(moved.chat.id, { ...moved.chat, ownerId: 'bob' });
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    for (const { chat } of [gone, moved]) {
      const [entry] = await queue.entries(chat.id);
      assert.equal(entry.claim.reason, FOLLOWUP_END_CODES.CHAT_GONE);
    }
  });

  it('cancels the follow-ups when runs are switched off', async () => {
    const { chat } = await followUp();
    await source({ platform: { runs: { chatJobs: false } } }).runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal((await queue.entries(chat.id))[0].claim.reason, FOLLOWUP_END_CODES.UNAVAILABLE);
  });

  it('ends the event cancelled over the wake limits, and lets go of the chat', async () => {
    const { chat } = await followUp({ generation: 4 });
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'cancelled');
    assert.equal(entry.claim.endedAs.code, 'WAKE_GENERATION_LIMIT');
    assert.equal((await claims.state(chat.id)).busy, false);
  });

  it('two sources that look at the same moment admit one job', async () => {
    await followUp();
    await Promise.all([source().runDue({ now: clock }), source().runDue({ now: clock })]);
    assert.equal(new Set(executor.submits.map(spec => spec.runId)).size, 1);
    assert.equal(executor.submits.length, 1);
  });
});

describe('the chat run claim of a fired follow-up', () => {
  it('keeps the chat busy until the job the event names is final', async () => {
    const { chat, event } = await followUp();
    await source().runDue({ now: clock });
    assert.equal((await claims.state(chat.id)).busy, true);
    const person = await claims.claim({ chatId: chat.id, runId: 'chat-person', ownerId: 'ada' });
    assert.equal(person.ok, false);
    assert.equal(person.code, 'CHAT_BUSY');
    executor.jobs.get(followUpRunId(event.id, 1, 1)).state = 'done';
    assert.equal((await claims.state(chat.id)).busy, false);
  });
});

describe('completing a fire claim its holder left', () => {
  it('admits attempt 2 under a new run id when attempt 1 was never acknowledged', async () => {
    const { chat, event } = await followUp();
    executor.refuse = true;
    const fire = source();
    await fire.runDue({ now: clock });
    assert.equal((await queue.entries(chat.id))[0].state, 'claimed');
    executor.refuse = false;
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    const runIds = executor.submits.map(spec => spec.runId);
    assert.deepEqual(runIds, [followUpRunId(event.id, 1, 1), followUpRunId(event.id, 1, 2)]);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'consumed');
    assert.equal(entry.claim.doneRunId, followUpRunId(event.id, 1, 2));
    assert.equal(await runOfEvent(queue, event, entry.claim), followUpRunId(event.id, 1, 2));
    // The chat claim the event holds names the attempt that runs.
    assert.equal((await claims.highest(chat.id)).data.runId, followUpRunId(event.id, 1, 2));
  });

  it('ends NOT_ADMITTED after the last attempt, and lets go of the chat', async () => {
    const { chat, event } = await followUp();
    executor.refuse = true;
    // Never late: only the attempt limit can end it.
    const platform = { ...PLATFORM, followUps: { maxLatenessMinutes: 24 * 60 } };
    await source({ platform }).runDue({ now: clock });
    for (let tick = 0; tick < MAX_ATTEMPTS + 3; tick += 1) {
      clock += STALE_CLAIM_MS + 1_000;
      await source({ platform }).runDue({ now: clock });
    }
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.claim.endedAs?.code, FOLLOWUP_END_CODES.NOT_ADMITTED);
    assert.equal(executor.submits.length, MAX_ATTEMPTS);
    assert.equal(
      new Set(executor.submits.map(spec => spec.runId)).size,
      MAX_ATTEMPTS,
      'each attempt is admitted once, under its own run id'
    );
    assert.equal(await runOfEvent(queue, event, entry.claim), null);
    assert.equal((await claims.state(chat.id)).busy, false);
  });

  it('only sets done when the admission of attempt 1 was confirmed', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await claims.claim({ chatId: chat.id, runId, ownerId: 'ada', eventKey: event.key });
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    executor.entries.set(runId, { runId, state: 'queued' });
    executor.jobs.set(runId, { head: {}, state: 'queued' });
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'consumed');
    assert.equal(entry.claim.doneRunId, runId);
  });

  it('confirms a reservation whose job head exists (admission step 3)', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await claims.claim({ chatId: chat.id, runId, ownerId: 'ada', eventKey: event.key });
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    executor.entries.set(runId, { runId, state: 'reserved' });
    executor.jobs.set(runId, { head: {}, state: 'queued' });
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.entries.get(runId).state, 'queued');
    assert.equal((await queue.entries(chat.id))[0].claim.doneRunId, runId);
  });

  it('waits on a reservation without a head: its creator may still continue', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await claims.claim({ chatId: chat.id, runId, ownerId: 'ada', eventKey: event.key });
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    executor.entries.set(runId, { runId, state: 'reserved' });
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal((await queue.entries(chat.id))[0].state, 'claimed');
  });

  it('a run that started already settles the claim on its run', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    await queue.mark(event, 'start', { runId });
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal((await queue.entries(chat.id))[0].claim.doneRunId, runId);
  });

  it('past the lateness bound the event ends cancelled and nothing runs', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await claims.claim({ chatId: chat.id, runId, ownerId: 'ada', eventKey: event.key });
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    clock = DUE + 2 * 60 * 60_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    const [entry] = await queue.entries(chat.id);
    assert.equal(entry.state, 'cancelled');
    assert.equal(entry.claim.endedAs.code, FOLLOWUP_END_CODES.LATE);
    assert.equal((await claims.state(chat.id)).busy, false);
  });

  it('two completers at the same time decide one attempt 2', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await claims.claim({ chatId: chat.id, runId, ownerId: 'ada', eventKey: event.key });
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    clock += STALE_CLAIM_MS + 1_000;
    await Promise.all([source().runDue({ now: clock }), source().runDue({ now: clock })]);
    assert.deepEqual(
      [...new Set(executor.submits.map(spec => spec.runId))],
      [followUpRunId(event.id, 1, 2)]
    );
    assert.equal(await queue.readMark(event, 'admit3'), null);
  });

  it('leaves a stale claim when the chat’s run claim is another turn’s', async () => {
    const { chat, event } = await followUp();
    const runId = followUpRunId(event.id, 1, 1);
    await queue.claim(event, { outcome: 'fire', runId, by: 'system:followups' });
    await claims.claim({ chatId: chat.id, runId: 'chat-person', ownerId: 'ada' });
    clock += STALE_CLAIM_MS + 1_000;
    await source().runDue({ now: clock });
    assert.equal(executor.submits.length, 0);
    assert.equal(await queue.readMark(event, 'admit2'), null);
  });
});

describe('how the source learns of follow-ups', () => {
  it('lists the stored events only at the first look and after a rebuild', async () => {
    await followUp({ dueAt: new Date(DUE + 3_600_000).toISOString() });
    let scans = 0;
    const scan = queue.scan.bind(queue);
    queue.scan = async options => {
      scans += 1;
      return scan(options);
    };
    const fire = source();
    await fire.runDue({ now: clock });
    clock += 5 * 60_000;
    await fire.runDue({ now: clock });
    assert.equal(scans, 1);
    await fire.rebuild();
    await fire.runDue({ now: clock });
    assert.equal(scans, 2);
  });

  it('fires a follow-up written on another worker once it is announced', async () => {
    const fire = source();
    await fire.runDue({ now: clock });
    const { chat, event } = await followUp();
    await fire.runDue({ now: clock });
    assert.equal(executor.submits.length, 0, 'not listed again: it waits for the announcement');
    await fire.noteWritten({ chatId: chat.id, eventId: event.id, type: 'followup' });
    await fire.noteWritten({ chatId: chat.id, eventId: event.id, type: 'followup' });
    await fire.runDue({ now: clock });
    assert.deepEqual(
      executor.submits.map(spec => spec.runId),
      [followUpRunId(event.id, 1, 1)]
    );
  });

  it('an announcement carries ids and the type only, and reaches local listeners', () => {
    const heard = [];
    const stop = onEventWritten(written => heard.push(written));
    try {
      announceEventWritten({
        chatId: 'c1',
        id: 'e1',
        type: 'followup',
        payload: { text: 'secret' }
      });
      announceEventWritten({ chatId: 'c1', type: 'followup' });
    } finally {
      stop();
      resetEventAnnounceForTests();
    }
    assert.deepEqual(heard, [{ chatId: 'c1', eventId: 'e1', type: 'followup' }]);
  });
});

describe('the job spec of a follow-up', () => {
  it('names the event, the chat and the owner, never the prompt', () => {
    const spec = followUpJobSpec(
      {
        id: 'e1',
        ownerId: 'ada',
        createdAt: '2026-12-14T08:00:00.000Z',
        payload: { text: 'secret prompt', owner: OWNER }
      },
      { id: 'c1', appId: 'chat', modelId: null },
      'followup-e1.g1.a1'
    );
    assert.equal(JSON.stringify(spec).includes('secret prompt'), false);
    assert.equal(spec.recipe.eventId, 'e1');
    assert.equal(spec.principalRef.capturedAt, OWNER.capturedAt);
    assert.equal(spec.model, null);
  });
});
