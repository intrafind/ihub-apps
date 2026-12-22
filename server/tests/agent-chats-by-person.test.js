// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The copy of an agent's chat index keyed by person
 * (`services/agents/agentChats.js`): one person's feed of an agent many
 * people use reads only that person's entries, entries written before the
 * copy existed are copied once, and the copy goes with the chat, the person
 * and the agent.
 *
 * Run: node --test server/tests/agent-chats-by-person.test.js
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const baseDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-agent-chats-person-'));
process.env.CONTENTS_DIR = path.join(baseDir, 'contents');

const { bootstrapStorage, shutdownStorageBootstrap, getStorage, readFacet } =
  await import('../storage/bootstrap.js');
const {
  getAgentChatIndex,
  AGENT_CHATS_NAMESPACE,
  AGENT_CHATS_BY_PERSON_NAMESPACE,
  personPrefix,
  entryKey
} = await import('../services/agents/agentChats.js');

let counter = 0;
function newAgentId() {
  counter += 1;
  return `agt_${String(counter).padStart(32, '0')}`;
}

function documents() {
  return readFacet(getStorage(), 'documents');
}

/** Count the documents a listing reads, and from where. */
function spyOnListings(store) {
  const calls = [];
  const original = store.list.bind(store);
  store.list = async (ns, opts = {}) => {
    calls.push({ ns, ...opts });
    return original(ns, opts);
  };
  return {
    calls,
    restore: () => {
      store.list = original;
    }
  };
}

before(async () => {
  await bootstrapStorage({
    storage: {
      provider: 'filesystem',
      filesystem: { baseDir: path.join(baseDir, 'data'), flushIntervalMs: 25 }
    }
  });
});

after(async () => {
  await shutdownStorageBootstrap();
  await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('agent chats keyed by person', () => {
  it("reads one person's entries by their prefix, once the copy is complete", async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    for (let i = 0; i < 30; i += 1) {
      await index.upsert(agentId, `chat-${i}`, { ownerId: `user-${i % 10}`, title: `T${i}` });
    }
    await index.completePersonIndex(agentId);
    assert.equal(await index.personIndexReady(agentId), true);

    const spy = spyOnListings(documents());
    try {
      const mine = await index.list(agentId, { ownerIds: ['user-3'] });
      assert.deepEqual(mine.map(entry => entry.chatId).sort(), ['chat-13', 'chat-23', 'chat-3']);
      assert.ok(spy.calls.length > 0);
      for (const call of spy.calls) {
        assert.equal(call.ns, AGENT_CHATS_BY_PERSON_NAMESPACE);
        assert.equal(call.prefix, personPrefix(agentId, 'user-3'));
        assert.equal(call.ownerId, undefined, 'an owner filter would read every entry');
      }
    } finally {
      spy.restore();
    }
  });

  it('reads the whole index until the copy is complete, and completes it', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    // An entry from before the copy: written straight into the index.
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'old-chat'),
      { agentId, chatId: 'old-chat', ownerId: 'user-ada', activityAt: '2026-01-01T00:00:00Z' },
      { ownerId: agentId }
    );
    assert.equal(await index.personIndexReady(agentId), false);

    const first = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.deepEqual(
      first.map(entry => entry.chatId),
      ['old-chat']
    );
    // A small index is completed while the list waits.
    assert.equal(await index.personIndexReady(agentId), true);
    const second = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.deepEqual(
      second.map(entry => entry.chatId),
      ['old-chat']
    );
  });

  it('completes the copy of a large index in the background', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    for (let i = 0; i < 1001; i += 1) {
      await documents().put(
        AGENT_CHATS_NAMESPACE,
        entryKey(agentId, `c${String(i).padStart(4, '0')}`),
        { agentId, chatId: `c${i}`, ownerId: `user-${i % 50}` },
        { ownerId: agentId }
      );
    }
    const mine = await index.list(agentId, { ownerIds: ['user-7'] });
    assert.equal(mine.length, 20);
    assert.ok(index.completing.has(agentId), 'the completion runs in the background');
    await index.completing.get(agentId);
    assert.equal(await index.personIndexReady(agentId), true);
    assert.equal((await index.list(agentId, { ownerIds: ['user-7'] })).length, 20);
  });

  it('never replaces a newer copy with what the completion read before', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'New title' });
    // What a completion read before that write.
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { agentId, chatId: 'chat-1', ownerId: 'user-ada', title: 'Old title' },
      { ownerId: agentId }
    );
    await index.completePersonIndex(agentId);
    const [entry] = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.equal(entry.title, 'New title');
  });

  it('moves the copy when the owner of a chat changes, and drops it with the chat', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-grace' });
    await index.completePersonIndex(agentId);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-ada'] }), []);
    assert.equal((await index.list(agentId, { ownerIds: ['user-grace'] })).length, 1);

    assert.equal(await index.remove(agentId, 'chat-1'), true);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-grace'] }), []);
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
      prefix: personPrefix(agentId, 'user-grace')
    });
    assert.equal(left.items.length, 0);
  });

  it("removes a person's copies whose entry is gone, and every copy with the agent", async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-ada', { ownerId: 'user-ada' });
    await index.upsert(agentId, 'chat-grace', { ownerId: 'user-grace' });
    await index.completePersonIndex(agentId);
    // The entry went, its copy stayed (a crash in between).
    await documents().delete(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-ada'));

    assert.equal(await index.removeOfPersons(agentId, ['user-ada']), 1);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-ada'] }), []);
    assert.equal((await index.list(agentId, { ownerIds: ['user-grace'] })).length, 1);

    await index.removeAgent(agentId);
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, { ownerId: agentId });
    assert.equal(left.items.length, 0, 'no copy and no completion note is left');
  });

  it('lists no entry of another agent whose key shares the prefix', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    await index.completePersonIndex(agentId);
    // A document put by hand under the prefix that names another agent.
    await documents().put(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      `${personPrefix(agentId, 'user-ada')}forged`,
      { agentId: newAgentId(), chatId: 'forged', ownerId: 'user-ada' },
      { ownerId: agentId }
    );
    const mine = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.deepEqual(
      mine.map(entry => entry.chatId),
      ['chat-1']
    );
  });
});

describe('agent chats keyed by person: keys', () => {
  it('keeps every key within the 100 characters of the store', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    // The index itself holds a chat id of up to 62 characters.
    const longChatId = `chat-${'x'.repeat(55)}`;
    await index.upsert(agentId, longChatId, { ownerId: `${'someone@example.org'.repeat(5)}` });
    await index.completePersonIndex(agentId);
    const [entry] = await index.list(agentId, { ownerIds: ['someone@example.org'.repeat(5)] });
    assert.equal(entry.chatId, longChatId);
    assert.equal(await index.remove(agentId, longChatId), true);
  });
});
