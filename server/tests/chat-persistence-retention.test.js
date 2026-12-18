// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `chatRetention` — the two rules that keep durable chats from growing without
 * bound — driven against a real `ChatRepository` over a real filesystem
 * storage provider.
 *
 * Both rules delete data, so both are tested from the store's point of view:
 * what survives the sweep is read back out of it, not inferred from the
 * returned count. The disable-at-zero behaviour gets the same treatment,
 * because a retention rule that silently switches itself on is the kind of bug
 * whose blast radius is "every chat the installation ever had".
 *
 * The ledger cascade is observed through the injectable `deleteRun`: the
 * sweep's job is to call it once per run the chat recorded, and what `RunLog`
 * then does with the run has its own tests.
 *
 * Contract: `CHAT_PERSISTENCE_CONTRACT.md` §10 and §12.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { ChatRepository } from '../services/chat/ChatRepository.js';
import {
  chatDeletesAt,
  ownerSweepPolicy,
  retentionForUser,
  startChatRetentionSweep,
  sweepChats
} from '../services/chat/chatRetention.js';
import { ChatEvidenceRepository, sha256Hex } from '../services/chat/ChatEvidenceRepository.js';
import {
  CHAT_RUN_CLAIMS_NAMESPACE,
  ChatRunClaims,
  setChatRunClaimsForTests
} from '../services/chat/chatRunClaim.js';

const OWNER = 'user-1';
const OTHER_OWNER = 'user-2';

/** One day in milliseconds — the unit `retentionDays` is expressed in. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** Poll interval while waiting for the background sweep to do something. */
const POLL_MS = 10;

/**
 * Give-up budget for those waits. A sweep over a handful of chats is instant, and
 * `waitFor` returns the moment its condition holds, so a generous budget costs a
 * passing run nothing. 2 s was too tight for a shared CI runner, where a
 * stall of the event loop between two tests timed out the first tick once.
 */
const WAIT_BUDGET_MS = 15_000;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A logger that swallows what it is given.
 *
 * @returns {Object}
 */
function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

/**
 * Wait until `check()` resolves truthy, polling rather than sleeping a fixed
 * amount so a slow filesystem does not turn into a flaky test.
 *
 * @param {() => Promise<unknown>|unknown} check - Condition to poll.
 * @param {string} what - Description used in the failure message.
 * @returns {Promise<void>}
 */
async function waitFor(check, what) {
  const deadline = Date.now() + WAIT_BUDGET_MS;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(POLL_MS);
  }
}

/**
 * Run `fn` with a repository over a scratch directory of its own.
 *
 * @param {(ctx: {repository: ChatRepository, provider: Object}) => Promise<void>} fn - Test body.
 * @returns {Promise<void>}
 */
async function withRepository(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-chat-retention-'));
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

/**
 * Store a chat whose last activity is `ageDays` in the past.
 *
 * Ages are relative to the wall clock rather than to an injected one, so the
 * test says nothing about how the sweep reads the time.
 *
 * @param {ChatRepository} repository - Repository under test.
 * @param {Object} options
 * @param {string} options.chatId - Chat id.
 * @param {string|null} options.ownerId - Owning principal, or null for an
 *   unowned chat.
 * @param {number} options.ageDays - How long ago the chat last saw a message.
 * @param {string[]} [options.runIds] - Ledger runs the chat recorded.
 * @returns {Promise<Object>} The stored chat.
 */
async function storeChat(repository, { chatId, ownerId, ageDays, runIds = [], temporary = false }) {
  await repository.ensureChat({
    chatId,
    ownerId,
    identityMode: 'default',
    appId: 'chat',
    temporary
  });
  await repository.appendMessage(chatId, { role: 'user', content: `body of ${chatId}` });
  return repository.updateChat(chatId, {
    lastMessageAt: new Date(Date.now() - ageDays * DAY_MS).toISOString(),
    runIds
  });
}

/**
 * Store a chat document with no owner.
 *
 * `ensureChat` refuses to create one — every chat the server writes belongs to
 * a run principal — but the sweep still has to reason about one, because a
 * document written by an older build or one whose owner index was lost looks
 * exactly like this. It is written straight through the document store for
 * that reason.
 *
 * @param {Object} provider - Storage provider under test.
 * @param {Object} options
 * @param {string} options.chatId - Chat id.
 * @param {number} options.ageDays - How long ago the chat last saw a message.
 * @returns {Promise<void>}
 */
async function storeUnownedChat(provider, { chatId, ageDays }) {
  const at = new Date(Date.now() - ageDays * DAY_MS).toISOString();
  await provider.documents.put(
    'chats',
    chatId,
    {
      id: chatId,
      ownerId: null,
      identityMode: 'default',
      appId: 'chat',
      title: chatId,
      createdAt: at,
      lastMessageAt: at,
      messageCount: 0,
      activeRunId: null,
      hasUnseenActivity: false,
      status: 'active',
      runIds: []
    },
    { ownerId: null }
  );
}

/**
 * A `deleteRun` that records what it was asked to cascade into.
 *
 * @returns {{calls: string[], deleteRun: (runId: string) => Promise<void>}}
 */
function recordingCascade() {
  const calls = [];
  return {
    calls,
    deleteRun: async runId => {
      calls.push(runId);
    }
  };
}

/**
 * Ids of the chats still stored for an owner.
 *
 * @param {ChatRepository} repository - Repository under test.
 * @param {string} ownerId - Owning principal.
 * @returns {Promise<string[]>} Ids, sorted for comparison.
 */
async function survivingIds(repository, ownerId) {
  const { items } = await repository.listChats(ownerId, { limit: 100 });
  return items.map(chat => chat.id).sort();
}

describe('sweepChats: the age rule', () => {
  it('removes a chat whose last message is older than retentionDays', async () => {
    await withRepository(async ({ repository, provider }) => {
      await storeChat(repository, { chatId: 'chat-old', ownerId: OWNER, ageDays: 40 });
      await storeChat(repository, { chatId: 'chat-fresh', ownerId: OWNER, ageDays: 1 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 1);
      assert.equal(await repository.getChat('chat-old'), null);
      assert.ok(await repository.getChat('chat-fresh'));
      // The transcript goes with the chat; an orphan transcript is a leak.
      assert.equal(await provider.documents.get('chat-messages', 'chat-old'), null);
      assert.ok(await provider.documents.get('chat-messages', 'chat-fresh'));
    });
  });

  it('cancels the events that wait for a chat before it removes the chat', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-old-events', ownerId: OWNER, ageDays: 40 });
      const order = [];
      const cascade = recordingCascade();
      await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun,
        cancelEvents: async chatId => {
          order.push(['cancel', chatId, Boolean(await repository.getChat(chatId))]);
        }
      });
      assert.deepEqual(order, [['cancel', 'chat-old-events', true]], 'cancelled while it existed');
      assert.equal(await repository.getChat('chat-old-events'), null);
    });
  });

  it('keeps a chat exactly at the boundary and drops the one past it', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-inside', ownerId: OWNER, ageDays: 29.5 });
      await storeChat(repository, { chatId: 'chat-outside', ownerId: OWNER, ageDays: 30.5 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 1);
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-inside']);
    });
  });

  it('applies to every owner, and to chats with no owner at all', async () => {
    await withRepository(async ({ repository, provider }) => {
      await storeChat(repository, { chatId: 'chat-mine', ownerId: OWNER, ageDays: 40 });
      await storeChat(repository, { chatId: 'chat-theirs', ownerId: OTHER_OWNER, ageDays: 40 });
      await storeChat(repository, { chatId: 'chat-fresh', ownerId: OTHER_OWNER, ageDays: 1 });
      await storeUnownedChat(provider, { chatId: 'chat-orphan', ageDays: 40 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 3);
      assert.deepEqual(await survivingIds(repository, OWNER), []);
      assert.deepEqual(await survivingIds(repository, OTHER_OWNER), ['chat-fresh']);
      assert.equal(await repository.getChat('chat-orphan'), null);
    });
  });
});

describe('sweepChats: a chat whose run is resumed after a restart', () => {
  it('is kept while its job waits to be picked up or runs, and goes once the job ended', async () => {
    await withRepository(async ({ repository }) => {
      // A scheduled run's chat: no chat run claim, only the job of the run.
      await storeChat(repository, { chatId: 'chat-sched', ownerId: OWNER, ageDays: 40 });
      await repository.updateChat('chat-sched', {
        activeRunId: 'chat-ledger-run-1',
        origin: { createdVia: 'scheduled-task', taskId: 'task-1', runId: 'run-1' }
      });
      let state = 'queued';
      const reads = [];
      const readJob = async runId => {
        reads.push(runId);
        return runId === 'task-1.run-1' ? { runId, state, latest: { state: 'released' } } : null;
      };
      const sweep = () =>
        sweepChats({
          repository,
          retentionDays: 30,
          maxChatsPerUser: 0,
          deleteRun: async () => {},
          readJob
        });

      assert.equal((await sweep()).removed, 0, 'put back, waiting for its pickup');
      assert.ok(reads.includes('task-1.run-1'), 'the job of the scheduled run was asked');
      state = 'running';
      assert.equal((await sweep()).removed, 0, 'picked up and running');
      assert.ok(await repository.getChat('chat-sched'));

      state = 'done';
      assert.equal((await sweep()).removed, 1);
      assert.equal(await repository.getChat('chat-sched'), null);
    });
  });

  it('is kept by the count rule while its job is not final', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-older', ownerId: OWNER, ageDays: 3 });
      await storeChat(repository, { chatId: 'chat-newer', ownerId: OWNER, ageDays: 1 });
      await repository.updateChat('chat-older', { activeRunId: 'chat-job-run-1' });
      let state = 'running';
      const readJob = async runId =>
        runId === 'chat-job-run-1' ? { runId, state, latest: { state } } : null;
      const sweep = () =>
        sweepChats({
          repository,
          retentionDays: 0,
          maxChatsPerUser: 1,
          deleteRun: async () => {},
          readJob
        });
      assert.equal((await sweep()).removed, 0);
      state = 'failed';
      assert.equal((await sweep()).removed, 1);
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-newer']);
    });
  });
});

describe('sweepChats: a chat its run claim holds', () => {
  /**
   * The claims of two processes over the provider: the creator of a claim, and
   * the reader the sweep runs in (which never created it and is told no
   * process ended, so the claim holds until it is ended).
   */
  function claimsOver(provider) {
    const options = {
      documents: provider.documents,
      readJob: async () => null,
      groundOf: async () => null
    };
    const creator = new ChatRunClaims({ ...options, workerId: 'bootq:0:9101' });
    const reader = new ChatRunClaims({ ...options, workerId: 'bootq:1:9102' });
    setChatRunClaimsForTests(reader);
    return { creator, reader };
  }

  const claimedChat = async (creator, chatId, runId) =>
    assert.equal((await creator.claim({ chatId, runId, ownerId: OWNER })).ok, true);

  it('is kept by the age rule while the claim holds, also before the question set activeRunId', async () => {
    await withRepository(async ({ repository, provider }) => {
      const { creator } = claimsOver(provider);
      try {
        // A post claimed the old chat and is still preparing its turn: no
        // activeRunId yet, only the claim says the chat is in use.
        await storeChat(repository, { chatId: 'chat-old', ownerId: OWNER, ageDays: 40 });
        assert.equal((await repository.getChat('chat-old')).activeRunId, null);
        await claimedChat(creator, 'chat-old', 'chat-run-1');
        const sweep = () =>
          sweepChats({
            repository,
            retentionDays: 30,
            maxChatsPerUser: 0,
            deleteRun: async () => {}
          });

        assert.equal((await sweep()).removed, 0);
        assert.ok(await repository.getChat('chat-old'));

        // The run ended: the chat goes, and its claims with it.
        await creator.end('chat-old', 'chat-run-1');
        assert.equal((await sweep()).removed, 1);
        assert.equal(await repository.getChat('chat-old'), null);
        const left = await provider.documents.list(CHAT_RUN_CLAIMS_NAMESPACE, {
          prefix: 'chat-old__',
          limit: 10
        });
        assert.deepEqual(left.items, []);
      } finally {
        setChatRunClaimsForTests(null);
      }
    });
  });

  it('is kept by the count rule while the claim holds', async () => {
    await withRepository(async ({ repository, provider }) => {
      const { creator } = claimsOver(provider);
      try {
        await storeChat(repository, { chatId: 'chat-older', ownerId: OWNER, ageDays: 3 });
        await storeChat(repository, { chatId: 'chat-newer', ownerId: OWNER, ageDays: 1 });
        await claimedChat(creator, 'chat-older', 'chat-run-2');
        const sweep = () =>
          sweepChats({
            repository,
            retentionDays: 0,
            maxChatsPerUser: 1,
            deleteRun: async () => {}
          });

        assert.equal((await sweep()).removed, 0);
        assert.deepEqual(await survivingIds(repository, OWNER), ['chat-newer', 'chat-older']);

        await creator.end('chat-older', 'chat-run-2');
        assert.equal((await sweep()).removed, 1);
        assert.deepEqual(await survivingIds(repository, OWNER), ['chat-newer']);
      } finally {
        setChatRunClaimsForTests(null);
      }
    });
  });
});

describe('sweepChats: the count rule', () => {
  it('keeps the most recent maxChatsPerUser per owner and drops the rest', async () => {
    await withRepository(async ({ repository }) => {
      for (let index = 0; index < 5; index += 1) {
        await storeChat(repository, {
          chatId: `chat-mine-${index}`,
          ownerId: OWNER,
          ageDays: index
        });
      }
      await storeChat(repository, { chatId: 'chat-theirs-0', ownerId: OTHER_OWNER, ageDays: 9 });
      await storeChat(repository, { chatId: 'chat-theirs-1', ownerId: OTHER_OWNER, ageDays: 10 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 3,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 2);
      assert.deepEqual(await survivingIds(repository, OWNER), [
        'chat-mine-0',
        'chat-mine-1',
        'chat-mine-2'
      ]);
      assert.deepEqual(
        await survivingIds(repository, OTHER_OWNER),
        ['chat-theirs-0', 'chat-theirs-1'],
        'an owner under the cap is untouched'
      );
    });
  });

  it('counts only what survived the age rule', async () => {
    await withRepository(async ({ repository }) => {
      // Two ancient chats go on age; of the three that remain the cap keeps two.
      await storeChat(repository, { chatId: 'chat-a', ownerId: OWNER, ageDays: 100 });
      await storeChat(repository, { chatId: 'chat-b', ownerId: OWNER, ageDays: 99 });
      await storeChat(repository, { chatId: 'chat-c', ownerId: OWNER, ageDays: 3 });
      await storeChat(repository, { chatId: 'chat-d', ownerId: OWNER, ageDays: 2 });
      await storeChat(repository, { chatId: 'chat-e', ownerId: OWNER, ageDays: 1 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 2,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 3);
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-d', 'chat-e']);
    });
  });

  it("never counts an unowned chat against anybody's quota", async () => {
    await withRepository(async ({ repository, provider }) => {
      await storeChat(repository, { chatId: 'chat-mine-0', ownerId: OWNER, ageDays: 1 });
      await storeUnownedChat(provider, { chatId: 'chat-orphan-0', ageDays: 2 });
      await storeUnownedChat(provider, { chatId: 'chat-orphan-1', ageDays: 3 });
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 1,
        deleteRun: cascade.deleteRun
      });

      assert.equal(result.removed, 0);
      assert.ok(await repository.getChat('chat-orphan-0'));
      assert.ok(await repository.getChat('chat-orphan-1'));
    });
  });
});

describe('sweepChats: the rules switch off at zero', () => {
  it('retentionDays <= 0 keeps chats forever', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 3650 });
      const cascade = recordingCascade();

      for (const retentionDays of [0, -1]) {
        const result = await sweepChats({
          repository,
          retentionDays,
          // The count rule stays on, so this proves the age rule alone is off
          // rather than the whole sweep being skipped.
          maxChatsPerUser: 50,
          deleteRun: cascade.deleteRun
        });
        assert.equal(result.removed, 0, `retentionDays=${retentionDays} must delete nothing`);
        assert.ok(await repository.getChat('chat-ancient'));
      }
      assert.deepEqual(cascade.calls, []);
    });
  });

  it('maxChatsPerUser <= 0 puts no cap on an owner', async () => {
    await withRepository(async ({ repository }) => {
      for (let index = 0; index < 4; index += 1) {
        await storeChat(repository, { chatId: `chat-${index}`, ownerId: OWNER, ageDays: index });
      }
      const cascade = recordingCascade();

      for (const maxChatsPerUser of [0, -5]) {
        const result = await sweepChats({
          repository,
          // The age rule stays on but nothing is old enough to trip it.
          retentionDays: 3650,
          maxChatsPerUser,
          deleteRun: cascade.deleteRun
        });
        assert.equal(result.removed, 0, `maxChatsPerUser=${maxChatsPerUser} must delete nothing`);
      }
      assert.equal((await survivingIds(repository, OWNER)).length, 4);
    });
  });

  it('both rules off removes nothing, however old and however many', async () => {
    await withRepository(async ({ repository }) => {
      for (let index = 0; index < 3; index += 1) {
        await storeChat(repository, {
          chatId: `chat-${index}`,
          ownerId: OWNER,
          ageDays: 500 + index
        });
      }
      const cascade = recordingCascade();

      const result = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun
      });

      assert.deepEqual(result, { removed: 0 });
      assert.equal((await survivingIds(repository, OWNER)).length, 3);
      assert.deepEqual(cascade.calls, []);
    });
  });
});

describe('sweepChats: the ledger cascade', () => {
  it('deletes every run the removed chat recorded, once each', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'chat-old',
        ownerId: OWNER,
        ageDays: 40,
        runIds: ['run-a', 'run-b']
      });
      await storeChat(repository, {
        chatId: 'chat-fresh',
        ownerId: OWNER,
        ageDays: 1,
        runIds: ['run-keep']
      });
      const cascade = recordingCascade();

      await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: cascade.deleteRun
      });

      assert.deepEqual([...cascade.calls].sort(), ['run-a', 'run-b']);
      assert.equal(cascade.calls.includes('run-keep'), false);
    });
  });

  it('one stubborn run does not strand the rest of the sweep', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'chat-a',
        ownerId: OWNER,
        ageDays: 40,
        runIds: ['run-broken']
      });
      await storeChat(repository, {
        chatId: 'chat-b',
        ownerId: OWNER,
        ageDays: 41,
        runIds: ['run-fine']
      });
      const seen = [];

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 0,
        deleteRun: async runId => {
          seen.push(runId);
          if (runId === 'run-broken') throw new Error('ledger unavailable');
        }
      });

      assert.equal(result.removed, 2, 'both chats are still removed');
      assert.deepEqual([...seen].sort(), ['run-broken', 'run-fine']);
      assert.deepEqual(await survivingIds(repository, OWNER), []);
    });
  });
});

describe('sweepChats: nothing to sweep', () => {
  it('is a no-op when storage is unavailable', async () => {
    const repository = new ChatRepository({ logger: quietLogger() });
    const cascade = recordingCascade();

    assert.deepEqual(
      await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 10,
        deleteRun: cascade.deleteRun
      }),
      { removed: 0 }
    );
    assert.deepEqual(await sweepChats({}), { removed: 0 });
  });

  it('is a no-op on an empty store', async () => {
    await withRepository(async ({ repository }) => {
      const cascade = recordingCascade();

      assert.deepEqual(
        await sweepChats({
          repository,
          retentionDays: 30,
          maxChatsPerUser: 10,
          deleteRun: cascade.deleteRun
        }),
        { removed: 0 }
      );
    });
  });
});

/**
 * The two halves of the persistence predicate that are not the platform config.
 *
 * The sweep evaluates the same `isChatHistoryConfigured` the write path
 * does — feature flag, `chats.enabled`, storage readiness — so a test that
 * wants a sweep to happen has to say the feature is on and storage is up.
 */
const SWEEP_ON = { getFeatures: () => ({ chatPersistence: true }), storageReady: () => true };

describe('startChatRetentionSweep', () => {
  /**
   * Run `fn` with `setInterval` instrumented, so a test can inspect the timer
   * the sweep installed without the module having to expose it.
   *
   * @param {(timers: Object[]) => Promise<void>} fn - Test body.
   * @returns {Promise<void>}
   */
  async function withCapturedTimers(fn) {
    const timers = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = (...args) => {
      const timer = realSetInterval(...args);
      timers.push(timer);
      return timer;
    };
    try {
      await fn(timers);
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  }

  it('sweeps immediately on an unref-ed timer', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-old', ownerId: OWNER, ageDays: 400 });
      await storeChat(repository, { chatId: 'chat-fresh', ownerId: OWNER, ageDays: 1 });

      await withCapturedTimers(async timers => {
        const stop = startChatRetentionSweep({
          repository,
          getFeatures: () => ({ chatPersistence: true }),
          storageReady: () => true,
          getPlatformConfig: () => ({ chats: { retentionDays: 90, maxChatsPerUser: 0 } }),
          intervalMs: 60_000
        });
        // Counted before the first sweep runs, not after: the capture is a
        // global `setInterval`, and the sweep's own deletes take storage locks,
        // which keep their leases alive on an interval of their own. The claim
        // is about what `startChatRetentionSweep` installs, and it installs it
        // synchronously.
        const installed = timers.length;
        try {
          await waitFor(
            async () => (await repository.getChat('chat-old')) === null,
            'the first sweep to remove the expired chat'
          );
          assert.ok(await repository.getChat('chat-fresh'));

          assert.equal(installed, 1, 'exactly one interval is installed');
          assert.equal(
            timers[0].hasRef(),
            false,
            'a pending sweep must never keep the process alive'
          );
        } finally {
          await stop();
        }
      });
    });
  });

  it('starting twice does not sweep twice', async () => {
    await withRepository(async ({ repository }) => {
      let reads = 0;
      const getPlatformConfig = () => {
        reads += 1;
        return { chats: { retentionDays: 90, maxChatsPerUser: 0 } };
      };

      await withCapturedTimers(async timers => {
        const stop = startChatRetentionSweep({
          repository,
          ...SWEEP_ON,
          getPlatformConfig,
          intervalMs: 60_000
        });
        const stopAgain = startChatRetentionSweep({
          repository,
          ...SWEEP_ON,
          getPlatformConfig,
          intervalMs: 60_000
        });
        try {
          await waitFor(() => reads > 0, 'the first tick to read the platform config');
          await delay(POLL_MS * 2);

          assert.equal(reads, 1, 'the second start must not add a second sweep');
          assert.equal(timers.length, 1);
        } finally {
          await stop();
          await stopAgain();
        }
      });
    });
  });

  it('switching chats off disables a feature — it does not purge the store', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 4000 });
      let reads = 0;
      const getPlatformConfig = () => {
        reads += 1;
        return { chats: { enabled: false, retentionDays: 1, maxChatsPerUser: 1 } };
      };

      await withCapturedTimers(async () => {
        const stop = startChatRetentionSweep({
          repository,
          ...SWEEP_ON,
          getPlatformConfig,
          intervalMs: 60_000
        });
        try {
          await waitFor(() => reads > 0, 'the first tick to read the platform config');
          await delay(POLL_MS * 2);

          assert.ok(
            await repository.getChat('chat-ancient'),
            'an admin turning the feature off is not asking for a purge'
          );
        } finally {
          await stop();
        }
      });
    });
  });

  it('with the history off, still removes expired evidence of runs without a chat', async () => {
    await withRepository(async ({ repository, provider }) => {
      const evidence = new ChatEvidenceRepository({
        documents: provider.documents,
        blobs: provider.blobs
      });
      const withEvidence = new ChatRepository({
        documents: provider.documents,
        locks: provider.locks,
        logger: quietLogger(),
        evidence
      });
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 4000 });
      await evidence.writeRecord('run', 'run-old', { runId: 'run-old' }, new Map(), {
        ownerId: OWNER
      });
      await withCapturedTimers(async () => {
        const stop = startChatRetentionSweep({
          repository: withEvidence,
          ...SWEEP_ON,
          getPlatformConfig: () => ({ chats: { enabled: false, retentionDays: 1 } }),
          intervalMs: 60_000,
          now: () => Date.now() + 2 * DAY_MS
        });
        try {
          await waitFor(
            async () => (await evidence.getRecord('run', 'run-old')) === null,
            'the run evidence to be swept'
          );
          assert.ok(await repository.getChat('chat-ancient'), 'the chats stay');
        } finally {
          await stop();
        }
      });
    });
  });

  it('sweeps run evidence at most once a day, however often it ticks', async () => {
    await withRepository(async ({ repository }) => {
      const cutoffs = [];
      repository.evidenceStore = () => ({
        sweepRuns: async cutoff => {
          cutoffs.push(cutoff);
          return 0;
        }
      });
      let reads = 0;
      const stop = startChatRetentionSweep({
        repository,
        getFeatures: () => ({ chatPersistence: false }),
        storageReady: () => true,
        getPlatformConfig: () => {
          reads += 1;
          return { chats: { retentionDays: 30 } };
        },
        intervalMs: 10
      });
      try {
        await waitFor(() => reads >= 5, 'five ticks');
        assert.equal(cutoffs.length, 1, 'one sweep in the first day');
      } finally {
        await stop();
      }
    });
  });

  it('turning the Durable Chats feature off does not purge the store either', async () => {
    // The switch an admin actually sees is `features.chatPersistence`; it does
    // not touch `platform.chats.enabled`. Gating the sweep on the platform key
    // alone meant turning the feature off stopped writes but kept deleting —
    // and with writes stopped, every stored chat was guaranteed to age out.
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 4000 });
      let reads = 0;
      const getPlatformConfig = () => {
        reads += 1;
        return { chats: { enabled: true, retentionDays: 1, maxChatsPerUser: 1 } };
      };

      await withCapturedTimers(async () => {
        const stop = startChatRetentionSweep({
          repository,
          getFeatures: () => ({ chatPersistence: false }),
          storageReady: () => true,
          getPlatformConfig,
          intervalMs: 60_000
        });
        try {
          await waitFor(() => reads > 0, 'the first tick to read the platform config');
          await delay(POLL_MS * 2);

          assert.ok(
            await repository.getChat('chat-ancient'),
            'an expired chat survives while the feature is off'
          );
        } finally {
          await stop();
        }
      });
    });
  });

  it('does not sweep while storage is unavailable', async () => {
    // The third half of the predicate. A no-op repository would delete
    // nothing anyway, but sweeping against one logs deletions that never
    // happened.
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 4000 });
      let reads = 0;
      const getPlatformConfig = () => {
        reads += 1;
        return { chats: { enabled: true, retentionDays: 1, maxChatsPerUser: 1 } };
      };

      await withCapturedTimers(async () => {
        const stop = startChatRetentionSweep({
          repository,
          getFeatures: () => ({ chatPersistence: true }),
          storageReady: () => false,
          getPlatformConfig,
          intervalMs: 60_000
        });
        try {
          await delay(POLL_MS * 4);
          assert.equal(reads, 0, 'the tick stops before it reads anything');
          assert.ok(await repository.getChat('chat-ancient'));
        } finally {
          await stop();
        }
      });
    });
  });

  it('re-reads the platform config on every tick', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-old', ownerId: OWNER, ageDays: 400 });
      let reads = 0;
      // The first tick keeps everything; only once an admin lowers the limit
      // does the chat expire, which can only work if config is read per tick.
      const getPlatformConfig = () => {
        reads += 1;
        return { chats: { retentionDays: reads === 1 ? 0 : 90, maxChatsPerUser: 0 } };
      };

      await withCapturedTimers(async () => {
        // The first tick runs synchronously inside `start`, so the assertion
        // below is taken well before the interval can fire a second one.
        const stop = startChatRetentionSweep({
          repository,
          ...SWEEP_ON,
          getPlatformConfig,
          intervalMs: 200,
          // The history rules run at most daily; this test is about the
          // config being re-read, so it lets them run on every tick.
          historyIntervalMs: 0
        });
        try {
          await waitFor(() => reads > 0, 'the immediate first tick');
          assert.equal(reads, 1, 'the sweep runs once immediately');
          assert.ok(await repository.getChat('chat-old'), 'retention was off on the first tick');

          await waitFor(
            async () => (await repository.getChat('chat-old')) === null,
            'a later tick to pick up the lowered limit'
          );
        } finally {
          // Wait for an in-flight tick to clear the module's re-entrancy guard,
          // or the next test's sweep would find it still set and skip itself.
          await stop();
        }
      });
    });
  });
});

describe('temporary chats', () => {
  const HOUR_MS = 60 * 60 * 1000;

  /** Age a stored chat's last activity by `hours`. */
  const ageHours = (repository, chatId, hours) =>
    repository.updateChat(chatId, {
      lastMessageAt: new Date(Date.now() - hours * HOUR_MS).toISOString()
    });

  it('expire after temporaryRetentionHours, and the rule never touches a kept chat', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'tmp-old',
        ownerId: OWNER,
        ageDays: 0,
        temporary: true
      });
      await ageHours(repository, 'tmp-old', 30);
      await storeChat(repository, {
        chatId: 'tmp-new',
        ownerId: OWNER,
        ageDays: 0,
        temporary: true
      });
      await ageHours(repository, 'tmp-new', 2);
      await storeChat(repository, { chatId: 'kept-old', ownerId: OWNER, ageDays: 400 });

      const { removed } = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 0,
        temporaryRetentionHours: 24,
        deleteRun: async () => {},
        removeWorkflowState: async () => {}
      });

      assert.equal(removed, 1);
      assert.equal(await repository.getChat('tmp-old'), null);
      assert.ok(await repository.getChat('tmp-new'), 'still inside its window');
      assert.ok(await repository.getChat('kept-old'), 'the history rules were off');
    });
  });

  it('leave a chat a turn is producing into, however old', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'tmp-busy',
        ownerId: OWNER,
        ageDays: 0,
        temporary: true
      });
      await ageHours(repository, 'tmp-busy', 30);
      // A turn that claimed the chat just now: alive by any measure.
      await repository.updateChat('tmp-busy', {
        status: 'running',
        activeRunId: 'run-live',
        runClaimedAt: new Date().toISOString()
      });
      // One a restart left `running` long ago, with nothing behind it.
      await storeChat(repository, {
        chatId: 'tmp-stranded',
        ownerId: OWNER,
        ageDays: 0,
        temporary: true
      });
      await ageHours(repository, 'tmp-stranded', 30);
      await repository.updateChat('tmp-stranded', { status: 'running', activeRunId: 'run-gone' });

      const { removed } = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 0,
        temporaryRetentionHours: 24,
        deleteRun: async () => {},
        removeWorkflowState: async () => {}
      });

      assert.equal(removed, 1);
      assert.ok(await repository.getChat('tmp-busy'), 'a running turn keeps its chat');
      assert.equal(await repository.getChat('tmp-stranded'), null, 'a dead run does not');
    });
  });

  it('judge the rule again under the lock: a chat kept after the scan stays', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'tmp-kept-late',
        ownerId: OWNER,
        ageDays: 0,
        temporary: true
      });
      await ageHours(repository, 'tmp-kept-late', 30);
      // The owner presses "keep" between the scan and the delete.
      const deleteChat = repository.deleteChat.bind(repository);
      repository.deleteChat = async (chatId, options) => {
        await repository.keepChat(chatId);
        return deleteChat(chatId, options);
      };
      const deletedRuns = [];

      const { removed } = await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 0,
        temporaryRetentionHours: 24,
        deleteRun: async runId => deletedRuns.push(runId),
        removeWorkflowState: async () => {}
      });

      assert.equal(removed, 0);
      const chat = await repository.getChat('tmp-kept-late');
      assert.ok(chat, 'kept since the scan');
      assert.equal(chat.temporary, undefined);
      assert.deepEqual(deletedRuns, [], 'nothing cascaded for a chat that stayed');
    });
  });

  it('count against no quota', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'kept-a', ownerId: OWNER, ageDays: 2 });
      await storeChat(repository, { chatId: 'kept-b', ownerId: OWNER, ageDays: 1 });
      for (let index = 0; index < 3; index += 1) {
        await storeChat(repository, {
          chatId: `tmp-${index}`,
          ownerId: OWNER,
          ageDays: 0,
          temporary: true
        });
      }

      await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 2,
        temporaryRetentionHours: 24,
        deleteRun: async () => {},
        removeWorkflowState: async () => {}
      });

      assert.ok(await repository.getChat('kept-a'), 'temporary chats do not push kept ones out');
      assert.ok(await repository.getChat('kept-b'));
      for (let index = 0; index < 3; index += 1) {
        assert.ok(await repository.getChat(`tmp-${index}`));
      }
    });
  });

  it('are swept with the chat history off, while kept chats are not', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, {
        chatId: 'tmp-stale',
        ownerId: OWNER,
        ageDays: 3,
        temporary: true
      });
      await storeChat(repository, { chatId: 'kept-ancient', ownerId: OWNER, ageDays: 4000 });
      const stop = startChatRetentionSweep({
        repository,
        getFeatures: () => ({ chatPersistence: false }),
        storageReady: () => true,
        getPlatformConfig: () => ({ chats: { retentionDays: 1, maxChatsPerUser: 1 } }),
        intervalMs: 60_000
      });
      try {
        await waitFor(
          async () => (await repository.getChat('tmp-stale')) === null,
          'the temporary chat to expire'
        );
        assert.ok(await repository.getChat('kept-ancient'), 'history off is not a purge');
      } finally {
        await stop();
      }
    });
  });

  it('are hidden from the listing', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'kept', ownerId: OWNER, ageDays: 1 });
      await storeChat(repository, { chatId: 'tmp', ownerId: OWNER, ageDays: 0, temporary: true });
      const { items } = await repository.listChats(OWNER);
      assert.deepEqual(
        items.map(chat => chat.id),
        ['kept']
      );
      // Kept, it is listed like any other chat — and cannot be made temporary again.
      const kept = await repository.keepChat('tmp');
      assert.equal(kept.temporary, undefined);
      assert.equal(
        (await repository.updateChat('tmp', { temporary: true })).temporary,
        undefined,
        'a patch cannot set it'
      );
      assert.equal((await repository.listChats(OWNER)).items.length, 2);
    });
  });
});

describe('sweepChats: a namespace bigger than one page', () => {
  it('reaches an owner whose chats sort past the first pages', async () => {
    // The defect this replaces: the sweep materialized the namespace behind a
    // fixed 20,000-document ceiling. Listing is ascending by key and chat ids
    // are random uuids, so every tick saw the same lexicographic prefix and
    // everything past it was invisible to *both* rules — while the count rule
    // was the only thing keeping the namespace under that ceiling.
    //
    // Scaled down: eight chats sort ahead of the owner under test, so a walk
    // that stops early never learns that owner exists and never applies the
    // count rule to them at all.
    await withRepository(async ({ repository }) => {
      for (let index = 0; index < 8; index += 1) {
        await storeChat(repository, {
          chatId: `aa-early-${index}`,
          ownerId: OWNER,
          ageDays: 100 + index
        });
      }
      for (let index = 0; index < 5; index += 1) {
        await storeChat(repository, {
          chatId: `zz-late-${index}`,
          ownerId: OTHER_OWNER,
          ageDays: index
        });
      }

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 2,
        deleteRun: recordingCascade().deleteRun,
        // Two per page, so thirteen chats span seven pages and the owner under
        // test appears only in the last three.
        pageSize: 2
      });

      // Eight expired by age at the front, three over the cap at the back.
      assert.equal(result.removed, 11);
      assert.deepEqual(await survivingIds(repository, OWNER), []);
      assert.deepEqual(
        await survivingIds(repository, OTHER_OWNER),
        ['zz-late-0', 'zz-late-1'],
        'the count rule reached an owner the old scan would have stopped short of'
      );
    });
  });

  it('does not remove a live chat to make up a quota the age rule already met', async () => {
    // The count rule runs after the age rule and is told what it took. Counting
    // an already-deleted chat against the quota would take a live one to make
    // up the number.
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-ancient', ownerId: OWNER, ageDays: 100 });
      await storeChat(repository, { chatId: 'chat-live-1', ownerId: OWNER, ageDays: 2 });
      await storeChat(repository, { chatId: 'chat-live-2', ownerId: OWNER, ageDays: 1 });

      const result = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 2,
        deleteRun: recordingCascade().deleteRun
      });

      assert.equal(result.removed, 1, 'only the ancient one');
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-live-1', 'chat-live-2']);
    });
  });
});

describe('sweepChats: the evidence of a removed chat', () => {
  /** A repository whose evidence lives on the same provider, plus that store. */
  async function withEvidence(fn) {
    await withRepository(async ({ provider }) => {
      const evidence = new ChatEvidenceRepository({
        documents: provider.documents,
        blobs: provider.blobs
      });
      const repository = new ChatRepository({
        documents: provider.documents,
        locks: provider.locks,
        logger: quietLogger(),
        evidence
      });
      await fn({ repository, evidence, provider });
    });
  }

  const record = (evidence, chatId) =>
    evidence.writeRecord(
      'chat',
      chatId,
      { messageId: `${chatId}-answer` },
      new Map([[sha256Hex(chatId), '"x"']]),
      { maxContentBytes: 1000 }
    );

  async function leftOf(provider) {
    const docs = await provider.documents.list('chat-evidence', { limit: 100 });
    const blobs = await provider.blobs.list('chat-evidence-content', { limit: 100 });
    return docs.items.length + blobs.items.length;
  }

  it('the age, count and temporary rules leave no evidence of what they removed', async () => {
    await withEvidence(async ({ repository, evidence, provider }) => {
      await storeChat(repository, { chatId: 'old', ownerId: OWNER, ageDays: 40 });
      await storeChat(repository, { chatId: 'over-1', ownerId: OTHER_OWNER, ageDays: 3 });
      await storeChat(repository, { chatId: 'over-2', ownerId: OTHER_OWNER, ageDays: 2 });
      await storeChat(repository, { chatId: 'kept', ownerId: OTHER_OWNER, ageDays: 1 });
      await storeChat(repository, {
        chatId: 'temp',
        ownerId: OWNER,
        ageDays: 2,
        temporary: true
      });
      for (const chatId of ['old', 'over-1', 'over-2', 'kept', 'temp']) {
        await record(evidence, chatId);
      }

      const { removed } = await sweepChats({
        repository,
        retentionDays: 30,
        maxChatsPerUser: 1,
        temporaryRetentionHours: 24,
        deleteRun: async () => {}
      });

      assert.equal(removed, 4);
      assert.equal(await leftOf(provider), 2, 'only the kept chat keeps its record and blob');
      assert.ok(await evidence.getRecord('chat', 'kept', 'kept-answer'));
    });
  });

  it('removes run evidence older than retentionDays, and only while the rule is on', async () => {
    await withEvidence(async ({ repository, evidence }) => {
      await evidence.writeRecord('run', 'run-1', { runId: 'run-1' }, new Map(), {
        ownerId: OWNER,
        maxContentBytes: 1000
      });
      const later = () => Date.now() + 40 * DAY_MS;
      await sweepChats({ repository, retentionDays: 0, maxChatsPerUser: 0, now: later });
      assert.ok(await evidence.getRecord('run', 'run-1'), 'rule off keeps it');
      await sweepChats({ repository, retentionDays: 30, maxChatsPerUser: 0, now: later });
      assert.equal(await evidence.getRecord('run', 'run-1'), null);
    });
  });
});

describe('sweepChats: periods that a group changes for its members', () => {
  it('deletes nothing while the groups of the owners cannot be read', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-kept-by-group', ownerId: OWNER, ageDays: 200 });
      let asked = 0;
      const unreadable = async () => {
        asked += 1;
        throw new Error('users.json unreadable');
      };
      await assert.rejects(ownerSweepPolicy({}, { getOwnerRetention: unreadable }));
      const stop = startChatRetentionSweep({
        repository,
        getFeatures: () => ({ chatPersistence: true }),
        storageReady: () => true,
        getPlatformConfig: () => ({ chats: { enabled: true, retentionDays: 90 } }),
        getOwnerRetention: unreadable,
        intervalMs: 60_000
      });
      try {
        await waitFor(async () => asked >= 2, 'the sweep to ask for the groups');
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.ok(await repository.getChat('chat-kept-by-group'), 'not deleted at 90 days');
      } finally {
        await stop();
      }
    });
  });

  it('judges each owner by their own period, and the installation one for the rest', async () => {
    await withRepository(async ({ repository }) => {
      // OWNER is in a group that keeps chats for 400 days, OTHER_OWNER in one that keeps 10.
      await storeChat(repository, { chatId: 'chat-mine-old', ownerId: OWNER, ageDays: 200 });
      await storeChat(repository, { chatId: 'chat-theirs-old', ownerId: OTHER_OWNER, ageDays: 20 });
      await storeChat(repository, { chatId: 'chat-theirs-new', ownerId: OTHER_OWNER, ageDays: 5 });
      await storeChat(repository, { chatId: 'chat-third-old', ownerId: 'user-3', ageDays: 100 });
      const periods = { [OWNER]: { retentionDays: 400 }, [OTHER_OWNER]: { retentionDays: 10 } };

      const result = await sweepChats({
        repository,
        retentionDays: 90,
        maxChatsPerUser: 0,
        deleteRun: recordingCascade().deleteRun,
        policyFor: ownerId => periods[ownerId] || null
      });

      assert.equal(result.removed, 2);
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-mine-old']);
      assert.deepEqual(await survivingIds(repository, OTHER_OWNER), ['chat-theirs-new']);
      assert.deepEqual(await survivingIds(repository, 'user-3'), []);
    });
  });

  it('keeps a member forever when the group says so, while the installation deletes', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-archive', ownerId: OWNER, ageDays: 3000 });
      await sweepChats({
        repository,
        retentionDays: 90,
        maxChatsPerUser: 0,
        deleteRun: recordingCascade().deleteRun,
        policyFor: () => ({ retentionDays: 0 })
      });
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-archive']);
    });
  });

  it('applies each owner their own cap on the number of chats', async () => {
    await withRepository(async ({ repository }) => {
      for (let index = 0; index < 4; index += 1) {
        await storeChat(repository, {
          chatId: `chat-mine-${index}`,
          ownerId: OWNER,
          ageDays: index
        });
        await storeChat(repository, {
          chatId: `chat-theirs-${index}`,
          ownerId: OTHER_OWNER,
          ageDays: index
        });
      }
      await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 3,
        deleteRun: recordingCascade().deleteRun,
        policyFor: ownerId => (ownerId === OWNER ? { maxChatsPerUser: 1 } : null)
      });
      assert.deepEqual(await survivingIds(repository, OWNER), ['chat-mine-0']);
      assert.equal((await survivingIds(repository, OTHER_OWNER)).length, 3);
    });
  });

  it('scans for a group rule even while the installation rules are all off', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-old', ownerId: OWNER, ageDays: 60 });
      await sweepChats({
        repository,
        retentionDays: 0,
        maxChatsPerUser: 0,
        temporaryRetentionHours: 0,
        deleteRun: recordingCascade().deleteRun,
        policyFor: () => ({ retentionDays: 30 })
      });
      assert.deepEqual(await survivingIds(repository, OWNER), []);
    });
  });

  it('the scheduled sweep resolves owners from their groups', async () => {
    await withRepository(async ({ repository }) => {
      await storeChat(repository, { chatId: 'chat-legal', ownerId: OWNER, ageDays: 200 });
      await storeChat(repository, { chatId: 'chat-other', ownerId: OTHER_OWNER, ageDays: 200 });
      const seen = [];
      const stop = startChatRetentionSweep({
        repository,
        getFeatures: () => ({ chatPersistence: true }),
        storageReady: () => true,
        getPlatformConfig: () => ({ chats: { retentionDays: 90, maxChatsPerUser: 0 } }),
        getOwnerRetention: platform => {
          seen.push(platform.chats.retentionDays);
          return ownerId => ({
            keptChatsDays: { value: ownerId === OWNER ? 3650 : 90 },
            maxChats: { value: 0 },
            temporaryChatsHours: { value: 24 },
            originalFilesDays: { value: 14 }
          });
        },
        intervalMs: 60_000
      });
      try {
        await waitFor(
          async () => (await repository.getChat('chat-other')) === null,
          'the sweep to remove the chat of the owner without a longer period'
        );
        assert.ok(await repository.getChat('chat-legal'));
        assert.deepEqual(seen, [90]);
      } finally {
        await stop();
      }
    });
  });
});

describe('what a person is shown about their own chats', () => {
  const platform = { chats: { retentionDays: 90, maxChatsPerUser: 500 } };
  const groups = {
    legal: { name: 'Legal', retention: { keptChatsDays: 3650 } },
    interns: { name: 'Interns', retention: { keptChatsDays: 30, maxChats: 50 } }
  };
  const users = {
    'user-legal': { username: 'lena', groupSnapshot: { groups: ['legal'], at: '2026-12-01' } },
    'user-intern': { username: 'ivo', internalGroups: ['interns'] }
  };
  const read = () => ({ users, metadata: {} });

  it('takes the groups the sweep takes, from users.json', () => {
    const options = { platform, groups, history: true, readUsers: read };
    assert.equal(retentionForUser({ id: 'user-legal', groups: [] }, options).keptChatsDays, 3650);
    const intern = retentionForUser({ id: 'user-intern', groups: ['legal'] }, options);
    assert.deepEqual([intern.keptChatsDays, intern.maxChats], [30, 50]);
    // No record: the sweep applies the installation values, and so does this.
    assert.equal(
      retentionForUser({ id: 'user-new', groups: ['legal'] }, options).keptChatsDays,
      90
    );
    assert.equal(retentionForUser({ id: 'anonymous' }, options).keptChatsDays, 90);
  });

  it('falls back to the current sign-in while users.json cannot be read', () => {
    const unreadable = () => ({ users: {}, metadata: { error: 'broken' } });
    const resolved = retentionForUser(
      { id: 'user-new', groups: ['legal'] },
      { platform, groups, history: true, readUsers: unreadable }
    );
    assert.equal(resolved.keptChatsDays, 3650);
  });

  it('reads no users when no group sets retention', () => {
    let reads = 0;
    const resolved = retentionForUser(
      { id: 'user-legal' },
      { platform, groups: {}, history: false, readUsers: () => (reads++, read()) }
    );
    assert.equal(reads, 0);
    assert.deepEqual(resolved, {
      history: false,
      keptChatsDays: 90,
      maxChats: 500,
      temporaryChatsHours: 24,
      originalFilesDays: resolved.originalFilesDays
    });
  });

  it('dates a kept chat by its last activity plus the kept period', () => {
    const chat = { lastMessageAt: '2026-12-01T10:00:00.000Z', createdAt: '2026-11-01T00:00:00Z' };
    const kept = { history: true, keptChatsDays: 30 };
    assert.equal(chatDeletesAt(chat, kept), '2026-12-31T10:00:00.000Z');
    assert.equal(
      chatDeletesAt({ createdAt: '2026-11-01T00:00:00.000Z' }, kept),
      '2026-12-01T00:00:00.000Z'
    );
    assert.equal(chatDeletesAt(chat, { history: true, keptChatsDays: 0 }), null);
    assert.equal(chatDeletesAt(chat, { history: false, keptChatsDays: 30 }), null);
    assert.equal(chatDeletesAt({ ...chat, temporary: true }, kept), null);
    assert.equal(chatDeletesAt({ title: 'no time' }, kept), null);
    assert.equal(chatDeletesAt(chat, null), null);
  });
});
