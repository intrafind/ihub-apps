// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/runs/{runId}/_run-again` and `POST /api/runs/{runId}/_leave-as-is`
 * over the real run access check, the real run ledger and the real run
 * summaries (`runAccessHarness`). Only the start of the new chat turn is the
 * test's: it records what it was asked to start.
 *
 * - `GET /api/runs/{runId}` of a run that stopped at a call whose outcome is
 *   unknown says `needs_attention` and carries the card: the owner gets the
 *   arguments and the actions, an admin neither.
 * - Only the owner chooses: another user and an admin get 403, the owner 202
 *   with `Location` naming the new run; the new turn is asked to continue the
 *   run with that call.
 * - The choice is made once: a second "Run again" and a "Leave as is"
 *   afterwards answer 409 `RUN_AGAIN_NOT_AVAILABLE`, and the run no longer
 *   needs attention.
 * - A start that is refused takes the choice back, and so does a new run
 *   that refuses before anything ran (`RUN_AGAIN_NOT_AVAILABLE` on its end);
 *   a new run that ran keeps it.
 * - A scheduled run's chat runs it again with the task's files in scope.
 * - A call the run did not stop at, and a body without a call id, are refused.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from '../helpers/runAccessHarness.js';

const PASSWORD = 'pw-Very-Secret-42';
const ARGS = { to: 'team@example.com', password: PASSWORD };

let h;
let RUN_LOG_EVENTS;
let hashPayload;
let getRunSummaryRepository;
let runAgainService;
/** What the routes asked the chat turn starter for, and what it answers. */
const starts = [];
let nextStart = null;

before(async () => {
  h = await startRunAccessHarness({
    runRouteDeps: {
      startChatTurn: async (request, ctx) => {
        starts.push({ request, ctx });
        if (nextStart) return nextStart(request, ctx);
        return { runId: `chat-new-${starts.length}`, done: Promise.resolve({ status: 'ran' }) };
      }
    }
  });
  ({ RUN_LOG_EVENTS } = await import('../../../shared/runEvents.js'));
  ({ hashPayload } = await import('../../services/loop/RunLog.js'));
  ({ getRunSummaryRepository } = await import('../../services/runtime/RunSummaryRepository.js'));
  ({ runAgain: runAgainService } = await import('../../services/run/runAgain.js'));
});

after(async () => {
  await h?.stop();
});

/** A run of the owner that stopped while the write `mail__send` was in flight. */
async function stoppedRun() {
  const run = await h.seedUserRun(USERS.owner);
  const messages = [{ role: 'user', content: 'Send the report.' }];
  h.runLog.append(run.runId, RUN_LOG_EVENTS.REQUEST_HEADER, {
    step: 1,
    purpose: 'agent-step',
    reason: 'initial',
    requestId: 'req-1',
    model: 'm',
    provider: 'openai',
    requestHash: 'x',
    toolSchemasHash: null,
    messages,
    messageCount: 1,
    messagesHash: hashPayload(messages)
  });
  h.runLog.append(run.runId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
    step: 1,
    content: '',
    toolCalls: [{ id: 'call_mail', name: 'mail__send', arguments: JSON.stringify(ARGS) }]
  });
  h.runLog.append(run.runId, RUN_LOG_EVENTS.TOOL_CALL, {
    step: 1,
    callId: 'call_mail',
    toolId: 'mail__send',
    name: 'mail__send',
    title: 'Send mail',
    integration: 'Company Mail',
    args: ARGS
  });
  h.runLog.endRun(run.runId, {
    status: 'error',
    finishReason: 'error',
    error: { code: 'UNKNOWN_OUTCOME', message: 'unknown' },
    attention: {
      code: 'UNKNOWN_OUTCOME',
      needs: [
        { kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send', action: 'send' }
      ]
    }
  });
  await h.runLog.flush();
  return run;
}

const runAgain = (run, caller, body = { callId: 'call_mail' }) =>
  h.send('post', `/api/runs/${run.runId}/_run-again`, caller, body);

describe('a run that stopped at a call whose outcome is unknown', () => {
  it('reads as needs attention, with the card: arguments and actions for the owner only', async () => {
    const run = await stoppedRun();
    const own = await h.send('get', `/api/runs/${run.runId}`, { user: USERS.owner });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.state, 'needs_attention');
    assert.equal(own.body.endReason, 'UNKNOWN_OUTCOME');
    const [card] = own.body.attention;
    assert.equal(card.callId, 'call_mail');
    assert.deepEqual(card.inFlight.args, ARGS);
    assert.equal(card.inFlight.target, 'Company Mail');
    assert.deepEqual(
      card.actions.map(action => action.id),
      ['leaveAsIs', 'runAgain']
    );

    const reader = await h.send('get', `/api/runs/${run.runId}`, { user: USERS.governance });
    assert.equal(reader.status, 200);
    const [seen] = reader.body.attention;
    assert.deepEqual(seen.actions, [], 'another reader is offered nothing');
    assert.equal(seen.expectedAction.labelKey, 'needsAttention.notOwner', 'and told why');
    assert.equal(JSON.stringify(reader.body).includes(PASSWORD), false, 'nor the password');
  });

  it('is run again by its owner only, once, in a new run of the same chat', async () => {
    const run = await stoppedRun();
    assert.equal((await runAgain(run, { user: USERS.admin })).status, 403);
    assert.equal((await runAgain(run, { user: USERS.otherUser })).status, 403);
    assert.equal(starts.length, 0, 'nothing was started for them');

    const res = await runAgain(run, { user: USERS.owner });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.match(res.headers.location, /\/api\/runs\/chat-new-1$/);
    assert.deepEqual(res.body, { runId: 'chat-new-1', chatId: run.chatId });
    const [{ request, ctx }] = starts;
    assert.equal(request.chatId, run.chatId);
    assert.equal(request.appId, 'chat');
    assert.deepEqual(request.runAgain, { runId: run.runId, callId: 'call_mail', fileScopes: [] });
    assert.equal(request.message.content, '', 'no message of the person');
    assert.equal(ctx.user.id, USERS.owner.id);

    const summary = await getRunSummaryRepository().get(run.runId);
    assert.equal(summary.attention.resolution, 'rerun');
    assert.equal(summary.attention.rerunRunId, 'chat-new-1');

    const twice = await runAgain(run, { user: USERS.owner });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.code, 'RUN_AGAIN_NOT_AVAILABLE');
    const leave = await h.send('post', `/api/runs/${run.runId}/_leave-as-is`, {
      user: USERS.owner
    });
    assert.equal(leave.status, 409);
    assert.equal(starts.length, 1, 'one run started');

    const read = await h.send('get', `/api/runs/${run.runId}`, { user: USERS.owner });
    assert.notEqual(read.body.state, 'needs_attention');
    assert.equal(read.body.attention[0].resolution.kind, 'rerun');
    assert.deepEqual(read.body.attention[0].actions, []);
  });

  it('is left as it is by its owner: nothing starts, and it needs nothing more', async () => {
    starts.length = 0;
    const run = await stoppedRun();
    const admin = await h.send('post', `/api/runs/${run.runId}/_leave-as-is`, {
      user: USERS.admin
    });
    assert.equal(admin.status, 403);
    const left = await h.send('post', `/api/runs/${run.runId}/_leave-as-is`, {
      user: USERS.owner
    });
    assert.equal(left.status, 204);
    assert.equal(starts.length, 0);
    const again = await runAgain(run, { user: USERS.owner });
    assert.equal(again.status, 409);
    const read = await h.send('get', `/api/runs/${run.runId}`, { user: USERS.owner });
    assert.equal(read.body.state, 'failed');
    assert.equal(read.body.attention[0].resolution.kind, 'left');
  });

  it('takes the choice back when the new run is refused', async () => {
    starts.length = 0;
    const run = await stoppedRun();
    nextStart = async () => ({
      refusal: { status: 409, code: 'CHAT_BUSY', message: 'An answer is being written' }
    });
    try {
      const busy = await runAgain(run, { user: USERS.owner });
      assert.equal(busy.status, 409);
      assert.equal(busy.body.code, 'CHAT_BUSY');
    } finally {
      nextStart = null;
    }
    const summary = await getRunSummaryRepository().get(run.runId);
    assert.equal(summary.attention.resolution, undefined, 'still the owner’s to choose');
    const ok = await runAgain(run, { user: USERS.owner });
    assert.equal(ok.status, 202);
  });

  it('takes the choice back when the new run refuses before anything ran', async () => {
    starts.length = 0;
    const run = await stoppedRun();
    // What the turn answers when its own check finds the transcript changed or
    // the tool gone (`ChatHost._planRunAgain`, through `refusedOutcome`).
    const started = await runAgainService({
      runId: run.runId,
      callId: 'call_mail',
      user: USERS.owner,
      startTurn: async () => ({
        runId: 'chat-refused',
        done: Promise.resolve({
          status: 'refused',
          told: true,
          refusal: {
            status: 409,
            code: 'RUN_AGAIN_NOT_AVAILABLE',
            message: 'The app no longer offers the tool of this action.',
            details: { reason: 'RUN_AGAIN_TOOL_GONE' }
          }
        })
      }),
      turnContext: {},
      request: { principalRef: { type: 'user', id: USERS.owner.id }, language: 'en' },
      ledger: h.runLog
    });
    assert.equal(started.runId, 'chat-refused');
    assert.equal((await getRunSummaryRepository().get(run.runId)).attention.resolution, 'rerun');
    await started.done;
    const { attention } = await getRunSummaryRepository().get(run.runId);
    assert.equal(attention.resolution, undefined, 'still the owner’s to choose');
    assert.equal(attention.rerunRunId, undefined);
    const read = await h.send('get', `/api/runs/${run.runId}`, { user: USERS.owner });
    assert.equal(read.body.state, 'needs_attention');
    assert.deepEqual(
      read.body.attention[0].actions.map(action => action.id),
      ['leaveAsIs', 'runAgain']
    );
    const ok = await runAgain(run, { user: USERS.owner });
    assert.equal(ok.status, 202);
  });

  it('keeps the choice when the new run ran, whatever its answer', async () => {
    starts.length = 0;
    const run = await stoppedRun();
    nextStart = async () => ({
      runId: 'chat-ran',
      done: Promise.resolve({ status: 'ran', result: { status: 'error' } })
    });
    let done;
    try {
      const started = await runAgainService({
        runId: run.runId,
        callId: 'call_mail',
        user: USERS.owner,
        startTurn: async request => nextStart(request),
        turnContext: {},
        request: { principalRef: { type: 'user', id: USERS.owner.id }, language: 'en' },
        ledger: h.runLog
      });
      done = started.done;
    } finally {
      nextStart = null;
    }
    await done;
    const summary = await getRunSummaryRepository().get(run.runId);
    assert.equal(summary.attention.resolution, 'rerun');
  });

  it('runs a scheduled run’s call again with the task’s files in scope', async () => {
    const run = await stoppedRun();
    const asked = [];
    const started = await runAgainService({
      runId: run.runId,
      callId: 'call_mail',
      user: USERS.owner,
      startTurn: async request => {
        asked.push(request);
        return { runId: 'chat-task-rerun', done: Promise.resolve({ status: 'ran' }) };
      },
      turnContext: {},
      request: { principalRef: { type: 'user', id: USERS.owner.id }, language: 'en' },
      ledger: h.runLog,
      chats: { getChat: async () => ({ id: run.chatId, origin: { taskId: 'st-weekly' } }) }
    });
    await started.done;
    assert.deepEqual(asked[0].runAgain.fileScopes, [{ type: 'task', id: 'st-weekly' }]);
  });

  it('refuses a call it did not stop at, and a body without a call id', async () => {
    const run = await stoppedRun();
    const other = await runAgain(run, { user: USERS.owner }, { callId: 'call_other' });
    assert.equal(other.status, 409);
    assert.equal(other.body.code, 'RUN_AGAIN_NOT_AVAILABLE');
    const none = await runAgain(run, { user: USERS.owner }, {});
    assert.equal(none.status, 400);
    assert.equal(none.body.code, 'VALIDATION_FAILED');
  });
});
