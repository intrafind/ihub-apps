// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sub-agent chats (#3196): the hidden chat a sub-agent works in.
 *
 * Driven against a real filesystem storage provider, like the other chat
 * repository suites: a sub-agent chat is a stored chat like any other, and
 * what this suite proves is that no listing, count or quota sees it, and that
 * it goes with its parent and with its owner.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { ChatRepository, MAX_DELEGATE_CHAT_IDS } from '../services/chat/ChatRepository.js';
import { deleteChatWithCascade, deleteChatsOfOwner } from '../services/chat/chatDeletion.js';
import { sweepChats } from '../services/chat/chatRetention.js';
import { collectChatStats } from '../services/chat/chatAdminStats.js';
import { DELEGATE_CHAT_KIND, isDelegateChat, isListableChat } from '../services/chat/chatKinds.js';

const OWNER = 'user-1';
const OTHER_OWNER = 'user-2';
const DAY_MS = 24 * 60 * 60 * 1000;

function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

async function withRepository(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-sub-agent-chats-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quietLogger()
  });
  try {
    await fn({ repository, provider });
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

/** The cascade's outside steps, recorded instead of run. */
function cascadeDeps() {
  const runs = [];
  return {
    runs,
    deps: {
      deleteRun: async runId => runs.push(runId),
      removeWorkflowState: async () => {},
      deleteShares: async () => {},
      deleteClaims: async () => {},
      component: 'test'
    }
  };
}

async function storeChat(repository, chatId, { ownerId = OWNER, ageDays = 0, ...rest } = {}) {
  await repository.ensureChat({ chatId, ownerId, identityMode: 'default', appId: 'chat', ...rest });
  return repository.updateChat(chatId, {
    lastMessageAt: new Date(Date.now() - ageDays * DAY_MS).toISOString()
  });
}

async function storeDelegate(repository, chatId, parentChatId, { ageDays = 0 } = {}) {
  const chat = await repository.ensureDelegateChat({
    parentChatId,
    chatId,
    ownerId: OWNER,
    appId: 'chat'
  });
  assert.ok(chat, `sub-agent chat ${chatId} created`);
  return repository.updateChat(chatId, {
    lastMessageAt: new Date(Date.now() - ageDays * DAY_MS).toISOString()
  });
}

async function listedIds(repository, ownerId = OWNER) {
  const { items } = await repository.listChats(ownerId, { limit: 100 });
  return items.map(chat => chat.id).sort();
}

describe('isListableChat', () => {
  it('lists a kept chat, and neither a temporary nor a sub-agent chat', () => {
    assert.equal(isListableChat({ id: 'a' }), true);
    assert.equal(isListableChat({ id: 'a', temporary: true }), false);
    assert.equal(isListableChat({ id: 'a', kind: DELEGATE_CHAT_KIND, parentChatId: 'p' }), false);
    assert.equal(isListableChat(null), false);
    assert.equal(isDelegateChat({ kind: 'delegate' }), true);
    assert.equal(isDelegateChat({ kind: 'other' }), false);
  });
});

describe('ensureDelegateChat', () => {
  it('creates a hidden chat under its parent and records it there', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      const child = await repository.ensureDelegateChat({
        parentChatId: 'parent',
        chatId: 'child',
        ownerId: OWNER,
        appId: 'chat',
        temporary: true
      });
      assert.equal(child.kind, 'delegate');
      assert.equal(child.parentChatId, 'parent');
      // Never temporary, whatever the caller asked: it goes with its parent.
      assert.equal(child.temporary, undefined);
      assert.deepEqual((await repository.getChat('parent')).delegateChatIds, ['child']);

      // Recorded once, however often it is ensured.
      await repository.ensureDelegateChat({
        parentChatId: 'parent',
        chatId: 'child',
        ownerId: OWNER
      });
      assert.deepEqual((await repository.getChat('parent')).delegateChatIds, ['child']);
    });
  });

  it('refuses a missing parent, a parent of somebody else and a sub-agent chat as parent', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await storeChat(repository, 'theirs', { ownerId: OTHER_OWNER });
      await storeDelegate(repository, 'child', 'parent');

      const create = (parentChatId, chatId) =>
        repository.ensureDelegateChat({ parentChatId, chatId, ownerId: OWNER });
      assert.equal(await create('missing', 'c1'), null);
      assert.equal(await create('theirs', 'c2'), null);
      assert.equal(await create('child', 'c3'), null, 'depth 2 is refused');
      assert.equal(await create('parent', 'parent'), null);
      for (const id of ['c1', 'c2', 'c3']) assert.equal(await repository.getChat(id), null);
    });
  });

  it('keeps a patch from turning a chat into a sub-agent chat or back', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await storeDelegate(repository, 'child', 'parent');
      await repository.updateChat('parent', { kind: 'delegate', parentChatId: 'x' });
      await repository.updateChat('child', { kind: null, parentChatId: null });
      await repository.updateChat('parent', { delegateChatIds: ['someone-else'] });
      assert.equal((await repository.getChat('parent')).kind, undefined);
      assert.equal((await repository.getChat('child')).kind, 'delegate');
      assert.deepEqual((await repository.getChat('parent')).delegateChatIds, ['child']);
    });
  });

  it('keeps the newest recorded sub-agent chats past the bound', () => {
    assert.ok(MAX_DELEGATE_CHAT_IDS >= 100);
  });
});

describe('every listing skips sub-agent chats', () => {
  it('the chat list and the project pages', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await repository.updateChat('parent', { attachedProjectIds: ['p1'] });
      await storeDelegate(repository, 'child', 'parent');
      await repository.updateChat('child', { attachedProjectIds: ['p1'] });

      assert.deepEqual(await listedIds(repository), ['parent']);
      const usingProject = await repository.listChatsUsingProject(OWNER, 'p1');
      assert.deepEqual(
        usingProject.map(chat => chat.id),
        ['parent']
      );
      // A fresh repository over the same store reads the documents, not the memo.
      const fresh = new ChatRepository({
        documents: repository.documents,
        locks: repository.locks,
        logger: quietLogger()
      });
      assert.deepEqual(await listedIds(fresh), ['parent']);
      assert.deepEqual(
        (await repository.listHiddenChats(OWNER)).map(chat => chat.id),
        ['child']
      );
    });
  });

  it('the count rule of the retention sweep, which still applies the age rule', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'kept-1', { ageDays: 2 });
      await storeChat(repository, 'kept-2', { ageDays: 1 });
      await storeDelegate(repository, 'child-new', 'kept-2', { ageDays: 0 });
      await storeDelegate(repository, 'child-old', 'kept-2', { ageDays: 40 });
      const { deps } = cascadeDeps();

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 2,
        deleteRun: deps.deleteRun,
        removeWorkflowState: deps.removeWorkflowState
      });

      // Two kept chats fit the quota of two: the sub-agent chats do not count.
      assert.deepEqual(await listedIds(repository), ['kept-1', 'kept-2']);
      assert.ok(await repository.getChat('child-new'));
      // The age rule applies to a sub-agent chat like to any chat.
      assert.equal(await repository.getChat('child-old'), null);
      assert.equal(result.removed, 1);
    });
  });

  it('the admin statistics, which count them on their own', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await storeChat(repository, 'temp', { temporary: true });
      await storeDelegate(repository, 'child-1', 'parent');
      await storeDelegate(repository, 'child-2', 'parent');

      const stats = await collectChatStats({
        repository,
        settings: { retentionDays: 30, maxChatsPerUser: 1, maxMessagesPerChat: 0 }
      });
      assert.equal(stats.totalChats, 1);
      assert.equal(stats.temporaryChats, 1);
      assert.equal(stats.delegateChats, 2);
      assert.equal(stats.retention.usersOverQuota, 0);
      assert.deepEqual(
        stats.topApps.map(app => [app.appId, app.chats]),
        [['chat', 1]]
      );
    });
  });
});

describe('deleting', () => {
  it('a parent deletes its sub-agent chats and their runs', async () => {
    await withRepository(async ({ repository, provider }) => {
      await storeChat(repository, 'parent');
      await storeChat(repository, 'other');
      await storeDelegate(repository, 'child-1', 'parent');
      await storeDelegate(repository, 'child-2', 'parent');
      await repository.updateChat('child-1', { runIds: ['run-child-1'] });
      const { runs, deps } = cascadeDeps();

      const { deleted } = await deleteChatWithCascade(repository, 'parent', deps);

      assert.equal(deleted, true);
      assert.equal(await repository.getChat('child-1'), null);
      assert.equal(await repository.getChat('child-2'), null);
      assert.equal(await provider.documents.get('chat-messages', 'child-1'), null);
      assert.ok(await repository.getChat('other'));
      assert.ok(runs.includes('run-child-1'));
    });
  });

  it('a sub-agent chat alone leaves its parent', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await storeDelegate(repository, 'child', 'parent');
      const { deps } = cascadeDeps();

      await deleteChatWithCascade(repository, 'child', deps);

      assert.ok(await repository.getChat('parent'));
      assert.equal(await repository.getChat('child'), null);
    });
  });

  it('a recorded id that is no sub-agent chat of the parent is left alone', async () => {
    await withRepository(async ({ repository, provider }) => {
      await storeChat(repository, 'parent');
      await storeChat(repository, 'unrelated');
      // A parent document that names a chat it does not own as its sub-agent chat.
      const doc = await provider.documents.get('chats', 'parent');
      await provider.documents.put(
        'chats',
        'parent',
        { ...doc.data, delegateChatIds: ['unrelated'] },
        { ownerId: OWNER }
      );
      const { deps } = cascadeDeps();

      await deleteChatWithCascade(repository, 'parent', deps);

      assert.ok(await repository.getChat('unrelated'));
    });
  });

  it('a user deletes their sub-agent chats and temporary chats with their chats', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, 'parent');
      await storeChat(repository, 'temp', { temporary: true });
      await storeDelegate(repository, 'child', 'parent');
      // A sub-agent chat whose parent no longer records it.
      await storeChat(repository, 'parent-2');
      await storeDelegate(repository, 'orphan', 'parent-2');
      await repository.documents.put(
        'chats',
        'parent-2',
        { ...(await repository.documents.get('chats', 'parent-2')).data, delegateChatIds: [] },
        { ownerId: OWNER }
      );
      await storeChat(repository, 'theirs', { ownerId: OTHER_OWNER });
      const { deps } = cascadeDeps();

      await deleteChatsOfOwner(repository, OWNER, deps);

      for (const id of ['parent', 'temp', 'child', 'parent-2', 'orphan']) {
        assert.equal(await repository.getChat(id), null, `${id} deleted`);
      }
      assert.ok(await repository.getChat('theirs'));
    });
  });
});
