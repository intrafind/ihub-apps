// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A member of the governance group who reads another person's chat or run leaves an audit entry (#4589), and
 * nobody else does.
 *
 * Every route of the route inventory that lets such a member read through one of the two
 * access checks is asked here, as that member and as the owner. A new one without a case fails the
 * first test.
 */
import { EventEmitter } from 'node:events';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from './helpers/runAccessHarness.js';
import { ROUTE_INVENTORY } from './routeInventory.table.js';

const TITLE = 'Access test';

let h;
let audit;
let reads;
let sessionHandlers;
const executions = new Map();

before(async () => {
  h = await startRunAccessHarness({
    runRouteDeps: {
      workflowEngineV2: {
        getState: async () => ({ engine: 'v2', status: 'running', steps: {} })
      },
      workflowDefinitions: {
        get: async executionId => ({
          executionId,
          revision: 1,
          definitionHash: 'sha256:probe',
          definition: { steps: [{ id: 'start', kind: 'start' }] },
          source: { locked: true }
        }),
        revisions: async () => [],
        revision: async () => null
      }
    }
  });
  audit = await import('../services/AuditLogService.js');
  reads = await import('../services/run/adminReadAudit.js');
  const { default: registerChatRoutes } = await import('../routes/chats.js');
  registerChatRoutes(h.extra);
  // The routes of a running chat stand behind the app's access check; only what comes
  // after it is asked here.
  const { default: registerSessionRoutes } = await import('../routes/chat/sessionRoutes.js');
  sessionHandlers = new Map();
  const record =
    method =>
    (routePath, ...handlers) =>
      sessionHandlers.set(`${method} ${routePath}`, handlers.at(-1));
  registerSessionRoutes(
    { get: record('GET'), post: record('POST'), delete: record('DELETE') },
    { getLocalizedError: async key => key, DEFAULT_TIMEOUT: 5000 }
  );
});
after(async () => {
  await h.stop();
});
beforeEach(() => reads.resetAdminReadsForTests());

/** The entries `read` of a chat or a run, by id. */
async function readsOf(resourceId) {
  await audit.flushAuditLog();
  const { entries } = await audit.queryAuditLog({ action: 'read', limit: 500 });
  return entries.filter(entry => entry.resourceId === resourceId);
}

/** Ask a route of a running chat behind the app check. */
async function askSessionRoute(route, chatId, user) {
  const req = Object.assign(new EventEmitter(), {
    params: { appId: 'chat', chatId },
    query: {},
    headers: {},
    user: { ...user },
    get: () => undefined
  });
  const res = Object.assign(new EventEmitter(), {
    setHeader: () => res,
    writeHead: () => res,
    flushHeaders: () => {},
    write: () => true,
    end: () => res,
    status: () => res,
    json: () => res
  });
  await sessionHandlers.get(route)(req, res, () => {});
  req.emit('close');
  res.emit('close');
}

const RUN_ROUTES = [
  'GET /api/runs/:runId',
  'GET /api/runs/:runId/events',
  'GET /api/runs/:runId/plan',
  'GET /api/runs/:runId/plan/revisions',
  'GET /api/runs/:runId/plan/revisions/:revision',
  'GET /api/runs/:runId/interactions'
];
const CHAT_ROUTES = [
  'GET /api/chats/:chatId',
  'GET /api/chats/:chatId/artifacts',
  'GET /api/chats/:chatId/delegates',
  'GET /api/chats/:chatId/usage',
  'POST /api/chats/:chatId/artifacts/zip',
  'GET /api/chats/:chatId/artifacts/:artifactId',
  'GET /api/chats/:chatId/artifacts/:artifactId/provenance',
  'GET /api/chats/:chatId/files',
  'GET /api/chats/:chatId/files/:fileId',
  'GET /api/chats/:chatId/events'
];
const STREAM_ROUTE = 'GET /api/apps/:appId/chat/:chatId';
/** Says whether an answer is running, and nothing of the chat. */
const STATUS_ROUTE = 'GET /api/apps/:appId/chat/:chatId/status';

describe('a governance member reads another person’s content', () => {
  it('has a case for every route that lets a governance member read', () => {
    const readable = ROUTE_INVENTORY.filter(row =>
      row.cases.some(
        entry =>
          /authorizeRun|authorizeChat/.test(entry.check) &&
          entry.intent === 'read' &&
          entry.expect.governance === 200
      )
    ).map(row => row.route);
    assert.deepEqual(
      readable.toSorted(),
      [...RUN_ROUTES, ...CHAT_ROUTES, STREAM_ROUTE, STATUS_ROUTE].toSorted()
    );
  });

  for (const route of [...RUN_ROUTES, ...CHAT_ROUTES]) {
    it(`${route}: one entry for the reader, none for the owner`, async () => {
      const [method, template] = route.split(' ');
      const { runId, chatId } = await h.seedUserRun();
      const url = template
        .replace(':runId', runId)
        .replace(':chatId', chatId)
        .replace(':revision', '1')
        .replace(':artifactId', 'art-1')
        .replace(':fileId', 'file-1');
      const id = template.includes(':runId') ? runId : chatId;
      const body = method === 'POST' ? {} : undefined;
      await h.send(method.toLowerCase(), url, { user: USERS.owner }, body);
      assert.deepEqual(await readsOf(id), []);
      await h.send(method.toLowerCase(), url, { user: USERS.otherUser }, body);
      assert.deepEqual(await readsOf(id), []);
      const res = await h.send(method.toLowerCase(), url, { user: USERS.governance }, body);
      assert.ok(![403, 500].includes(res.status), JSON.stringify(res.body));
      await h.send(method.toLowerCase(), url, { user: USERS.governance }, body);
      const entries = await readsOf(id);
      assert.equal(entries.length, 1, 'one entry for two reads');
      assert.equal(entries[0].actor.id, USERS.governance.id);
      assert.equal(entries[0].resource, template.includes(':runId') ? 'run' : 'chat');
      assert.match(entries[0].details.accessId, /^gac_/, 'which access it rests on');
      assert.ok(!JSON.stringify(entries[0]).includes(TITLE), 'no title of the chat');
      assert.ok(!JSON.stringify(entries[0]).includes(USERS.owner.id), 'no owner');
    });
  }

  it('the live stream leaves an entry, the status of the stream none', async () => {
    const chatId = await h.seedChat('alice');
    await askSessionRoute(STATUS_ROUTE, chatId, USERS.governance);
    await askSessionRoute(STREAM_ROUTE, chatId, USERS.owner);
    assert.deepEqual(await readsOf(chatId), []);
    await askSessionRoute(STREAM_ROUTE, chatId, USERS.governance);
    assert.equal((await readsOf(chatId)).length, 1);
  });

  it('writes none where the role is not needed: an anonymous run, a run the reader triggered', async () => {
    const guest = await h.seedGuestRun();
    assert.equal(
      (await h.send('get', `/api/runs/${guest.runId}`, { user: USERS.governance })).status,
      200
    );
    assert.deepEqual(await readsOf(guest.runId), []);

    const { getRunSummaryRepository } = await import('../services/runtime/RunSummaryRepository.js');
    await getRunSummaryRepository().put({
      runId: 'run-triggered-by-reader',
      kind: 'agent',
      ownerId: 'agent:old-profile',
      identityMode: 'default',
      status: 'running',
      startedAt: new Date().toISOString(),
      triggeredBy: { userId: USERS.governance.id },
      refs: {}
    });
    const res = await h.send('get', '/api/runs/run-triggered-by-reader', {
      user: USERS.governance
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await readsOf('run-triggered-by-reader'), []);
  });

  it('writes none when an admin deletes the run: the deletion has its own entry', async () => {
    const { runId } = await h.seedUserRun();
    await h.send('delete', `/api/runs/${runId}`, { user: USERS.admin });
    assert.deepEqual(await readsOf(runId), []);
  });

  it('writes none for the reader’s own question when the record of the run is gone', async () => {
    const { authorizeInteraction } = await import('../services/loop/runAccess.js');
    const interaction = (runId, principalId) => ({
      runId,
      source: { principalId, identityMode: 'default' }
    });
    const read = one => authorizeInteraction(one, USERS.governance, { intent: 'read' });
    assert.equal(await read(interaction('run-gone-mine', USERS.governance.id)), true);
    assert.deepEqual(await readsOf('run-gone-mine'), []);
    assert.equal(await read(interaction('run-gone-other', USERS.owner.id)), true);
    assert.equal((await readsOf('run-gone-other')).length, 1);
  });

  it('a share that names other people leaves an entry, one that lets the reader in none', async () => {
    const { authorizeShareView } = await import('../services/chat/chatShareAccess.js');
    const share = (chatId, extra) => ({
      chatId,
      ownerId: USERS.owner.id,
      identityMode: 'default',
      createdAt: new Date().toISOString(),
      ...extra
    });
    const open = async (one, user) => (await authorizeShareView(one, { ...user })).ok;
    for (const [chatId, extra] of [
      ['shared-with-all', { mode: 'authenticated' }],
      ['shared-by-link', { mode: 'public' }],
      ['shared-with-reader', { mode: 'users', recipients: [USERS.governance.id] }]
    ]) {
      assert.equal(await open(share(chatId, extra), USERS.governance), true, chatId);
      assert.deepEqual(await readsOf(chatId), [], chatId);
    }
    const others = share('shared-with-others', { mode: 'users', recipients: ['somebody'] });
    assert.equal(await open(others, USERS.owner), true);
    assert.deepEqual(await readsOf('shared-with-others'), []);
    assert.equal(await open(others, USERS.governance), true);
    const entries = await readsOf('shared-with-others');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].resource, 'chat');
  });

  it('the list of all open questions leaves one entry when it shows other people’s', async () => {
    const mine = await h.seedUserRun(USERS.governance);
    const raise = run =>
      h.interactionService.raise({
        runId: run.runId,
        kind: 'question',
        origin: 'tool',
        prompt: { message: 'Which one?', inputType: 'text' },
        source: { chatId: run.chatId, principalId: run.principalId, identityMode: 'default' }
      });
    await raise(mine);
    await h.send('get', '/api/interactions/pending', { user: USERS.governance });
    assert.deepEqual(await readsOf('pending'), []);
    await raise(await h.seedUserRun());
    await h.send('get', '/api/interactions/pending?role=approver', { user: USERS.governance });
    assert.deepEqual(await readsOf('pending'), []);
    await h.send('get', '/api/interactions/pending', { user: USERS.governance });
    const entries = await readsOf('pending');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].resource, 'interaction');
  });
});

describe('the workflow run routes with their own check', () => {
  let app;
  before(async () => {
    const { getExecutionRegistry } = await import('../services/workflow/ExecutionRegistry.js');
    const registry = getExecutionRegistry();
    registry.get = async id => executions.get(id) || null;
    const { default: registerWorkflowRoutes } =
      await import('../routes/workflow/workflowRoutes.js');
    app = new Map();
    const record =
      method =>
      (routePath, ...handlers) =>
        app.set(`${method} ${routePath}`, handlers.at(-1));
    registerWorkflowRoutes({
      get: record('GET'),
      post: record('POST'),
      put: record('PUT'),
      patch: record('PATCH'),
      delete: record('DELETE')
    });
  });

  for (const route of [
    'GET /api/workflows/executions/:executionId',
    'GET /api/workflows/executions/:executionId/artifacts/:artifactId',
    'GET /api/workflows/executions/:executionId/export'
  ]) {
    it(`${route}: one entry for the reader, none for the owner`, async () => {
      const id = `exec-${executions.size}`;
      executions.set(id, { userId: USERS.owner.id });
      const ask = user =>
        app
          .get(route)(
            { params: { executionId: id, artifactId: 'art-1' }, query: {}, user: { ...user } },
            { json: () => {}, setHeader: () => {}, status: () => ({ json: () => {} }) }
          )
          .catch(error => assert.equal(error.code, 'NOT_FOUND', error.message));
      await ask(USERS.owner);
      assert.deepEqual(await readsOf(id), []);
      await ask(USERS.governance);
      await ask(USERS.governance);
      assert.equal((await readsOf(id)).length, 1);
    });
  }
});

describe('auditAdminRead', () => {
  const read = { user: USERS.governance, resource: 'chat', resourceId: 'chat-hour' };

  it('writes one entry per hour, also for two reads at the same time', async () => {
    const now = Date.parse('2026-12-23T10:00:00Z');
    await Promise.all([
      reads.auditAdminRead({ ...read, now }),
      reads.auditAdminRead({ ...read, now })
    ]);
    await reads.auditAdminRead({ ...read, now: now + 59 * 60_000 });
    assert.equal((await readsOf('chat-hour')).length, 1);
    await reads.auditAdminRead({ ...read, now: now + 60 * 60_000 });
    assert.equal((await readsOf('chat-hour')).length, 2);
  });

  it('writes a durable read before it returns, and refuses it when it cannot be written', async () => {
    const fs = await import('node:fs/promises');
    const { getContentsPath } = await import('../utils/contentsPath.js');
    const lessonRead = { user: USERS.governance, resource: 'chatLessonCheck', durable: true };
    const day = getContentsPath('data/audit-log', `${new Date().toISOString().slice(0, 10)}.jsonl`);
    await reads.auditAdminRead({ ...lessonRead, resourceId: 'chat-durable' });
    // Read the file itself: the audit query would flush the buffer first.
    const onDisk = await fs.readFile(day, 'utf8');
    assert.ok(onDisk.includes('"resourceId":"chat-durable"'), 'on disk before the read returned');

    // The day's file cannot be written: a folder stands in its place.
    await audit.flushAuditLog();
    const moved = `${day}.moved`;
    await fs.rename(day, moved);
    await fs.mkdir(day);
    try {
      await assert.rejects(
        reads.auditAdminRead({ ...lessonRead, resourceId: 'chat-unwritable' }),
        error => error.code === 'SERVICE_UNAVAILABLE'
      );
    } finally {
      await fs.rm(day, { recursive: true, force: true });
      await fs.rename(moved, day);
    }
  });

  it('asks each time whether the reader needs the role, and writes when nobody knows', async () => {
    const other = { ...read, resourceId: 'chat-member' };
    await reads.auditAdminRead({ ...other, alsoAllowed: async () => true });
    assert.deepEqual(await readsOf('chat-member'), []);
    await reads.auditAdminRead({
      ...other,
      alsoAllowed: async () => {
        throw new Error('storage is down');
      }
    });
    assert.equal((await readsOf('chat-member')).length, 1);
  });
});
