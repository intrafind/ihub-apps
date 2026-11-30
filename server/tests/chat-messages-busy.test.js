// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/chats/{chatId}/messages` with `onBusy` (#3777, #3191), the run
 * state of `GET /api/runs/{runId}`, the chat list's `activeRun` and the
 * `run/queued` frame.
 *
 * Drives the real routes over a real HTTP server, as
 * `chat-messages-route.test.js` does: a filesystem store, a real run executor,
 * and a chat service whose turn is held until the test releases it (the model
 * stub's `e2e-hang`). The held turn is a run of the ledger, owned by this
 * process, so a message sent into it lands in its queue as it would in a real
 * turn. Both positions of `platform.runs.chatJobs`:
 *
 * - without `onBusy` a busy chat answers 409 `CHAT_BUSY`;
 * - `steer` hands the message to the running answer, `queue` holds it as the
 *   next message (the chat's `pending[]` lists it), and neither starts a run or
 *   takes a claim;
 * - `supersede` stops the running answer and starts its own turn; two at the
 *   same moment leave one new run, and the other answers `CHAT_BUSY`;
 * - a message with more than text, or one to a chat that is not busy, does not
 *   go into the running answer;
 * - the run's record and the chat list say where the run stands.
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
const { activeRequests } = await import('../sse.js');
const { RunStreamEmitter, bindStreamRun, unbindStreamRun, observeEmittedEnvelopes } =
  await import('../services/loop/RunStream.js');
const { default: runLog } = await import('../services/loop/RunLog.js');
const { pendingSteers } = await import('../services/loop/steering.js');
const { default: registerSessionRoutes } = await import('../routes/chat/sessionRoutes.js');
const { default: registerChatRoutes } = await import('../routes/chats.js');
const { default: registerRunRoutes } = await import('../routes/runs.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { JobStore, RUN_JOBS_NAMESPACE } = await import('../services/run/jobs/JobStore.js');
const { createJobSeal } = await import('../services/run/jobs/jobSeal.js');
const { Admission, AdmissionStore } = await import('../services/run/jobs/admission.js');
const { RunExecutor, setRunExecutorForTests } = await import('../services/run/jobs/RunExecutor.js');
const { CHAT_RUN_CLAIMS_NAMESPACE, ChatRunClaims, setChatRunClaimsForTests } =
  await import('../services/chat/chatRunClaim.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');

const KEY = '7e'.repeat(32);

const permissions = () => ({
  apps: new Set(['*']),
  models: new Set(['*']),
  prompts: new Set(),
  integrations: new Set()
});
const ADA = { id: 'ada', name: 'Ada', groups: ['users'], permissions: permissions() };
const BOB = { id: 'bob', name: 'Bob', groups: ['users'], permissions: permissions() };

let baseDir;
let server;
let port;
let executor;
let documents;
let caller;
let turn;

function holdNext() {
  let release;
  const held = new Promise(resolve => (release = resolve));
  turn.holds.push(held);
  return release;
}

/**
 * A turn as the chat service runs one: a run of the ledger that this process
 * owns, bound to the chat's stream, held until released or stopped.
 */
async function playTurn(params) {
  turn.calls.push(params);
  const hold = turn.holds.shift();
  const { chatId, runId } = params;
  const controller = new AbortController();
  activeRequests.get(chatId)?.abort();
  activeRequests.set(chatId, controller);
  await runLog.startRun({ runId, kind: 'chat', user: caller, refs: { chatId } });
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
    const status = aborted ? 'aborted' : 'completed';
    stream.emit('run/ended', { status, finishReason: aborted ? 'cancelled' : 'stop' });
    runLog.endRun(runId, { status });
    return { status: aborted ? 'aborted' : 'success', content: 'Hello', finishReason: 'stop' };
  } finally {
    unbindStreamRun(chatId, runId);
    if (activeRequests.get(chatId) === controller) activeRequests.delete(chatId);
  }
}

function request(method, urlPath, body, { accept } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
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
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const send = (chatId, content = 'hi', extra = {}) =>
  request('POST', `/api/chats/${chatId}/messages`, {
    appId: 'chat',
    message: { role: 'user', content, messageId: `msg-${content.length}` },
    ...extra
  });
const json = res => JSON.parse(res.text);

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

const allEnded = chatId => async () => (await claimsOf(chatId)).every(claim => claim.ended);

let originalPrepare;
let originalRun;
let chatSeq = 0;
const newChat = () => `${Date.now().toString(16)}-${(chatSeq += 1)}-4b43-8b1e-6c1f3c0a1b2d`;

/** A chat with a held turn; resolves once the turn runs. */
async function busyChat() {
  const chatId = newChat();
  const release = holdNext();
  const first = await send(chatId, 'e2e-hang:k');
  expect(first.status).toBe(202);
  const { runId } = json(first);
  await waitFor(() => turn.calls.some(call => call.runId === runId), 'the held turn');
  return { chatId, runId, release };
}

beforeAll(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-busy-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  documents = getStorage().documents;
  configCache.setCacheEntry('config/features.json', { chatPersistence: true, steering: true });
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
    workerId: 'bootb:0:6201',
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
  registerRunRoutes(app);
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
  turn = { holds: [], calls: [], aborted: [] };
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
])('onBusy with platform.runs.chatJobs %s', (_label, chatJobs) => {
  beforeEach(() => setPlatform({ chatJobs }));

  test('without onBusy a busy chat answers 409 CHAT_BUSY naming its run', async () => {
    const { chatId, runId, release } = await busyChat();
    const busy = await send(chatId, 'again');
    expect(busy.status).toBe(409);
    expect(json(busy)).toMatchObject({ code: 'CHAT_BUSY', details: { runId } });
    release();
    await waitFor(allEnded(chatId), 'the end');
  });

  test('steer hands the message to the running answer; no run starts, no claim is taken', async () => {
    const { chatId, runId, release } = await busyChat();
    const claimsBefore = await claimsOf(chatId);
    const res = await send(chatId, 'use the 2025 numbers', { onBusy: 'steer' });
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/runs/${runId}`);
    const body = json(res);
    expect(body).toMatchObject({ runId, effect: 'steer_queued' });
    expect(typeof body.id).toBe('string');
    expect(pendingSteers(runId)).toEqual([
      expect.objectContaining({ id: body.id, kind: 'steer', text: 'use the 2025 numbers' })
    ]);
    expect(turn.calls).toHaveLength(1);
    expect(await claimsOf(chatId)).toEqual(claimsBefore);
    expect((await jobsOf(chatId)).length).toBe(chatJobs ? 1 : 0);
    release();
    await waitFor(allEnded(chatId), 'the end');
  });

  test('queue holds the message as the next one; the chat lists it as pending', async () => {
    const { chatId, runId, release } = await busyChat();
    const res = await send(chatId, 'and then the summary', { onBusy: 'queue' });
    expect(res.status).toBe(202);
    const body = json(res);
    expect(body.runId).toBe(runId);
    expect(pendingSteers(runId)).toEqual([
      expect.objectContaining({ id: body.id, kind: 'send_after', text: 'and then the summary' })
    ]);
    expect(turn.calls).toHaveLength(1);
    if (chatJobs) {
      // A stored run stores its question: the chat is running and lists the message.
      const read = await request('GET', `/api/chats/${chatId}`);
      expect(read.status).toBe(200);
      expect(json(read).pending).toEqual([
        expect.objectContaining({ id: body.id, runId, kind: 'send_after' })
      ]);
    }
    // What becomes of it when the answer ends (the next turn) is the steering
    // contract's (`chatSteering.test.js`); this stubbed turn takes no leftover.
    release();
    await waitFor(allEnded(chatId), 'the end');
  });

  test('supersede stops the running answer and starts its own turn', async () => {
    const { chatId, runId } = await busyChat();
    const res = await send(chatId, 'instead', { onBusy: 'supersede' });
    expect(res.status).toBe(202);
    const next = json(res).runId;
    expect(next).not.toBe(runId);
    await waitFor(() => turn.calls.length === 2, 'the new turn');
    expect(turn.aborted).toEqual([runId]);
    expect(turn.calls[1].runId).toBe(next);
    await waitFor(allEnded(chatId), 'the end');
    if (chatJobs) {
      await executor.idle();
      expect((await executor.store.read(runId)).state).toBe('cancelled');
      expect((await executor.store.read(next)).state).toBe('done');
    }
  });

  test('two supersedes at the same moment leave one new run; the other answers CHAT_BUSY', async () => {
    const { chatId, runId } = await busyChat();
    // The new turn is held as well, so the second supersede finds it running.
    const releaseNew = holdNext();
    const [a, b] = await Promise.all([
      send(chatId, 'one', { onBusy: 'supersede' }),
      send(chatId, 'two', { onBusy: 'supersede' })
    ]);
    const statuses = [a.status, b.status].sort();
    // One got the chat; the other found the new run, or lost the claim to it.
    expect(statuses[0]).toBe(202);
    const winner = json(a.status === 202 ? a : b).runId;
    const loser = a.status === 202 ? b : a;
    if (loser.status === 202) {
      // The second supersede came after the first had started: it stopped that one in turn.
      expect(json(loser).runId).not.toBe(winner);
    } else {
      expect(loser.status).toBe(409);
      expect(json(loser).code).toBe('CHAT_BUSY');
    }
    releaseNew();
    await waitFor(allEnded(chatId), 'the end');
    expect(turn.aborted[0]).toBe(runId);
    // Never two turns at once: each started turn but the last was stopped.
    const started = turn.calls.map(call => call.runId);
    expect(started.slice(0, -1).every(id => turn.aborted.includes(id))).toBe(true);
    if (chatJobs) expect((await jobsOf(chatId)).length).toBe(started.length);
  });

  test('a message with files does not go into the running answer', async () => {
    const { chatId, release } = await busyChat();
    const res = await send(chatId, 'see the picture', {
      onBusy: 'steer',
      message: {
        role: 'user',
        content: 'see the picture',
        messageId: 'msg-file',
        imageData: { base64: 'aGk=', fileType: 'image/png' }
      }
    });
    expect(res.status).toBe(409);
    expect(json(res).code).toBe('CHAT_BUSY');
    expect(turn.calls).toHaveLength(1);
    release();
    await waitFor(allEnded(chatId), 'the end');
  });

  test('a chat that is not busy starts the turn, whatever onBusy says', async () => {
    const chatId = newChat();
    const res = await send(chatId, 'hello', { onBusy: 'queue' });
    expect(res.status).toBe(202);
    await waitFor(() => turn.calls.length === 1, 'the turn');
    expect(turn.calls[0].runId).toBe(json(res).runId);
    await waitFor(allEnded(chatId), 'the end');
  });

  test("another user's post with onBusy is not found and sends nothing", async () => {
    const { chatId, runId, release } = await busyChat();
    const owner = (await documents.list(CHAT_RUN_CLAIMS_NAMESPACE, { prefix: `${chatId}__` }))
      .items[0].ownerId;
    await getChatRepository().ensureChat({ chatId, ownerId: owner, appId: 'chat' });
    caller = BOB;
    const res = await send(chatId, 'mine now', { onBusy: 'steer' });
    expect(res.status).toBe(404);
    expect(pendingSteers(runId)).toEqual([]);
    caller = ADA;
    release();
    await waitFor(allEnded(chatId), 'the end');
  });

  test('GET /api/runs/{runId} says where the run stands', async () => {
    const { chatId, runId, release } = await busyChat();
    const running = json(await request('GET', `/api/runs/${runId}`));
    expect(running).toMatchObject({
      runId,
      state: 'running',
      attempt: 1,
      parentRunId: null,
      needs: [],
      endReason: null
    });
    release();
    await waitFor(allEnded(chatId), 'the end');
    await executor.idle();
    const ended = json(await request('GET', `/api/runs/${runId}`));
    expect(ended).toMatchObject({ state: 'done', endReason: 'DONE' });
  });
});

describe('with platform.runs.chatJobs on', () => {
  beforeEach(() => setPlatform({ chatJobs: true }));

  test('a turn that waits for a place is told as run/queued and reads as queued', async () => {
    const chatId = newChat();
    const frames = [];
    const unsubscribe = observeEmittedEnvelopes((envelope, streamId) => {
      if (streamId === chatId) frames.push(envelope);
    });
    const poke = executor.poke;
    const releaseToQueue = executor.releaseToQueue;
    executor.poke = async () => ({ ok: false, code: 'POOL_FULL' });
    executor.releaseToQueue = () => {};
    let accepted;
    try {
      accepted = await send(chatId, 'waits');
    } finally {
      executor.poke = poke;
      executor.releaseToQueue = releaseToQueue;
      unsubscribe();
    }
    expect(accepted.status).toBe(202);
    const { runId } = json(accepted);
    expect(frames.map(frame => [frame.type, frame.runId])).toEqual([['run/queued', runId]]);
    expect(frames[0].data).toMatchObject({ kind: 'chat', refs: { chatId } });

    // No ledger run yet: the record comes from the job, for whoever may read the chat.
    const read = await request('GET', `/api/runs/${runId}`);
    expect(read.status).toBe(200);
    expect(json(read)).toMatchObject({
      runId,
      kind: 'chat',
      state: 'queued',
      attempt: 0,
      needs: [],
      endReason: null,
      refs: { chatId }
    });
    caller = BOB;
    expect((await request('GET', `/api/runs/${runId}`)).status).toBe(404);
    caller = ADA;

    // The list names the run and its state.
    const list = json(await request('GET', '/api/chats'));
    const listed = list.items.find(item => item.id === chatId);
    expect(listed.activeRun).toEqual({ runId, state: 'queued' });

    // A steer has no answer to go into yet: still busy.
    const steer = await send(chatId, 'faster', { onBusy: 'steer' });
    expect(steer.status).toBe(409);
    expect(json(steer).code).toBe('CHAT_BUSY');

    const stop = await request('POST', `/api/apps/chat/chat/${chatId}/stop`, {});
    expect(stop.status).toBe(204);
    await waitFor(allEnded(chatId), 'the end');
    const after = json(await request('GET', '/api/chats'));
    expect(after.items.find(item => item.id === chatId).activeRun).toBeNull();
    const ended = json(await request('GET', `/api/runs/${runId}`));
    expect(ended).toMatchObject({ state: 'cancelled', endReason: 'CANCELLED' });
  });

  test('the chat list names a running chat run', async () => {
    const { chatId, runId, release } = await busyChat();
    const list = json(await request('GET', '/api/chats'));
    expect(list.items.find(item => item.id === chatId).activeRun).toEqual({
      runId,
      state: 'running'
    });
    release();
    await waitFor(allEnded(chatId), 'the end');
  });
});
