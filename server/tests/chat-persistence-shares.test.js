// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat sharing, driven through the real route chains (#2515).
 *
 * Everything below the handlers is real: a filesystem storage provider over
 * `mkdtemp`, the chat repository, the share repository, the artifact store
 * and the two access checks. The authentication middleware in front of the
 * owner routes is run as registered — `requireFeature` reads the feature
 * cache, `authenticatedOnly` reads `req.user` — and the viewer routes carry
 * none, which is the point: a public share must open with no user at all.
 *
 * What is pinned here is what a share promises:
 *
 *  - who may open a link, per mode (the access matrix);
 *  - that a link shows the chat as it was, not as it is (the snapshot);
 *  - that only the artifacts the snapshot named are reachable (the allow-list);
 *  - that a view limit, an expiry and a revoke all close the link the same way;
 *  - that deleting the chat takes its shares with it;
 *  - that a viewer learns nothing about the owner, the chat or the other
 *    recipients.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import configCache from '../configCache.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { getChatShareRepository, isShareId } from '../services/chat/ChatShareRepository.js';
import {
  SHARE_ARTIFACT_GRACE_MS,
  isWithinArtifactGrace,
  resolveShareLimits,
  shareState
} from '../services/chat/chatSharing.js';
import { authorizeShareView } from '../services/chat/chatShareAccess.js';
import { getArtifactRepository } from '../services/artifacts/ArtifactRepository.js';
import { fingerprint } from '../services/UserFingerprint.js';
import registerChatShareRoutes from '../routes/chatShares.js';
import errorHandler from '../middleware/errorHandler.js';
import registerShareEmbedPageRoutes from '../routes/shareEmbedPage.js';
import { downloadName } from '../services/artifacts/artifactZip.js';
import registerChatRoutes from '../routes/chats.js';
import { PassThrough } from 'node:stream';
import { openGovernanceAccess } from './helpers/governanceAccess.js';
import JSZip from 'jszip';

const ADA = { id: 'user-ada', name: 'Ada Lovelace', email: 'ada@example.com' };
const GRACE = { id: 'user-grace', name: 'Grace Hopper', email: 'grace@example.com' };
const LINUS = { id: 'user-linus', name: 'Linus Torvalds', email: 'linus@example.com' };
const ROOT = { id: 'user-root', name: 'Root', isAdmin: true, groups: ['admins'] };
/** A member of the governance group. */
const GWEN = { id: 'user-gwen', name: 'Gwen', isGovernance: true, groups: ['authenticated'] };
const ANONYMOUS = undefined;

const DAY_MS = 24 * 60 * 60 * 1000;

let baseDir;
let platform;

function captureRoutes(register) {
  const routes = [];
  const record =
    method =>
    (routePath, ...handlers) =>
      routes.push({ method, routePath, handlers });
  register({
    get: record('get'),
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
    use: () => {}
  });
  return routes;
}

const shareRoutes = captureRoutes(registerChatShareRoutes);
const chatRoutes = captureRoutes(registerChatRoutes);
const embedRoutes = captureRoutes(registerShareEmbedPageRoutes);

function handlersFor(routes, method, suffix) {
  const route = routes.find(entry => entry.method === method && entry.routePath.endsWith(suffix));
  assert.ok(route, `${method.toUpperCase()} ${suffix} must be registered`);
  return route.handlers;
}

function makeResponse() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    return res;
  };
  res.send = value => {
    res.body = value;
    return res;
  };
  // A `204` goes out through `end`.
  res.end = () => res;
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  res.set = res.setHeader;
  res.removeHeader = name => {
    delete res.headers[String(name).toLowerCase()];
    return res;
  };
  return res;
}

/**
 * Drive a whole handler chain, middleware included.
 *
 * @param {Function[]} handlers - Chain as registered.
 * @param {Object} params
 * @returns {Promise<Object>} The response double.
 */
async function drive(handlers, { params = {}, query = {}, body = {}, user } = {}) {
  const req = { params, query, body, headers: {}, user, ip: '127.0.0.1', method: 'GET', url: '/' };
  const res = makeResponse();
  // Like Express 5: a thrown error or rejected promise goes to the error middleware.
  for (let index = 0; index < handlers.length; index += 1) {
    let advanced = false;
    try {
      await handlers[index](req, res, error => {
        if (error) throw error;
        advanced = true;
      });
    } catch (error) {
      errorHandler(error, req, res, () => {});
      break;
    }
    if (!advanced) break;
  }
  return res;
}

const createHandlers = handlersFor(shareRoutes, 'post', '/api/chats/:chatId/shares');
const createArtifactShareHandlers = handlersFor(
  shareRoutes,
  'post',
  '/api/chats/:chatId/artifacts/:artifactId/shares'
);
const embedHandlers = handlersFor(embedRoutes, 'get', '/share/:shareId/embed');
const listHandlers = handlersFor(shareRoutes, 'get', '/api/chats/:chatId/shares');
const withMeHandlers = handlersFor(shareRoutes, 'get', '/api/shares/with-me');
const openHandlers = handlersFor(shareRoutes, 'get', '/api/shares/:shareId');
const artifactsHandlers = handlersFor(shareRoutes, 'get', '/api/shares/:shareId/artifacts');
const artifactHandlers = handlersFor(
  shareRoutes,
  'get',
  '/api/shares/:shareId/artifacts/:artifactId'
);
const shareZipHandlers = handlersFor(shareRoutes, 'post', '/api/shares/:shareId/artifacts/zip');
const chatZipHandlers = handlersFor(chatRoutes, 'post', '/api/chats/:chatId/artifacts/zip');
const chatArtifactHandlers = handlersFor(
  chatRoutes,
  'get',
  '/api/chats/:chatId/artifacts/:artifactId'
);
const revokeHandlers = handlersFor(shareRoutes, 'delete', '/api/shares/:shareId');
const lookupHandlers = handlersFor(shareRoutes, 'get', '/api/users/lookup');
const deleteChatHandlers = handlersFor(chatRoutes, 'delete', '/api/chats/:chatId');

let chatCounter = 0;

/**
 * Store a chat with a few messages, owned by `user`.
 *
 * @param {Object} user - Owner.
 * @param {Object} [options]
 * @param {number} [options.turns=2] - User messages to write.
 * @returns {Promise<string>} The chat id.
 */
async function seedChat(user, { turns = 2 } = {}) {
  chatCounter += 1;
  const chatId = `chat-${chatCounter}`;
  const repository = getChatRepository();
  await repository.ensureChat({ chatId, ownerId: user.id, appId: 'chat', title: 'A shared chat' });
  for (let i = 1; i <= turns; i += 1) {
    await repository.appendMessage(chatId, {
      role: 'user',
      content: `question ${i}`,
      clientMessageId: `client-${i}`
    });
    await repository.appendMessage(chatId, {
      role: 'assistant',
      content: `answer ${i}`,
      usage: { totalTokens: 10 }
    });
  }
  return chatId;
}

/**
 * Store one image artifact against a chat and record it on a new message.
 *
 * @param {string} chatId - Chat id.
 * @param {string} label - Distinguishes the bytes.
 * @returns {Promise<Object>} The descriptor as stored on the message.
 */
async function seedArtifact(chatId, label) {
  const repository = getChatRepository();
  const bytes = Buffer.from(`png-bytes-${label}`);
  const stored = await repository.artifactStore().put(repository.artifactScope(chatId), {
    kind: 'image',
    mimeType: 'image/png',
    data: bytes.toString('base64'),
    name: `${label}.png`
  });
  assert.ok(stored?.id, 'the artifact was stored');
  await repository.appendMessage(chatId, {
    role: 'assistant',
    content: `here is ${label}`,
    artifacts: [stored]
  });
  return stored;
}

async function createShare(user, chatId, body) {
  const res = await drive(createHandlers, { params: { chatId }, body, user });
  return res;
}

function setSharing(overrides = {}) {
  platform.chats.sharing = { ...platform.chats.sharing, ...overrides };
  configCache.setCacheEntry('config/platform.json', platform);
}

before(async () => {
  baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-shares-'));
  await bootstrapStorage({
    storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
  });
  // The recipient picker and the recipient check read the user database the
  // login paths read; point it at a file of our own.
  const usersFile = path.join(baseDir, 'users.json');
  await fs.writeFile(
    usersFile,
    JSON.stringify({
      users: {
        [ADA.id]: { ...ADA, username: 'ada', active: true, passwordHash: 'x' },
        [GRACE.id]: { ...GRACE, username: 'grace', active: true, passwordHash: 'x' },
        [LINUS.id]: { ...LINUS, username: 'linus', active: false, passwordHash: 'x' }
      }
    }),
    'utf8'
  );
  platform = {
    chats: {
      enabled: true,
      sharing: {
        enabled: true,
        allowUsers: true,
        allowAuthenticated: true,
        allowPublic: true,
        defaultExpiryDays: 0,
        maxExpiryDays: 0,
        maxViewsCap: 0,
        allowArtifacts: true,
        embedEnabled: true,
        embedAllowedOrigins: ['https://portal.example.com', 'javascript:alert(1)']
      }
    },
    localAuth: { usersFile }
  };
  configCache.setCacheEntry('config/features.json', { chatPersistence: true, chatSharing: true });
  configCache.setCacheEntry('config/platform.json', platform);
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true });
});

beforeEach(() =>
  setSharing({
    allowPublic: true,
    maxExpiryDays: 0,
    maxViewsCap: 0,
    allowArtifacts: true,
    embedEnabled: true,
    embedAllowedOrigins: ['https://portal.example.com', 'javascript:alert(1)']
  })
);

describe('the policy helpers', () => {
  it('reads a share state from its record', () => {
    const now = Date.parse('2026-09-24T12:00:00Z');
    assert.equal(shareState(null, now), 'missing');
    assert.equal(shareState({ viewCount: 0 }, now), 'active');
    assert.equal(shareState({ revokedAt: '2026-09-24T11:00:00Z' }, now), 'revoked');
    assert.equal(shareState({ expiresAt: '2026-09-24T11:59:59Z' }, now), 'expired');
    assert.equal(shareState({ expiresAt: '2026-09-24T12:00:01Z' }, now), 'active');
    assert.equal(shareState({ maxViews: 2, viewCount: 2 }, now), 'exhausted');
    assert.equal(shareState({ maxViews: 2, viewCount: 1 }, now), 'active');
  });

  it('bounds an owner’s expiry and view limit by the admin caps', () => {
    const now = Date.parse('2026-09-24T12:00:00Z');
    const open = { defaultExpiryDays: 0, maxExpiryDays: 0, maxViewsCap: 0 };
    assert.deepEqual(resolveShareLimits({}, open, now), {
      ok: true,
      expiresAt: null,
      maxViews: null
    });
    // A default expiry fills in when the owner names none.
    assert.equal(
      resolveShareLimits({}, { ...open, defaultExpiryDays: 7 }, now).expiresAt,
      new Date(now + 7 * DAY_MS).toISOString()
    );
    // A cap decides for an owner who asked for "never", and refuses a later date.
    assert.equal(
      resolveShareLimits({}, { ...open, maxExpiryDays: 30 }, now).expiresAt,
      new Date(now + 30 * DAY_MS).toISOString()
    );
    assert.equal(
      resolveShareLimits(
        { expiresAt: new Date(now + 31 * DAY_MS).toISOString() },
        { ...open, maxExpiryDays: 30 },
        now
      ).ok,
      false
    );
    assert.equal(resolveShareLimits({ expiresAt: 'yesterday' }, open, now).ok, false);
    assert.equal(
      resolveShareLimits({ expiresAt: new Date(now - 1000).toISOString() }, open, now).ok,
      false
    );
    // Views: a cap fills in for "unlimited" and refuses more.
    assert.equal(resolveShareLimits({}, { ...open, maxViewsCap: 5 }, now).maxViews, 5);
    assert.equal(resolveShareLimits({ maxViews: 6 }, { ...open, maxViewsCap: 5 }, now).ok, false);
    assert.equal(resolveShareLimits({ maxViews: 0 }, open, now).ok, false);
    assert.equal(resolveShareLimits({ maxViews: 2.5 }, open, now).ok, false);
  });

  it('never lets a default expiry exceed the longest expiry an owner may pick', () => {
    // An admin who sets the default above the cap gets the cap applied, not a
    // form that refuses every owner who left the expiry alone.
    const now = Date.parse('2026-09-24T12:00:00Z');
    const settings = { defaultExpiryDays: 30, maxExpiryDays: 7, maxViewsCap: 0 };
    const limits = resolveShareLimits({}, settings, now);
    assert.equal(limits.ok, true);
    assert.equal(limits.expiresAt, new Date(now + 7 * DAY_MS).toISOString());
  });

  it('grants a used-up share a short window for its artifacts, and nothing else', () => {
    const now = Date.parse('2026-09-24T12:00:00Z');
    const justUsedUp = {
      maxViews: 1,
      viewCount: 1,
      lastViewedAt: new Date(now - 1000).toISOString()
    };
    assert.equal(isWithinArtifactGrace(justUsedUp, now), true);
    const longAgo = {
      ...justUsedUp,
      lastViewedAt: new Date(now - SHARE_ARTIFACT_GRACE_MS - 1).toISOString()
    };
    assert.equal(isWithinArtifactGrace(longAgo, now), false);
    assert.equal(
      isWithinArtifactGrace({ ...justUsedUp, revokedAt: '2026-09-24T11:00:00Z' }, now),
      false
    );
    assert.equal(isWithinArtifactGrace({ viewCount: 0 }, now), false, 'an active share needs none');
  });

  it('builds a download name that survives a cut through a surrogate pair', () => {
    // The stored name is capped at 200 UTF-16 units elsewhere, which can split
    // an emoji; the header must still be encodable.
    const name = `${'a'.repeat(199)}😀`.slice(0, 200);
    const result = downloadName({ id: 'x', kind: 'image', mimeType: 'image/png', name });
    assert.doesNotThrow(() => encodeURIComponent(result));
    assert.equal(
      downloadName({ id: 'abcdef0123', kind: 'image', mimeType: 'image/png' }),
      'image-abcdef01.png'
    );
    assert.equal(
      downloadName({ id: 'x', kind: 'image', mimeType: 'image/png', name: 'a/b"c\nd.png' }),
      'a_b_c_d.png'
    );
  });
});

describe('creating a share', () => {
  it('is the owner’s call: a signed-in stranger and an admin both get 404', async () => {
    const chatId = await seedChat(ADA);
    const stranger = await createShare(GRACE, chatId, { mode: 'authenticated' });
    assert.equal(stranger.statusCode, 404);
    assert.deepEqual(stranger.body, {
      type: 'urn:ihub:problem:NOT_FOUND',
      title: 'The requested resource was not found.',
      status: 404,
      detail: 'Chat not found',
      code: 'NOT_FOUND'
    });
    const admin = await createShare(ROOT, chatId, { mode: 'authenticated' });
    assert.equal(admin.statusCode, 404, 'the admin read bypass does not extend to publishing');
  });

  it('mints an unguessable id that is not the chat id, and answers the owner’s view', async () => {
    const chatId = await seedChat(ADA);
    const res = await createShare(ADA, chatId, { mode: 'authenticated' });
    assert.equal(res.statusCode, 201);
    const share = res.body;
    assert.ok(isShareId(share.id));
    assert.notEqual(share.id, chatId);
    assert.ok(share.id.length >= 30);
    assert.equal(share.state, 'active');
    assert.equal(share.messageCount, 4);
    assert.equal(share.viewCount, 0);
    assert.equal('views' in share, false, 'the per-view log is not part of the owner view');
  });

  it('refuses an audience the admin switched off', async () => {
    const chatId = await seedChat(ADA);
    setSharing({ allowPublic: false });
    const res = await createShare(ADA, chatId, { mode: 'public' });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'SHARE_MODE_DISABLED');
  });

  it('refuses an empty chat and a malformed body', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const empty = await createShare(ADA, chatId, { mode: 'authenticated' });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.body.code, 'BAD_REQUEST');
    const full = await seedChat(ADA);
    const badMode = await createShare(ADA, full, { mode: 'everyone' });
    assert.equal(badMode.statusCode, 400);
    assert.equal(badMode.body.code, 'VALIDATION_FAILED');
    assert.equal(badMode.body.errors[0].pointer, '/mode');
    assert.equal(
      (await createShare(ADA, full, { mode: 'authenticated', surprise: true })).statusCode,
      400
    );
  });

  it('refuses a temporary chat until it is kept', async () => {
    chatCounter += 1;
    const chatId = `chat-${chatCounter}`;
    const repository = getChatRepository();
    await repository.ensureChat({ chatId, ownerId: ADA.id, appId: 'chat', temporary: true });
    await repository.appendMessage(chatId, { role: 'user', content: 'off the record' });
    const refused = await createShare(ADA, chatId, { mode: 'authenticated' });
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.body.code, 'CHAT_TEMPORARY');

    await repository.keepChat(chatId);
    assert.equal((await createShare(ADA, chatId, { mode: 'authenticated' })).statusCode, 201);
  });

  it('does not share a sub-agent chat on its own', async () => {
    const parentId = await seedChat(ADA);
    chatCounter += 1;
    const chatId = `chat-${chatCounter}`;
    const repository = getChatRepository();
    await repository.ensureDelegateChat({ parentChatId: parentId, chatId, ownerId: ADA.id });
    await repository.appendMessage(chatId, { role: 'user', content: 'part of the task' });
    const refused = await createShare(ADA, chatId, { mode: 'authenticated' });
    assert.equal(refused.statusCode, 404);
  });

  it('checks recipients against the user database', async () => {
    const chatId = await seedChat(ADA);
    const none = await createShare(ADA, chatId, { mode: 'users', recipients: [] });
    assert.equal(none.statusCode, 400);
    const unknown = await createShare(ADA, chatId, { mode: 'users', recipients: ['nobody'] });
    assert.equal(unknown.statusCode, 400);
    assert.deepEqual(unknown.body.details.unknown, ['nobody']);
    const inactive = await createShare(ADA, chatId, { mode: 'users', recipients: [LINUS.id] });
    assert.equal(inactive.statusCode, 400, 'a deactivated account cannot be a recipient');
    const proto = await createShare(ADA, chatId, { mode: 'users', recipients: ['__proto__'] });
    assert.equal(proto.statusCode, 400, 'a prototype key is not a user');
    const ok = await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id, GRACE.id] });
    assert.equal(ok.statusCode, 201);
    assert.deepEqual(ok.body.recipients, [GRACE.id]);
    assert.deepEqual(ok.body.recipientDetails, [
      { id: GRACE.id, name: GRACE.name, email: GRACE.email }
    ]);
  });

  it('applies the admin caps server-side, whatever the form sent', async () => {
    const chatId = await seedChat(ADA);
    setSharing({ maxViewsCap: 3, maxExpiryDays: 2 });
    const tooMany = await createShare(ADA, chatId, { mode: 'authenticated', maxViews: 4 });
    assert.equal(tooMany.statusCode, 400);
    const res = await createShare(ADA, chatId, { mode: 'authenticated' });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.maxViews, 3);
    assert.ok(res.body.expiresAt, 'a cap on expiry means every link expires');
    assert.ok(Date.parse(res.body.expiresAt) <= Date.now() + 2 * DAY_MS + 1000);
  });
});

describe('who may open a link', () => {
  it('public: opens for nobody at all, and every such open counts', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(res.body.messages.length, 4);
    const again = await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(again.statusCode, 200);
    const stored = await getChatShareRepository().getShare(share.id);
    assert.equal(stored.viewCount, 2);
    assert.deepEqual(
      stored.views.map(view => view.userId),
      [null, GRACE.id]
    );
  });

  it('authenticated: an anonymous visitor is told to sign in, anyone signed in gets through', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'authenticated' })).body;
    const anon = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(anon.statusCode, 401);
    assert.equal(anon.body.code, 'AUTH_REQUIRED');
    const named = await drive(openHandlers, {
      params: { shareId: share.id },
      user: { id: 'anonymous' }
    });
    assert.equal(named.statusCode, 401, 'the literal anonymous principal is anonymous too');
    const grace = await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(grace.statusCode, 200);
  });

  it('users: only the people on the list, and the owner', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    assert.equal(
      (await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS })).statusCode,
      401
    );
    const stranger = { id: 'user-stranger', name: 'Stranger' };
    assert.equal(
      (await drive(openHandlers, { params: { shareId: share.id }, user: stranger })).statusCode,
      404,
      'not on the list reads exactly like no such link'
    );
    const grace = await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(grace.statusCode, 200);
    const owner = await drive(openHandlers, { params: { shareId: share.id }, user: ADA });
    assert.equal(owner.statusCode, 200, 'the owner may check their own link');
    const stored = await getChatShareRepository().getShare(share.id);
    assert.equal(stored.viewCount, 1, 'the owner’s own open is not a view');
    assert.equal(stored.recipientViews[GRACE.id].count, 1);
  });

  it('governance may read a link through an access, without counting; an admin alone may not', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    const refused = await drive(openHandlers, { params: { shareId: share.id }, user: ROOT });
    assert.equal(refused.statusCode, 404);
    const open = () => drive(openHandlers, { params: { shareId: share.id }, user: GWEN });
    assert.equal((await open()).statusCode, 404, 'membership alone opens nothing');
    await openGovernanceAccess(GWEN, ADA);
    assert.equal((await open()).statusCode, 200);
    assert.equal((await getChatShareRepository().getShare(share.id)).viewCount, 0);
  });

  it('an unknown or malformed id is 404, never an error', async () => {
    for (const shareId of ['shr_doesnotexist', 'chat-1', '../etc/passwd', 'with-me']) {
      const res = await drive(openHandlers, { params: { shareId }, user: GRACE });
      assert.equal(res.statusCode, 404, shareId);
    }
  });

  it('every link is dead while sharing is switched off', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    setSharing({ enabled: false });
    try {
      const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
      assert.equal(res.statusCode, 404);
    } finally {
      setSharing({ enabled: true });
    }
  });
});

describe('identity modes and delegated principals', () => {
  it('writes no owner name on a pseudonymized installation, and hides the toggle server-side', async () => {
    chatCounter += 1;
    const chatId = `chat-pseudo-${chatCounter}`;
    const repository = getChatRepository();
    // A pseudonymized chat is owned by the hashed principal, which is what the
    // access check resolves the caller to in that mode.
    await repository.ensureChat({
      chatId,
      ownerId: await fingerprint(ADA.id),
      identityMode: 'pseudonymized',
      appId: 'chat',
      title: 'Hashed owner'
    });
    await repository.appendMessage(chatId, { role: 'user', content: 'hello' });
    await repository.appendMessage(chatId, { role: 'assistant', content: 'hi' });

    const res = await createShare(ADA, chatId, { mode: 'public', showOwnerName: true });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.ownerName, null);
    assert.equal(res.body.showOwnerName, false);

    const view = await drive(openHandlers, {
      params: { shareId: res.body.id },
      user: GRACE
    });
    assert.equal(view.statusCode, 200);
    assert.equal(view.body.share.sharedBy, null);
    // The per-view log stores the viewer the way the mode records people.
    const stored = await getChatShareRepository().getShare(res.body.id);
    assert.equal(stored.views[0].userId, await fingerprint(GRACE.id));
    assert.notEqual(stored.views[0].userId, GRACE.id);
  });

  it("a delegated token with the admin's groups is not an admin here", async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    // What enhanceUserWithPermissions makes of an admin's personal API key: no admin rights.
    const apiKey = {
      ...ROOT,
      authMode: 'oauth_personal_key',
      isAdmin: false,
      isContentAdmin: false
    };
    const read = await drive(openHandlers, { params: { shareId: share.id }, user: apiKey });
    assert.equal(read.statusCode, 404);
    const revoke = await drive(revokeHandlers, { params: { shareId: share.id }, user: apiKey });
    assert.equal(revoke.statusCode, 404);
    const still = await getChatShareRepository().getShare(share.id);
    assert.equal(still.revokedAt, null);
  });
});

describe('what a viewer sees', () => {
  it('is the transcript and the display fields, nothing that identifies the owner or the chat', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(res.statusCode, 200);
    const view = res.body.share;
    assert.equal(view.id, share.id);
    assert.equal(view.mode, 'users');
    assert.equal(view.title, 'A shared chat');
    assert.equal(view.readOnly, true);
    assert.equal(view.sharedBy, ADA.name, 'a colleague sees who shared it');
    for (const forbidden of ['chatId', 'ownerId', 'recipients', 'recipientDetails', 'views']) {
      assert.equal(forbidden in view, false, `${forbidden} must not reach a viewer`);
    }
    for (const message of res.body.messages) {
      assert.equal('usage' in message, false);
      assert.equal('clientMessageId' in message, false);
    }
  });

  it('groups a message the answer read with its answer by a key of its own, never the run id', async () => {
    chatCounter += 1;
    const chatId = `chat-${chatCounter}`;
    const repository = getChatRepository();
    await repository.ensureChat({ chatId, ownerId: ADA.id, appId: 'chat', title: 'Steered' });
    await repository.appendMessage(chatId, {
      role: 'user',
      content: 'Write it',
      runId: 'run-secret-a'
    });
    await repository.appendMessage(chatId, {
      role: 'user',
      content: 'Use 2025',
      runId: 'run-secret-a',
      steer: true,
      steerId: 's1',
      appliedAtStep: 1,
      activityKind: 'user_message'
    });
    await repository.appendMessage(chatId, {
      role: 'assistant',
      content: 'Done',
      runId: 'run-secret-a'
    });
    await repository.appendMessage(chatId, {
      role: 'user',
      content: 'Thanks',
      runId: 'run-secret-b'
    });
    await repository.appendMessage(chatId, {
      role: 'assistant',
      content: 'Sure',
      runId: 'run-secret-b'
    });
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.stringify(res.body).includes('run-secret'), false);
    const keys = res.body.messages.map(message => message.runKey);
    assert.equal(typeof keys[0], 'string');
    assert.deepEqual(keys, [keys[0], keys[0], keys[0], keys[3], keys[3]]);
    assert.notEqual(keys[0], keys[3]);
    for (const message of res.body.messages) assert.equal('runId' in message, false);
  });

  it('carries only the public sources behind an answer, never what the owner found with their own permissions', async () => {
    const chatId = await seedChat(ADA, { turns: 1 });
    const web = {
      id: 'url:example.org/wind',
      provider: 'web',
      kind: 'page',
      url: 'https://example.org/wind',
      title: 'Wind',
      private: false
    };
    await getChatRepository().appendMessage(chatId, {
      role: 'assistant',
      content: 'See the contract.',
      sources: {
        items: [
          web,
          {
            id: 'ifinder:sp-7f3a9c11',
            provider: 'ifinder',
            kind: 'document',
            title: 'Supplier contract ACME',
            ref: { id: 'sp-7f3a9c11', scope: 'sales' },
            private: true
          }
        ],
        queries: ['wind']
      }
    });
    const { messages: stored } = await getChatRepository().getMessages(chatId);
    assert.equal(stored.at(-1).sources.items.length, 2, 'the owner’s own chat keeps them all');

    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.messages.at(-1).content, 'See the contract.');
    assert.deepEqual(res.body.messages.at(-1).sources, { items: [web], queries: ['wind'] });
  });

  it('hides the owner’s name on a public link unless they opted in', async () => {
    const chatId = await seedChat(ADA);
    const hidden = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const shown = (await createShare(ADA, chatId, { mode: 'public', showOwnerName: true })).body;
    const a = await drive(openHandlers, { params: { shareId: hidden.id }, user: ANONYMOUS });
    assert.equal(a.body.share.sharedBy, null);
    const b = await drive(openHandlers, { params: { shareId: shown.id }, user: ANONYMOUS });
    assert.equal(b.body.share.sharedBy, ADA.name);
  });

  it('keeps an upload as its descriptor only', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    await getChatRepository().appendMessage(chatId, {
      role: 'user',
      content: 'see attached',
      attachments: [{ type: 'application/pdf', name: 'plan.pdf', bytes: 1234 }]
    });
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.deepEqual(res.body.messages[0].attachments, [
      { type: 'application/pdf', name: 'plan.pdf', bytes: 1234 }
    ]);
  });
});

describe('a share is a snapshot', () => {
  it('shows the chat as it was when shared, not as it is now', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const repository = getChatRepository();
    // The conversation goes on, and an earlier answer is edited away.
    await repository.appendMessage(chatId, { role: 'user', content: 'question 3' });
    const { messages: current } = await repository.getMessages(chatId);
    await repository.appendMessage(
      chatId,
      { role: 'user', content: 'question 1, rephrased' },
      { replaceFromMessageId: current[0].id }
    );
    const now = await repository.getMessages(chatId);
    assert.equal(now.messages.length, 1, 'the live chat was rewritten');

    const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.body.messages.map(m => m.content),
      ['question 1', 'answer 1', 'question 2', 'answer 2']
    );
  });
});

describe('artifacts through a share', () => {
  it('serves only what the snapshot named, inline or as a download', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const before = await seedArtifact(chatId, 'before');
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const later = await seedArtifact(chatId, 'later');

    const list = await drive(artifactsHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      list.body.items.map(item => item.id),
      [before.id]
    );

    const ok = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: before.id },
      user: ANONYMOUS
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.equal(ok.headers['content-disposition'], 'inline');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.equal(Buffer.from(ok.body).toString(), 'png-bytes-before');

    const download = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: before.id },
      query: { download: '1' },
      user: ANONYMOUS
    });
    assert.equal(download.statusCode, 200);
    assert.match(download.headers['content-disposition'], /^attachment; filename="before\.png"/);

    const denied = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: later.id },
      user: ANONYMOUS
    });
    assert.equal(denied.statusCode, 404, 'an artifact from after the share is not reachable');

    // Artifact opens are not views.
    assert.equal((await getChatShareRepository().getShare(share.id)).viewCount, 0);
  });

  it('keeps a shared picture when the owner regenerates or edits it away', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const repository = getChatRepository();
    const shared = await seedArtifact(chatId, 'shared');
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    // Not in any share: the ordinary rule still applies to this one.
    const unshared = await seedArtifact(chatId, 'unshared');
    const { messages } = await repository.getMessages(chatId);
    const first = messages.find(m => m.artifacts?.[0]?.id === shared.id);

    // Regenerate from the shared picture's message: both pictures leave the
    // live transcript.
    await repository.appendMessage(
      chatId,
      { role: 'assistant', content: 'a different answer' },
      { replaceFromMessageId: first.id }
    );

    const scope = repository.artifactScope(chatId);
    assert.ok(await getArtifactRepository().get(scope, shared.id), 'the shared picture survives');
    assert.equal(await getArtifactRepository().get(scope, unshared.id), null, 'the other is gone');

    const res = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: shared.id },
      user: ANONYMOUS
    });
    assert.equal(res.statusCode, 200);
    assert.equal(Buffer.from(res.body).toString(), 'png-bytes-shared');
  });

  it('is still served to the viewer whose open used the last allowed view', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const artifact = await seedArtifact(chatId, 'last');
    const share = (await createShare(ADA, chatId, { mode: 'public', maxViews: 1 })).body;

    const open = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(open.statusCode, 200);
    // The link is used up for the next reader …
    const again = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(again.statusCode, 404);
    // … but the page that was just served still gets its pictures.
    const list = await drive(artifactsHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      list.body.items.map(item => item.id),
      [artifact.id]
    );
    const bytes = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: artifact.id },
      user: ANONYMOUS
    });
    assert.equal(bytes.statusCode, 200);

    // Once the window has passed, nothing opens any more.
    const stored = await getChatShareRepository().getShare(share.id);
    const later = Date.parse(stored.lastViewedAt) + SHARE_ARTIFACT_GRACE_MS + 1;
    const expired = await authorizeShareView(stored, undefined, {
      now: later,
      purpose: 'artifact'
    });
    assert.deepEqual(expired, { ok: false, status: 404 });
  });

  it('applies the same audience rules as the transcript', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const artifact = await seedArtifact(chatId, 'private');
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    const anon = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: artifact.id },
      user: ANONYMOUS
    });
    assert.equal(anon.statusCode, 401);
    const stranger = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: artifact.id },
      user: { id: 'user-stranger' }
    });
    assert.equal(stranger.statusCode, 404);
    const grace = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: artifact.id },
      user: GRACE
    });
    assert.equal(grace.statusCode, 200);
  });
});

/**
 * A response double the ZIP routes can stream into: a writable that also
 * answers `status`/`json`/`setHeader`, and resolves with what was written.
 */
async function driveZip(handlers, { params = {}, body = {}, user } = {}) {
  const sink = new PassThrough();
  const chunks = [];
  sink.on('data', chunk => chunks.push(chunk));
  const res = Object.assign(sink, { statusCode: 200, body: null, headers: {} });
  res.status = code => {
    res.statusCode = code;
    return res;
  };
  res.json = value => {
    res.body = value;
    sink.end();
    return res;
  };
  res.setHeader = (name, value) => {
    res.headers[String(name).toLowerCase()] = value;
    return res;
  };
  const finished = new Promise(resolve => sink.on('end', resolve));
  const req = { params, query: {}, body, headers: {}, user, ip: '127.0.0.1', method: 'POST' };
  for (const handler of handlers) {
    let advanced = false;
    try {
      await handler(req, res, error => {
        if (error) throw error;
        advanced = true;
      });
    } catch (error) {
      errorHandler(error, req, res, () => {});
      break;
    }
    if (!advanced) break;
  }
  if (!sink.writableEnded) sink.end();
  await finished;
  if (res.statusCode === 200 && res.body === null) {
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    res.files = {};
    for (const [name, entry] of Object.entries(zip.files)) {
      if (!entry.dir) res.files[name] = await entry.async('string');
    }
  }
  return res;
}

/** Store a text file artifact against a chat. */
async function seedFile(chatId, name, content, mimeType = 'text/javascript') {
  const repository = getChatRepository();
  return repository.artifactStore().put(repository.artifactScope(chatId), {
    kind: 'code',
    mimeType,
    data: Buffer.from(content).toString('base64'),
    name
  });
}

describe('artifacts as one ZIP', () => {
  it('packs every artifact of the owner’s chat, folders kept', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    await seedFile(chatId, 'src/index.js', 'one');
    await seedFile(chatId, 'src/index.js', 'two');
    await seedArtifact(chatId, 'pic');

    const res = await driveZip(chatZipHandlers, { params: { chatId }, user: ADA });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'application/zip');
    assert.match(
      res.headers['content-disposition'],
      /^attachment; filename="A shared chat - artifacts\.zip"/
    );
    assert.deepEqual(res.files, {
      'src/index.js': 'one',
      'src/index (2).js': 'two',
      'pic.png': 'png-bytes-pic'
    });
  });

  it('inlines the library kit into an HTML file, and leaves other files alone (#3822)', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const marker = '<script data-ihub-lib="d3"></script>';
    await seedFile(
      chatId,
      'chart.html',
      `<html><head>${marker}</head><body></body></html>`,
      'text/plain'
    );
    await seedFile(chatId, 'notes.md', marker, 'text/markdown');
    const res = await driveZip(chatZipHandlers, { params: { chatId }, user: ADA });
    assert.equal(res.statusCode, 200);
    assert.match(res.files['chart.html'], /<script data-ihub-lib-inlined="d3@7\.9\.0">/);
    assert.match(res.files['chart.html'], /d3js\.org v7\.9\.0/);
    assert.equal(res.files['chart.html'].includes(marker), false);
    assert.equal(res.files['notes.md'], marker);
  });

  it('counts the inlined libraries against the archive size limit', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    await seedFile(
      chatId,
      'small.html',
      '<script data-ihub-lib="chart.js"></script>',
      'text/plain'
    );
    const previous = platform.artifacts;
    platform.artifacts = { ...previous, maxZipBytes: 128 * 1024 };
    configCache.setCacheEntry('config/platform.json', platform);
    try {
      const res = await driveZip(chatZipHandlers, { params: { chatId }, user: ADA });
      assert.equal(res.statusCode, 413);
      assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
      assert.equal(res.body.details?.reason, 'too-large');
    } finally {
      platform.artifacts = previous;
      configCache.setCacheEntry('config/platform.json', platform);
    }
  });

  it('names the archive after a title cut inside an emoji without failing', async () => {
    chatCounter += 1;
    const chatId = `chat-${chatCounter}`;
    await getChatRepository().ensureChat({
      chatId,
      ownerId: ADA.id,
      appId: 'chat',
      title: `${'x'.repeat(79)}😀 and more`
    });
    await seedFile(chatId, 'a.js', 'x');
    const res = await driveZip(chatZipHandlers, { params: { chatId }, user: ADA });
    assert.equal(res.statusCode, 200);
    assert.match(
      res.headers['content-disposition'],
      /filename\*=UTF-8''x{79}%F0%9F%98%80 - |filename\*=UTF-8''x{79}%F0%9F%98%80%20-%20/
    );
  });

  it('packs a selection, and answers 404 for an id outside the chat', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const a = await seedFile(chatId, 'a.py', 'print(1)', 'text/x-python');
    await seedFile(chatId, 'b.py', 'print(2)', 'text/x-python');
    const elsewhere = await seedFile(await seedChat(ADA, { turns: 0 }), 'c.py', 'x');

    const one = await driveZip(chatZipHandlers, {
      params: { chatId },
      body: { artifactIds: [a.id] },
      user: ADA
    });
    assert.deepEqual(one.files, { 'a.py': 'print(1)' });

    const foreign = await driveZip(chatZipHandlers, {
      params: { chatId },
      body: { artifactIds: [a.id, elsewhere.id] },
      user: ADA
    });
    assert.equal(foreign.statusCode, 404);
    assert.equal(foreign.body.code, 'NOT_FOUND');

    const malformed = await driveZip(chatZipHandlers, {
      params: { chatId },
      body: { artifactIds: 'all' },
      user: ADA
    });
    assert.equal(malformed.statusCode, 400);
    assert.equal(malformed.body.code, 'BAD_REQUEST');
  });

  it('is the owner’s alone, like every chat route', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    await seedFile(chatId, 'a.js', 'x');
    const res = await driveZip(chatZipHandlers, { params: { chatId }, user: GRACE });
    assert.equal(res.statusCode, 404);
  });

  it('keeps to the configured limits', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    await seedFile(chatId, 'a.js', 'x');
    await seedFile(chatId, 'b.js', 'y');
    platform.artifacts = { maxZipFiles: 1 };
    configCache.setCacheEntry('config/platform.json', platform);
    try {
      const res = await driveZip(chatZipHandlers, { params: { chatId }, user: ADA });
      assert.equal(res.statusCode, 413);
      assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
      assert.equal(res.body.details.reason, 'too-many-files');
    } finally {
      delete platform.artifacts;
      configCache.setCacheEntry('config/platform.json', platform);
    }
  });

  it('through a share packs only what the snapshot named', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const shared = await seedArtifact(chatId, 'shared');
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const later = await seedArtifact(chatId, 'later');

    const all = await driveZip(shareZipHandlers, {
      params: { shareId: share.id },
      user: ANONYMOUS
    });
    assert.equal(all.statusCode, 200);
    assert.deepEqual(all.files, { 'shared.png': 'png-bytes-shared' });
    assert.equal(all.headers['x-robots-tag'], 'noindex, nofollow');

    const beyond = await driveZip(shareZipHandlers, {
      params: { shareId: share.id },
      body: { artifactIds: [shared.id, later.id] },
      user: ANONYMOUS
    });
    assert.equal(beyond.statusCode, 404);
    assert.deepEqual(beyond.body, {
      type: 'urn:ihub:problem:NOT_FOUND',
      title: 'The requested resource was not found.',
      status: 404,
      detail: 'Artifact not found',
      code: 'NOT_FOUND'
    });
  });

  it('serves a source file as plain text, never as script', async () => {
    const chatId = await seedChat(ADA, { turns: 0 });
    const file = await seedFile(chatId, 'evil.js', 'alert(1)');
    const res = await drive(chatArtifactHandlers, {
      params: { chatId, artifactId: file.id },
      user: ADA
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });
});

describe('limits and revocation close a link the same way', () => {
  it('a view limit: the open that reaches it is served, the next is not', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'public', maxViews: 2 })).body;
    const open = () => drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal((await open()).statusCode, 200);
    assert.equal((await open()).statusCode, 200);
    assert.equal((await open()).statusCode, 404);
    const owner = await drive(listHandlers, { params: { chatId }, user: ADA });
    assert.equal(owner.body.items.find(item => item.id === share.id).state, 'exhausted');
  });

  it('an expiry: a link past its date is gone', async () => {
    const chatId = await seedChat(ADA);
    const { messages } = await getChatRepository().getMessages(chatId);
    const share = await getChatShareRepository().createShare({
      chatId,
      ownerId: ADA.id,
      identityMode: 'default',
      mode: 'public',
      messages,
      expiresAt: new Date(Date.now() - 1000).toISOString()
    });
    const res = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(res.statusCode, 404);
    assert.equal(shareState(share), 'expired');
  });

  it('a revoke: by the owner or an admin, never by anyone else, and it sticks', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const stranger = await drive(revokeHandlers, { params: { shareId: share.id }, user: GRACE });
    assert.equal(stranger.statusCode, 404);
    assert.equal(
      (await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS })).statusCode,
      200
    );
    const owner = await drive(revokeHandlers, { params: { shareId: share.id }, user: ADA });
    assert.equal(owner.statusCode, 204);
    assert.equal(owner.body, null);
    assert.equal(
      (await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS })).statusCode,
      404
    );
    // Idempotent, and an admin may do it too.
    const second = (await createShare(ADA, chatId, { mode: 'public' })).body;
    const admin = await drive(revokeHandlers, { params: { shareId: second.id }, user: ROOT });
    assert.equal(admin.statusCode, 204);
    const again = await drive(revokeHandlers, { params: { shareId: second.id }, user: ADA });
    assert.equal(again.statusCode, 204);
  });
});

describe('the owner’s and the recipient’s lists', () => {
  it('lists a chat’s shares for its owner only, with their state', async () => {
    const chatId = await seedChat(ADA);
    await createShare(ADA, chatId, { mode: 'public' });
    await createShare(ADA, chatId, { mode: 'authenticated' });
    const mine = await drive(listHandlers, { params: { chatId }, user: ADA });
    assert.equal(mine.statusCode, 200);
    assert.equal(mine.body.items.length, 2);
    assert.ok(mine.body.items.every(item => item.state === 'active' && !('views' in item)));
    const theirs = await drive(listHandlers, { params: { chatId }, user: GRACE });
    assert.equal(theirs.statusCode, 404);
    const admin = await drive(listHandlers, { params: { chatId }, user: ROOT });
    assert.equal(admin.statusCode, 404, 'the admin page has its own listing');
  });

  it('shows a recipient what was shared with them, and whether they opened it', async () => {
    const chatId = await seedChat(ADA);
    const share = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    await createShare(ADA, chatId, { mode: 'authenticated' });

    const grace = await drive(withMeHandlers, { user: GRACE });
    assert.equal(grace.statusCode, 200);
    const mine = grace.body.items.filter(item => item.id === share.id);
    assert.equal(mine.length, 1, 'only the share addressed to them, not the link-only one');
    assert.equal(mine[0].viewed, false);
    assert.equal(mine[0].sharedBy, ADA.name);
    assert.equal('recipients' in mine[0], false);

    await drive(openHandlers, { params: { shareId: share.id }, user: GRACE });
    const after = await drive(withMeHandlers, { user: GRACE });
    assert.equal(after.body.items.find(item => item.id === share.id).viewed, true);

    const nobody = await drive(withMeHandlers, { user: { id: 'user-stranger' } });
    assert.deepEqual(nobody.body.items, []);

    await drive(revokeHandlers, { params: { shareId: share.id }, user: ADA });
    const gone = await drive(withMeHandlers, { user: GRACE });
    assert.equal(
      gone.body.items.some(item => item.id === share.id),
      false,
      'a revoked share leaves the recipient’s list'
    );
  });
});

describe('deleting the chat', () => {
  it('takes its shares, their snapshots and their recipient markers with it', async () => {
    const chatId = await seedChat(ADA);
    const users = (await createShare(ADA, chatId, { mode: 'users', recipients: [GRACE.id] })).body;
    const pub = (await createShare(ADA, chatId, { mode: 'public' })).body;

    const res = await drive(deleteChatHandlers, { params: { chatId }, user: ADA });
    assert.equal(res.statusCode, 204);

    const shares = getChatShareRepository();
    assert.equal(await shares.getShare(users.id), null);
    assert.equal(await shares.getShare(pub.id), null);
    assert.equal(await shares.getSnapshot(users.id), null);
    const forGrace = await shares.listSharesForRecipient(GRACE.id);
    assert.equal(
      forGrace.some(item => item.id === users.id),
      false,
      'the recipient marker went with the share'
    );
    assert.equal(
      (await drive(openHandlers, { params: { shareId: pub.id }, user: ANONYMOUS })).statusCode,
      404
    );
  });
});

describe('the recipient picker', () => {
  it('answers nothing while user links are not on offer, and nothing to machine tokens', async () => {
    setSharing({ allowUsers: false });
    try {
      const off = await drive(lookupHandlers, { query: { q: 'grace' }, user: ADA });
      assert.deepEqual(off.body.items, []);
    } finally {
      setSharing({ allowUsers: true });
    }
    const machine = await drive(lookupHandlers, {
      query: { q: 'grace' },
      user: { id: 'client-1', isOAuthClient: true }
    });
    assert.deepEqual(machine.body.items, []);
    const agent = await drive(lookupHandlers, {
      query: { q: 'grace' },
      user: { id: 'agent-1', isAgent: true }
    });
    assert.deepEqual(agent.body.items, []);
  });

  it('needs two characters, matches name or e-mail, skips the caller and inactive accounts', async () => {
    const short = await drive(lookupHandlers, { query: { q: 'g' }, user: ADA });
    assert.deepEqual(short.body.items, []);
    const byName = await drive(lookupHandlers, { query: { q: 'grace' }, user: ADA });
    assert.deepEqual(byName.body.items, [{ id: GRACE.id, name: GRACE.name, email: GRACE.email }]);
    const byEmail = await drive(lookupHandlers, { query: { q: 'EXAMPLE.COM' }, user: ADA });
    assert.deepEqual(
      byEmail.body.items.map(item => item.id).sort(),
      [GRACE.id],
      'never the caller, never a deactivated account'
    );
    for (const item of byEmail.body.items) {
      assert.deepEqual(Object.keys(item).sort(), ['email', 'id', 'name']);
    }
  });
});

/**
 * Store an HTML web artifact (kind `code`, served as text) against a chat.
 *
 * @param {string} chatId - Chat id.
 * @param {string} html - Markup.
 * @returns {Promise<Object>} The stored descriptor.
 */
async function seedHtmlArtifact(chatId, html = '<h1>hello</h1><script>1</script>') {
  const repository = getChatRepository();
  const stored = await repository.artifactStore().put(repository.artifactScope(chatId), {
    kind: 'code',
    mimeType: 'text/plain',
    data: Buffer.from(html).toString('base64'),
    name: 'page.html'
  });
  assert.ok(stored?.id, 'the artifact was stored');
  await repository.appendMessage(chatId, {
    role: 'assistant',
    content: 'a page',
    artifacts: [stored]
  });
  return stored;
}

function shareArtifact(user, chatId, artifactId, body) {
  return drive(createArtifactShareHandlers, { params: { chatId, artifactId }, body, user });
}

describe('sharing a single artifact', () => {
  it('lets the owner share one artifact and serves only that one', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    const other = await seedArtifact(chatId, 'other');

    const created = await shareArtifact(ADA, chatId, page.id, { mode: 'public' });
    assert.equal(created.statusCode, 201);
    const share = created.body;
    assert.equal(share.target, 'artifact');
    assert.deepEqual(share.artifactIds, [page.id]);
    assert.equal(
      share.title,
      'A shared chat – page.html',
      'names the file and the conversation it came from'
    );
    assert.equal(share.messageCount, 0);

    const opened = await drive(openHandlers, { params: { shareId: share.id }, user: ANONYMOUS });
    assert.equal(opened.statusCode, 200);
    assert.equal(opened.body.share.target, 'artifact');
    assert.equal(opened.body.share.artifact.id, page.id);
    assert.deepEqual(opened.body.messages, []);
    assert.equal(opened.body.share.chatId, undefined, 'the chat id stays with the owner');

    const bytes = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: page.id },
      user: ANONYMOUS
    });
    assert.equal(bytes.statusCode, 200);
    assert.equal(bytes.headers['content-type'].startsWith('text/plain'), true);

    const foreign = await drive(artifactHandlers, {
      params: { shareId: share.id, artifactId: other.id },
      user: ANONYMOUS
    });
    assert.equal(foreign.statusCode, 404, 'another artifact of the same chat is not reachable');
  });

  it('keeps the audience rules of chat shares', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);

    const authed = (await shareArtifact(ADA, chatId, page.id, { mode: 'authenticated' })).body;
    assert.equal(
      (await drive(openHandlers, { params: { shareId: authed.id }, user: ANONYMOUS })).statusCode,
      401
    );
    assert.equal(
      (await drive(openHandlers, { params: { shareId: authed.id }, user: GRACE })).statusCode,
      200
    );

    const users = (
      await shareArtifact(ADA, chatId, page.id, { mode: 'users', recipients: [GRACE.id] })
    ).body;
    assert.equal(
      (await drive(openHandlers, { params: { shareId: users.id }, user: GRACE })).statusCode,
      200
    );
    assert.equal(
      (await drive(openHandlers, { params: { shareId: users.id }, user: LINUS })).statusCode,
      404
    );

    const revoked = (await shareArtifact(ADA, chatId, page.id, { mode: 'public' })).body;
    await drive(revokeHandlers, { params: { shareId: revoked.id }, user: ADA });
    assert.equal(
      (await drive(openHandlers, { params: { shareId: revoked.id }, user: ANONYMOUS })).statusCode,
      404
    );
  });

  it('refuses a stranger, an admin, an unknown artifact and a switched-off feature', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    assert.equal((await shareArtifact(GRACE, chatId, page.id, { mode: 'public' })).statusCode, 404);
    assert.equal((await shareArtifact(ROOT, chatId, page.id, { mode: 'public' })).statusCode, 404);
    assert.equal(
      (await shareArtifact(ADA, chatId, 'does-not-exist', { mode: 'public' })).statusCode,
      404
    );
    setSharing({ allowArtifacts: false });
    const off = await shareArtifact(ADA, chatId, page.id, { mode: 'public' });
    assert.equal(off.statusCode, 403);
    assert.equal(off.body.code, 'ARTIFACT_SHARING_DISABLED');
    // Sharing the chat itself is unaffected by the artifact switch.
    assert.equal((await createShare(ADA, chatId, { mode: 'public' })).statusCode, 201);
  });

  it('lists the shares of one artifact', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    const other = await seedArtifact(chatId, 'second');
    const mine = (await shareArtifact(ADA, chatId, page.id, { mode: 'public' })).body;
    await shareArtifact(ADA, chatId, other.id, { mode: 'public' });
    await createShare(ADA, chatId, { mode: 'public' });
    const res = await drive(listHandlers, {
      params: { chatId },
      query: { artifactId: page.id },
      user: ADA
    });
    assert.deepEqual(
      res.body.items.map(item => item.id),
      [mine.id]
    );
  });

  it('allows embedding only for public links without a view limit, when enabled', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    const ok = await shareArtifact(ADA, chatId, page.id, { mode: 'public', embeddable: true });
    assert.equal(ok.statusCode, 201);
    assert.equal(ok.body.embeddable, true);

    assert.equal(
      (await shareArtifact(ADA, chatId, page.id, { mode: 'authenticated', embeddable: true }))
        .statusCode,
      400
    );
    assert.equal(
      (
        await shareArtifact(ADA, chatId, page.id, {
          mode: 'public',
          embeddable: true,
          maxViews: 5
        })
      ).statusCode,
      400
    );
    setSharing({ embedEnabled: false });
    assert.equal(
      (await shareArtifact(ADA, chatId, page.id, { mode: 'public', embeddable: true })).statusCode,
      403
    );
  });

  it('takes the artifact shares and the artifacts with the chat', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    const share = (await shareArtifact(ADA, chatId, page.id, { mode: 'public' })).body;
    const repository = getChatRepository();
    assert.ok(await getArtifactRepository().get(repository.artifactScope(chatId), page.id));

    assert.equal(
      (await drive(deleteChatHandlers, { params: { chatId }, user: ADA })).statusCode,
      204
    );
    assert.equal(await getChatShareRepository().getShare(share.id), null);
    assert.equal(
      await getArtifactRepository().get(repository.artifactScope(chatId), page.id),
      null
    );
  });
});

describe('the embed page', () => {
  async function embeddableShare(overrides = {}) {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(chatId);
    const body = { mode: 'public', embeddable: true, ...overrides };
    const created = await shareArtifact(ADA, chatId, page.id, body);
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    return created.body;
  }

  it('renders the artifact in a sandboxed frame, framable only by allowlisted origins', async () => {
    const share = await embeddableShare();
    const res = await drive(embedHandlers, { params: { shareId: share.id } });
    assert.equal(res.statusCode, 200);
    const csp = res.headers['content-security-policy'];
    assert.match(csp, /frame-ancestors 'self' https:\/\/portal\.example\.com(;|$)/);
    assert.equal(csp.includes('javascript:'), false);
    assert.equal(res.headers['x-frame-options'], undefined);
    assert.match(res.body, /<iframe sandbox="allow-scripts"/);
    assert.equal(res.body.includes('<h1>hello</h1>'), false, 'markup is escaped into srcdoc');
    assert.match(res.body, /&lt;h1&gt;hello&lt;\/h1&gt;/);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });

  it('inlines the library kit into the framed markup, and only while the kit is on (#3822)', async () => {
    const chatId = await seedChat(ADA);
    const page = await seedHtmlArtifact(
      chatId,
      '<!DOCTYPE html><html><head><script data-ihub-lib="chart.js"></script></head><body><canvas></canvas><script>new Chart()</script></body></html>'
    );
    const created = await shareArtifact(ADA, chatId, page.id, { mode: 'public', embeddable: true });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    // Offline: no CDN host at all.
    const previousArtifacts = platform.artifacts;
    platform.artifacts = { ...previousArtifacts, scriptHosts: [] };
    configCache.setCacheEntry('config/platform.json', platform);
    try {
      const res = await drive(embedHandlers, { params: { shareId: created.body.id } });
      assert.equal(res.statusCode, 200);
      // Escaped into srcdoc: the inlined library, never the marker, and no new script origin.
      assert.match(res.body, /data-ihub-lib-inlined=&quot;chart\.js@4\.5\.1&quot;/);
      assert.equal(res.body.includes('data-ihub-lib=&quot;chart.js&quot;'), false);
      assert.match(res.body, /Chart\.js v4\.5\.1/);
      assert.equal(/script-src[^;]*'self'/.test(res.headers['content-security-policy']), false);
      // The frame's own policy (in the srcdoc) names no script host while none is allowed.
      const srcdoc = /srcdoc="([^"]*)"/
        .exec(res.body)[1]
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&');
      const frameScriptSrc = /script-src [^;]*;/.exec(srcdoc)[0];
      assert.equal(frameScriptSrc, "script-src 'unsafe-inline' 'unsafe-eval';");

      // A download carries the library; the inline bytes are the stored ones, marker and all.
      const bytes = { shareId: created.body.id, artifactId: page.id };
      const inline = await drive(artifactHandlers, { params: bytes });
      assert.equal(inline.statusCode, 200);
      assert.match(Buffer.from(inline.body).toString(), /data-ihub-lib="chart\.js"/);
      const saved = await drive(artifactHandlers, { params: bytes, query: { download: '1' } });
      assert.equal(saved.statusCode, 200);
      const savedText = Buffer.from(saved.body).toString();
      assert.match(savedText, /data-ihub-lib-inlined="chart\.js@4\.5\.1"/);
      assert.equal(savedText.includes('data-ihub-lib="'), false);
      assert.equal(saved.headers['content-length'], String(saved.body.length));
      assert.equal(saved.headers['cache-control'], 'private, no-store');
      assert.match(inline.headers['cache-control'], /immutable/);

      platform.artifacts = { ...platform.artifacts, libraryKit: { enabled: false } };
      configCache.setCacheEntry('config/platform.json', platform);
      const off = await drive(embedHandlers, { params: { shareId: created.body.id } });
      assert.equal(off.body.includes('data-ihub-lib-inlined'), false);
      assert.match(off.body, /data-ihub-lib=&quot;chart\.js&quot;/);
    } finally {
      // Restored even when an assertion above fails, so no later test runs offline.
      platform.artifacts = previousArtifacts;
      configCache.setCacheEntry('config/platform.json', platform);
    }
  });

  it('answers 404 for everything that is not an active, public, embeddable artifact share', async () => {
    const plain = await embeddableShare({ embeddable: false });
    assert.equal((await drive(embedHandlers, { params: { shareId: plain.id } })).statusCode, 404);

    const chatId = await seedChat(ADA);
    const chatShare = (await createShare(ADA, chatId, { mode: 'public' })).body;
    assert.equal(
      (await drive(embedHandlers, { params: { shareId: chatShare.id } })).statusCode,
      404
    );

    const revoked = await embeddableShare();
    await drive(revokeHandlers, { params: { shareId: revoked.id }, user: ADA });
    assert.equal((await drive(embedHandlers, { params: { shareId: revoked.id } })).statusCode, 404);

    const live = await embeddableShare();
    setSharing({ embedEnabled: false });
    const off = await drive(embedHandlers, { params: { shareId: live.id } });
    assert.equal(off.statusCode, 404);
    assert.equal(off.headers['content-security-policy'], undefined, 'no framing relaxed on 404');

    assert.equal((await drive(embedHandlers, { params: { shareId: 'nope' } })).statusCode, 404);
  });
});
