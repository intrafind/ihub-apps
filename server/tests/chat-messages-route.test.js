// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/chats/{chatId}/messages` (#3777, #2712), and the app chat POST
 * that starts the same job.
 *
 * Drives the real routes over a real HTTP server, with a filesystem store, a
 * real run executor and two seams of the chat service: `prepareChatRequest`
 * (no prompt is built) and `runTurn`, which plays a turn through the same
 * producers a real turn uses and waits for the test to let it end, like the
 * model stub's `e2e-hang`. Both positions of `platform.runs.chatJobs`:
 *
 * - the JSON POST answers 202 with `Location` at once while the turn runs;
 * - a second message while it runs answers 409 `CHAT_BUSY` as problem+json;
 * - `text/event-stream` streams the turn, with the turn's run on the first frame;
 * - the app chat POST keeps its contract: its second message stops the running
 *   turn (switch off: in the process, as in v5.7.2, without a claim; switch on:
 *   through the claim, then it runs after it), and its JSON answer comes at the end;
 * - with the switch off the new route sees an app chat POST's turn of this
 *   process and answers `CHAT_BUSY`;
 * - another user's chat, and an admin's post into it, are not found; a guest's
 *   turn stores no job;
 * - a refused admission answers 429 `RUN_QUEUE_FULL` as problem+json.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const { default: express } = await import('express');
const { default: configCache } = await import('../configCache.js');
const { bootstrapStorage, shutdownStorageBootstrap, getStorage } =
  await import('../storage/bootstrap.js');
const { default: ChatService } = await import('../services/chat/ChatService.js');
const { activeRequests, clients } = await import('../sse.js');
const { RunStreamEmitter, bindStreamRun, unbindStreamRun } =
  await import('../services/loop/RunStream.js');
const { default: registerSessionRoutes } = await import('../routes/chat/sessionRoutes.js');
const { default: registerChatRoutes } = await import('../routes/chats.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { JobStore, RUN_JOBS_NAMESPACE } = await import('../services/run/jobs/JobStore.js');
const { createJobSeal } = await import('../services/run/jobs/jobSeal.js');
const { Admission, AdmissionStore } = await import('../services/run/jobs/admission.js');
const { RunExecutor, setRunExecutorForTests } = await import('../services/run/jobs/RunExecutor.js');
const { CHAT_RUN_CLAIMS_NAMESPACE, ChatRunClaims, setChatRunClaimsForTests } =
  await import('../services/chat/chatRunClaim.js');
const { setGuestId } = await import('../services/chat/chatOwner.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { ServiceError } = await import('../utils/ServiceError.js');

const KEY = '9d'.repeat(32);

const permissions = () => ({
  apps: new Set(['*']),
  models: new Set(['*']),
  prompts: new Set(),
  integrations: new Set()
});
const ADA = { id: 'ada', name: 'Ada', groups: ['users'], permissions: permissions() };
const BOB = { id: 'bob', name: 'Bob', groups: ['users'], permissions: permissions() };
const ROOT = {
  id: 'root',
  name: 'Root',
  groups: ['admins', 'users'],
  isAdmin: true,
  permissions: permissions()
};

let baseDir;
let server;
let port;
let executor;
let documents;
/** Who the next request is. */
let caller;

/** How the stubbed turn behaves; reset per test. */
let turn;

function defaultTurn() {
  return { holds: [], calls: [], aborted: [] };
}

/** Hold the next turn until `release()`; it also ends on abort. */
function holdNext() {
  let release;
  const held = new Promise(resolve => (release = resolve));
  turn.holds.push(held);
  return release;
}

async function playTurn(params) {
  turn.calls.push(params);
  const hold = turn.holds.shift();
  const { chatId, runId } = params;
  const controller = new AbortController();
  controller.startedAt = Date.now();
  // A newer turn of the chat supersedes the one in flight, as `ChatHost._register` does.
  activeRequests.get(chatId)?.abort();
  activeRequests.set(chatId, controller);
  const stream = new RunStreamEmitter({ streamId: chatId, runId });
  bindStreamRun(chatId, runId, stream);
  try {
    stream.emit('run/started', { kind: 'chat', refs: { chatId } });
    if (hold) {
      await Promise.race([
        hold,
        new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }))
      ]);
    }
    const aborted = controller.signal.aborted;
    if (aborted) turn.aborted.push(runId);
    stream.emit('step/delta', { step: 0, kind: 'text', content: 'Hello' });
    stream.emit('run/ended', {
      status: aborted ? 'aborted' : 'completed',
      finishReason: aborted ? 'cancelled' : 'stop'
    });
    return { status: aborted ? 'aborted' : 'success', content: 'Hello', finishReason: 'stop' };
  } finally {
    unbindStreamRun(chatId, runId);
    if (activeRequests.get(chatId) === controller) activeRequests.delete(chatId);
  }
}

/** A request; resolves with status, headers, the raw body and how long it took. */
function request(method, urlPath, body, { accept } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const started = Date.now();
    const req = http.request(
      {
        port,
        method,
        path: urlPath,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...(accept ? { accept } : {})
        }
      },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => (text += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, text, ms: Date.now() - started })
        );
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const send = (chatId, content = 'hi', extra = {}, options) =>
  request(
    'POST',
    `/api/chats/${chatId}/messages`,
    { appId: 'chat', message: { role: 'user', content, messageId: 'msg-1' }, ...extra },
    options
  );
const appPost = (chatId, content = 'hi', options) =>
  request(
    'POST',
    `/api/apps/chat/chat/${chatId}`,
    { messages: [{ role: 'user', content, messageId: 'msg-1' }] },
    options
  );

/** Parse an SSE body into `{ event, data }` frames. */
function framesOf(text) {
  return text
    .split('\n\n')
    .filter(block => block.trim() && !block.startsWith(':'))
    .map(block => {
      const frame = {};
      for (const line of block.split('\n')) {
        const at = line.indexOf(': ');
        if (line.slice(0, at) === 'data') frame.data = JSON.parse(line.slice(at + 2));
        else frame[line.slice(0, at)] = line.slice(at + 2);
      }
      return frame;
    });
}

const SSE = 'text/event-stream';
const waitFor = async (probe, what) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
};

function setPlatform(runs) {
  configCache.setCacheEntry('config/platform.json', {
    chats: { enabled: true },
    anonymousAuth: { enabled: true, defaultGroups: ['users'] },
    aiAcknowledgement: { enabled: false },
    runs
  });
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
  return page.items.map(item => item.data);
}

/** The user messages stored in a chat, by content. */
async function storedQuestions(chatId) {
  const { messages } = await getChatRepository().getMessages(chatId);
  return messages.filter(message => message.role === 'user').map(message => message.content);
}

let originalPrepare;
let originalRun;
let chatSeq = 0;
const newChat = () => `${Date.now().toString(16)}-${(chatSeq += 1)}-4a43-9b1e-6c1f3c0a1b2c`;

beforeAll(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-messages-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  documents = getStorage().documents;
  configCache.setCacheEntry('config/features.json', { chatPersistence: true });
  configCache.setCacheEntry('config/workflows.json', []);
  configCache.setCacheEntry('config/apps.json', [
    { id: 'chat', name: { en: 'Chat' }, system: { en: 'Hi' }, enabled: true }
  ]);
  configCache.setCacheEntry('config/groups.json', {
    groups: {
      users: { id: 'users', permissions: { apps: ['*'], models: ['*'], prompts: [] } }
    }
  });
  originalPrepare = ChatService.prototype.prepareChatRequest;
  originalRun = ChatService.prototype.runTurn;

  executor = new RunExecutor({
    store: new JobStore({
      documents,
      seal: createJobSeal({ keySource: () => KEY }),
      onIntegrity: () => {}
    }),
    admission: new Admission({ store: new AdmissionStore({ documents }) }),
    workerId: 'bootr:0:6101',
    bus: { publish: () => true, subscribe: () => () => {}, request: async () => null },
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

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = caller;
    next();
  });
  const deps = { getLocalizedError: async code => `localized:${code}`, DEFAULT_TIMEOUT: 5000 };
  registerSessionRoutes(app, deps);
  registerChatRoutes(app, deps);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  port = server.address().port;
});

afterAll(async () => {
  ChatService.prototype.prepareChatRequest = originalPrepare;
  ChatService.prototype.runTurn = originalRun;
  await executor.shutdown({ graceMs: 50 });
  setRunExecutorForTests(null);
  setChatRunClaimsForTests(null);
  await new Promise(resolve => server.close(resolve));
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

beforeEach(() => {
  turn = defaultTurn();
  caller = ADA;
  ChatService.prototype.prepareChatRequest = async () => ({
    success: true,
    data: {
      app: { id: 'chat' },
      model: { id: 'gpt-4o' },
      llmMessages: [{ role: 'user', content: 'x' }],
      tools: []
    }
  });
  ChatService.prototype.runTurn = function (params) {
    return playTurn(params);
  };
});

afterEach(async () => {
  await executor.idle();
});

describe.each([
  ['off', false],
  ['on', true]
])('with platform.runs.chatJobs %s', (_label, chatJobs) => {
  beforeEach(() => setPlatform({ chatJobs }));

  test('the JSON POST answers 202 with Location at once; a second message is CHAT_BUSY', async () => {
    const chatId = newChat();
    const release = holdNext();
    const first = await send(chatId, 'e2e-hang:k');
    expect(first.status).toBe(202);
    expect(first.ms).toBeLessThan(1000);
    const { runId } = JSON.parse(first.text);
    expect(first.headers.location).toBe(`/api/runs/${runId}`);
    await waitFor(() => turn.calls.length === 1, 'the turn');
    expect(turn.calls[0].runId).toBe(runId);

    const second = await send(chatId, 'again');
    expect(second.status).toBe(409);
    expect(second.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(JSON.parse(second.text)).toMatchObject({
      status: 409,
      code: 'CHAT_BUSY',
      details: { runId }
    });
    // The refused message was not stored (a stored run stores its question
    // before it runs; the stubbed in-memory turn stores none).
    expect(await storedQuestions(chatId)).toEqual(chatJobs ? ['e2e-hang:k'] : []);

    release();
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
    expect(turn.calls).toHaveLength(1);
    const jobs = await jobsOf(chatId);
    if (chatJobs) {
      expect(jobs.map(job => job.key)).toEqual([runId]);
      // The claim ends with the turn; the job's end is written right after it.
      await executor.idle();
      expect((await executor.store.read(runId)).state).toBe('done');
    } else {
      expect(jobs).toEqual([]);
    }
    // The next message is admitted.
    const third = await send(chatId, 'third');
    expect(third.status).toBe(202);
  });

  test('text/event-stream streams the turn, with its run on the first frame', async () => {
    const chatId = newChat();
    const res = await send(chatId, 'hello', {}, { accept: SSE });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    const frames = framesOf(res.text);
    expect(frames[0].event).toBe('stream/connected');
    expect(frames[0].data.data.turnRunId).toBe(turn.calls[0].runId);
    expect(frames.map(frame => frame.event)).toEqual([
      'stream/connected',
      'run/started',
      'step/delta',
      'run/ended'
    ]);
  });

  test('the app chat POST keeps its contract: a second message stops the running turn', async () => {
    const chatId = newChat();
    holdNext();
    const first = appPost(chatId, 'first');
    await waitFor(() => turn.calls.length === 1, 'the first turn');
    const second = await appPost(chatId, 'second');
    expect(second.status).toBe(200);
    expect(JSON.parse(second.text)).toEqual({ status: 'streaming', chatId });
    expect((await first).status).toBe(200);
    expect(turn.aborted).toEqual([turn.calls[0].runId]);
    expect(turn.calls).toHaveLength(2);
    const jobs = await jobsOf(chatId);
    expect(jobs).toHaveLength(chatJobs ? 2 : 0);
    // Switch off: the v5.7.2 path, which takes no claim.
    if (!chatJobs) expect(await claimsOf(chatId)).toEqual([]);
  });

  test("another user's chat is not found, nor is an admin's post into it; a bad body is refused", async () => {
    const chatId = newChat();
    const release = holdNext();
    expect((await send(chatId, 'mine')).status).toBe(202);
    await waitFor(() => turn.calls.length === 1, 'the turn');
    // The stubbed turn stores nothing: the chat Ada's turn opened, as a real turn stores it.
    const owner = (await documents.list(CHAT_RUN_CLAIMS_NAMESPACE, { prefix: `${chatId}__` }))
      .items[0].ownerId;
    await getChatRepository().ensureChat({ chatId, ownerId: owner, appId: 'chat' });
    for (const who of [BOB, ROOT]) {
      caller = who;
      const foreign = await send(chatId, 'yours');
      expect(foreign.status).toBe(404);
      expect(foreign.headers['content-type']).toMatch(/application\/problem\+json/);
      // Nor does the app chat POST of somebody else stop the running turn.
      expect((await appPost(chatId, 'stop it')).status).toBe(404);
      // An answer to an approval of the chat is refused the same way.
      const answer = await send(chatId, '', {
        message: {
          role: 'user',
          content: '',
          messageId: 'msg-a',
          approvalResponse: { interactionId: 'appr-1', decision: 'approve' }
        }
      });
      expect(answer.status).toBe(404);
    }
    expect(turn.aborted).toEqual([]);
    expect(turn.calls).toHaveLength(1);
    caller = ADA;
    const bad = await request('POST', `/api/chats/${newChat()}/messages`, { appId: 'chat' });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.text).code).toBe('VALIDATION_FAILED');
    release();
  });

  test('a refused admission answers 429 RUN_QUEUE_FULL as problem+json; the next post is admitted', async () => {
    const chatId = newChat();
    const submit = executor.submit;
    executor.submit = async () => {
      throw new ServiceError('RUN_QUEUE_FULL', 'Too many runs', { status: 429 });
    };
    let refused;
    try {
      refused = await send(chatId, 'queued');
    } finally {
      executor.submit = submit;
    }
    if (chatJobs) {
      expect(refused.status).toBe(429);
      expect(refused.headers['content-type']).toMatch(/application\/problem\+json/);
      expect(JSON.parse(refused.text)).toMatchObject({ status: 429, code: 'RUN_QUEUE_FULL' });
      expect(await storedQuestions(chatId)).toEqual([]);
      // The new chat keeps no claim of the refused post.
      expect(await claimsOf(chatId)).toEqual([]);
    } else {
      // An in-memory turn is never admitted, so it is never refused.
      expect(refused.status).toBe(202);
      await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
    }
    const next = await send(chatId, 'again');
    expect(next.status).toBe(202);
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });

  test('a turn without a claim (a chat id the claims cannot key) names its run at once', async () => {
    const chatId = `${newChat()}__b`;
    const res = await send(chatId, 'hello');
    expect(res.status).toBe(202);
    const { runId } = JSON.parse(res.text);
    expect(runId).toMatch(/^chat-[0-9a-f-]{36}$/);
    expect(res.headers.location).toBe(`/api/runs/${runId}`);
    await waitFor(() => turn.calls.length === 1, 'the turn');
    expect(turn.calls[0].runId).toBe(runId);
    expect(await claimsOf(chatId)).toEqual([]);
  });

  test('a guest gets its turn, and no stored job', async () => {
    const guest = {
      id: 'anonymous',
      name: 'Anonymous',
      groups: ['users'],
      permissions: permissions()
    };
    setGuestId(guest, 'f'.repeat(64));
    caller = guest;
    const chatId = newChat();
    const res = await send(chatId, 'hello');
    expect(res.status).toBe(202);
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
    expect(turn.calls).toHaveLength(1);
    expect(await jobsOf(chatId)).toEqual([]);
  });
});

describe('with platform.runs.chatJobs off', () => {
  beforeEach(() => setPlatform({ chatJobs: false }));

  test("the new route answers CHAT_BUSY while an app chat POST's turn of this process runs", async () => {
    const chatId = newChat();
    const release = holdNext();
    const first = appPost(chatId, 'first');
    await waitFor(() => turn.calls.length === 1, 'the app chat turn');
    const busy = await send(chatId, 'second');
    expect(busy.status).toBe(409);
    expect(JSON.parse(busy.text).code).toBe('CHAT_BUSY');
    expect(turn.aborted).toEqual([]);
    // It keeps no claim either.
    expect(await claimsOf(chatId)).toEqual([]);
    release();
    expect((await first).status).toBe(200);
    expect((await send(chatId, 'third')).status).toBe(202);
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });
});

describe('with platform.runs.chatJobs on', () => {
  beforeEach(() => setPlatform({ chatJobs: true }));

  test('a queued turn is busy, and Stop ends it (CHAT_BUSY tells the person to stop it)', async () => {
    const chatId = newChat();
    // No place is free for the turn: the submitter's claim is refused, the run waits.
    const poke = executor.poke;
    executor.poke = async () => ({ ok: false, code: 'POOL_FULL' });
    let accepted;
    try {
      accepted = await send(chatId, 'waits');
    } finally {
      executor.poke = poke;
    }
    expect(accepted.status).toBe(202);
    const { runId } = JSON.parse(accepted.text);
    expect((await executor.store.read(runId)).state).toBe('queued');
    const busy = await send(chatId, 'again');
    expect(busy.status).toBe(409);
    expect(JSON.parse(busy.text).detail).toMatch(/stop it/);

    const stop = await request('POST', `/api/apps/chat/chat/${chatId}/stop`, {});
    expect(stop.status).toBe(204);
    expect((await executor.store.read(runId)).state).toBe('cancelled');
    expect(turn.calls).toHaveLength(0);
    // The question got the answer that says it was stopped.
    const { messages } = await getChatRepository().getMessages(chatId);
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(messages[1].error?.code).toBe('CANCELLED');
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
    expect((await send(chatId, 'next')).status).toBe(202);
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });

  test.each([
    ['JSON', undefined],
    ['event-stream', SSE]
  ])(
    'the app chat POST (%s) answers when its job ends before the turn runs',
    async (_label, accept) => {
      const chatId = newChat();
      const repository = getChatRepository();
      const getChat = repository.getChat;
      // The chat is gone when the job's host reads it (after its claim): the
      // job finds no question and runs nothing.
      repository.getChat = function (...args) {
        if (/executeChatTurnJob/.test(new Error().stack)) return Promise.resolve(null);
        return getChat.apply(this, args);
      };
      let res;
      try {
        res = await appPost(chatId, 'first', { accept });
      } finally {
        repository.getChat = getChat;
      }
      expect(turn.calls).toHaveLength(0);
      if (accept) {
        expect(res.status).toBe(404);
        expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
        expect(JSON.parse(res.text).code).toBe('NOT_FOUND');
      } else {
        expect(res.status).toBe(200);
        expect(JSON.parse(res.text)).toMatchObject({ status: 'error', code: 'QUESTION_MISSING' });
      }
      await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
    },
    10_000
  );

  test('the JSON app chat POST answers a turn its job refused when it was about to run as problem+json 409', async () => {
    const chatId = newChat();
    // Refused at persistence (`settleUserTurn`) inside the job's turn: nothing
    // told it on the POST, so the route answers it once the turn let go.
    ChatService.prototype.runTurn = async params => {
      turn.calls.push(params);
      return {
        status: 'error',
        refusal: { message: 'The chat moved', code: 'CHAT_CONTAINER_CHANGED' }
      };
    };
    const res = await appPost(chatId, 'first');
    expect(turn.calls).toHaveLength(1);
    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(JSON.parse(res.text)).toMatchObject({
      status: 409,
      code: 'CHAT_CONTAINER_CHANGED',
      detail: 'The chat moved'
    });
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });

  test("the app chat POST that supersedes a queued turn answers that turn's question", async () => {
    const chatId = newChat();
    const poke = executor.poke;
    executor.poke = async () => ({ ok: false, code: 'POOL_FULL' });
    let first;
    try {
      first = await appPost(chatId, 'first');
    } finally {
      executor.poke = poke;
    }
    expect(first.status).toBe(200);
    const { messages: before } = await getChatRepository().getMessages(chatId);
    const firstRunId = before.find(message => message.role === 'user').runId;
    expect((await executor.store.read(firstRunId)).state).toBe('queued');

    const second = await appPost(chatId, 'second');
    expect(second.status).toBe(200);
    expect((await executor.store.read(firstRunId)).state).toBe('cancelled');
    await waitFor(() => turn.calls.length === 1, 'the second turn');
    expect(turn.calls[0].runId).not.toBe(firstRunId);
    const { messages } = await getChatRepository().getMessages(chatId);
    const answer = messages.find(
      message => message.role === 'assistant' && message.runId === firstRunId
    );
    expect(answer?.error?.code).toBe('SUPERSEDED');
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });

  test('Stop cancels a queued turn also while the chat has an open stream', async () => {
    const chatId = newChat();
    const poke = executor.poke;
    executor.poke = async () => ({ ok: false, code: 'POOL_FULL' });
    let accepted;
    try {
      accepted = await send(chatId, 'waits');
    } finally {
      executor.poke = poke;
    }
    expect(accepted.status).toBe(202);
    const { runId } = JSON.parse(accepted.text);
    expect((await executor.store.read(runId)).state).toBe('queued');
    // The client opened the chat's GET stream for the queued turn.
    clients.set(chatId, { response: { end() {}, write() {} }, lastActivity: new Date() });
    let stop;
    try {
      stop = await request('POST', `/api/apps/chat/chat/${chatId}/stop`, {});
    } finally {
      clients.delete(chatId);
    }
    expect(stop.status).toBe(204);
    expect((await executor.store.read(runId)).state).toBe('cancelled');
    expect(turn.calls).toHaveLength(0);
    const { messages } = await getChatRepository().getMessages(chatId);
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(messages[1].error?.code).toBe('CANCELLED');
    await waitFor(async () => (await claimsOf(chatId)).every(claim => claim.ended), 'the end');
  });
});
