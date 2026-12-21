// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A goal that reaches a limit of its run goes on in a new run of the chat
 * (slice G "G2b", `agents/goalContinuation.js`): the decider allows it while
 * `runs.autonomous.maxContinuations` does, the event carries the handover note
 * and the goal as server state, the woken turn works on the goal again, and
 * the source fires only its own events.
 *
 * Run: node --test server/tests/agents/goalContinuation.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import {
  EVENT_SEAL_INFO,
  EventQueue,
  setEventQueueForTests
} from '../../services/run/events/EventQueue.js';
import {
  GOAL_CONTINUATION_SOURCE_ID,
  GoalContinuationSource,
  areGoalContinuationsConfigured,
  continuationDecider,
  continuationOf,
  handoverNote,
  noticeLostContinuation,
  scheduleGoalContinuation
} from '../../services/agents/goalContinuation.js';
import { wakeOfEvent, wakeRequestOf } from '../../services/followups/followUpTurn.js';
import { wakeMarkerOf } from '../../services/chat/chatTurnStart.js';
import { GOAL_CONTINUE_EVENT_TYPE } from '../../../shared/goalRuns.js';

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => '7c'.repeat(32)
});

const NOW = Date.parse('2026-12-19T09:00:00.000Z');
const ADA = Object.freeze({ id: 'ada', groups: ['users'] });
const FEATURES = { agents: true, goalRuns: true };
const PLATFORM = { runs: {} };
const GOAL = Object.freeze({
  text: 'Collect the prices of all 40 suppliers.',
  doneWhen: 'A table of 40 rows.'
});

let scratch;
let queue;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-goal-continuation-' });
});

after(async () => {
  setEventQueueForTests(null);
  await scratch?.stop();
});

beforeEach(() => {
  queue = new EventQueue({ documents: scratch.documents, seal, now: () => NOW });
  setEventQueueForTests(queue);
});

const turnOf = (extra = {}) => ({ user: ADA, chatId: 'chat-g', goal: GOAL, wake: null, ...extra });

describe('whether a goal goes on in a new run', () => {
  it('needs the features agents and goalRuns and chat turns on the run service', () => {
    assert.equal(areGoalContinuationsConfigured(FEATURES, PLATFORM), true);
    assert.equal(areGoalContinuationsConfigured({ agents: true }, PLATFORM), false);
    assert.equal(areGoalContinuationsConfigured({ goalRuns: true }, PLATFORM), false);
    assert.equal(
      areGoalContinuationsConfigured(FEATURES, { runs: { chatJobs: false } }),
      false,
      'without chat jobs nothing can wake the chat'
    );
  });

  it('goes on up to maxContinuations times, counted from the wake', () => {
    const scheduled = [];
    const deps = {
      features: FEATURES,
      platform: { runs: { autonomous: { maxContinuations: 2 } } },
      groups: {},
      schedule: async params => scheduled.push(params)
    };
    const first = continuationDecider(turnOf({ runId: 'run-1' }), deps);
    assert.equal(first({ reason: 'budget_time', open: ['30 suppliers'] }), true);
    assert.equal(scheduled[0].continuation, 1);
    assert.equal(scheduled[0].max, 2);
    assert.equal(scheduled[0].reason, 'budget_time');
    assert.deepEqual(scheduled[0].goal, GOAL);
    assert.equal(scheduled[0].runId, 'run-1');

    const wake = { type: GOAL_CONTINUE_EVENT_TYPE, fields: { continuation: 1 } };
    assert.equal(typeof continuationDecider(turnOf({ wake }), deps), 'function');
    const last = { type: GOAL_CONTINUE_EVENT_TYPE, fields: { continuation: 2 } };
    assert.equal(continuationDecider(turnOf({ wake: last }), deps), null, 'the count is used up');
  });

  it('does not go on with the setting at 0, in a temporary chat, without a goal or with the feature off', () => {
    const base = { features: FEATURES, platform: PLATFORM, groups: {}, schedule: async () => {} };
    assert.equal(typeof continuationDecider(turnOf(), base), 'function', 'default 3');
    assert.equal(
      continuationDecider(turnOf(), {
        ...base,
        platform: { runs: { autonomous: { maxContinuations: 0 } } }
      }),
      null
    );
    assert.equal(continuationDecider(turnOf({ temporary: true }), base), null);
    assert.equal(continuationDecider(turnOf({ goal: null }), base), null);
    assert.equal(continuationDecider(turnOf(), { ...base, features: { agents: true } }), null);
  });

  it('lets a group lower the count', () => {
    const decide = continuationDecider(turnOf({ user: { id: 'ada', groups: ['interns'] } }), {
      features: FEATURES,
      platform: PLATFORM,
      groups: { interns: { id: 'interns', runLimits: { autonomous: { maxContinuations: 0 } } } },
      schedule: async () => {}
    });
    assert.equal(decide, null);
  });

  it('a schedule that fails is logged, not thrown into the run, and the run tells the person', async () => {
    const withdrawn = [];
    const decide = continuationDecider(turnOf({ runId: 'run-9' }), {
      features: FEATURES,
      platform: PLATFORM,
      groups: {},
      schedule: async () => {
        throw new Error('storage down');
      },
      withdraw: async params => withdrawn.push(params)
    });
    assert.equal(decide({ reason: 'budget_tokens' }), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(withdrawn, [{ chatId: 'chat-g', runId: 'run-9', reason: 'budget_tokens' }]);
  });

  it('goes on only for a run of the chat owner', () => {
    const base = { features: FEATURES, platform: PLATFORM, groups: {}, schedule: async () => {} };
    assert.equal(
      typeof continuationDecider(turnOf({ persistence: { ownerId: 'ada' } }), base),
      'function'
    );
    assert.equal(
      continuationDecider(turnOf({ persistence: { ownerId: 'bob' } }), base),
      null,
      "a run of another person in the owner's chat ends at its limit"
    );
    assert.equal(continuationDecider(turnOf({ ownerId: 'bob' }), base), null);
    assert.equal(
      continuationDecider(turnOf({ persistence: { ownerId: 'ada', temporary: true } }), base),
      null,
      'a temporary chat, as the turn stores it'
    );
  });

  it('a continuation that ends without its run reports the run before', async () => {
    const withdrawn = [];
    const withdraw = async params => withdrawn.push(params);
    await noticeLostContinuation(
      {
        type: GOAL_CONTINUE_EVENT_TYPE,
        chatId: 'chat-g',
        payload: { fields: { continuesRun: 'run-1', reason: 'budget_rounds' } }
      },
      { withdraw }
    );
    await noticeLostContinuation({ type: 'followup', chatId: 'chat-g' }, { withdraw });
    assert.deepEqual(withdrawn, [{ chatId: 'chat-g', runId: 'run-1', reason: 'budget_rounds' }]);
  });
});

describe('the handover note', () => {
  it('says which limit, the goal, the condition, what is open and where to read the rest', () => {
    const note = handoverNote({
      goal: GOAL.text,
      doneWhen: GOAL.doneWhen,
      reason: 'budget_rounds',
      open: ['Suppliers 11 to 40 are missing.'],
      continuation: 1,
      max: 3
    });
    assert.match(note, /^Continuation 1 of at most 3: the run before reached its tool rounds/);
    assert.match(note, /Goal: Collect the prices of all 40 suppliers\./);
    assert.match(note, /Done when: A table of 40 rows\./);
    assert.match(note, /- Suppliers 11 to 40 are missing\./);
    assert.match(note, /recall_tool_result/);
  });

  it('cuts long open items and keeps at most ten', () => {
    const open = Array.from({ length: 15 }, (_, i) => `${i} ${'x'.repeat(900)}`);
    const note = handoverNote({ goal: 'g', reason: 'budget_time', open, continuation: 2, max: 3 });
    assert.equal(note.split('\n').filter(line => line.startsWith('- ')).length, 10);
    assert.ok(note.length < 7000);
  });
});

describe('the event and the woken turn', () => {
  it('stores the note as text and the goal and count as fields, due at once', async () => {
    const event = await scheduleGoalContinuation(
      {
        user: ADA,
        chatId: 'chat-g1',
        ownerId: 'ada',
        goal: GOAL,
        continuation: 1,
        max: 3,
        reason: 'budget_time',
        open: ['30 suppliers'],
        runId: 'run-before'
      },
      {
        queue,
        now: () => NOW,
        principalRefOf: user => ({ type: 'user', id: user.id }),
        onScheduled: () => {}
      }
    );
    assert.equal(event.type, GOAL_CONTINUE_EVENT_TYPE);
    assert.equal(event.origin, 'followup');
    assert.equal(event.generation, 1);
    assert.equal(event.dueAt, new Date(NOW).toISOString());
    assert.match(event.payload.text, /reached its time limit/);
    assert.deepEqual(event.payload.fields, {
      goal: GOAL.text,
      doneWhen: GOAL.doneWhen,
      continuation: 1,
      reason: 'budget_time',
      continuesRun: 'run-before'
    });
    assert.deepEqual(event.payload.owner, { type: 'user', id: 'ada' });

    const wake = wakeOfEvent(event, { id: 'chat-g1' });
    assert.equal(continuationOf(wake), 1);
    const request = wakeRequestOf({
      recipe: { source: 'event', chatId: 'chat-g1', appId: 'agent', eventId: event.id },
      event,
      chat: { id: 'chat-g1', settings: {} },
      question: null,
      user: ADA
    });
    // The goal comes back as the server stored it; the message stays empty.
    assert.deepEqual(request.goal, { doneWhen: GOAL.doneWhen });
    assert.deepEqual(request.message, { content: '' });
    assert.equal(request.wake.fields.goal, GOAL.text);
    assert.equal(request.origin, 'followup');

    const marker = wakeMarkerOf(wake);
    assert.equal(marker.type, GOAL_CONTINUE_EVENT_TYPE);
    assert.equal(marker.continuation, 1);
    assert.equal(JSON.stringify(marker).includes('suppliers'), false, 'no text on the marker');
  });

  it('a follow-up wakes a turn without a goal', () => {
    assert.equal(continuationOf({ type: 'followup', fields: { continuation: 4 } }), 0);
    assert.equal(continuationOf(null), 0);
  });
});

describe('the source', () => {
  it('looks after goal.continue events only', () => {
    const source = new GoalContinuationSource({ queue, configured: () => true });
    assert.equal(source.id, GOAL_CONTINUATION_SOURCE_ID);
    source._entries = [];
    source.note({ id: 'e1', type: 'followup', chatId: 'c' });
    source.note({ id: 'e2', type: GOAL_CONTINUE_EVENT_TYPE, chatId: 'c' });
    assert.deepEqual(
      source._entries.map(entry => entry.event.id),
      ['e2']
    );
  });
});
