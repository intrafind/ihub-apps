// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Automatisch" end to end: a chat turn that asks for the router runs on the
 * model cleared for how sensitive the chat is (issue #2900, step 3).
 *
 * Pinned here: a harmless turn runs on the everyday model; a turn with an IBAN
 * runs on the cleared one, the chat keeps `auto` as its model and stores its
 * level, `run/started` and the stored answer say why; the next harmless turn
 * stays on the cleared model (the history is scanned again); with routing off a
 * request for the router is refused with 409 and no model is asked; and a
 * level nobody is cleared for is refused with 409 too.
 */
import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from '../golden/harness.js';
import { scriptedModel, turn } from '../helpers/scriptedModel.js';
import { principalRefOf } from '../../services/chat/chatTurnStart.js';
import { configureChatTurnJobs, startChatTurn } from '../../services/chat/chatTurnJob.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shipped = JSON.parse(
  fs.readFileSync(path.join(here, '../../defaults/config/modelRouting.json'), 'utf8')
);

const VALID_IBAN = 'DE02 1203 0000 0000 2020 51';

const CLOUD = {
  id: 'cloud-model',
  provider: 'openai',
  modelId: 'gpt-cloud',
  url: 'https://model.invalid/v1/chat/completions',
  autoDiscovery: false,
  default: true
};

const ONPREM = {
  ...CLOUD,
  id: 'onprem-model',
  modelId: 'mistral-onprem',
  default: false,
  dataHandling: { maxSensitivity: 'confidential' }
};

// A second public model: a failover offer between equals.
const CLOUD_B = { ...CLOUD, id: 'cloud-model-b', modelId: 'gpt-cloud-b', default: false };

const DESK = {
  id: 'desk',
  name: { en: 'Desk' },
  description: { en: 'Answers questions' },
  system: { en: 'You answer questions.' },
  enabled: true
};

const getLocalizedError = async key => `localized:${key}`;

let env;
let user;

function setRouting(mode) {
  env.configCache.setCacheEntry(
    'config/modelRouting.json',
    modelRoutingConfigSchema.parse({ ...shipped, mode })
  );
}

before(async () => {
  env = await startGoldenEnv({
    features: { chatPersistence: true },
    platform: {
      chats: { enabled: true },
      auth: {},
      anonymousAuth: { enabled: true },
      globalPromptVariables: { context: '' },
      runs: { chatJobs: false }
    },
    models: [CLOUD, ONPREM, CLOUD_B],
    apps: [DESK],
    groups: {
      groups: {
        users: {
          id: 'users',
          permissions: { apps: ['desk'], models: ['*'], prompts: [], integrations: [] }
        }
      }
    }
  });
  user = env.principal({ id: 'u1', name: 'User One', groups: ['users'] });
  configureChatTurnJobs({
    chatService: env.chatService,
    getLocalizedError,
    timeoutMs: 5000,
    settleClarifications: async () => null
  });
});

after(async () => {
  await env?.stop();
});

beforeEach(() => {
  setRouting('route');
  env.envelopes.length = 0;
});

afterEach(async () => {
  await env.settle();
});

function script(t, turns) {
  const model = scriptedModel(turns);
  env.model = model;
  t.after(() => model.assertDone());
  return model;
}

function turnRequest(chatId, content, messageId) {
  return {
    chatId,
    appId: 'desk',
    principalRef: principalRefOf(user),
    messageId,
    message: { role: 'user', content, messageId },
    modelId: 'auto',
    clientHistory: 0,
    language: 'en',
    origin: 'person'
  };
}

const ctx = () => ({
  user,
  chatService: env.chatService,
  getLocalizedError,
  settleClarifications: async () => null,
  timeoutMs: 5000
});

async function send(chatId, content, messageId) {
  const started = await startChatTurn(turnRequest(chatId, content, messageId), ctx());
  const outcome = await started.done;
  await env.settle();
  return outcome;
}

const startedFrames = () =>
  env.envelopes
    .map(entry => entry.envelope)
    .filter(envelope => envelope.type === SSE_V2_EVENTS.RUN_STARTED);

test('the router picks the cleared model for an IBAN and stays there', async t => {
  const model = script(t, [turn.text('Hello.'), turn.text('Noted.'), turn.text('Sure.')]);
  const chatId = crypto.randomUUID();

  await send(chatId, 'Hello there', 'm1');
  assert.equal(model.requests[0].body.model, CLOUD.modelId);

  await send(chatId, `Please pay ${VALID_IBAN}`, 'm2');
  assert.equal(model.requests[1].body.model, ONPREM.modelId);

  // The chat keeps "Automatisch" and remembers its level.
  const chat = await getChatRepository().getChat(chatId);
  assert.equal(chat.modelId, 'auto');
  assert.deepEqual(chat.sensitivity, { level: 'confidential' });

  // The stream and the stored answer say why.
  const frame = startedFrames().at(-1);
  assert.equal(frame.data.model, ONPREM.id);
  assert.deepEqual(frame.data.routing, {
    router: 'auto',
    level: 'confidential',
    because: 'rule',
    kinds: ['iban'],
    sticky: false
  });
  const { messages } = await getChatRepository().getMessages(chatId);
  const answer = messages.filter(message => message.role === 'assistant').at(-1);
  assert.equal(answer.model, ONPREM.id);
  assert.equal(answer.routing.level, 'confidential');
  assert.equal(answer.routing.modelId, undefined, 'the answer names its model once');

  // A harmless message later stays on the cleared model: the history still
  // holds the IBAN, and the chat keeps its model while it is eligible.
  await send(chatId, 'Thanks', 'm3');
  assert.equal(model.requests[2].body.model, ONPREM.modelId);
  assert.equal(startedFrames().at(-1).data.routing.level, 'confidential');
  assert.equal(startedFrames().at(-1).data.routing.sticky, true);
});

test('a request for the router while routing is off is refused before any model call', async t => {
  const model = script(t, []);
  setRouting('observe');
  const started = await startChatTurn(turnRequest(crypto.randomUUID(), 'Hello', 'm1'), ctx());
  assert.equal(started.refusal.status, 409);
  assert.equal(started.refusal.code, 'ROUTING_UNAVAILABLE');
  assert.equal(model.requests.length, 0);
});

test('a chat no model is cleared for is refused with 409', async t => {
  const model = script(t, []);
  const started = await startChatTurn(
    turnRequest(crypto.randomUUID(), 'key -----BEGIN PRIVATE KEY----- abc', 'm1'),
    ctx()
  );
  assert.equal(started.refusal.status, 409);
  assert.equal(started.refusal.code, 'ROUTING_NO_ELIGIBLE_MODEL');
  assert.equal(model.requests.length, 0);
});

test('an accepted failover offer runs on the model offered and says which one it replaced', async t => {
  const model = script(t, [turn.text('Answered by the backup.')]);
  const chatId = crypto.randomUUID();
  const request = {
    ...turnRequest(chatId, 'Hello', 'm1'),
    modelId: ONPREM.id,
    failoverFrom: CLOUD.id
  };
  const started = await startChatTurn(request, ctx());
  await started.done;
  await env.settle();
  assert.equal(model.requests[0].body.model, ONPREM.modelId);
  const { messages } = await getChatRepository().getMessages(chatId);
  const answer = messages.filter(message => message.role === 'assistant').at(-1);
  assert.equal(answer.model, ONPREM.id);
  assert.deepEqual(answer.failover, { requested: CLOUD.id, reason: 'unavailable', mode: 'ask' });
});

test('"every time in this chat" on an accepted offer is kept with the chat', async t => {
  script(t, [turn.text('Answered by the backup.')]);
  const chatId = crypto.randomUUID();
  const started = await startChatTurn(
    {
      ...turnRequest(chatId, 'Hello', 'm1'),
      modelId: ONPREM.id,
      failoverFrom: CLOUD.id,
      failoverAlways: true
    },
    ctx()
  );
  await started.done;
  await env.settle();
  assert.deepEqual((await getChatRepository().getChat(chatId)).failover, { auto: true });
  // A later turn of the chat on the person's own model reads the choice.
  const { prepareTurn } = await import('../../services/chat/chatTurnStart.js');
  const later = await prepareTurn(
    { ...turnRequest(chatId, 'And now?', 'm2'), modelId: ONPREM.id },
    ctx()
  );
  assert.equal(later.turn.failoverAuto, true);
  const other = await prepareTurn(
    { ...turnRequest(crypto.randomUUID(), 'Elsewhere', 'm3'), modelId: ONPREM.id },
    ctx()
  );
  assert.equal(other.turn.failoverAuto, undefined, 'only that chat');
});

test('an offer whose model may no longer take over is refused, never sent elsewhere', async t => {
  const model = script(t, []);
  // The cloud model is cleared lower than the on-premises model it would replace.
  const request = {
    ...turnRequest(crypto.randomUUID(), 'Hello', 'm1'),
    modelId: CLOUD.id,
    failoverFrom: ONPREM.id
  };
  const started = await startChatTurn(request, ctx());
  assert.equal(started.refusal.status, 409);
  assert.equal(started.refusal.code, 'FAILOVER_OFFER_UNAVAILABLE');
  assert.equal(model.requests.length, 0);
});

function setEnforce(extra = {}) {
  env.configCache.setCacheEntry(
    'config/modelRouting.json',
    modelRoutingConfigSchema.parse({ ...shipped, mode: 'enforce', ...extra })
  );
}

test('enforce blocks a model picked by hand that is not cleared, before any model call', async t => {
  const model = script(t, []);
  setEnforce();
  const chatId = crypto.randomUUID();
  const request = { ...turnRequest(chatId, `Pay ${VALID_IBAN}`, 'm1'), modelId: CLOUD.id };
  const started = await startChatTurn(request, ctx());
  assert.equal(started.refusal.status, 409);
  assert.equal(started.refusal.code, 'ROUTING_MODEL_NOT_CLEARED');
  assert.equal(started.refusal.message, 'localized:routingModelNotCleared');
  assert.deepEqual(started.refusal.details.clearedModels, [ONPREM.id]);
  assert.deepEqual(started.refusal.details.maskKinds, ['iban']);
  assert.equal(model.requests.length, 0);
  assert.equal(await getChatRepository().getChat(chatId), null, 'nothing was stored');
});

test('enforce lets an expert send anyway and stores the way out with the message', async t => {
  const model = script(t, [turn.text('Sent anyway.')]);
  setEnforce({ override: { groups: ['users'] } });
  const chatId = crypto.randomUUID();
  const request = {
    ...turnRequest(chatId, `Pay ${VALID_IBAN}`, 'm1'),
    modelId: CLOUD.id,
    clearanceOverride: { kind: 'expert', reason: 'Test account' }
  };
  const started = await startChatTurn(request, ctx());
  await started.done;
  await env.settle();
  assert.equal(model.requests[0].body.model, CLOUD.modelId);
  const chat = await getChatRepository().getChat(chatId);
  assert.deepEqual(chat.sensitivity, { level: 'confidential' }, 'the chat keeps its true level');
  const { messages } = await getChatRepository().getMessages(chatId);
  const question = messages.find(message => message.role === 'user');
  assert.equal(question.clearanceOverride.kind, 'expert');
  assert.equal(question.clearanceOverride.level, 'confidential');
  assert.equal(question.clearanceOverride.modelId, CLOUD.id);
  assert.equal(question.clearanceOverride.reason, 'Test account');
});

test('enforce with reroute answers with a cleared model and keeps the model picked', async t => {
  const model = script(t, [turn.text('Answered on premises.')]);
  setEnforce({ manualSelection: 'reroute' });
  const chatId = crypto.randomUUID();
  const request = { ...turnRequest(chatId, `Pay ${VALID_IBAN}`, 'm1'), modelId: CLOUD.id };
  const started = await startChatTurn(request, ctx());
  await started.done;
  await env.settle();
  assert.equal(model.requests[0].body.model, ONPREM.modelId);
  const chat = await getChatRepository().getChat(chatId);
  assert.equal(chat.modelId, CLOUD.id);
  const { messages } = await getChatRepository().getMessages(chatId);
  const answer = messages.filter(message => message.role === 'assistant').at(-1);
  assert.equal(answer.model, ONPREM.id);
  assert.deepEqual(answer.routing.rerouted, { from: CLOUD.id });
});

test('enforce checks an accepted failover offer against the new message', async t => {
  const model = script(t, []);
  setEnforce();
  const request = {
    ...turnRequest(crypto.randomUUID(), `Pay ${VALID_IBAN}`, 'm1'),
    modelId: CLOUD_B.id,
    failoverFrom: CLOUD.id
  };
  const started = await startChatTurn(request, ctx());
  assert.equal(started.refusal.status, 409);
  assert.equal(started.refusal.code, 'FAILOVER_OFFER_UNAVAILABLE');
  assert.equal(model.requests.length, 0);
});

test('enforce passes a cleared model and a harmless message untouched', async t => {
  const model = script(t, [turn.text('Hi.')]);
  setEnforce();
  const chatId = crypto.randomUUID();
  const request = { ...turnRequest(chatId, 'Hello', 'm1'), modelId: CLOUD.id };
  const started = await startChatTurn(request, ctx());
  await started.done;
  await env.settle();
  assert.equal(model.requests[0].body.model, CLOUD.modelId);
});

test('enforce files an approval request instead of sending, and an approval lets the chat use the model', async t => {
  const model = script(t, [turn.text('Approved answer.')]);
  setEnforce();
  const { getRoutingReviewService } =
    await import('../../services/routing/RoutingReviewService.js');
  const chatId = crypto.randomUUID();
  const blocked = { ...turnRequest(chatId, `Pay ${VALID_IBAN}`, 'm1'), modelId: CLOUD.id };

  const first = await startChatTurn(blocked, ctx());
  assert.equal(first.refusal.details.canRequestReview, true);

  const asked = await startChatTurn(
    { ...blocked, clearanceOverride: { kind: 'review', reason: 'Needs the cloud model' } },
    ctx()
  );
  assert.equal(asked.refusal.status, 409);
  assert.equal(asked.refusal.code, 'ROUTING_REVIEW_REQUESTED');
  const reviewId = asked.refusal.details.review.id;
  assert.equal(asked.refusal.details.review.status, 'open');
  assert.equal(model.requests.length, 0, 'nothing was sent');
  // The chat is kept, empty, so the person finds it again; the message is not stored.
  const kept = await getChatRepository().getChat(chatId);
  assert.equal(kept?.messageCount, 0);
  assert.deepEqual((await getChatRepository().getMessages(chatId)).messages, []);

  // The admin sees what would have been sent, the IBAN included.
  const stored = await getRoutingReviewService().get(reviewId);
  assert.equal(stored.modelId, CLOUD.id);
  assert.equal(stored.level, 'confidential');
  assert.equal(stored.reason, 'Needs the cloud model');
  assert.match(stored.content.messages.at(-1).content, /DE02 1203/);

  // While it is open the person sees it, and cannot file a second one.
  const again = await startChatTurn(blocked, ctx());
  assert.equal(again.refusal.details.review.status, 'open');
  assert.equal(again.refusal.details.canRequestReview, false);

  await getRoutingReviewService().decide(reviewId, {
    decision: 'approved',
    admin: { id: 'admin-2', name: 'Admin Two' }
  });
  const approved = await startChatTurn(blocked, ctx());
  await approved.done;
  await env.settle();
  assert.equal(model.requests[0].body.model, CLOUD.modelId);
  const { messages } = await getChatRepository().getMessages(chatId);
  const question = messages.find(message => message.role === 'user');
  assert.equal(question.clearanceOverride.kind, 'approved');
  assert.equal(question.clearanceOverride.reviewId, reviewId);
});
