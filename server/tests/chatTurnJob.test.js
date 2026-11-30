// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat turn as a job (#3777, #2712): `services/chat/chatTurnJob.js`.
 *
 * Runs the real turn start (`startChatTurn`, `prepareTurn`, `runPreparedTurn`),
 * the real `ChatService`, the real file store and a real run executor over the
 * golden environment's storage; only the model answers from a script. Pins:
 *
 * - the turn snapshot on the stored question, and that a turn rebuilt from it
 *   alone (nothing lent by the request, as in a process that took no request)
 *   sends the model the same request as a turn started in memory, with an
 *   upload, an integration scope, a style and a non-default language;
 * - that no token, key or message text reaches the snapshot or the job record;
 * - the switch rules: `chatJobs` off (and the kill switch off) runs in memory
 *   and stores no job; a guest, a temporary chat and a program never get one;
 *   a job is not resumable while the run ledger is off;
 * - the chat run claim of a turn: busy while it runs, ended after; a refused
 *   admission ends it; deleting the chat removes it.
 */
import test, { before, after, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
// The harness first: it isolates the contents directory before the server loads.
import { startGoldenEnv } from './golden/harness.js';
import { scriptedModel, turn } from './helpers/scriptedModel.js';
import { fixtureInstallation, fixtureTool } from './helpers/integrationToolFixture.js';
import { principalRefOf } from '../services/chat/chatTurnStart.js';
import {
  configureChatTurnJobs,
  inMemoryReason,
  jobOutcomeOf,
  startChatTurn,
  turnRequestOfStored,
  turnSnapshotOf
} from '../services/chat/chatTurnJob.js';
import {
  CHAT_RUN_CLAIMS_NAMESPACE,
  ChatRunClaims,
  setChatRunClaimsForTests
} from '../services/chat/chatRunClaim.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { deleteChatWithCascade } from '../services/chat/chatDeletion.js';
import { setGuestId } from '../services/chat/chatOwner.js';
import {
  registerScopeProvider,
  unregisterScopeProvider
} from '../services/integrations/scopes/index.js';
import { JobStore, RUN_JOBS_NAMESPACE } from '../services/run/jobs/JobStore.js';
import { createJobSeal } from '../services/run/jobs/jobSeal.js';
import { Admission, AdmissionStore } from '../services/run/jobs/admission.js';
import { RunExecutor, setRunExecutorForTests } from '../services/run/jobs/RunExecutor.js';
import { chatJobs, logChatJobSwitches } from '../services/run/RunService.js';
import logger from '../utils/logger.js';
import { ServiceError } from '../utils/ServiceError.js';

const KEY = '5a'.repeat(32);

const MODEL = {
  id: 'golden-model',
  provider: 'openai',
  modelId: 'gpt-golden',
  url: 'https://model.invalid/v1/chat/completions',
  autoDiscovery: false,
  supportsTools: 'auto',
  default: true
};

const DESK = {
  id: 'desk',
  name: { en: 'Desk' },
  description: { en: 'Answers questions about records' },
  system: { en: 'You answer questions about records.', de: 'Sie beantworten Fragen zu Akten.' },
  integrations: { lookup: {} },
  preferredModel: MODEL.id,
  enabled: true
};

const UPLOAD = {
  fileName: 'agreement.txt',
  fileType: 'text/plain',
  fileSize: 41,
  content: 'Section 1: Payment terms are net 30 days.'
};

const STYLES = { concise: 'Answer in at most three sentences.' };

const getLocalizedError = async key => `localized:${key}`;

let env;
let user;
let documents;
let executor;
let platform;
/** What the fixture tool saw of each call: the scope it was bound to and the time zone. */
let lookupCalls = [];

const quietBus = () => ({
  publish: () => true,
  subscribe: () => () => {},
  request: async () => null
});

function setPlatform(runs = {}) {
  platform = {
    chats: { enabled: true },
    auth: {},
    anonymousAuth: { enabled: true },
    globalPromptVariables: { context: '' },
    runs
  };
  env.configCache.setCacheEntry('config/platform.json', platform);
}

before(async () => {
  env = await startGoldenEnv({
    features: { chatPersistence: true },
    platform: { chats: { enabled: true }, auth: {}, globalPromptVariables: { context: '' } },
    models: [MODEL],
    apps: [DESK],
    groups: {
      groups: {
        users: {
          id: 'users',
          permissions: { apps: ['desk'], models: ['*'], prompts: [], integrations: ['lookup'] }
        },
        anonymous: {
          id: 'anonymous',
          permissions: { apps: ['desk'], models: ['*'], prompts: [], integrations: [] }
        }
      }
    },
    tools: [
      fixtureTool('lookup', {
        description: 'Look up a record',
        parameters: { type: 'object', properties: { key: { type: 'string' } } },
        run: (args, context) => {
          lookupCalls.push({
            key: args.key,
            scope: context?.scope?.id ?? null,
            clientTimezone: context?.params?.clientTimezone ?? null
          });
          return { found: args.key };
        }
      })
    ],
    integrations: () => ({
      installed: [fixtureInstallation('lookup')],
      security: { blockPrivateIps: true, allowedHosts: [] }
    })
  });
  env.configCache.setCacheEntry('config/styles.json', STYLES);
  documents = env.storage.provider.documents;
  registerScopeProvider({
    id: 'lookup',
    appliesTo: ({ app }) => Boolean(app?.integrations?.lookup),
    listScopes: async () => ({
      scopes: [{ id: 'contracts', name: 'Contracts', isDefault: false }],
      defaultScope: null,
      fixed: false,
      source: 'test'
    }),
    validateScope: async ({ scopeId }) =>
      !scopeId || scopeId === 'contracts'
        ? { ok: true, scopeId: scopeId || null, fixed: false }
        : { ok: false, code: 'INTEGRATION_SCOPE_FORBIDDEN', message: 'Not a scope of yours' }
  });
  user = env.principal({ id: 'u1', name: 'User One', groups: ['users'] });
  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents }) }),
    workerId: 'bootj:0:5101',
    platform: () => platform,
    bus: quietBus(),
    groundOf: async () => null
  });
  setRunExecutorForTests(executor);
  setChatRunClaimsForTests(
    new ChatRunClaims({
      documents,
      workerId: executor.workerId,
      readJob: runId => executor.store.read(runId),
      groundOf: async () => null
    })
  );
  configureChatTurnJobs({
    chatService: env.chatService,
    getLocalizedError,
    timeoutMs: 5000,
    settleClarifications: async () => null
  });
});

after(async () => {
  await executor?.shutdown({ graceMs: 50 });
  setRunExecutorForTests(null);
  setChatRunClaimsForTests(null);
  unregisterScopeProvider('lookup');
  await env?.stop();
});

beforeEach(() => {
  setPlatform();
  env.envelopes.length = 0;
  lookupCalls = [];
});

afterEach(async () => {
  await executor.idle();
  await env.settle();
});

function script(t, turns) {
  const model = scriptedModel(turns);
  env.model = model;
  t.after(() => model.assertDone());
  return model;
}

function turnRequest(overrides = {}, who = user) {
  return {
    chatId: crypto.randomUUID(),
    appId: 'desk',
    principalRef: principalRefOf(who),
    messageId: 'msg-1',
    message: { role: 'user', content: 'What does the agreement say?', messageId: 'msg-1' },
    clientHistory: 0,
    language: 'en',
    origin: 'person',
    ...overrides
  };
}

function ctx(overrides = {}) {
  return {
    user,
    chatService: env.chatService,
    getLocalizedError,
    settleClarifications: async () => null,
    timeoutMs: 5000,
    ...overrides
  };
}

async function jobsOf(chatId) {
  const page = await documents.list(RUN_JOBS_NAMESPACE, { limit: 1000 });
  return page.items.filter(item => item.data?.recipe?.chatId === chatId);
}

async function claimsOf(chatId) {
  const page = await documents.list(CHAT_RUN_CLAIMS_NAMESPACE, {
    prefix: `${chatId}__`,
    limit: 1000
  });
  return page.items;
}

/**
 * The parts of a model request that say what the model was asked. The id of a
 * stored file differs between two chats and is the only thing normalised.
 */
function asked(request) {
  const { messages, tools, model, ...rest } = request.body;
  return {
    messages: JSON.parse(JSON.stringify(messages).replace(/file_[0-9a-f]{24}/g, 'file_ID')),
    tools: (tools || []).map(tool => tool.function?.name ?? tool.name).sort(),
    model,
    temperature: rest.temperature ?? null
  };
}

test('a turn rebuilt from its stored question and snapshot asks the model what the in-memory start asks', async t => {
  const model = script(t, [
    turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }]),
    turn.text('In memory.'),
    turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }]),
    turn.text('As a job.')
  ]);
  const setup = {
    integrationScopes: { lookup: 'contracts' },
    style: 'concise',
    language: 'de',
    clientTimezone: 'Europe/Berlin',
    toolApprovalCapable: true
  };
  const withUpload = () => ({
    role: 'user',
    content: 'What does the agreement say?',
    messageId: 'msg-1',
    fileData: { ...UPLOAD }
  });

  // The first start: the switch off, an in-memory job of this process.
  setPlatform({ chatJobs: false });
  const first = await startChatTurn(turnRequest({ ...setup, message: withUpload() }), ctx());
  assert.equal(first.stored, false);
  const firstOutcome = await first.done;
  assert.equal(firstOutcome.status, 'ran');

  // The switch on, and nothing lent: the job's turn is rebuilt only from what is stored.
  setPlatform({ chatJobs: true });
  const request = turnRequest({ ...setup, message: withUpload() });
  const second = await startChatTurn(request, ctx({ lend: false }));
  assert.equal(second.stored, true);
  await executor.idle();
  await env.settle();

  assert.equal(model.requests.length, 4);
  const [inMemory, , rebuilt] = model.requests.map(asked);
  assert.deepEqual(rebuilt, inMemory);
  // The integration scope bound the tool call of both, and the time zone reached it.
  assert.deepEqual(lookupCalls, [
    { key: 'A-1', scope: 'contracts', clientTimezone: 'Europe/Berlin' },
    { key: 'A-1', scope: 'contracts', clientTimezone: 'Europe/Berlin' }
  ]);
  // What was asked carries the upload and the language; the style reached the turn
  // (the snapshot below) and the chat's settings.
  const sent = JSON.stringify(rebuilt.messages);
  assert.match(sent, /Payment terms are net 30 days/);
  assert.match(sent, /Sie beantworten Fragen zu Akten/);
  assert.equal((await getChatRepository().getChat(request.chatId)).settings.style, 'concise');

  // The question is stored once, with the snapshot; the answer follows it.
  const { messages } = await getChatRepository().getMessages(request.chatId);
  assert.deepEqual(
    messages.map(message => message.role),
    ['user', 'assistant']
  );
  assert.equal(messages[1].content, 'As a job.');
  assert.equal(messages[0].runId, second.runId);
  assert.deepEqual(messages[0].turn, {
    v: 1,
    style: 'concise',
    language: 'de',
    clientTimezone: 'Europe/Berlin',
    toolApprovalCapable: true,
    integrationIds: ['lookup'],
    fileIds: [messages[0].attachments[0].id]
  });
  // The job ended, and so did the chat's claim.
  const [job] = await jobsOf(request.chatId);
  assert.equal(job.data.kind, 'chat');
  assert.deepEqual(job.data.recipe, {
    source: 'app',
    appId: 'desk',
    chatId: request.chatId,
    messageId: 'msg-1',
    integrationIds: ['lookup']
  });
  assert.equal((await executor.store.read(second.runId)).state, 'done');
  const claims = await claimsOf(request.chatId);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].data.runId, second.runId);
  assert.ok(claims[0].data.ended);
});

test('the turn request of a stored question names the stored files and leaves the rest to the chat', () => {
  const request = turnRequestOfStored({
    recipe: { source: 'app', appId: 'desk', chatId: 'c1' },
    question: {
      id: 'm1',
      role: 'user',
      content: 'Hello',
      clientMessageId: 'x1',
      turn: {
        v: 1,
        language: 'de',
        fileIds: ['file_1'],
        integrationIds: ['lookup', 'gone']
      }
    },
    chat: { settings: { integrationScopes: { lookup: 'contracts', other: 'x' } } },
    user
  });
  assert.equal(request.storedQuestion.id, 'm1');
  assert.deepEqual(request.message.fileIds, ['file_1']);
  assert.deepEqual(request.integrationScopes, { lookup: 'contracts' });
  assert.equal(request.language, 'de');
  assert.equal(request.style, undefined);
  assert.equal(request.replaceFromMessageId, undefined);
});

test('no token, key or message text is in the snapshot or in the job record', async t => {
  // Property: whatever secret a message, an upload, a variable or a principal carries,
  // none of it reaches what a job stores.
  setPlatform({ chatJobs: true });
  const rounds = 6;
  script(
    t,
    Array.from({ length: rounds }, (_, i) => turn.text(`Answer ${i}.`))
  );
  for (let i = 0; i < rounds; i += 1) {
    const secret = `S3CRET-${crypto.randomBytes(8).toString('hex')}`;
    const who = env.principal({
      id: 'u1',
      name: 'User One',
      groups: ['users'],
      token: `tok-${secret}`,
      apiKey: `key-${secret}`,
      accessToken: `at-${secret}`
    });
    const request = turnRequest(
      {
        message: {
          role: 'user',
          content: `The code is ${secret}`,
          messageId: `msg-${i}`,
          ...(i % 2 === 0 ? { fileData: { ...UPLOAD, content: `Secret ${secret}` } } : {}),
          variables: { note: secret }
        },
        integrationScopes: { lookup: 'contracts' },
        style: 'concise'
      },
      who
    );
    const started = await startChatTurn(request, ctx({ user: who }));
    assert.equal(started.stored, true, `round ${i}`);
    await started.done;
    const { messages } = await getChatRepository().getMessages(request.chatId);
    const question = messages.find(message => message.role === 'user');
    const records = [
      JSON.stringify(question.turn),
      JSON.stringify(await jobsOf(request.chatId)),
      JSON.stringify((await executor.store.read(started.runId)).latest),
      JSON.stringify(await claimsOf(request.chatId))
    ];
    for (const record of records) {
      assert.equal(record.includes(secret), false, `round ${i}: ${record.slice(0, 200)}`);
    }
    // The snapshot carries nothing it is not meant to.
    assert.deepEqual(
      Object.keys(question.turn).sort(),
      Object.keys(turnSnapshotOf({ requestOptions: {}, persistence: {} }))
        .concat(['integrationIds', 'fileIds', 'style', 'language', 'clientTimezone'])
        .filter((key, index, all) => all.indexOf(key) === index)
        .filter(key => key in question.turn)
        .sort()
    );
  }
});

test('the switch: off, the kill switch, a guest, a temporary chat and a program run in memory', async t => {
  assert.equal(chatJobs({ runs: { chatJobs: true } }), true);
  assert.equal(chatJobs({ runs: {} }), false);
  const warned = [];
  const restore = logger.warn;
  logger.warn = message => warned.push(String(message?.message ?? message));
  t.after(() => {
    logger.warn = restore;
  });
  assert.equal(chatJobs({ runs: { chatOnRunService: false, chatJobs: true } }), false);
  assert.ok(warned.some(line => /chatJobs.*chatOnRunService is false/.test(line)));

  const base = { request: { message: {} }, user, chat: null, app: DESK };
  assert.equal(inMemoryReason({ ...base, platform: { runs: { chatJobs: false } } }), 'switch');
  const on = { runs: { chatJobs: true } };
  assert.equal(inMemoryReason({ ...base, platform: on }), null);
  assert.equal(inMemoryReason({ ...base, platform: on, temporary: true }), 'temporary');
  assert.equal(inMemoryReason({ ...base, platform: on, chat: { temporary: true } }), 'temporary');
  assert.equal(
    inMemoryReason({ ...base, platform: on, user: { ...user, isOAuthClient: true } }),
    'client'
  );
  assert.equal(
    inMemoryReason({ ...base, platform: on, user: { id: 'anonymous', groups: ['anonymous'] } }),
    'guest'
  );
  for (const message of [
    { approvalResponse: { interactionId: 'i' } },
    { clarificationResponse: { interactionId: 'i' } },
    { connectResume: { id: 'r' } }
  ]) {
    assert.equal(inMemoryReason({ ...base, platform: on, request: { message } }), 'answers');
  }
  for (const message of [
    { imageData: { base64: 'x' } },
    { audioData: [{ base64: 'x' }] },
    { hostContext: { currentPage: 'x' } }
  ]) {
    assert.equal(inMemoryReason({ ...base, platform: on, request: { message } }), 'unstorable');
  }
  assert.equal(
    inMemoryReason({ ...base, platform: on, app: { ...DESK, tools: ['workflow_review'] } }),
    'legacyWorkflow'
  );

  // The kill switch alone: the v5.7.2 path, no job, and the start says so.
  script(t, [turn.text('Old path.'), turn.text('Guest.')]);
  setPlatform({ chatOnRunService: false, chatJobs: true });
  const infos = [];
  const restoreInfo = logger.info;
  logger.info = message => infos.push(String(message?.message ?? message));
  t.after(() => {
    logger.info = restoreInfo;
  });
  const resolved = logChatJobSwitches({ platform, ledgerOn: () => true });
  assert.deepEqual(resolved, { chatOnRunService: false, chatJobs: false, resumable: false });
  assert.ok(infos.some(line => /v5\.7\.2 path.*chatJobs is off/.test(line)));
  const request = turnRequest();
  const started = await startChatTurn(request, ctx());
  assert.equal(started.stored, false);
  assert.equal((await started.done).status, 'ran');
  assert.deepEqual(await jobsOf(request.chatId), []);

  // A guest with the switch on: an in-memory job, nothing stored for it.
  setPlatform({ chatJobs: true });
  const guest = env.principal({ id: 'anonymous', name: 'Anonymous', groups: ['users'] });
  setGuestId(guest, 'e'.repeat(64));
  const guestRequest = turnRequest({}, guest);
  const guestStarted = await startChatTurn(guestRequest, ctx({ user: guest }));
  assert.equal(guestStarted.stored, false);
  await guestStarted.done;
  assert.deepEqual(await jobsOf(guestRequest.chatId), []);
});

test('with the run ledger off a job is not resumable, and the start says so', async t => {
  const warned = [];
  const restore = logger.warn;
  logger.warn = message => warned.push(String(message?.message ?? message));
  t.after(() => {
    logger.warn = restore;
  });
  const resolved = logChatJobSwitches({
    platform: { runs: { chatJobs: true } },
    ledgerOn: () => false
  });
  assert.deepEqual(resolved, { chatOnRunService: true, chatJobs: true, resumable: false });
  assert.ok(warned.some(line => /not resumable: the run ledger is off/.test(line)));

  script(t, [turn.text('Kept.')]);
  setPlatform({ chatJobs: true });
  env.runLog._forceEnabled = false;
  t.after(() => {
    env.runLog._forceEnabled = null;
  });
  const request = turnRequest();
  const started = await startChatTurn(request, ctx());
  await started.done;
  const [job] = await jobsOf(request.chatId);
  assert.equal(job.data.resumable, false);
});

test('a chat with a run is busy; its claim ends with the turn and goes with the chat', async t => {
  script(t, [turn.text('One.'), turn.text('Two.')]);
  setPlatform({ chatJobs: true });
  const request = turnRequest();
  const started = await startChatTurn(request, ctx());
  // While the first turn holds the chat a second message is refused.
  await assert.rejects(
    startChatTurn({ ...request, messageId: 'msg-2' }, ctx()),
    error => error instanceof ServiceError && error.code === 'CHAT_BUSY'
  );
  await started.done;
  const next = await startChatTurn(
    {
      ...request,
      messageId: 'msg-2',
      message: { role: 'user', content: 'Again', messageId: 'msg-2' }
    },
    ctx()
  );
  await next.done;
  const claims = await claimsOf(request.chatId);
  assert.deepEqual(
    claims.map(claim => [claim.data.seq, Boolean(claim.data.ended)]),
    [
      [1, true],
      [2, true]
    ]
  );
  await deleteChatWithCascade(getChatRepository(), request.chatId, {
    deleteRun: async () => {},
    removeWorkflowState: async () => {},
    component: 'test'
  });
  assert.deepEqual(await claimsOf(request.chatId), []);
});

test('a refused admission stores nothing, ends the claim, and the next post is admitted', async t => {
  script(t, [turn.text('Admitted.')]);
  setPlatform({ chatJobs: true });
  const submit = executor.submit;
  executor.submit = async () => {
    throw new ServiceError('RUN_QUEUE_FULL', 'Full', { status: 429 });
  };
  const request = turnRequest();
  try {
    await assert.rejects(startChatTurn(request, ctx()), error => error.code === 'RUN_QUEUE_FULL');
  } finally {
    executor.submit = submit;
  }
  const { messages } = await getChatRepository().getMessages(request.chatId);
  assert.deepEqual(messages, []);
  assert.ok((await claimsOf(request.chatId))[0].data.ended);
  const again = await startChatTurn(request, ctx());
  assert.equal((await again.done).status, 'ran');
});

test('the job outcome of a turn outcome', () => {
  assert.deepEqual(jobOutcomeOf({ status: 'ran', result: { status: 'completed' } }), {
    state: 'done',
    code: 'DONE'
  });
  assert.deepEqual(jobOutcomeOf({ status: 'ran', result: { status: 'aborted' } }), {
    state: 'cancelled',
    code: 'ABORTED'
  });
  assert.deepEqual(
    jobOutcomeOf({ status: 'ran', result: { status: 'error', error: { code: 'TIMEOUT' } } }),
    { state: 'failed', code: 'TIMEOUT' }
  );
  assert.deepEqual(jobOutcomeOf({ status: 'refused', refusal: { code: 'APPROVAL_FORBIDDEN' } }), {
    state: 'failed',
    code: 'APPROVAL_FORBIDDEN'
  });
  assert.deepEqual(jobOutcomeOf({ status: 'superseded' }), {
    state: 'cancelled',
    code: 'SUPERSEDED'
  });
});
