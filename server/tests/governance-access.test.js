// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An access of a member of Governance: what it takes to open one, which chats it covers, who
 * sees, uses and ends it, and that nothing of another person is shown without one, or without
 * its entry in the audit log.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

const contents = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-governance-access-'));
process.env.CONTENTS_DIR = contents;

const { default: configCache } = await import('../configCache.js');
const { GOVERNANCE_GROUP_ID } = await import('../../shared/governance.js');
const { bootstrapStorage, shutdownStorageBootstrap } = await import('../storage/bootstrap.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: registerGovernanceRoutes } = await import('../routes/admin/governance.js');
const { authorizeChat } = await import('../services/chat/chatAccess.js');
const { DELEGATE_CHAT_KIND } = await import('../services/chat/chatKinds.js');
const { getChatRepository } = await import('../services/chat/ChatRepository.js');
const { governanceAccesses, governanceAccessFor } =
  await import('../services/governance/governanceAccess.js');
const { sweepAccesses } = await import('../services/governance/GovernanceAccessService.js');
const { resolvePrincipal } = await import('../services/loop/runIdentity.js');
const { auditAdminRead, resetAdminReadsForTests } =
  await import('../services/run/adminReadAudit.js');
const { flushAuditLog, queryAuditLog } = await import('../services/AuditLogService.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const ACCESSES = '/api/admin/governance/accesses';
const auditDir = path.join(contents, 'data', 'audit-log');

const person = (name, internalGroups) => ({ username: name.toLowerCase(), name, internalGroups });
const USERS = {
  gwen: person('Gwen', [GOVERNANCE_GROUP_ID]),
  gil: person('Gil', [GOVERNANCE_GROUP_ID]),
  ada: person('Ada', ['users']),
  bob: person('Bob', ['users'])
};
/** The callers: `gwen` and `gil` are members, `root` is an admin who is none. */
const callerOf = id => ({
  id,
  username: id,
  groups: [],
  isAdmin: id === 'root',
  isGovernance: id in USERS && id[0] === 'g'
});

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = callerOf(req.get('x-user'));
  next();
});
registerGovernanceRoutes(app);
app.use(errorHandler);
const as = (id, method, url) => request(app)[method](url).set('x-user', id);
const open = (id, body) =>
  as(id, 'post', ACCESSES).send({ userId: 'ada', reason: 'Ticket 4711', ...body });
const reads = async (id, chatId, intent = 'read') =>
  (await authorizeChat(chatId, callerOf(id), { intent })).ok;
const auditOf = async filter => {
  await flushAuditLog();
  return (await queryAuditLog({ limit: 100, ...filter })).entries;
};

describe('an access of a member of Governance', () => {
  let chats;

  async function addChat(id, ownerId, at, chat = {}) {
    await chats.ensureChat({ chatId: id, ownerId, appId: 'chat', title: `About ${id}`, ...chat });
    await chats.appendMessage(id, { role: 'user', content: 'Hello?', ts: at });
    const stored = await getDocument(id);
    await putDocument(id, { ...stored.data, createdAt: at, lastMessageAt: at }, stored.ownerId);
  }
  let documents;
  const getDocument = id => documents.get('chats', id);
  const putDocument = (id, data, ownerId) => documents.put('chats', id, data, { ownerId });

  before(async () => {
    const usersFile = path.join(contents, 'config', 'users.json');
    await fs.mkdir(path.dirname(usersFile), { recursive: true });
    await fs.writeFile(usersFile, JSON.stringify({ users: USERS }));
    await fs.copyFile(
      new URL('../defaults/config/groups.json', import.meta.url),
      path.join(contents, 'config', 'groups.json')
    );
    configCache.setCacheEntry('config/platform.json', {});
    configCache.setCacheEntry('config/apps.json', [
      { id: 'chat', name: { en: 'Chat', de: 'Chat' } }
    ]);
    const storage = await bootstrapStorage({
      storage: {
        provider: 'filesystem',
        filesystem: { baseDir: path.join(contents, 'data'), flushIntervalMs: 25 }
      }
    });
    documents = storage.documents;
    chats = getChatRepository();
    const pseudonym = (await resolvePrincipal({ id: 'ada' }, { mode: 'pseudonymized' })).id;
    await addChat('chat-january', 'ada', '2026-01-10T10:00:00.000Z');
    await addChat('chat-march', 'ada', '2026-03-10T10:00:00.000Z');
    await addChat('chat-pseudonym', pseudonym, '2026-02-10T10:00:00.000Z');
    await addChat('chat-temporary', 'ada', '2026-02-11T10:00:00.000Z', { temporary: true });
    await addChat('chat-bob', 'bob', '2026-01-10T10:00:00.000Z');
  });
  after(async () => {
    await flushAuditLog();
    await shutdownStorageBootstrap();
    await fs.rm(contents, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  beforeEach(async () => {
    resetAdminReadsForTests();
    for (const { id } of await governanceAccesses.list()) await governanceAccesses.remove(id);
  });

  it('is for members only, and needs a person, a reason and a sensible time', async () => {
    for (const id of ['root', 'ada']) {
      assert.equal((await open(id)).status, 403, id);
      assert.equal((await as(id, 'get', ACCESSES)).status, 403, id);
    }
    for (const [body, status] of [
      [{ reason: undefined }, 400],
      [{ reason: '  why ' }, 400],
      [{ reason: 'x'.repeat(501) }, 400],
      [{ days: 0 }, 400],
      [{ days: 31 }, 400],
      [{ days: '7' }, 400],
      [{ from: '2026-02-30' }, 400],
      [{ from: '2026-02-02', to: '2026-02-01' }, 400],
      [{ userId: 'nobody' }, 404],
      [{ userId: undefined }, 404],
      [{ userId: 'constructor' }, 404]
    ]) {
      assert.equal((await open('gwen', body)).status, status, JSON.stringify(body));
    }
    assert.deepEqual((await as('gwen', 'get', ACCESSES)).body, { items: [] });
  });

  it('opens the chats of this person, for this member, to read', async () => {
    assert.equal(await reads('gwen', 'chat-january'), false, 'membership alone opens nothing');
    const created = await open('gwen', { reason: '  Ticket 4711 ' });
    assert.equal(created.status, 201);
    assert.equal(created.headers.location, `${ACCESSES}/${created.body.id}`);
    assert.deepEqual(created.body.person, { id: 'ada', name: 'Ada' });
    assert.equal(created.body.reason, 'Ticket 4711');
    const lasts = Date.parse(created.body.expiresAt) - Date.parse(created.body.createdAt);
    assert.equal(Math.round(lasts / DAY_MS), 7);

    assert.equal(await reads('gwen', 'chat-january'), true);
    assert.equal(await reads('gwen', 'chat-pseudonym'), true, 'filed under the pseudonym');
    assert.equal(await reads('gwen', 'chat-bob'), false, 'another person');
    assert.equal(await reads('gil', 'chat-january'), false, 'another member');
    assert.equal(await reads('gwen', 'chat-january', 'write'), false, 'no writing');
    assert.equal(
      (await authorizeChat('chat-january', { ...callerOf('gwen'), isGovernance: false })).ok,
      false,
      'no member any more'
    );
  });

  it('writes who, whom, why and until when into the audit log, and each chat that is read', async () => {
    const { body: access } = await open('gwen', { from: '2026-01-01' });
    const [entry] = await auditOf({ resource: 'chatAccess' });
    assert.equal(entry.resourceId, access.id);
    assert.equal(entry.summary, 'Opened an access to the chats of ada from 2026-01-01');
    assert.equal(entry.details.userId, 'ada');
    assert.equal(entry.details.reason, 'Ticket 4711');
    assert.equal(entry.details.expiresAt, access.expiresAt);

    await reads('gwen', 'chat-january');
    await reads('gwen', 'chat-january');
    const readEntries = (await auditOf({ action: 'read', resource: 'chat' })).filter(
      ({ details }) => details?.accessId === access.id
    );
    assert.equal(readEntries.length, 1);
    assert.equal(readEntries[0].resourceId, 'chat-january');
    assert.ok(!JSON.stringify(readEntries[0]).includes('About'), 'no title');

    const record = await as('gil', 'get', '/api/admin/governance/record?kind=accesses');
    assert.equal(record.body.items[0].reason, 'Ticket 4711');
  });

  it('shows nothing and opens nothing when the audit log cannot be written', async () => {
    await open('gwen');
    await flushAuditLog();
    const day = path.join(auditDir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const saved = `${day}.saved`;
    await fs.rename(day, saved);
    // A folder where the file belongs: every write fails.
    await fs.mkdir(day);
    try {
      const chat = authorizeChat('chat-january', callerOf('gwen'));
      await assert.rejects(chat, { code: 'SERVICE_UNAVAILABLE' });
      const before = (await governanceAccesses.list()).length;
      assert.equal((await open('gwen', { userId: 'bob' })).status, 503);
      assert.equal((await governanceAccesses.list()).length, before);
    } finally {
      await fs.rmdir(day);
      await fs.rename(saved, day);
    }
    assert.equal(await reads('gwen', 'chat-january'), true, 'and again once it can');
  });

  it('covers only the chats of its period', async () => {
    await open('gwen', { from: '2026-02-01', to: '2026-02-28' });
    assert.equal(await reads('gwen', 'chat-january'), false);
    assert.equal(await reads('gwen', 'chat-march'), false);
    assert.equal(await reads('gwen', 'chat-pseudonym'), true);

    const covers = async thing =>
      Boolean(await governanceAccessFor(callerOf('gwen'), { ownerId: 'ada', ...thing }));
    assert.equal(await covers({ chatId: 'chat-january' }), false, 'a run of that chat');
    assert.equal(await covers({ at: '2026-02-28T23:59:00Z' }), true, 'a run without a chat');
    assert.equal(await covers({ at: '2026-03-01T00:00:00Z' }), false);
    assert.equal(await covers({}), false, 'nobody knows when');
  });

  it('lists the chats it covers, the latest first, only for who opened it', async () => {
    const { body: access } = await open('gwen');
    const url = `${ACCESSES}/${access.id}/chats`;
    const first = await as('gwen', 'get', `${url}?limit=3`);
    assert.deepEqual(
      first.body.items.map(({ id, kind }) => [id, kind]),
      [
        ['chat-march', 'chat'],
        ['chat-temporary', 'temporary'],
        ['chat-pseudonym', 'chat']
      ]
    );
    assert.equal(first.body.items[0].title, 'About chat-march');
    assert.equal(first.body.items[0].messageCount, 1);
    const next = await as('gwen', 'get', `${url}?limit=3&cursor=${first.body.nextCursor}`);
    assert.deepEqual(
      next.body.items.map(({ id }) => id),
      ['chat-january']
    );
    assert.equal(next.body.nextCursor, null);

    const other = await as('gil', 'get', url);
    assert.deepEqual([other.status, other.body.code], [403, 'GOVERNANCE_ACCESS_NOT_YOURS']);
    assert.equal((await as('root', 'get', url)).status, 403);
    const unknown = await as('gwen', 'get', `${ACCESSES}/gac_1/chats`);
    assert.deepEqual([unknown.status, unknown.body.code], [404, 'GOVERNANCE_ACCESS_NOT_FOUND']);
  });

  it('marks the chat of a sub-agent', async () => {
    await addChat('chat-delegate', 'bob', '2026-05-01T10:00:00.000Z', {});
    const stored = await getDocument('chat-delegate');
    await putDocument('chat-delegate', { ...stored.data, kind: DELEGATE_CHAT_KIND }, 'bob');
    const { body: access } = await open('gwen', { userId: 'bob' });
    const { body } = await as('gwen', 'get', `${ACCESSES}/${access.id}/chats`);
    assert.equal(body.items[0].kind, 'subAgent');
  });

  it('is seen and ended by every member, and ends at once', async () => {
    const { body: access } = await open('gwen');
    const { items } = (await as('gil', 'get', ACCESSES)).body;
    assert.deepEqual(
      items.map(({ id, isOwn, openedBy }) => [id, isOwn, openedBy.name]),
      [[access.id, false, 'Gwen']]
    );
    assert.equal((await as('gil', 'delete', `${ACCESSES}/${access.id}`)).status, 204);
    assert.equal(await reads('gwen', 'chat-january'), false);
    assert.equal((await as('gil', 'delete', `${ACCESSES}/${access.id}`)).status, 404);
    const [entry] = await auditOf({ resource: 'chatAccess', action: 'delete' });
    assert.equal(entry.actor.id, 'gil');
  });

  it('ends by itself, and is removed afterwards', async () => {
    const { body: access } = await open('gwen', { days: 1 });
    const stored = await governanceAccesses.get(access.id);
    await documents.put(
      'governance-accesses',
      access.id,
      { ...stored, expiresAt: new Date(Date.now() - 1000).toISOString() },
      { ownerId: 'gwen' }
    );
    assert.equal(await reads('gwen', 'chat-january'), false);
    assert.deepEqual((await as('gwen', 'get', ACCESSES)).body.items, []);
    assert.equal((await as('gwen', 'get', `${ACCESSES}/${access.id}/chats`)).status, 404);
    assert.equal(await sweepAccesses(), 1);
    assert.equal(await governanceAccesses.get(access.id), null);
  });

  it('does not come back when somebody leaves Governance and joins again', async () => {
    await open('gil');
    const removed = await as('gwen', 'delete', '/api/admin/governance/members/gil');
    assert.equal(removed.status, 204, JSON.stringify(removed.body));
    assert.deepEqual(await governanceAccesses.list(), []);
  });

  it('waits for the entry also when two reads come at the same time', async () => {
    const entry = { user: callerOf('gwen'), resource: 'chat', resourceId: 'chat-two' };
    await Promise.all([1, 2].map(() => auditAdminRead({ ...entry, accessId: 'gac_two' })));
    const entries = (await auditOf({ action: 'read' })).filter(e => e.resourceId === 'chat-two');
    assert.equal(entries.length, 1);
  });
});
