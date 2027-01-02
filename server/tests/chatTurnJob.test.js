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
  getChatRunClaims,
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
import { runsConfigSchema } from '../validators/runLimitsSchema.js';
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

/** A second model, chosen by the turn: a rebuild that lost the choice would ask the first. */
const OTHER_MODEL = {
  ...MODEL,
  id: 'golden-model-2',
  modelId: 'gpt-golden-2',
  default: false
};

const DESK = {
  id: 'desk',
  name: { en: 'Desk' },
  description: { en: 'Answers questions about records' },
  system: { en: 'You answer questions about records.', de: 'Sie beantworten Fragen zu Akten.' },
  integrations: { lookup: {} },
  // The app's prompt template: the browser sends it on the message (`promptTemplate`).
  prompt: { en: 'About {{topic}}: {{content}}', de: 'Zum Thema {{topic}}: {{content}}' },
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
    models: [MODEL, OTHER_MODEL],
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

const byName = (a, b) => a.localeCompare(b);

/**
 * The whole model request: what the model was asked, with which model, tools,
 * output format and limits. The id of a stored file differs between two chats
 * and is the only thing normalised; the tools are compared by name.
 */
function asked(request) {
  const { tools, ...rest } = request.body;
  return {
    ...JSON.parse(JSON.stringify(rest).replace(/file_[0-9a-f]{24}/g, 'file_ID')),
    tools: (tools || []).map(tool => tool.function?.name ?? tool.name).sort(byName)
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
    toolApprovalCapable: true,
    modelId: OTHER_MODEL.id,
    outputFormat: 'json'
  };
  const withUpload = () => ({
    role: 'user',
    content: 'What does the agreement say?',
    messageId: 'msg-1',
    fileData: { ...UPLOAD },
    // As the browser sends it: the app's prompt template and its variables.
    promptTemplate: DESK.prompt,
    variables: { topic: 'payments' }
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
  // The app's prompt template around the message, the chosen model and the output format.
  assert.match(sent, /Zum Thema payments: /);
  assert.equal(rebuilt.model, OTHER_MODEL.modelId);
  assert.ok(rebuilt.response_format, 'the output format reached the request');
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
    modelId: OTHER_MODEL.id,
    style: 'concise',
    outputFormat: 'json',
    language: 'de',
    clientTimezone: 'Europe/Berlin',
    toolApprovalCapable: true,
    integrationIds: ['lookup'],
    fileIds: [messages[0].attachments[0].id],
    promptTemplate: 'app',
    variables: true
  });
  // The job ended, and so did the chat's claim.
  const [job] = await jobsOf(request.chatId);
  assert.equal(job.data.kind, 'chat');
  assert.deepEqual(job.data.recipe, {
    source: 'app',
    appId: 'desk',
    chatId: request.chatId,
    messageId: 'msg-1',
    modelId: OTHER_MODEL.id,
    integrationIds: ['lookup']
  });
  assert.equal((await executor.store.read(second.runId)).state, 'done');
  const claims = await claimsOf(request.chatId);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].data.runId, second.runId);
  assert.ok(claims[0].data.ended);
});

test('a job turn ends its journal with the answer as the chat stores it, and the answer claim names that end', async t => {
  script(t, [
    turn.toolCalls([{ name: 'lookup', args: { key: 'A-1' } }], { content: 'Let me look. ' }),
    turn.text('Here it is.')
  ]);
  setPlatform({ chatJobs: true });
  const request = turnRequest({ integrationScopes: { lookup: 'contracts' } });
  const started = await startChatTurn(request, ctx());
  assert.equal(started.stored, true);
  await executor.idle();
  await env.settle();
  const { messages } = await getChatRepository().getMessages(request.chatId);
  const stored = messages.find(message => message.role === 'assistant');
  assert.equal(stored.content, 'Let me look. Here it is.', 'every step of the answer');
  await env.runLog.flushRun(started.runId);
  const events = await env.runLog.readEvents(started.runId);
  const end = events.findLast(event => event.type === 'run/end');
  assert.equal(end.data.status, 'completed');
  assert.equal(end.data.answer.content, stored.content);
  const claim = await executor.store.readAnswerClaim(started.runId);
  assert.deepEqual([claim.recordSeq, claim.recordEpoch], [end.seq, end.epoch]);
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
        modelId: 'golden-model-2',
        outputFormat: 'json',
        language: 'de',
        fileIds: ['file_1'],
        integrationIds: ['lookup', 'gone'],
        promptTemplate: 'app'
      }
    },
    chat: {
      settings: {
        integrationScopes: { lookup: 'contracts', other: 'x' },
        integrationSearches: { lookup: { q: 'net 30' }, other: { q: 'x' } }
      }
    },
    user,
    app: DESK
  });
  assert.equal(request.storedQuestion.id, 'm1');
  assert.deepEqual(request.message.fileIds, ['file_1']);
  assert.deepEqual(request.integrationScopes, { lookup: 'contracts' });
  // The chat's attached search, for the integrations the question ran with.
  assert.deepEqual(request.integrationSearches, { lookup: { q: 'net 30' } });
  assert.equal(request.language, 'de');
  assert.equal(request.modelId, 'golden-model-2');
  assert.equal(request.outputFormat, 'json');
  // The template is the app's configuration, read again: never stored on the question.
  assert.deepEqual(request.message.promptTemplate, DESK.prompt);
  assert.equal(request.style, undefined);
  assert.equal(request.replaceFromMessageId, undefined);
  // A question without the marker gets no template.
  const plain = turnRequestOfStored({
    recipe: { source: 'app', appId: 'desk', chatId: 'c1' },
    question: { id: 'm2', role: 'user', content: 'Hi', turn: { v: 1 } },
    chat: {},
    user,
    app: DESK
  });
  assert.equal(plain.message.promptTemplate, undefined);
});

test('a question sent to work until done is rebuilt with its goal; the snapshot holds only a marker', () => {
  const snapshot = turnSnapshotOf({
    requestOptions: {},
    persistence: {},
    goal: { text: 'List suppliers', doneWhen: 'each has a source' }
  });
  assert.equal(snapshot.goal, true, 'no text in the snapshot');
  const request = turnRequestOfStored({
    recipe: { source: 'app', appId: 'desk', chatId: 'c1' },
    question: {
      id: 'm1',
      role: 'user',
      content: 'List suppliers',
      metadata: { goal: { doneWhen: 'each has a source' } },
      turn: { v: 1, goal: true }
    },
    chat: {},
    user,
    app: DESK
  });
  assert.deepEqual(request.goal, { doneWhen: 'each has a source' });
  const noCondition = turnRequestOfStored({
    recipe: { source: 'app', appId: 'desk', chatId: 'c1' },
    question: {
      id: 'm2',
      role: 'user',
      content: 'Go',
      metadata: { goal: { doneWhen: null } },
      turn: { v: 1, goal: true }
    },
    chat: {},
    user,
    app: DESK
  });
  assert.deepEqual(noCondition.goal, {});
  const plain = turnRequestOfStored({
    recipe: { source: 'app', appId: 'desk', chatId: 'c1' },
    question: { id: 'm3', role: 'user', content: 'Hi', turn: { v: 1 } },
    chat: {},
    user,
    app: DESK
  });
  assert.equal(plain.goal, undefined);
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
      Object.keys(question.turn).sort(byName),
      Object.keys(turnSnapshotOf({ requestOptions: {}, persistence: {} }))
        .concat(['integrationIds', 'fileIds', 'style', 'language', 'clientTimezone', 'variables'])
        .filter((key, index, all) => all.indexOf(key) === index)
        .filter(key => key in question.turn)
        .sort(byName)
    );
  }
});

test('the switch: off, the kill switch, a guest, a temporary chat and a program run in memory', async t => {
  assert.equal(chatJobs({ runs: { chatJobs: true } }), true);
  assert.equal(chatJobs({ runs: { chatJobs: false } }), false);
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
  // The app's own prompt template is stored as a marker; any other template cannot be.
  assert.equal(
    inMemoryReason({
      ...base,
      platform: on,
      request: { message: { promptTemplate: DESK.prompt } }
    }),
    null
  );
  assert.equal(
    inMemoryReason({
      ...base,
      platform: on,
      request: { message: { promptTemplate: { en: 'Something else: {{content}}' } } }
    }),
    'unstorable'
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

test('the default: absent means on, an admin-set false is kept, the kill switch alone wins', async t => {
  // A fresh installation names neither switch (server/defaults/config/platform.json).
  assert.equal(chatJobs({ runs: {} }), true);
  assert.equal(chatJobs({}), true);
  assert.equal(chatJobs({ runs: { chatJobs: false } }), false, 'the rollback is kept');
  const parsed = runsConfigSchema.parse({});
  assert.equal(parsed.chatJobs, true, 'the schema default matches the resolver');
  assert.equal(runsConfigSchema.parse({ chatJobs: false }).chatJobs, false);

  // Only the kill switch: the v5.7.2 path, said at the start, and no warning
  // about a chatJobs value nobody set.
  const warned = [];
  const infos = [];
  const restoreWarn = logger.warn;
  const restoreInfo = logger.info;
  logger.warn = message => warned.push(String(message?.message ?? message));
  logger.info = message => infos.push(String(message?.message ?? message));
  t.after(() => {
    logger.warn = restoreWarn;
    logger.info = restoreInfo;
  });
  const killed = { runs: { chatOnRunService: false } };
  assert.equal(chatJobs(killed), false);
  assert.ok(!warned.some(line => /chatJobs is set/.test(line)), warned.join('\n'));
  assert.deepEqual(logChatJobSwitches({ platform: killed, ledgerOn: () => true }), {
    chatOnRunService: false,
    chatJobs: false,
    resumable: false
  });
  assert.ok(infos.some(line => /v5\.7\.2 path.*chatJobs is off/.test(line)));
  // With the default and the ledger on, the start says that turns are stored.
  assert.deepEqual(logChatJobSwitches({ platform: { runs: {} }, ledgerOn: () => true }), {
    chatOnRunService: true,
    chatJobs: true,
    resumable: true
  });
  assert.ok(infos.some(line => /Chat turns run as stored jobs/.test(line)));

  // A turn of a kept chat with neither switch set is a stored job; with only
  // the kill switch set it runs on the v5.7.2 path and stores none.
  script(t, [turn.text('Stored by default.'), turn.text('Old path.')]);
  setPlatform({});
  const request = turnRequest();
  const started = await startChatTurn(request, ctx());
  assert.equal(started.stored, true);
  await executor.idle();
  await env.settle();
  assert.equal((await jobsOf(request.chatId)).length, 1);

  setPlatform({ chatOnRunService: false });
  const old = turnRequest();
  const oldStarted = await startChatTurn(old, ctx());
  assert.equal(oldStarted.stored, false);
  assert.equal((await oldStarted.done).status, 'ran');
  assert.deepEqual(await jobsOf(old.chatId), []);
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
    startChatTurn(
      {
        ...request,
        messageId: 'msg-2',
        message: { role: 'user', content: 'Refused', messageId: 'msg-2' }
      },
      ctx()
    ),
    error => error instanceof ServiceError && error.code === 'CHAT_BUSY'
  );
  await started.done;
  // The refused message stored nothing: one question, one answer.
  const stored = (await getChatRepository().getMessages(request.chatId)).messages;
  assert.deepEqual(
    stored.map(message => [message.role, message.content]),
    [
      ['user', 'What does the agreement say?'],
      ['assistant', 'One.']
    ]
  );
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
  // A new chat that stored nothing keeps no claim either: nothing would ever delete it.
  assert.deepEqual(await claimsOf(request.chatId), []);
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

/** A chat service whose turn holds until released, and does not stop when asked. */
function deafChatService() {
  let release;
  const held = new Promise(resolve => (release = resolve));
  const calls = [];
  const signals = [];
  const service = Object.create(env.chatService);
  service.runTurn = async params => {
    calls.push(params.runId);
    signals.push(params.abortSignal || null);
    await held;
    return { status: 'success', content: 'Deaf.', finishReason: 'stop' };
  };
  return { service, calls, signals, release };
}

/** The owner id the chat's claims are filed under. */
async function claimOwnerOf(chatId) {
  return (await claimsOf(chatId))[0].ownerId;
}

test('20 posts to one chat at the same moment: one run, one question, 19 CHAT_BUSY', async t => {
  script(t, [turn.text('Only one.')]);
  setPlatform({ chatJobs: true });
  const chatId = crypto.randomUUID();
  const outcomes = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) =>
      startChatTurn(
        turnRequest({
          chatId,
          messageId: `msg-${i}`,
          message: { role: 'user', content: `Post ${i}`, messageId: `msg-${i}` }
        }),
        ctx()
      )
    )
  );
  const started = outcomes.filter(outcome => outcome.status === 'fulfilled');
  assert.equal(started.length, 1);
  assert.equal(
    outcomes.filter(outcome => outcome.reason?.code === 'CHAT_BUSY').length,
    19,
    'every other post is busy'
  );
  await started[0].value.done;
  const { messages } = await getChatRepository().getMessages(chatId);
  assert.deepEqual(
    messages.map(message => message.role),
    ['user', 'assistant']
  );
  assert.equal((await jobsOf(chatId)).length, 1);
  assert.equal((await claimsOf(chatId)).length, 1);
});

test('the app chat POST with chat jobs off takes no claim (the v5.7.2 path); the kill switch too', async t => {
  script(t, [turn.text('Old route.'), turn.text('Kill switch.')]);
  for (const runs of [{ chatJobs: false }, { chatOnRunService: false, chatJobs: true }]) {
    setPlatform(runs);
    const request = turnRequest();
    const started = await startChatTurn(request, ctx({ supersede: true }));
    assert.equal(started.stored, false);
    assert.equal((await started.done).status, 'ran');
    assert.deepEqual(await claimsOf(request.chatId), [], JSON.stringify(runs));
    assert.deepEqual(await jobsOf(request.chatId), []);
  }
});

test('a refused first post to a new chat leaves no claim behind', async () => {
  setPlatform({ chatJobs: true });
  const request = turnRequest({ integrationScopes: { lookup: 'not-yours' } });
  const started = await startChatTurn(request, ctx());
  assert.ok(started.refusal, 'the preparation refuses the turn');
  assert.equal(await getChatRepository().getChat(request.chatId), null);
  assert.deepEqual(await claimsOf(request.chatId), []);
});

test('the app chat POST answers CHAT_BUSY when the turn it stops does not end within the wait', async t => {
  setPlatform({ chatJobs: true });
  const deaf = deafChatService();
  const request = turnRequest();
  const first = await startChatTurn(request, ctx({ chatService: deaf.service }));
  await waitUntil(() => deaf.calls.length === 1, 'the first turn');
  const waitedFrom = Date.now();
  await assert.rejects(
    startChatTurn(
      {
        ...request,
        messageId: 'msg-2',
        message: { role: 'user', content: 'Instead', messageId: 'msg-2' }
      },
      ctx({ supersede: true, waitMs: 300 })
    ),
    error => error.code === 'CHAT_BUSY' && error.details?.runId === first.runId
  );
  assert.ok(Date.now() - waitedFrom >= 300, 'it waited for the turn it stopped');
  deaf.release();
  await first.done;
  // One run only, and the refused message stored nothing.
  assert.deepEqual(deaf.calls, [first.runId]);
  assert.equal((await jobsOf(request.chatId)).length, 1);
  const { messages } = await getChatRepository().getMessages(request.chatId);
  assert.equal(messages.filter(message => message.role === 'user').length, 1);
  t.after(() => deaf.release());
});

test('the app chat POST answers CHAT_BUSY when another post took the chat while it waited', async t => {
  setPlatform({ chatJobs: true });
  const deaf = deafChatService();
  const request = turnRequest();
  const first = await startChatTurn(request, ctx({ chatService: deaf.service }));
  await waitUntil(() => deaf.calls.length === 1, 'the first turn');
  const ownerId = await claimOwnerOf(request.chatId);
  const claims = getChatRunClaims();
  const state = claims.state;
  let taken = null;
  // The first poll that finds the stopped turn ended finds another post's claim first.
  claims.state = async function (chatId) {
    const found = await state.call(this, chatId);
    if (found.busy || taken || chatId !== request.chatId) return found;
    taken = await claims.claim({ chatId, runId: 'chat-other-post', ownerId, inMemory: true });
    return state.call(this, chatId);
  };
  t.after(async () => {
    claims.state = state;
    await claims.end(request.chatId, 'chat-other-post');
  });
  const second = startChatTurn(
    {
      ...request,
      messageId: 'msg-2',
      message: { role: 'user', content: 'Instead', messageId: 'msg-2' }
    },
    ctx({ supersede: true, waitMs: 5000 })
  );
  await new Promise(resolve => setTimeout(resolve, 100));
  deaf.release();
  await first.done;
  await assert.rejects(second, error => error.code === 'CHAT_BUSY');
  assert.equal(taken?.ok, true);
  assert.deepEqual(deaf.calls, [first.runId]);
});

test('the app chat POST checks a new message before it stops the running answer', async t => {
  setPlatform({ chatJobs: true });
  const deaf = deafChatService();
  const request = turnRequest();
  const first = await startChatTurn(request, ctx({ chatService: deaf.service }));
  await waitUntil(() => deaf.calls.length === 1, 'the first turn');
  t.after(() => deaf.release());
  for (const options of [{ supersede: true }, { onBusy: 'supersede' }]) {
    // A message the preparation refuses (an integration scope that is not the caller's).
    const refused = await startChatTurn(
      {
        ...request,
        messageId: 'msg-2',
        message: { role: 'user', content: 'Instead', messageId: 'msg-2' },
        integrationScopes: { lookup: 'not-yours' }
      },
      ctx({ ...options, waitMs: 300 })
    );
    assert.ok(refused.refusal, `the preparation refuses the message (${JSON.stringify(options)})`);
    assert.equal(deaf.signals[0]?.aborted, false, 'the running answer was not stopped');
    const { busy, claim } = await getChatRunClaims().state(request.chatId);
    assert.equal(busy, true, 'the running answer still holds the chat');
    assert.equal(claim?.data?.runId, first.runId);
  }
  deaf.release();
  await first.done;
  assert.deepEqual(deaf.calls, [first.runId]);
});

test('a job stopped before its turn ran asks the model nothing', async t => {
  script(t, []);
  setPlatform({ chatJobs: true });
  const request = turnRequest();
  const repository = getChatRepository();
  const getMessages = repository.getMessages;
  let stoppedRun = null;
  // The Stop comes while the job looks for its question (before its turn is prepared).
  repository.getMessages = async function (chatId, ...rest) {
    if (chatId === request.chatId && !stoppedRun) {
      const { claim } = await getChatRunClaims().state(chatId);
      const runId = claim?.data?.runId;
      if (runId && (await executor.store.read(runId))?.state === 'running') {
        stoppedRun = runId;
        await executor.cancel(runId, { by: 'owner' });
      }
    }
    return getMessages.call(this, chatId, ...rest);
  };
  t.after(() => {
    repository.getMessages = getMessages;
  });
  const started = await startChatTurn(request, ctx({ lend: false }));
  await executor.idle();
  await env.settle();
  assert.equal(stoppedRun, started.runId);
  const job = await executor.store.read(started.runId);
  assert.equal(job.state, 'cancelled');
  const { messages } = await getMessages.call(repository, request.chatId);
  assert.deepEqual(
    messages.map(message => message.role),
    ['user', 'assistant']
  );
  assert.equal(messages[1].error?.code ?? null, 'ABORTED');
  assert.ok((await claimsOf(request.chatId))[0].data.ended);
});

async function waitUntil(probe, what) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test('a question whose chat document fails after its transcript was written still runs as a job', async t => {
  script(t, [turn.text('Answered.')]);
  setPlatform({ chatJobs: true });
  const request = turnRequest();
  const repository = getChatRepository();
  const append = repository.appendMessage;
  let failed = false;
  // The transcript write of the question succeeds; the chat document after it fails once.
  repository.appendMessage = async function (chatId, entry, options) {
    if (chatId === request.chatId && entry?.role === 'user' && !failed) {
      this._writeChat = async () => {
        failed = true;
        delete this._writeChat;
        throw new Error('chat document not written');
      };
    }
    return append.call(this, chatId, entry, options);
  };
  t.after(() => {
    repository.appendMessage = append;
    delete repository._writeChat;
  });
  const started = await startChatTurn(request, ctx());
  assert.equal(started.stored, true, 'not refused with CHAT_STORAGE_UNAVAILABLE');
  await executor.idle();
  await env.settle();
  assert.ok(failed, 'the chat document write failed');
  assert.equal((await executor.store.read(started.runId)).state, 'done');
  const { messages } = await getChatRepository().getMessages(request.chatId);
  assert.deepEqual(
    messages.map(message => message.role),
    ['user', 'assistant']
  );
});
