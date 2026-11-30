// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Deleting a user removes their MCP gateway tasks on every worker: a run that
 * ends on another worker after the delete does not write the task of the
 * deleted user, with its tool result, back.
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

const { McpTaskStore, MCP_TASKS_NAMESPACE } = await import('../../services/mcp/mcpTaskStore.js');

const toolResult = { content: [{ type: 'text', text: 'The answer' }] };

let workerA;
let workerB;

beforeEach(async () => {
  await scratch.reset();
  handlers.clear();
  bus.deliver = true;
  bus.published.length = 0;
  workerA = new McpTaskStore({ documents: scratch.documents });
  workerB = new McpTaskStore({ documents: scratch.documents });
});

afterEach(() => {
  workerA.close();
  workerB.close();
});

/** Alice's task, running on worker B. */
async function runningOnB() {
  const task = await workerB.create({ ownerId: 'alice', toolName: 'app__chat' });
  const controller = new AbortController();
  workerB.registerRun(task.taskId, controller);
  return { task, controller };
}

async function keysOf(ns) {
  const page = await scratch.documents.list(ns, { limit: 100 });
  return page.items.map(doc => doc.key);
}

describe('forgetOwner across workers', () => {
  it('aborts the run elsewhere, and the run ending afterwards writes nothing back', async () => {
    const { task, controller } = await runningOnB();
    const bobs = await workerB.create({ ownerId: 'bob', toolName: 'app__chat' });

    const result = await workerA.forgetOwner('alice');
    expect(result).toEqual({ cancelled: 1, removed: 1 });
    expect(controller.signal.aborted).toBe(true);
    expect(bus.published.map(entry => entry.type)).toEqual(['mcp-task:cancel', 'mcp-task:forget']);
    expect(workerB.tasks.has(task.taskId)).toBe(false);

    expect(await workerB.finish(task.taskId, { result: toolResult })).toBeNull();
    expect(await workerB.get(task.taskId, 'alice')).toBeNull();

    expect(await keysOf(MCP_TASKS_NAMESPACE)).toEqual([bobs.taskId]);
    expect(await workerB.get(bobs.taskId, 'bob')).not.toBeNull();
  });

  it('does not write the task back when the message to forget it arrives late', async () => {
    const { task, controller } = await runningOnB();
    bus.deliver = false;

    await workerA.forgetOwner('alice');
    // Worker B still runs the task and holds its copy; its document is gone.
    expect(controller.signal.aborted).toBe(false);
    expect(workerB.tasks.get(task.taskId)?.status).toBe('working');

    // The step succeeded: the run records its tool result.
    expect(await workerB.finish(task.taskId, { result: toolResult })).toBeNull();
    expect(workerB.tasks.has(task.taskId)).toBe(false);

    expect(await keysOf(MCP_TASKS_NAMESPACE)).toEqual([]);
  });

  it('keeps a task whose write failed visible on its own worker', async () => {
    // A copy that never reached storage is not mistaken for a deleted one.
    const failing = {
      get: async () => null,
      put: async () => {
        throw new Error('disk full');
      }
    };
    const local = new McpTaskStore({ documents: failing, relayCancel: false });
    const task = await local.create({ ownerId: 'alice', toolName: 'app__chat' });
    expect((await local.finish(task.taskId, { result: toolResult }))?.status).toBe('completed');
  });
});
