// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The content guardrails before a chat turn starts (#4432 slice 4): a warning
 * or a refusal is answered before anything is stored or sent, "Send anyway"
 * goes through with the confirmation the server gave, and the override is
 * stored with the message. Runs through the real turn start, chat store,
 * agent loop and `LLMClient`; only the model answers from a script.
 *
 * Run: node --test server/tests/chatGuardrailPrecheck.test.js
 */
import test, { before, after, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from './golden/harness.js';
import { scriptedModel, turn } from './helpers/scriptedModel.js';
import { prepareTurn, principalRefOf, runPreparedTurn } from '../services/chat/chatTurnStart.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { chatPostSchema } from '../validators/index.js';
import {
  flushGuardrailEvents,
  getGuardrailEventsDir
} from '../services/guardrails/guardrailEvents.js';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Every guardrail event written so far. */
async function guardrailEvents() {
  await flushGuardrailEvents();
  const dir = getGuardrailEventsDir();
  const files = await fs.readdir(dir).catch(() => []);
  const lines = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(dir, file), 'utf8');
    lines.push(...text.split('\n').filter(Boolean));
  }
  return { raw: lines.join('\n'), events: lines.map(line => JSON.parse(line)) };
}

const MODEL = {
  id: 'golden-model',
  provider: 'openai',
  modelId: 'gpt-golden',
  url: 'https://model.invalid/v1/chat/completions',
  autoDiscovery: false,
  default: true
};
const APP = {
  id: 'desk',
  name: { en: 'Desk' },
  description: { en: 'Answers questions' },
  system: { en: 'You answer questions.' },
  preferredModel: MODEL.id,
  enabled: true
};
// A valid IBAN: the marker that must never leave in a refusal or a stored override.
const IBAN = 'DE89370400440532013000';
const QUESTION = `Please pay to ${IBAN} today.`;

const guardrail = overrides => ({
  id: 'bank-details',
  name: { en: 'Bank details', de: 'Bankdaten' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['iban'] }],
  action: 'warn',
  warnChoices: ['edit', 'sendAnyway'],
  message: { en: 'This message contains bank details.' },
  appliesTo: { platform: true },
  ...overrides
});

let env;
let user;

before(async () => {
  env = await startGoldenEnv({
    features: { chatPersistence: true },
    platform: { chats: { enabled: true }, auth: {}, globalPromptVariables: { context: '' } },
    models: [MODEL],
    apps: [APP],
    groups: {
      groups: {
        users: { id: 'users', permissions: { apps: ['desk'], models: ['*'], prompts: [] } }
      }
    }
  });
  user = env.principal({ id: 'u1', name: 'User One', groups: ['users'] });
});

after(async () => {
  env.configCache.setCacheEntry('config/guardrails.json', { version: 1, guardrails: [] });
  await env?.stop();
});

beforeEach(() => {
  env.envelopes.length = 0;
});

afterEach(async () => {
  await env.settle();
});

function useGuardrails(...guardrails) {
  env.configCache.setCacheEntry('config/guardrails.json', { version: 1, guardrails });
}

function script(t, turns) {
  const model = scriptedModel(turns);
  env.model = model;
  t.after(() => model.assertDone());
  return model;
}

function turnRequest(overrides = {}) {
  return {
    chatId: crypto.randomUUID(),
    appId: 'desk',
    principalRef: principalRefOf(user),
    messageId: 'msg-1',
    message: { role: 'user', content: QUESTION, messageId: 'msg-1' },
    clientHistory: 0,
    language: 'en',
    origin: 'person',
    ...overrides
  };
}

const host = (overrides = {}) => ({
  user,
  getLocalizedError: async key => `localized:${key}`,
  settleClarifications: async () => null,
  ...overrides
});

const runHost = () => ({
  chatService: env.chatService,
  getLocalizedError: async key => `localized:${key}`,
  timeoutMs: 5000
});

test('the chat body takes a confirmation with a reason, and nothing else in it', () => {
  const ok = chatPostSchema.body.safeParse({
    messages: [],
    guardrailConfirmation: { token: 'v1.a.b', reason: 'Customer asked' }
  });
  assert.equal(ok.success, true);
  const extra = chatPostSchema.body.safeParse({
    messages: [],
    guardrailConfirmation: { token: 'v1.a.b', ids: ['x'] }
  });
  assert.equal(extra.success, false);
});

test('a warning stops the message before anything is stored or sent, and Send anyway goes through', async t => {
  useGuardrails(guardrail());
  const model = script(t, [turn.text('Done.')]);
  const request = turnRequest();

  const warned = await prepareTurn(request, host());
  assert.equal(warned.refusal.status, 428);
  assert.equal(warned.refusal.code, 'GUARDRAIL_WARNING');
  assert.equal(warned.refusal.message, 'This message contains bank details.');
  const { details } = warned.refusal;
  assert.equal(details.overridable, true);
  assert.match(details.confirmation, /^v1\./);
  assert.deepEqual(details.kinds, { iban: 1 });
  assert.deepEqual(details.guardrails[0].choices, ['edit', 'sendAnyway']);
  assert.equal(details.findings[0].start, QUESTION.indexOf(IBAN));
  // The refusal names kinds and offsets, never the text.
  assert.equal(JSON.stringify(warned.refusal).includes(IBAN), false);
  // Nothing was stored.
  const stored = await getChatRepository().getChat(request.chatId);
  assert.equal(stored, null);

  const confirmed = await prepareTurn(
    { ...request, guardrailConfirmation: { token: details.confirmation, reason: 'Invoice' } },
    host()
  );
  assert.equal(confirmed.refusal, undefined);
  assert.deepEqual(confirmed.turn.guardrailPrecheck.confirmed, ['bank-details']);
  const outcome = await runPreparedTurn(confirmed.turn, runHost());
  assert.equal(outcome.status, 'ran');
  assert.equal(outcome.result.content, 'Done.');
  // The model got the message, and never the override.
  const sent = JSON.stringify(model.requests[0].body);
  assert.match(sent, new RegExp(IBAN));
  assert.equal(sent.includes('guardrailOverrides'), false);

  await env.settle();
  const { messages } = await getChatRepository().getMessages(request.chatId);
  const question = messages.find(message => message.role === 'user');
  assert.equal(question.guardrailOverrides.length, 1);
  const [override] = question.guardrailOverrides;
  assert.equal(override.guardrailId, 'bank-details');
  assert.equal(override.name, 'Bank details');
  assert.equal(override.action, 'warn');
  assert.deepEqual(override.kinds, { iban: 1 });
  assert.equal(override.reason, 'Invoice');
  assert.equal(JSON.stringify(question.guardrailOverrides).includes(IBAN), false);
  // The run ledger has it with the question.
  const asked = env.ledger.find(
    event => event.type === 'message/user' && event.data?.guardrailOverrides
  );
  assert.equal(asked.data.guardrailOverrides[0].guardrailId, 'bank-details');
});

test('a confirmation for another chat, another message or a changed one is refused', async () => {
  useGuardrails(guardrail());
  const request = turnRequest();
  const warned = await prepareTurn(request, host());
  const token = warned.refusal.details.confirmation;

  const otherChat = await prepareTurn(
    { ...turnRequest(), guardrailConfirmation: { token } },
    host()
  );
  assert.equal(otherChat.refusal.status, 400);
  assert.equal(otherChat.refusal.code, 'GUARDRAIL_CONFIRMATION_INVALID');

  const changed = await prepareTurn(
    {
      ...request,
      message: { ...request.message, content: `${QUESTION} And ${'DE02120300000000202051'}.` },
      guardrailConfirmation: { token }
    },
    host()
  );
  assert.equal(changed.refusal.code, 'GUARDRAIL_CONFIRMATION_INVALID');

  const other = env.principal({ id: 'u2', name: 'User Two', groups: ['users'] });
  const otherUser = await prepareTurn(
    { ...request, principalRef: principalRefOf(other), guardrailConfirmation: { token } },
    host({ user: other })
  );
  // Another person's chat id: refused as theirs, or as a confirmation that is not theirs.
  assert.notEqual(otherUser.refusal, undefined);

  const tampered = await prepareTurn(
    { ...request, guardrailConfirmation: { token: `${token.slice(0, -2)}xx` } },
    host()
  );
  assert.equal(tampered.refusal.code, 'GUARDRAIL_CONFIRMATION_INVALID');
});

test('a block the admin does not let users overrule is refused without a confirmation', async () => {
  useGuardrails(guardrail({ action: 'block', warnChoices: undefined }));
  const blocked = await prepareTurn(turnRequest(), host());
  assert.equal(blocked.refusal.status, 403);
  assert.equal(blocked.refusal.code, 'GUARDRAIL_BLOCKED');
  assert.equal(blocked.refusal.details.overridable, undefined);
  assert.equal(blocked.refusal.details.confirmation, undefined);
});

test('a block users may overrule with a reason: no reason is a 400, a reason sends it', async t => {
  useGuardrails(
    guardrail({
      action: 'block',
      warnChoices: undefined,
      override: { allowed: true, reasonRequired: true }
    })
  );
  const model = script(t, [turn.text('Paid.')]);
  const request = turnRequest();
  const blocked = await prepareTurn(request, host());
  assert.equal(blocked.refusal.status, 403);
  assert.equal(blocked.refusal.details.overridable, true);
  assert.equal(blocked.refusal.details.reasonRequired, true);
  const token = blocked.refusal.details.confirmation;

  const noReason = await prepareTurn({ ...request, guardrailConfirmation: { token } }, host());
  assert.equal(noReason.refusal.status, 400);
  assert.equal(noReason.refusal.code, 'GUARDRAIL_REASON_REQUIRED');

  const withReason = await prepareTurn(
    { ...request, guardrailConfirmation: { token, reason: 'Approved by finance' } },
    host()
  );
  assert.equal(withReason.refusal, undefined);
  // The model call's own check lets the overruled block through for this message.
  const outcome = await runPreparedTurn(withReason.turn, runHost());
  assert.equal(outcome.status, 'ran');
  assert.equal(outcome.result.content, 'Paid.');
  assert.equal(model.requests.length, 1);
  // The refusal and the override are both recorded, without the text.
  const { raw, events } = await guardrailEvents();
  const mine = events.filter(event => event.cid && event.gid === 'bank-details');
  assert.ok(mine.some(event => event.type === 'hit' && event.act === 'block'));
  assert.ok(mine.some(event => event.type === 'overridden' && event.act === 'pass'));
  assert.equal(raw.includes(IBAN), false);
});

test('a block only some groups may overrule offers nobody else a confirmation', async () => {
  useGuardrails(
    guardrail({
      action: 'block',
      warnChoices: undefined,
      override: { allowed: true, groups: ['finance'] }
    })
  );
  const blocked = await prepareTurn(turnRequest(), host());
  assert.equal(blocked.refusal.status, 403);
  assert.equal(blocked.refusal.details.overridable, undefined);
});

test('a refused message answers no open question; the confirmed one does', async t => {
  useGuardrails(guardrail());
  script(t, [turn.text('Done.')]);
  const request = turnRequest();
  const settled = [];
  const settling = host({
    settleClarifications: async args => {
      settled.push(args.lastMessage);
      return null;
    }
  });

  const warned = await prepareTurn(request, settling);
  assert.equal(warned.refusal.status, 428);
  assert.equal(settled.length, 0, 'the refused message settled nothing');

  const confirmed = await prepareTurn(
    { ...request, guardrailConfirmation: { token: warned.refusal.details.confirmation } },
    settling
  );
  assert.equal(confirmed.refusal, undefined);
  assert.equal(settled.length, 1);
  await runPreparedTurn(confirmed.turn, runHost());
});

test('a turn that continues a paused run keeps what the person confirmed for its question', async t => {
  useGuardrails(guardrail());
  script(t, [turn.text('Done.')]);
  const request = turnRequest();
  const warned = await prepareTurn(request, host());
  const confirmed = await prepareTurn(
    { ...request, guardrailConfirmation: { token: warned.refusal.details.confirmation } },
    host()
  );
  await runPreparedTurn(confirmed.turn, runHost());
  await env.settle();

  // The answer to the run's question continues it: the question goes to the
  // model again, with the person's confirmation.
  const answer = await prepareTurn(
    {
      ...request,
      messageId: 'msg-2',
      message: {
        role: 'user',
        content: 'Yes',
        messageId: 'msg-2',
        clarificationResponse: { interactionId: 'q-1', value: 'Yes' }
      }
    },
    host({ settleClarifications: async () => ({ runId: 'run-paused', interactionId: 'q-1' }) })
  );
  assert.equal(answer.refusal, undefined);
  assert.deepEqual(answer.turn.guardrailPrecheck.confirmed, ['bank-details']);
  assert.equal(answer.turn.guardrailPrecheck.text, QUESTION);
  // Nothing new was overruled with the answer itself.
  assert.equal(answer.turn.guardrailOverrides?.length ?? 0, 0);
});
