// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Deleting a user removes their A2A tasks on every worker: a run that ends on
 * another worker after the delete does not write the task, or the
 * conversation, of the deleted user back.
 *
 * Two stores over one document store stand for two workers; the cluster bus
 * is a fake that delivers a message to every subscriber, or holds it back to
 * play a message that arrives late.
 */
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { scratchDocuments } from '../helpers/testStorage.js';

const scratch = await scratchDocuments();

const handlers = new Map();
const bus = { deliver: true, published: [] };

const realClusterBus = await import('../../clusterBus.js');
jest.unstable_mockModule('../../clusterBus.js', () => ({
  ...realClusterBus,
  publish: jest.fn((type, payload) => {
    bus.published.push({ type, payload });
    if (bus.deliver) for (const handler of handlers.get(type) || []) handler(payload);
    return true;
  }),
  subscribe: jest.fn((type, handler) => {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(handler);
    return () => handlers.get(type).delete(handler);
  })
}));
jest.unstable_mockModule('../../utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

const { A2aTaskStore, A2A_TASKS_NAMESPACE } = await import('../../services/mcp/a2aTaskStore.js');

const message = { kind: 'message', role: 'user', parts: [{ kind: 'text', text: 'Hi' }] };

let workerA;
let workerB;

beforeEach(async () => {
  await scratch.reset();
  handlers.clear();
  bus.deliver = true;
  bus.published.length = 0;
  workerA = new A2aTaskStore({ documents: scratch.documents });
  workerB = new A2aTaskStore({ documents: scratch.documents });
});

afterEach(() => {
  workerA.close();
  workerB.close();
});

/** Alice's task, running on worker B. */
async function runningOnB() {
  const task = await workerB.createTask({ ownerId: 'alice', skillId: 'app__chat', message });
  const controller = new AbortController();
  workerB.registerRun(task.id, controller);
  await workerB.setStatus(task.id, 'working');
  return { task, controller };
}

async function keysOf(ns) {
  const page = await scratch.documents.list(ns, { limit: 100 });
  return page.items.map(doc => doc.key);
}

describe('forgetOwner across workers', () => {
  it('aborts the run elsewhere, and the run ending afterwards writes nothing back', async () => {
    const { task, controller } = await runningOnB();
    const bobs = await workerB.createTask({ ownerId: 'bob', skillId: 'app__chat', message });

    const result = await workerA.forgetOwner('alice');
    expect(result).toEqual({ cancelled: 1, tasks: 1, contexts: 0 });
    expect(controller.signal.aborted).toBe(true);
    expect(bus.published.map(entry => entry.type)).toEqual(['a2a:cancel', 'a2a:forget']);
    expect(workerB.tasks.has(task.id)).toBe(false);

    // What the aborted run does on worker B when it ends: record the cancel,
    // an artifact, its provenance.
    expect(await workerB.setStatus(task.id, 'canceled')).toBeNull();
    expect(await workerB.setArtifact(task.id, { artifactId: 'a1', parts: [] })).toBeNull();
    expect(await workerB.updateTask(task.id, () => undefined)).toBeNull();

    expect(await keysOf(A2A_TASKS_NAMESPACE)).toEqual([bobs.id]);
    expect(await workerB.getTask(bobs.id, 'bob')).not.toBeNull();
  });

  it('does not write the task back when the message to forget it arrives late', async () => {
    const { task } = await runningOnB();
    bus.deliver = false;

    await workerA.forgetOwner('alice');
    // Worker B still holds its copy in state `working`; its document is gone.
    expect(workerB.tasks.get(task.id)?.task.status.state).toBe('working');
    expect(await workerB.setStatus(task.id, 'canceled')).toBeNull();
    expect(await workerB.setArtifact(task.id, { artifactId: 'a1', parts: [] })).toBeNull();

    expect(await keysOf(A2A_TASKS_NAMESPACE)).toEqual([]);
  });

  it("removes the owner's contexts and keeps another owner's", async () => {
    await workerB.appendToContext({
      contextId: 'default',
      ownerId: 'alice',
      skillId: 'app__chat',
      messages: [message]
    });
    await workerB.appendToContext({
      contextId: 'default',
      ownerId: 'bob',
      skillId: 'app__chat',
      messages: [message]
    });
    expect((await workerA.forgetOwner('alice')).contexts).toBe(1);
    expect(await workerA.getContext('default', 'alice')).toBeNull();
    expect(await workerA.getContext('default', 'bob')).not.toBeNull();
  });

  it('keeps a task whose write failed visible on its own worker', async () => {
    // A copy that never reached storage is not mistaken for a deleted one.
    const failing = {
      get: async () => null,
      put: async () => {
        throw new Error('disk full');
      }
    };
    const local = new A2aTaskStore({ documents: failing, relayCancel: false });
    const task = await local.createTask({ ownerId: 'alice', skillId: 'app__chat', message });
    expect((await local.setStatus(task.id, 'working'))?.status.state).toBe('working');
  });
});
