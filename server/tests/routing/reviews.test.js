// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Approval requests of automatic model routing (#2900, "Review by an admin"):
 * `services/routing/RoutingReviewService.js`, the person's routes
 * (`/api/routing-reviews`) and the admin's (`/api/admin/routing-reviews`).
 *
 * Pinned here: one open request per person and chat; withdrawing and deleting
 * the chat drop the shared copy; the copy is dropped after the retention time;
 * nobody decides their own request; an approval holds for its days, for its
 * model, up to the level the admin saw; someone else's request reads as
 * absent; reading a shared copy and every decision are audited; the admin
 * detail marks where the detectors found something.
 */
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scratchDocuments, startTestStorage } from '../helpers/testStorage.js';

const scratch = await scratchDocuments();
// The process-wide storage: the chat files an admin downloads originals from.
const storage = await startTestStorage({ prefix: 'routing-reviews-files-' });
const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'routing-reviews-'));
process.env.CONTENTS_DIR = path.join(tmpDir, 'contents');

const { default: configCache } = await import('../../configCache.js');
const {
  RoutingReviewService,
  bindFileVersions,
  frozenContentOf,
  reviewIdFor,
  setRoutingReviewServiceForTests
} = await import('../../services/routing/RoutingReviewService.js');
const { enforceManualPick } = await import('../../services/routing/enforceTurn.js');
const { modelRoutingConfigSchema } = await import('../../validators/modelRoutingConfigSchema.js');
const { inReviewerScope, reviewerScopesOf, ALL_REQUESTS } =
  await import('../../services/routing/reviewers.js');
const { default: userRoutes } = await import('../../routes/routing/routingReviews.js');
const { default: registerAdminRoutes } = await import('../../routes/admin/routingReviews.js');
const { flushAuditLog, queryAuditLog } = await import('../../services/AuditLogService.js');
const { default: errorHandler } = await import('../../middleware/errorHandler.js');
const { getChatFileRepository } = await import('../../services/chatFiles/ChatFileRepository.js');
const { NotificationStore, setNotificationStore } =
  await import('../../services/notifications/NotificationStore.js');

const DAY = 24 * 60 * 60 * 1000;
const IBAN = 'DE02 1203 0000 0000 2020 51';
const clock = { now: Date.parse('2026-12-21T10:00:00Z') };

const MODELS = [
  { id: 'cloud', provider: 'openai', enabled: true, name: { en: 'Cloud' }, default: true },
  {
    id: 'onprem',
    provider: 'openai',
    enabled: true,
    name: { en: 'On-prem' },
    dataHandling: { maxSensitivity: 'confidential' }
  }
];
const policy = modelRoutingConfigSchema.parse({
  ...(await import('../../defaults/config/modelRouting.json', { with: { type: 'json' } })).default,
  mode: 'enforce'
});

const USERS = {
  alice: { id: 'alice', name: 'Alice', groups: ['users'] },
  bob: { id: 'bob', name: 'Bob', groups: ['users'] },
  admin: { id: 'admin', name: 'Admin', isAdmin: true, groups: ['admins'] },
  admin2: { id: 'admin2', name: 'Admin Two', isAdmin: true, groups: ['admins'] },
  // Business experts (#4515): legal reviews confidential chats of the desk
  // app; hr reviews what people of the hr group ask.
  lena: { id: 'lena', name: 'Lena', groups: ['users', 'legal'] },
  hanna: { id: 'hanna', name: 'Hanna', groups: ['users', 'hr'] },
  hrUser: { id: 'hr-user', name: 'Harald', groups: ['users', 'hr-staff'] },
  // A personal API key of a legal reviewer: a delegated principal never reviews.
  lenaKey: { id: 'lena', name: 'Lena', groups: ['users', 'legal'], authMode: 'oauth_personal_key' }
};

const saved = {
  getModelRouting: configCache.getModelRouting,
  getModels: configCache.getModels,
  getGroups: configCache.getGroups,
  getFeatures: configCache.getFeatures
};
let currentPolicy = policy;
configCache.getModelRouting = () => currentPolicy;
configCache.getModels = () => ({ data: MODELS });
configCache.getFeatures = () => ({ notifications: true });
configCache.getGroups = () => ({
  data: { groups: { admins: { id: 'admins', permissions: { adminAccess: true } } } }
});
after(async () => {
  Object.assign(configCache, saved);
  setNotificationStore(null);
  await storage.stop();
  await flushAuditLog();
  rmSync(tmpDir, { recursive: true, force: true });
});

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = USERS[req.headers['x-test-user']] || { id: 'anonymous', groups: ['anonymous'] };
  next();
});
app.use('/api/routing-reviews', userRoutes);
registerAdminRoutes(app);
app.use(errorHandler);
beforeEach(() => {
  currentPolicy = policy;
});
const as = (user, method, url) => request(app)[method](url).set('x-test-user', user);

let service;
let notifications;
beforeEach(async () => {
  await scratch.reset();
  clock.now = Date.parse('2026-12-21T10:00:00Z');
  service = new RoutingReviewService({ documents: scratch.documents, now: () => clock.now });
  setRoutingReviewServiceForTests(service);
  notifications = new NotificationStore({ documents: scratch.documents });
  setNotificationStore(notifications);
});

const content = frozenContentOf([
  { role: 'user', content: 'Hello' },
  { role: 'assistant', content: 'Hi.' },
  {
    role: 'user',
    content: `Pay ${IBAN}`,
    fileData: [{ name: 'invoice.txt', content: `Account ${IBAN}` }]
  }
]);
const file = (user = USERS.alice, chatId = 'chat-1') =>
  service.create({
    user,
    chatId,
    appId: 'desk',
    modelId: 'cloud',
    level: 'confidential',
    because: 'rule',
    kinds: ['iban'],
    reason: 'Needs the cloud model',
    content
  });

describe('the service', () => {
  it('keeps one open request per person and chat', async () => {
    const first = await file();
    assert.equal(first.id, reviewIdFor('alice', 'chat-1'));
    assert.equal(first.status, 'open');
    assert.equal(first.content.messages[2].files[0].name, 'invoice.txt');
    await assert.rejects(file(), { code: 'REVIEW_EXISTS' });
    // Another chat, or another person, is another request.
    await file(USERS.alice, 'chat-2');
    await file(USERS.bob, 'chat-1');
  });

  it('lets a closed request be replaced by a new one', async () => {
    const first = await file();
    await service.decide(first.id, { decision: 'rejected', admin: USERS.admin });
    const second = await file();
    assert.equal(second.status, 'open');
  });

  it('drops the shared copy on withdrawal, only for the requester', async () => {
    const review = await file();
    await assert.rejects(service.withdraw(review.id, USERS.bob), { code: 'REVIEW_NOT_FOUND' });
    const withdrawn = await service.withdraw(review.id, USERS.alice);
    assert.equal(withdrawn.status, 'withdrawn');
    assert.equal(withdrawn.content, null);
    await assert.rejects(service.withdraw(review.id, USERS.alice), { code: 'REVIEW_CLOSED' });
  });

  it('lets nobody decide their own request', async () => {
    const review = await file(USERS.admin);
    await assert.rejects(service.decide(review.id, { decision: 'approved', admin: USERS.admin }), {
      code: 'REVIEW_OWN_REQUEST'
    });
    const decided = await service.decide(review.id, { decision: 'approved', admin: USERS.admin2 });
    assert.equal(decided.decidedBy.id, 'admin2');
  });

  it('grants an approval for its days only', async () => {
    const review = await file();
    const approved = await service.decide(review.id, {
      decision: 'approved',
      admin: USERS.admin,
      approvalDays: 7
    });
    assert.deepEqual(service.approvalOf(approved), {
      modelId: 'cloud',
      level: 'confidential',
      reviewId: review.id
    });
    clock.now += 8 * DAY;
    assert.equal(service.approvalOf(approved), null);
    assert.equal(service.approvalOf({ ...approved, status: 'rejected' }), null);
  });

  it('drops the shared copy after the retention time, on the next read', async () => {
    const review = await file();
    await service.decide(review.id, { decision: 'rejected', admin: USERS.admin });
    clock.now += 29 * DAY;
    assert.ok((await service.get(review.id, { retentionDays: 30 })).content);
    clock.now += 2 * DAY;
    const later = await service.get(review.id, { retentionDays: 30 });
    assert.equal(later.content, null);
    assert.ok(later.contentDeletedAt);
    assert.equal((await service.get(review.id)).content, null, 'the drop was written');
  });

  it('keeps a single attached file, given as an object, in the shared copy', () => {
    const one = frozenContentOf([
      { role: 'user', content: 'See file', fileData: { name: 'a.txt', content: `IBAN ${IBAN}` } }
    ]);
    assert.deepEqual(one.messages[0].files, [{ name: 'a.txt', text: `IBAN ${IBAN}` }]);
    const stored = frozenContentOf([
      {
        role: 'user',
        content: 'See file',
        fileData: [
          { fileId: 'file_abc123', name: 'b.pdf', content: 'b' },
          { id: 'file_def456', chatFile: true, name: 'c.pdf', content: 'c' },
          { fileId: '../etc/passwd', name: 'd.pdf', content: 'd' }
        ]
      }
    ]);
    assert.deepEqual(
      stored.messages[0].files.map(file => file.fileId),
      ['file_abc123', 'file_def456', undefined],
      'only chat file ids are kept'
    );
  });

  it('drops copies past their retention when the list is read', async () => {
    const review = await file();
    await service.decide(review.id, { decision: 'rejected', admin: USERS.admin });
    clock.now += 31 * DAY;
    const [listed] = await service.list({ retentionDays: 30 });
    assert.equal(listed.hasContent, false);
    assert.equal((await service.get(review.id)).content, null, 'the drop was written');
  });

  it('drops the copy when the chat is deleted under another owner id', async () => {
    const review = await file();
    // Pseudonymized identity mode: the chat's owner id is not the user id.
    assert.equal(await service.forgetChat('usr_hash', 'chat-1'), true);
    const after = await service.get(review.id);
    assert.equal(after.status, 'withdrawn');
    assert.equal(after.content, null);
  });

  it('drops the copy when the chat is deleted and forgets a deleted account', async () => {
    const review = await file();
    assert.equal(await service.forgetChat('alice', 'chat-1'), true);
    const after = await service.get(review.id);
    assert.equal(after.status, 'withdrawn');
    assert.equal(after.content, null);
    await file(USERS.alice, 'chat-2');
    assert.equal(await service.forgetUser('alice'), 2);
    assert.equal(await service.get(review.id), null);
  });
});

describe('an approval in enforce mode', () => {
  const pick = approval =>
    enforceManualPick({
      policy,
      user: USERS.alice,
      app: null,
      appId: 'desk',
      models: MODELS,
      modelId: 'cloud',
      messages: [{ role: 'user', content: `Pay ${IBAN}` }],
      approval
    });

  it('blocks and offers to ask without one', () => {
    const result = pick(null);
    assert.equal(result.outcome, 'blocked');
    assert.equal(result.refusal.details.canRequestReview, true);
  });

  it('passes the model it names up to the level the admin saw', () => {
    const result = pick({ modelId: 'cloud', level: 'confidential', reviewId: 'rrev_x' });
    assert.equal(result.outcome, 'approved');
    assert.equal(result.pass.chatLevel, 'confidential');
    assert.equal(result.pass.heldLevel, 'public', 'helper calls stay at the model clearance');
    assert.deepEqual(result.pass.override, {
      kind: 'approved',
      level: 'confidential',
      reviewId: 'rrev_x'
    });
  });

  it('does not cover another model or a higher level', () => {
    assert.equal(
      pick({ modelId: 'onprem', level: 'confidential', reviewId: 'r' }).outcome,
      'blocked'
    );
    assert.equal(pick({ modelId: 'cloud', level: 'internal', reviewId: 'r' }).outcome, 'blocked');
  });

  it('is not offered when the admin switched requests off', () => {
    const result = enforceManualPick({
      policy: { ...policy, review: { ...policy.review, enabled: false } },
      user: USERS.alice,
      appId: 'desk',
      models: MODELS,
      modelId: 'cloud',
      messages: [{ role: 'user', content: `Pay ${IBAN}` }]
    });
    assert.equal(result.refusal.details.canRequestReview, false);
  });
});

describe('the routes', () => {
  it('shows the person their own request, and nobody else', async () => {
    const review = await file();
    const mine = await as('alice', 'get', '/api/routing-reviews?chatId=chat-1');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.items[0].id, review.id);
    assert.equal(mine.body.items[0].content, undefined, 'the copy is not sent back');
    assert.equal(mine.body.nextCursor, null);
    assert.deepEqual((await as('bob', 'get', '/api/routing-reviews?chatId=chat-1')).body.items, []);
    assert.equal((await as('bob', 'get', `/api/routing-reviews/${review.id}`)).status, 404);
    assert.equal((await request(app).get(`/api/routing-reviews/${review.id}`)).status, 401);
  });

  it('lets the person withdraw', async () => {
    const review = await file();
    assert.equal(
      (await as('bob', 'post', `/api/routing-reviews/${review.id}/_withdraw`)).status,
      404,
      'nobody else can withdraw it'
    );
    const res = await as('alice', 'post', `/api/routing-reviews/${review.id}/_withdraw`);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'withdrawn');
    assert.equal(
      (await as('alice', 'post', `/api/routing-reviews/${review.id}/_withdraw`)).status,
      409
    );
  });

  it('refuses people who are not admins on the admin routes', async () => {
    assert.equal((await as('alice', 'get', '/api/admin/routing-reviews')).status, 403);
  });

  it('lists requests without their copy and audits each read of one', async () => {
    const since = new Date().toISOString();
    const review = await file();
    const list = await as('admin', 'get', '/api/admin/routing-reviews');
    assert.equal(list.status, 200);
    assert.equal(list.body.openCount, 1);
    assert.equal(list.body.items[0].content, undefined);
    assert.equal(list.body.items[0].hasContent, true);
    assert.equal(list.body.items[0].modelName, 'Cloud');

    const detail = await as('admin', 'get', `/api/admin/routing-reviews/${review.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.ownRequest, false);
    const marked = detail.body.findings[2];
    assert.equal(marked.content.length, 1);
    assert.equal(marked.content[0].kind, 'iban');
    const { start, end } = marked.content[0];
    assert.equal(detail.body.content.messages[2].content.slice(start, end), IBAN);
    assert.equal(marked.files[0].length, 1);

    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'modelRouting' });
    const read = entries.find(
      entry => entry.action === 'read' && entry.ts >= since && entry.resourceId === review.id
    );
    assert.ok(read, 'the read is audited');
    assert.equal(read.resourceId, review.id);
  });

  it('approves and rejects with a reason from the list, and audits both', async () => {
    const since = new Date().toISOString();
    const review = await file();
    const own = await file(USERS.admin, 'chat-9');
    assert.equal(
      (await as('admin', 'post', `/api/admin/routing-reviews/${own.id}/_approve`)).status,
      403
    );
    const approved = await as(
      'admin',
      'post',
      `/api/admin/routing-reviews/${review.id}/_approve`
    ).send({
      note: 'For this contract only'
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'approved');
    assert.equal(approved.body.note, 'For this contract only');
    assert.equal(Date.parse(approved.body.approvedUntil) - clock.now, 7 * DAY);
    assert.equal(
      (
        await as('admin', 'post', `/api/admin/routing-reviews/${review.id}/_reject`).send({
          rejectReason: 'other'
        })
      ).status,
      409
    );

    const other = await file(USERS.bob);
    assert.equal(
      (
        await as('admin', 'post', `/api/admin/routing-reviews/${other.id}/_reject`).send({
          rejectReason: 'because'
        })
      ).status,
      400
    );
    const rejected = await as(
      'admin',
      'post',
      `/api/admin/routing-reviews/${other.id}/_reject`
    ).send({
      rejectReason: 'use_approved_model'
    });
    assert.equal(rejected.body.status, 'rejected');
    assert.equal(rejected.body.rejectReason, 'use_approved_model');

    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'modelRouting' });
    const decisions = entries.filter(
      entry =>
        entry.action === 'requestDecision' &&
        entry.ts >= since &&
        [review.id, other.id].includes(entry.resourceId)
    );
    assert.equal(decisions.length, 2);
  });

  it('lets an admin download the original of a shared file, audited, while the copy is kept', async () => {
    const since = new Date().toISOString();
    const files = getChatFileRepository();
    const stored = await files.put(
      { type: 'chat', id: 'chat-1' },
      {
        ownerId: 'alice',
        name: 'invoice.pdf',
        mimeType: 'application/pdf',
        text: `Account ${IBAN}`,
        originalBuffer: Buffer.from('%PDF-1.4 original')
      }
    );
    const notShared = await files.put(
      { type: 'chat', id: 'chat-1' },
      {
        ownerId: 'alice',
        name: 'other.txt',
        mimeType: 'text/plain',
        text: 'x',
        originalBuffer: Buffer.from('x')
      }
    );
    const page = await files.put(
      { type: 'chat', id: 'chat-1' },
      {
        ownerId: 'alice',
        name: 'page.html',
        mimeType: 'text/html',
        text: 'Hello',
        originalBuffer: Buffer.from('<script>alert(1)</script>')
      }
    );
    const textOnly = await files.put(
      { type: 'chat', id: 'chat-1' },
      { ownerId: 'alice', name: 'notes.txt', mimeType: 'text/plain', text: 'only text' }
    );
    const chatScope = { type: 'chat', id: 'chat-1' };
    const content = await bindFileVersions(
      frozenContentOf([
        {
          role: 'user',
          content: `Pay ${IBAN}`,
          fileData: [
            { fileId: stored.id, name: 'invoice.pdf', content: `Account ${IBAN}` },
            { fileId: page.id, name: 'page.html', content: 'Hello' },
            { fileId: textOnly.id, name: 'notes.txt', content: 'only text' }
          ]
        }
      ]),
      fileId => files.getDescriptor(chatScope, fileId)
    );
    // Bound to the version shared; a file without a kept original is not offered.
    const sharedFiles = content.messages[0].files;
    assert.match(sharedFiles[0].sha256, /^[0-9a-f]{64}$/);
    assert.equal(sharedFiles[2].fileId, undefined);
    const review = await service.create({
      user: USERS.alice,
      chatId: 'chat-1',
      appId: 'desk',
      modelId: 'cloud',
      level: 'confidential',
      kinds: ['iban'],
      reason: 'Needs the cloud model',
      content
    });
    const url = fileId => `/api/admin/routing-reviews/${review.id}/files/${fileId}`;

    assert.equal((await as('alice', 'get', url(stored.id))).status, 403, 'admins only');
    const download = await as('admin', 'get', url(stored.id)).buffer(true);
    assert.equal(download.status, 200);
    assert.equal(download.body.toString(), '%PDF-1.4 original');
    assert.match(download.headers['content-disposition'], /^attachment;.*filename="invoice\.pdf"/);
    assert.equal(download.headers['x-content-type-options'], 'nosniff');
    assert.equal(download.headers['cache-control'], 'private, no-store');
    assert.equal(download.headers['content-security-policy'], undefined);
    // An active type is sandboxed as well as sent as an attachment.
    const html = await as('admin', 'get', url(page.id)).buffer(true);
    assert.equal(html.status, 200);
    assert.match(html.headers['content-disposition'], /^attachment;.*filename="page\.html"/);
    assert.match(html.headers['content-security-policy'], /sandbox/);
    // A file of the chat the person did not share is not reachable.
    assert.equal((await as('admin', 'get', url(notShared.id))).status, 404);
    assert.equal((await as('admin', 'get', url(textOnly.id))).status, 404);

    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'modelRouting' });
    const reads = entries.filter(
      entry => entry.action === 'read' && entry.ts >= since && entry.details?.fileId === stored.id
    );
    assert.equal(reads.length, 1);

    // The chat replaced the page under the same id: not the version shared.
    await files.put(chatScope, {
      id: page.id,
      ownerId: 'alice',
      name: 'page.html',
      mimeType: 'text/html',
      text: 'Hello again',
      originalBuffer: Buffer.from('<p>newer</p>')
    });
    const changed = await as('admin', 'get', url(page.id));
    assert.equal(changed.status, 410);
    assert.equal(changed.body.code, 'ORIGINAL_DISCARDED');

    // Once the chat dropped the original: 410. Once the copy is gone: 404.
    await files.discardOriginal({ type: 'chat', id: 'chat-1' }, stored.id);
    assert.equal((await as('admin', 'get', url(stored.id))).status, 410);
    await service.withdraw(review.id, USERS.alice);
    assert.equal((await as('admin', 'get', url(stored.id))).status, 404);
  });

  it('tells the requester about the decision, and nobody else', async () => {
    const review = await file();
    const other = await file(USERS.bob);
    await as('admin', 'post', `/api/admin/routing-reviews/${review.id}/_approve`).send({});
    await as('admin', 'post', `/api/admin/routing-reviews/${other.id}/_reject`).send({
      rejectReason: 'other'
    });
    // The notification is written after the answer; wait for it.
    const itemsOf = async userId => {
      for (let i = 0; i < 50; i++) {
        const { items } = await notifications.list(userId);
        if (items.length) return items;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return [];
    };
    const [approved] = await itemsOf('alice');
    assert.equal(approved.kind, 'review.approved');
    assert.deepEqual(approved.params, { modelName: 'Cloud' });
    assert.equal(approved.link, '/apps/desk/c/chat-1');
    const [rejected] = await itemsOf('bob');
    assert.equal(rejected.kind, 'review.rejected');
    assert.deepEqual((await notifications.list('admin')).items, []);
  });
});

describe('reviewer groups (#4515)', () => {
  const withReviewers = () => {
    currentPolicy = modelRoutingConfigSchema.parse({
      ...policy,
      review: {
        ...policy.review,
        reviewers: [
          { name: 'Legal', groups: ['legal'], levels: ['confidential'], apps: ['desk'] },
          { name: 'HR', groups: ['hr'], requesterGroups: ['hr-staff'] }
        ]
      }
    });
  };

  it('refuses unknown levels in a reviewer scope', () => {
    const result = modelRoutingConfigSchema.safeParse({
      ...policy,
      review: { reviewers: [{ groups: ['legal'], levels: ['top-secret'] }] }
    });
    assert.equal(result.success, false);
  });

  it('shows a reviewer only the requests in their scope, and admins all', async () => {
    withReviewers();
    const inLegal = await file(USERS.alice, 'chat-1');
    const fromHr = await file(USERS.hrUser, 'chat-2');
    const otherApp = await service.create({
      user: USERS.bob,
      chatId: 'chat-3',
      appId: 'other',
      modelId: 'cloud',
      level: 'confidential',
      reason: 'Needs it',
      content
    });
    const ids = async user =>
      (await as(user, 'get', '/api/admin/routing-reviews')).body.items.map(item => item.id).sort();
    assert.deepEqual(
      await ids('lena'),
      [inLegal.id, fromHr.id].sort(),
      'legal: desk + confidential'
    );
    assert.deepEqual(await ids('hanna'), [fromHr.id], 'hr: requests of hr-staff');
    assert.deepEqual(
      await ids('admin'),
      [inLegal.id, fromHr.id, otherApp.id].sort(),
      'admins see every request'
    );
    const list = await as('hanna', 'get', '/api/admin/routing-reviews');
    assert.equal(list.body.openCount, 1, 'the count is of the requests they see');
    assert.deepEqual(
      list.body.items[0].requester,
      { id: 'hr-user', name: 'Harald' },
      'the requester groups stay on the server'
    );
    assert.equal(
      (await as('hanna', 'get', `/api/admin/routing-reviews/${inLegal.id}`)).status,
      404,
      'a request outside the scope does not exist for them'
    );
    assert.equal((await as('lena', 'get', `/api/admin/routing-reviews/${inLegal.id}`)).status, 200);
  });

  it('lets a reviewer decide only in their scope', async () => {
    withReviewers();
    const inLegal = await file(USERS.alice, 'chat-1');
    const otherApp = await service.create({
      user: USERS.bob,
      chatId: 'chat-3',
      appId: 'other',
      modelId: 'cloud',
      level: 'confidential',
      reason: 'Needs it',
      content
    });
    assert.equal(
      (await as('lena', 'post', `/api/admin/routing-reviews/${otherApp.id}/_approve`)).status,
      404
    );
    assert.equal((await service.get(otherApp.id)).status, 'open', 'nothing was decided');
    const approved = await as('lena', 'post', `/api/admin/routing-reviews/${inLegal.id}/_approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.decidedBy.id, 'lena');
    const own = await file(USERS.lena, 'chat-4');
    assert.equal(
      (await as('lena', 'post', `/api/admin/routing-reviews/${own.id}/_approve`)).status,
      403,
      'nobody decides their own request'
    );
  });

  it('refuses a rejection outside the scope', async () => {
    withReviewers();
    const otherApp = await service.create({
      user: USERS.bob,
      chatId: 'chat-3',
      appId: 'other',
      modelId: 'cloud',
      level: 'confidential',
      reason: 'Needs it',
      content
    });
    const res = await as('lena', 'post', `/api/admin/routing-reviews/${otherApp.id}/_reject`).send({
      rejectReason: 'other'
    });
    assert.equal(res.status, 404);
    assert.equal((await service.get(otherApp.id)).status, 'open');
  });

  it('checks the scope on the record it decides, not on an earlier read', async () => {
    withReviewers();
    // Lena looked at a confidential request; it was withdrawn and filed again
    // at a level outside her scope before her decision reached the store.
    const seen = await file(USERS.alice, 'chat-1');
    await service.withdraw(seen.id, USERS.alice);
    const refiled = await service.create({
      user: USERS.alice,
      chatId: 'chat-1',
      appId: 'desk',
      modelId: 'cloud',
      level: 'strictly-confidential',
      reason: 'Needs it',
      content
    });
    assert.equal(refiled.id, seen.id, 'same id for the same chat');
    const scopes = reviewerScopesOf(USERS.lena, currentPolicy);
    await assert.rejects(
      service.decide(seen.id, {
        decision: 'approved',
        admin: USERS.lena,
        authorize: review => inReviewerScope(review, scopes)
      }),
      { code: 'REVIEW_NOT_FOUND' }
    );
    assert.equal((await service.get(seen.id)).status, 'open', 'nothing was decided');
    assert.equal(
      (await as('lena', 'post', `/api/admin/routing-reviews/${seen.id}/_approve`)).status,
      404
    );
  });

  it('records whether a decision came from an admin or a reviewer', async () => {
    withReviewers();
    const since = new Date().toISOString();
    const inLegal = await file(USERS.alice, 'chat-1');
    assert.equal(
      (await as('lena', 'post', `/api/admin/routing-reviews/${inLegal.id}/_approve`)).status,
      200
    );
    const other = await file(USERS.bob, 'chat-2');
    assert.equal(
      (await as('admin', 'post', `/api/admin/routing-reviews/${other.id}/_approve`)).status,
      200
    );
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'modelRouting' });
    const decision = id =>
      entries.find(
        entry => entry.action === 'requestDecision' && entry.ts >= since && entry.resourceId === id
      );
    assert.equal(decision(inLegal.id)?.details?.actingAs, 'reviewer');
    assert.equal(decision(other.id)?.details?.actingAs, 'admin');
  });

  it('matches scopes field by field', () => {
    withReviewers();
    const scopes = reviewerScopesOf(USERS.lena, currentPolicy);
    const review = (patch = {}) => ({
      level: 'confidential',
      appId: 'desk',
      requester: { id: 'x', groups: ['users'] },
      ...patch
    });
    assert.equal(reviewerScopesOf(USERS.admin, currentPolicy), ALL_REQUESTS);
    assert.equal(reviewerScopesOf(USERS.alice, currentPolicy), null);
    assert.equal(inReviewerScope(review(), scopes), true);
    assert.equal(inReviewerScope(review({ appId: null }), scopes), false, 'no app, no app match');
    assert.equal(inReviewerScope(review({ level: 'internal' }), scopes), false);
    const hr = reviewerScopesOf(USERS.hanna, currentPolicy);
    assert.equal(
      inReviewerScope(review({ requester: { id: 'old' } }), hr),
      false,
      'an older request without groups matches no requesterGroups'
    );
    assert.equal(
      inReviewerScope(review({ requester: { id: 'x', groups: ['hr-staff'] } }), hr),
      true
    );
    const anything = [{ levels: [], apps: [], requesterGroups: [] }];
    assert.equal(
      inReviewerScope(review({ appId: null, requester: { id: 'old' } }), anything),
      true,
      'an entry with empty fields matches every request'
    );
  });

  it('answers 404 for a file download outside the scope', async () => {
    withReviewers();
    const otherApp = await service.create({
      user: USERS.bob,
      chatId: 'chat-3',
      appId: 'other',
      modelId: 'cloud',
      level: 'confidential',
      reason: 'Needs it',
      content
    });
    assert.equal(
      (await as('lena', 'get', `/api/admin/routing-reviews/${otherApp.id}/files/some-file`)).status,
      404
    );
  });

  it('gives reviewer rights to no one else', async () => {
    withReviewers();
    assert.equal((await as('alice', 'get', '/api/admin/routing-reviews')).status, 403);
    assert.equal((await as('lenaKey', 'get', '/api/admin/routing-reviews')).status, 403);
    assert.equal((await request(app).get('/api/admin/routing-reviews')).status, 401);
    currentPolicy = modelRoutingConfigSchema.parse({
      ...currentPolicy,
      review: { ...currentPolicy.review, enabled: false }
    });
    assert.equal(
      (await as('lena', 'get', '/api/admin/routing-reviews')).status,
      403,
      'requests switched off: reviewers have nothing to review'
    );
  });
});
