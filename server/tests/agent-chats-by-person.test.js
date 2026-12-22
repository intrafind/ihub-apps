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
  entryKey,
  AgentChatIndex
} = await import('../services/agents/agentChats.js');

let counter = 0;
function newAgentId() {
  counter += 1;
  return `agt_${String(counter).padStart(32, '0')}`;
}

/** Wait for the completion a list started in the background, if any. */
async function settled(index, agentId) {
  await index.completing.get(agentId);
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
    // The list does not wait: the copy is completed in the background.
    await settled(index, agentId);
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
      const chatId = `c${String(i).padStart(4, '0')}`;
      await documents().put(
        AGENT_CHATS_NAMESPACE,
        entryKey(agentId, chatId),
        { agentId, chatId, ownerId: `user-${i % 50}` },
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

  it('makes a copy equal to the entry again, and keeps a newer copy written meanwhile', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'Old title' });
    // The entry changed without its copy (a copy write that failed).
    const current = (await documents().get(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-1')))
      .data;
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { ...current, title: 'Fixed title' },
      { ownerId: agentId }
    );
    await index.completePersonIndex(agentId);
    let [entry] = await index.listOfPersons(agentId, ['user-ada']);
    assert.equal(entry.title, 'Fixed title');

    // A write of the chat lands while the completion writes the copy: the
    // completion's write gives way.
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { ...current, title: 'Stale title' },
      { ownerId: agentId }
    );
    const store = documents();
    const put = store.put.bind(store);
    let raced = false;
    store.put = async (ns, key, data, opts = {}) => {
      if (!raced && ns === AGENT_CHATS_BY_PERSON_NAMESPACE && opts.etag !== undefined) {
        raced = true;
        await index.upsert(agentId, 'chat-1', { title: 'New title' });
      }
      return put(ns, key, data, opts);
    };
    try {
      await index.completePersonIndex(agentId);
    } finally {
      store.put = put;
    }
    assert.ok(raced);
    [entry] = await index.listOfPersons(agentId, ['user-ada']);
    assert.equal(entry.title, 'New title');
  });

  it('never writes an entry it read before a newer copy', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'Old title' });
    const current = (await documents().get(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-1')))
      .data;
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { ...current, title: 'Stale title' },
      { ownerId: agentId }
    );
    // A write of the chat lands after the completion read the entry and
    // before it reads the copy.
    const store = documents();
    const get = store.get.bind(store);
    let raced = false;
    store.get = async (ns, key) => {
      if (!raced && ns === AGENT_CHATS_BY_PERSON_NAMESPACE && !key.endsWith('__ready')) {
        raced = true;
        await index.upsert(agentId, 'chat-1', { title: 'New title' });
      }
      return get(ns, key);
    };
    try {
      await index.completePersonIndex(agentId);
    } finally {
      store.get = get;
    }
    assert.ok(raced);
    const [entry] = await index.listOfPersons(agentId, ['user-ada']);
    assert.equal(entry.title, 'New title');
  });

  it('distrusts the copy when neither it nor the note could be written', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'Old title' });
    await index.completePersonIndex(agentId);
    const store = documents();
    const put = store.put.bind(store);
    store.put = async (ns, key, data, opts = {}) => {
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE) throw new Error('disk full');
      return put(ns, key, data, opts);
    };
    try {
      await index.upsert(agentId, 'chat-1', { title: 'New title' });
      // Storage still fails: the index is read.
      assert.equal(await index.personIndexReady(agentId), false);
    } finally {
      store.put = put;
    }
    // Storage is back: the note is reset, and the next list reconciles.
    assert.equal(await index.personIndexReady(agentId), false);
    const [entry] = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.equal(entry.title, 'New title');
    await settled(index, agentId);
    assert.equal(await index.personIndexReady(agentId), true);
    assert.equal((await index.listOfPersons(agentId, ['user-ada']))[0].title, 'New title');
  });

  it('does not bring back the copy of an entry removed while it is written', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { agentId, chatId: 'chat-1', ownerId: 'user-ada' },
      { ownerId: agentId }
    );
    const store = documents();
    const put = store.put.bind(store);
    store.put = async (ns, key, data, opts = {}) => {
      const written = await put(ns, key, data, opts);
      // The chat is deleted (copy, then entry) between the completion's read
      // of the entry and its copy landing.
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE && opts.etag === null && data?.chatId) {
        await store.delete(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-1'));
      }
      return written;
    };
    try {
      await index.completePersonIndex(agentId);
    } finally {
      store.put = put;
    }
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
      prefix: personPrefix(agentId, 'user-ada')
    });
    assert.equal(left.items.length, 0);
  });

  it('removes the copy a write of the chat leaves after the chat was removed', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    await index.completePersonIndex(agentId);
    const store = documents();
    const put = store.put.bind(store);
    let raced = false;
    store.put = async (ns, key, data, opts = {}) => {
      // The removal runs between the write of the entry and of its copy.
      if (!raced && ns === AGENT_CHATS_BY_PERSON_NAMESPACE && data?.chatId) {
        raced = true;
        await index.remove(agentId, 'chat-1');
      }
      return put(ns, key, data, opts);
    };
    try {
      await index.upsert(agentId, 'chat-1', { title: 'Late' });
    } finally {
      store.put = put;
    }
    assert.ok(raced);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-ada'] }), []);
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
      prefix: personPrefix(agentId, 'user-ada')
    });
    assert.equal(left.items.length, 0);
  });

  it('distrusts the copy when the read after a completion write fails', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'Old title' });
    await index.completePersonIndex(agentId);
    // The entry changed without its copy, so the completion writes the copy.
    const current = (await documents().get(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-1')))
      .data;
    await documents().put(
      AGENT_CHATS_NAMESPACE,
      entryKey(agentId, 'chat-1'),
      { ...current, title: 'New title' },
      { ownerId: agentId }
    );
    const store = documents();
    const get = store.get.bind(store);
    const put = store.put.bind(store);
    let written = false;
    store.put = async (ns, key, data, opts = {}) => {
      const doc = await put(ns, key, data, opts);
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE && data?.chatId) {
        written = true;
        // The chat is removed right after the copy landed.
        await store.delete(AGENT_CHATS_NAMESPACE, entryKey(agentId, 'chat-1'));
      }
      return doc;
    };
    store.get = async (ns, key) => {
      if (written && ns === AGENT_CHATS_NAMESPACE) throw new Error('read failed');
      return get(ns, key);
    };
    try {
      await assert.rejects(index.completePersonIndex(agentId), /read failed/);
    } finally {
      store.get = get;
      store.put = put;
    }
    assert.equal(await index.personIndexReady(agentId), false);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-ada'] }), []);
    await settled(index, agentId);
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
      prefix: personPrefix(agentId, 'user-ada')
    });
    assert.equal(left.items.length, 0, 'the next completion removed the copy');
  });

  it('lets a failed copy write fail nothing, and reads the index until it is reconciled', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada', title: 'Old title' });
    await index.completePersonIndex(agentId);
    const store = documents();
    const put = store.put.bind(store);
    store.put = async (ns, key, data, opts = {}) => {
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE && data?.chatId) throw new Error('disk full');
      return put(ns, key, data, opts);
    };
    try {
      const written = await index.upsert(agentId, 'chat-1', { title: 'New title' });
      assert.equal(written.title, 'New title');
    } finally {
      store.put = put;
    }
    assert.equal(await index.personIndexReady(agentId), false);
    const [entry] = await index.list(agentId, { ownerIds: ['user-ada'] });
    assert.equal(entry.title, 'New title');
    // The list started the reconciliation of the copy.
    await settled(index, agentId);
    assert.equal(await index.personIndexReady(agentId), true);
    assert.equal((await index.listOfPersons(agentId, ['user-ada']))[0].title, 'New title');
  });

  it('removes the entry when its copy cannot be removed, and drops the copy later', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    await index.completePersonIndex(agentId);
    const store = documents();
    const remove = store.delete.bind(store);
    store.delete = async (ns, key, opts) => {
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE) throw new Error('disk full');
      return remove(ns, key, opts);
    };
    try {
      assert.equal(await index.remove(agentId, 'chat-1'), true);
    } finally {
      store.delete = remove;
    }
    assert.equal(await index.get(agentId, 'chat-1'), null);
    assert.equal(await index.personIndexReady(agentId), false);
    assert.deepEqual(await index.list(agentId, { ownerIds: ['user-ada'] }), []);
    await settled(index, agentId);
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, {
      prefix: personPrefix(agentId, 'user-ada')
    });
    assert.equal(left.items.length, 0, 'the completion removed the copy without an entry');
  });

  it('leaves the copy marked incomplete after a copy failure or an unreadable document', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    const store = documents();
    const list = store.list.bind(store);
    // A copy fails while the completion runs.
    store.list = async (ns, opts) => {
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE) await index.copyFailed(agentId, new Error('x'));
      return list(ns, opts);
    };
    try {
      assert.equal((await index.completePersonIndex(agentId)).complete, false);
    } finally {
      store.list = list;
    }
    assert.equal(await index.personIndexReady(agentId), false);

    // A document of the index is unreadable.
    store.list = async (ns, opts) => ({ ...(await list(ns, opts)), skipped: 1 });
    try {
      assert.equal((await index.completePersonIndex(agentId)).complete, false);
    } finally {
      store.list = list;
    }
    assert.equal(await index.personIndexReady(agentId), false);
    assert.equal((await index.completePersonIndex(agentId)).complete, true);
    assert.equal(await index.personIndexReady(agentId), true);
  });

  it('never waits for the completion, and runs one at a time per agent', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    const complete = index.completePersonIndex;
    let started = 0;
    let fail;
    index.completePersonIndex = () => {
      started += 1;
      return new Promise((resolve, reject) => {
        fail = () => reject(new Error('disk full'));
      });
    };
    try {
      // Two lists at once: both return while the completion still runs.
      const [first, second] = await Promise.all([
        index.list(agentId, { ownerIds: ['user-ada'] }),
        index.list(agentId, { ownerIds: ['user-ada'] })
      ]);
      assert.deepEqual(
        first.map(entry => entry.chatId),
        ['chat-1']
      );
      assert.deepEqual(second, first);
      assert.equal(started, 1);
      // A failed completion fails nothing.
      fail();
      await settled(index, agentId);
      assert.equal(index.completing.has(agentId), false);
    } finally {
      index.completePersonIndex = complete;
    }
  });

  it('distrusts the copy on every index of the store after a failure on one of them', async () => {
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-1', { ownerId: 'user-ada' });
    await index.completePersonIndex(agentId);
    const store = documents();
    const put = store.put.bind(store);
    store.put = async (ns, key, data, opts = {}) => {
      if (ns === AGENT_CHATS_BY_PERSON_NAMESPACE) throw new Error('disk full');
      return put(ns, key, data, opts);
    };
    try {
      // The chat repository builds an index of its own on the same store.
      await new AgentChatIndex({ documents: store }).copyFailed(agentId, new Error('disk full'));
      assert.equal(await index.personIndexReady(agentId), false);
    } finally {
      store.put = put;
    }
  });

  it('labels a completion by its outcome only, from a closed set', async () => {
    const { METRIC_LABEL_KEYS, AGENT_CHAT_INDEX_OUTCOMES } =
      await import('../telemetry/metrics.js');
    assert.ok(METRIC_LABEL_KEYS.includes('ihub.agent_chat_index.outcome'));
    assert.deepEqual(AGENT_CHAT_INDEX_OUTCOMES, ['completed', 'incomplete', 'failed', 'other']);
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

  it('sweeps the copies and the note when the agent is deleted', async () => {
    const { deleteAgentWithData } = await import('../services/agents/agentDeletion.js');
    const index = getAgentChatIndex();
    const agentId = newAgentId();
    await index.upsert(agentId, 'chat-ada', { ownerId: 'user-ada' });
    await index.completePersonIndex(agentId);
    // A copy whose entry is gone already.
    await documents().put(
      AGENT_CHATS_BY_PERSON_NAMESPACE,
      `${personPrefix(agentId, 'user-grace')}orphan`,
      { agentId, chatId: 'orphan', ownerId: 'user-grace' },
      { ownerId: agentId }
    );
    await deleteAgentWithData(
      { id: agentId },
      {
        repository: { delete: async () => true },
        memoryStore: { remove: async () => {} },
        textIndex: { removeAgent: async () => {} }
      }
    );
    const left = await documents().list(AGENT_CHATS_BY_PERSON_NAMESPACE, { ownerId: agentId });
    assert.equal(left.items.length, 0);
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
