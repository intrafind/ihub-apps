// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A run that ended at a call whose outcome is unknown (#3777, #3782):
 *
 * - the card the server words for it (`services/run/needsAttention.js`):
 *   action, target, reason and what the person can do, "Leave as is" before
 *   "Run again…", actions for the owner only, the arguments as recorded for
 *   the owner and redacted for anyone else;
 * - every reason code a card can carry has its text in en and de;
 * - what is stored names ids only: a stored job document holds neither a
 *   password argument nor a bearer token from a URL, and neither does the
 *   run's summary;
 * - the run's journal stays while its owner has not chosen.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratchDocuments } from '../helpers/testStorage.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { hashPayload } from '../../services/loop/RunLog.js';
import { journalSweepable } from '../../services/loop/runLedgerStore.js';
import { normalizeRunSummary } from '../../services/runtime/RunSummaryRepository.js';
import {
  ATTENTION_RESOLUTIONS,
  NEEDS_ATTENTION_ACTIONS,
  NEEDS_ATTENTION_CODES,
  UNKNOWN_OUTCOME_RESULT,
  afterAttentionOf,
  attentionCardsOf,
  continuesRunOf,
  insertBeforeQuestion,
  unknownOutcomeMessages
} from '../../services/run/needsAttention.js';
import { RESUME_CODES, planResume } from '../../services/run/jobs/resume.js';
import {
  JobStore,
  RUN_CLAIMS_NAMESPACE,
  RUN_JOBS_NAMESPACE
} from '../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../services/run/jobs/jobSeal.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PASSWORD = 'pw-Very-Secret-42';
const TOKEN = 'tok_abcdef0123456789'; // gitleaks:allow (fake token, redaction test)
const ARGS = {
  to: 'team@example.com',
  password: PASSWORD,
  url: `https://mail.example.com/send?access_token=${TOKEN}`
};
const messages = [{ role: 'user', content: 'Send the report to the team.' }];

/** A journal that stopped while the write `send_mail` was in flight. */
function stoppedJournal() {
  return [
    { seq: 1, ts: '2026-12-01T10:41:00.000Z', type: RUN_LOG_EVENTS.RUN_START, data: {} },
    {
      seq: 2,
      ts: '2026-12-01T10:41:01.000Z',
      type: RUN_LOG_EVENTS.REQUEST_HEADER,
      data: {
        step: 1,
        purpose: 'agent-step',
        reason: 'initial',
        messages,
        messageCount: messages.length,
        messagesHash: hashPayload(messages)
      }
    },
    {
      seq: 3,
      ts: '2026-12-01T10:41:02.000Z',
      type: RUN_LOG_EVENTS.MESSAGE_ASSISTANT,
      data: {
        step: 1,
        content: '',
        toolCalls: [{ id: 'call_mail', name: 'mail__send', arguments: JSON.stringify(ARGS) }]
      }
    },
    {
      seq: 4,
      ts: '2026-12-01T10:42:00.000Z',
      type: RUN_LOG_EVENTS.TOOL_CALL,
      data: {
        step: 1,
        callId: 'call_mail',
        toolId: 'mail__send',
        name: 'mail__send',
        title: 'Send mail',
        integration: 'Company Mail',
        args: ARGS
      }
    }
  ];
}

const MAIL_TOOL = {
  id: 'mail__send',
  name: 'Company Mail: Send mail',
  sideEffect: 'write',
  _integration: { instanceId: 'mail', action: 'send', actionTitle: 'Send mail' }
};

describe('the card of a call whose outcome is unknown', () => {
  const attention = {
    code: 'UNKNOWN_OUTCOME',
    needs: [{ kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send', action: 'send' }]
  };

  it('names the action, the target, the time, the reason and what the owner can do', () => {
    const [card] = attentionCardsOf({ attention, events: stoppedJournal(), owner: true });
    assert.equal(card.kind, 'unknown_outcome');
    assert.equal(card.code, 'UNKNOWN_OUTCOME');
    assert.equal(card.callId, 'call_mail');
    assert.equal(card.labelKey, 'needsAttention.reasons.UNKNOWN_OUTCOME');
    assert.deepEqual(card.params, { action: 'Send mail' });
    assert.match(card.text, /"Send mail" was in progress/);
    assert.deepEqual(
      { ...card.inFlight, args: undefined },
      {
        toolTitle: 'Send mail',
        target: 'Company Mail',
        at: '2026-12-01T10:42:00.000Z',
        args: undefined
      }
    );
    assert.equal(card.expectedAction.labelKey, 'needsAttention.unknownOutcome.expected');
    assert.deepEqual(card.expectedAction.params, { target: 'Company Mail' });
    // "Leave as is" comes first; "Run again…" always confirms.
    assert.deepEqual(
      card.actions.map(action => [action.id, action.style, action.confirm === true]),
      [
        ['leaveAsIs', 'secondary', false],
        ['runAgain', 'primary', true]
      ]
    );
    assert.deepEqual(
      card.actions.map(action => action.id),
      [...NEEDS_ATTENTION_ACTIONS]
    );
    assert.equal(card.resolution, null);
  });

  it('of a workflow run says it continues the run instead of running it again', () => {
    // "Run again" on a workflow runs the step once more and goes on: k3s01's
    // run read the button and the warning as a restart of the whole run.
    assert.equal(continuesRunOf({ kind: 'workflow', refs: { engine: 'v2' } }), true);
    assert.equal(continuesRunOf({ kind: 'chat', refs: {} }), false);
    const [card] = attentionCardsOf({
      attention,
      events: stoppedJournal(),
      owner: true,
      continuesRun: true
    });
    assert.equal(card.continuesRun, true);
    assert.equal(card.actions[1].id, 'runAgain');
    assert.equal(card.actions[1].labelKey, 'needsAttention.actions.continueRun');
    assert.equal(card.expectedAction.labelKey, 'needsAttention.unknownOutcome.expectedContinue');
    const [chat] = attentionCardsOf({ attention, events: stoppedJournal(), owner: true });
    assert.equal(chat.continuesRun, false);
    assert.equal(chat.actions[1].labelKey, 'needsAttention.actions.runAgain');
  });

  it('gives the owner the arguments as recorded and anyone else redacted, without actions', () => {
    const [own] = attentionCardsOf({ attention, events: stoppedJournal(), owner: true });
    assert.deepEqual(own.inFlight.args, ARGS);
    const [other] = attentionCardsOf({ attention, events: stoppedJournal(), owner: false });
    const text = JSON.stringify(other);
    assert.equal(text.includes(PASSWORD), false, 'no password for another viewer');
    assert.equal(text.includes(TOKEN), false, 'no token for another viewer');
    assert.deepEqual(other.actions, []);
    // ...and is told why: only the owner chooses (not what to do, which they cannot).
    assert.equal(other.expectedAction.labelKey, 'needsAttention.notOwner');
    assert.match(other.expectedAction.text, /Only the person this run belongs to/);
    assert.equal(own.expectedAction.labelKey, 'needsAttention.unknownOutcome.expected');
  });

  it('shows the choice once it was made, and offers nothing more', () => {
    const [card] = attentionCardsOf({
      attention: {
        ...attention,
        resolution: 'rerun',
        resolvedAt: '2026-12-01T11:00:00.000Z',
        rerunRunId: 'chat-new'
      },
      events: stoppedJournal(),
      owner: true
    });
    assert.deepEqual(card.resolution, {
      kind: 'rerun',
      at: '2026-12-01T11:00:00.000Z',
      runId: 'chat-new'
    });
    assert.deepEqual(card.actions, []);
  });

  it('still names the call by its tool when the journal is gone', () => {
    const [card] = attentionCardsOf({ attention, events: [], owner: true });
    assert.equal(card.inFlight.toolTitle, 'mail__send');
    assert.equal(card.inFlight.target, null);
    assert.equal(card.expectedAction.labelKey, 'needsAttention.unknownOutcome.expectedNoTarget');
  });
});

describe('the texts of a card', () => {
  const read = lang =>
    JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'i18n', `${lang}.json`), 'utf8'));
  const lookup = (bundle, key) => key.split('.').reduce((node, part) => node?.[part], bundle);

  for (const lang of ['en', 'de']) {
    it(`has every reason code, action and expected action in ${lang}`, () => {
      const bundle = read(lang);
      const [card] = attentionCardsOf({
        attention: {
          code: 'UNKNOWN_OUTCOME',
          needs: [{ kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send' }]
        },
        events: stoppedJournal(),
        owner: true
      });
      const keys = [
        ...NEEDS_ATTENTION_CODES.map(code => `needsAttention.reasons.${code}`),
        ...card.actions.map(action => action.labelKey),
        card.expectedAction.labelKey,
        'needsAttention.unknownOutcome.expectedNoTarget',
        'needsAttention.notOwner',
        ...Object.values(ATTENTION_RESOLUTIONS).flatMap(kind => [
          `needsAttention.resolution.${kind}`,
          `needsAttention.resolution.${kind}NoTime`
        ]),
        'needsAttention.title',
        'needsAttention.confirm.title',
        'needsAttention.confirm.confirm',
        'apiErrors.RUN_AGAIN_NOT_AVAILABLE'
      ];
      for (const key of keys) {
        assert.equal(typeof lookup(bundle, key), 'string', `${lang}: ${key}`);
      }
      // The server's English fallback and the en text say the same.
      if (lang === 'en') {
        assert.equal(
          lookup(bundle, card.labelKey).replace('{{action}}', card.params.action),
          card.text
        );
      }
    });
  }
});

describe('what is stored names ids only', () => {
  let scratch;
  before(async () => {
    scratch = await scratchDocuments({ prefix: 'ihub-needs-attention-' });
  });
  after(async () => {
    await scratch?.stop();
  });

  it('a stored job document holds neither a password argument nor a bearer token', async () => {
    const plan = await planResume({
      events: stoppedJournal(),
      files: { readText: async () => null, readImage: async () => null },
      toolOf: name => (name === MAIL_TOOL.id ? MAIL_TOOL : null)
    });
    assert.equal(plan.kind, 'stop');
    assert.equal(plan.code, RESUME_CODES.UNKNOWN_OUTCOME);
    assert.deepEqual(plan.needs, [
      { kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send', action: 'send' }
    ]);

    const store = new JobStore({
      documents: scratch.documents,
      seal: createJobSeal({ keySource: () => 'ab'.repeat(32) })
    });
    const runId = 'run-unknown-outcome';
    await store.create({
      runId,
      kind: 'chat',
      origin: 'person',
      recipe: { source: 'app', appId: 'mail-app', chatId: 'chat-1', messageId: 'msg-1' },
      principal: { id: 'ada', groups: ['users'] },
      capturedAt: new Date().toISOString(),
      resumable: true
    });
    const claimed = await store.claimNext(runId, { reason: 'start', workerId: 'boot1:0:101' });
    assert.equal(claimed.ok, true);
    // A caller that hands the job the need with the call's arguments next to
    // its ids (the ledger's call merged in): the job keeps the ids only.
    await store.transition(claimed.handle, 'finish', {
      state: 'failed',
      endState: { code: plan.code },
      needs: plan.needs.map(need => ({ ...need, args: ARGS, arguments: JSON.stringify(ARGS) }))
    });
    const stored = [];
    for (const namespace of [RUN_JOBS_NAMESPACE, RUN_CLAIMS_NAMESPACE]) {
      const page = await scratch.documents.list(namespace, { prefix: runId, limit: 100 });
      for (const doc of page.items) stored.push(JSON.stringify(doc.data));
    }
    const text = stored.join('\n');
    assert.match(text, /call_mail/, 'the job names the call');
    assert.deepEqual((await store.read(runId)).latest.needs, plan.needs, 'ids only');
    assert.equal(text.includes(PASSWORD), false, 'no password argument');
    assert.equal(text.includes(TOKEN), false, 'no token from a URL');
    assert.equal(text.includes('team@example.com'), false, 'no argument at all');
    // Neither does the run's summary.
    const summary = normalizeRunSummary({
      runId: 'run-x',
      attention: { code: plan.code, needs: plan.needs.map(need => ({ ...need, args: ARGS })) }
    });
    assert.equal(JSON.stringify(summary).includes(PASSWORD), false);
    assert.deepEqual(summary.attention.needs, plan.needs);
  });

  it('a job refuses a need without an id', async () => {
    const store = new JobStore({
      documents: scratch.documents,
      seal: createJobSeal({ keySource: () => 'ab'.repeat(32) })
    });
    const runId = 'run-no-id';
    await store.create({
      runId,
      kind: 'chat',
      origin: 'person',
      recipe: { source: 'app', appId: 'mail-app', chatId: 'chat-1' },
      principal: { id: 'ada', groups: ['users'] },
      capturedAt: new Date().toISOString()
    });
    const claimed = await store.claimNext(runId, { reason: 'start', workerId: 'boot1:0:101' });
    await assert.rejects(
      store.transition(claimed.handle, 'finish', {
        state: 'failed',
        endState: { code: 'UNKNOWN_OUTCOME' },
        needs: [{ kind: 'unknown_outcome', args: ARGS }]
      }),
      /names no id/
    );
  });
});

describe('the journal of a run that waits for its owner', () => {
  const ended = Date.parse('2026-12-01T10:00:00.000Z');
  const summary = attention => ({
    kind: 'chat',
    status: 'error',
    endedAt: new Date(ended).toISOString(),
    attention
  });
  const waiting = {
    code: 'UNKNOWN_OUTCOME',
    needs: [{ kind: 'unknown_outcome', callId: 'c1' }]
  };

  it('is kept until the owner chose, and swept like any other afterwards', () => {
    const later = ended + 60 * 60 * 1000;
    assert.equal(journalSweepable(summary(null), later), true);
    assert.equal(journalSweepable(summary(waiting), later), false);
    assert.equal(journalSweepable(summary({ ...waiting, resolution: 'left' }), later), true);
    assert.equal(journalSweepable(summary({ ...waiting, resolution: 'rerun' }), later), true);
    assert.equal(journalSweepable(summary({ ...waiting, resolution: 'continued' }), later), true);
  });

  it('a summary keeps the resolution "continued" (a message was written instead)', () => {
    const kept = normalizeRunSummary({
      runId: 'run-x',
      attention: { ...waiting, resolution: 'continued', resolvedAt: '2026-12-01T11:00:00.000Z' }
    });
    assert.equal(kept.attention.resolution, 'continued');
  });
});

describe('a message written instead of choosing', () => {
  const stopped = {
    role: 'assistant',
    content: '',
    runId: 'chat-stopped',
    error: {
      code: 'UNKNOWN_OUTCOME',
      needs: [{ kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send' }]
    }
  };
  const question = { role: 'user', content: 'Send the report to the team.' };

  it('finds the stopped answer right before the new message, and nothing otherwise', () => {
    assert.deepEqual(afterAttentionOf([question, stopped]), {
      runId: 'chat-stopped',
      needs: [{ kind: 'unknown_outcome', callId: 'call_mail', toolId: 'mail__send' }]
    });
    // A later answer: the stopped one is not the previous answer any more.
    const later = { role: 'assistant', content: 'Done.', runId: 'chat-later' };
    assert.equal(afterAttentionOf([question, stopped, question, later]), null);
    assert.equal(afterAttentionOf([question]), null);
    assert.equal(afterAttentionOf([question, { ...stopped, runId: undefined }]), null);
  });

  it('tells the model the call as recorded, with a tool result that says the outcome is unknown', () => {
    const told = unknownOutcomeMessages({
      events: stoppedJournal(),
      needs: [{ callId: 'call_mail', toolId: 'mail__send' }],
      toolOf: name => (name === 'mail__send' ? MAIL_TOOL : null)
    });
    assert.equal(told.length, 2);
    assert.equal(told[0].role, 'assistant');
    assert.deepEqual(told[0].tool_calls, [
      {
        id: 'call_mail',
        type: 'function',
        function: { name: 'mail__send', arguments: JSON.stringify(ARGS) }
      }
    ]);
    assert.equal(told[1].role, 'tool');
    assert.equal(told[1].tool_call_id, 'call_mail');
    assert.deepEqual(JSON.parse(told[1].content), UNKNOWN_OUTCOME_RESULT);
    assert.equal(JSON.parse(told[1].content).status, 'unknown_outcome');
  });

  it('says it in words when the turn does not offer the tool, or the journal is gone', () => {
    for (const [events, toolOf] of [
      [stoppedJournal(), () => null],
      [[], name => (name === 'mail__send' ? MAIL_TOOL : null)]
    ]) {
      const told = unknownOutcomeMessages({
        events,
        needs: [{ callId: 'call_mail', toolId: 'mail__send' }],
        toolOf
      });
      assert.equal(told.length, 1);
      assert.equal(told[0].role, 'assistant');
      assert.equal(told[0].tool_calls, undefined);
      assert.match(told[0].content, /"mail__send"/);
      assert.match(told[0].content, /Whether it took effect is not known/);
    }
  });

  it('goes right before the new message', () => {
    const fresh = { role: 'user', content: 'Did that go out?' };
    const messages = [{ role: 'system', content: 'You help.' }, question, fresh];
    const told = [{ role: 'assistant', content: 'x' }];
    insertBeforeQuestion(messages, told);
    assert.deepEqual(
      messages.map(message => message.content),
      ['You help.', 'Send the report to the team.', 'x', 'Did that go out?']
    );
  });
});
