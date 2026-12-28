// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The workflow routes reach the engine that runs an execution (#3788 PR 0):
 * a version 2 workflow starts on the new engine without a definition in its
 * start data, a legacy workflow on the legacy engine with it; cancel, restart
 * and delete go to the engine named by the execution's stored state. The
 * admin save accepts a version 2 file and refuses one that mixes the formats.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports. Run with
 * `NODE_OPTIONS=--experimental-vm-modules`.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const executions = new Map();
const registry = {
  get: async id => executions.get(id) || null,
  remove: async id => executions.delete(id),
  register: (id, meta) => executions.set(id, { executionId: id, ...meta }),
  updateStatus: () => {}
};

jest.unstable_mockModule('../services/workflow/ExecutionRegistry.js', () => ({
  getExecutionRegistry: () => registry,
  default: class {}
}));
jest.unstable_mockModule('../services/workflow/triggers/TriggerManager.js', () => ({
  getTriggerManager: () => ({
    getWebhookTrigger: () => null,
    fireTrigger: async () => undefined,
    registerWorkflowTriggers: () => {},
    unregisterWorkflowTriggers: () => {}
  })
}));
const realSse = await import('../utils/sseChannel.js');
jest.unstable_mockModule('../utils/sseChannel.js', () => ({
  ...realSse,
  startInactiveClientSweep: () => {}
}));
const realAuth = await import('../middleware/authRequired.js');
jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  ...realAuth,
  authRequired: (req, res, next) => {
    req.user = { id: 'ada', groups: ['users'], permissions: { workflows: new Set(['*']) } };
    next();
  }
}));
jest.unstable_mockModule('../middleware/aiAcknowledgementRequired.js', () => ({
  aiAcknowledgementRequired: (req, res, next) => next(),
  default: (req, res, next) => next()
}));
const realDefinitions = await import('../services/workflow/v2/DefinitionStore.js');
jest.unstable_mockModule('../services/workflow/v2/DefinitionStore.js', () => ({
  ...realDefinitions,
  getDefinitionStore: () => ({
    get: async id => ({ executionId: id, definition: { name: { en: 'New as started' } } })
  })
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: registerWorkflowRoutes, validateWorkflow } =
  await import('../routes/workflow/workflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ workflows: true });

const LEGACY = {
  id: 'legacy-wf',
  name: { en: 'Legacy' },
  description: { en: 'Legacy' },
  version: '1.0.0',
  enabled: true,
  allowedGroups: ['*'],
  nodes: [
    { id: 'start', type: 'start', name: { en: 'Start' }, position: { x: 0, y: 0 }, config: {} },
    {
      id: 'end',
      type: 'end',
      name: { en: 'End' },
      position: { x: 0, y: 100 },
      config: { output: 'answer' }
    }
  ],
  edges: [{ id: 'e1', source: 'start', target: 'end' }]
};
const V2 = {
  id: 'new-wf',
  name: { en: 'New' },
  description: { en: 'New' },
  version: '1.0.0',
  enabled: true,
  allowedGroups: ['*'],
  schemaVersion: 2,
  steps: [{ id: 'start', kind: 'start' }]
};

function fakeEngine(name) {
  return {
    name,
    start: jest.fn(async (workflow, data) => ({
      executionId: `${name}-exec`,
      status: 'running',
      createdAt: new Date().toISOString(),
      data
    })),
    getState: jest.fn(async () => null),
    cancelAnywhere: jest.fn(async id => ({ executionId: id, status: 'cancelled' })),
    resumeFromTerminated: jest.fn(async id => ({ executionId: id, status: 'running' })),
    deleteExecution: jest.fn(async () => {})
  };
}

const v2 = fakeEngine('v2');
const states = new Map();
v2.getState.mockImplementation(async id => states.get(id) || null);

const app = express();
app.use(express.json());
registerWorkflowRoutes(app, { workflowEngine: v2 });
app.use(errorHandler);

beforeEach(() => {
  executions.clear();
  states.clear();
  v2.start.mockClear();
  v2.cancelAnywhere.mockClear();
  v2.resumeFromTerminated.mockClear();
  v2.deleteExecution.mockClear();
  jest.spyOn(configStore, 'listDocuments').mockResolvedValue([{ data: LEGACY }, { data: V2 }]);
});
afterEach(() => jest.restoreAllMocks());

describe('starting a workflow', () => {
  it('starts a version 2 workflow on the new engine without a definition in its data', async () => {
    const res = await request(app)
      .post('/api/workflows/new-wf/execute')
      .send({ initialData: { input: 'x' } })
      .expect(200);
    expect(res.body.executionId).toBe('v2-exec');
    const [workflow, data] = v2.start.mock.calls[0];
    expect(workflow.id).toBe('new-wf');
    expect(data).toEqual({ input: 'x' });
  });

  it('never takes the execution id from the caller', async () => {
    await request(app)
      .post('/api/workflows/new-wf/execute')
      .send({ initialData: { input: 'x' }, options: { executionId: 'someone-elses-run' } })
      .expect(200);
    const [, , options] = v2.start.mock.calls.at(-1);
    expect(options.executionId).toBeUndefined();
  });

  it('never lets the caller start a run that writes its own plan', async () => {
    await request(app)
      .post('/api/workflows/new-wf/execute')
      .send({ initialData: { input: 'x' }, options: { planned: true, plan: { approval: {} } } })
      .expect(200);
    const [, , options] = v2.start.mock.calls.at(-1);
    expect(options.planned).toBeUndefined();
    expect(options.plan).toBeUndefined();
  });

  it('never lets the caller say what started the run or what it reads of a chat', async () => {
    await request(app)
      .post('/api/workflows/new-wf/execute')
      .send({
        initialData: { input: 'x' },
        options: { triggeredBy: 'schedule', chatContext: { messages: ['forged'] } }
      })
      .expect(200);
    const [, , options] = v2.start.mock.calls.at(-1);
    expect(options.triggeredBy).toBeUndefined();
    expect(options.chatContext).toBeUndefined();
  });

  it('refuses a workflow of nodes and edges and says why', async () => {
    const res = await request(app)
      .post('/api/workflows/legacy-wf/execute')
      .send({ initialData: { input: 'x' }, options: { schemaVersion: 2, engine: 'v2' } })
      .expect(400);
    expect(res.body.code).toBe('WORKFLOW_FORMAT_UNSUPPORTED');
    expect(v2.start).not.toHaveBeenCalled();
  });
});

describe('acting on an execution', () => {
  beforeEach(() => {
    executions.set('old', { executionId: 'old', userId: 'ada', status: 'paused' });
    executions.set('new', { executionId: 'new', userId: 'ada', status: 'completed' });
    states.set('old', { executionId: 'old', status: 'paused' });
    states.set('new', { executionId: 'new', status: 'completed', engine: 'v2' });
  });

  it('returns the steps and the definition of a version 2 execution', async () => {
    states.set('new', {
      executionId: 'new',
      status: 'completed',
      engine: 'v2',
      definitionHash: 'sha256:abc',
      steps: { start: { status: 'completed', output: { topic: 'x' } } },
      results: { report: 'done' }
    });
    const fresh = await request(app).get('/api/workflows/executions/new').expect(200);
    expect(fresh.body).toMatchObject({
      engine: 'v2',
      workflowName: { en: 'New as started' },
      definitionHash: 'sha256:abc',
      steps: { start: { status: 'completed', output: { topic: 'x' } } },
      results: { report: 'done' }
    });
    const old = await request(app).get('/api/workflows/executions/old').expect(200);
    expect(old.body.engine).toBe('legacy');
    expect('steps' in old.body).toBe(false);
  });

  it('cancels an execution on the engine', async () => {
    await request(app).post('/api/workflows/executions/new/_cancel').expect(200);
    expect(v2.cancelAnywhere.mock.calls.map(c => c[0])).toEqual(['new']);
  });

  it('restarts a run of steps and refuses one of the old engine', async () => {
    const res = await request(app).post('/api/workflows/executions/old/_restart').expect(409);
    expect(res.body.details.reason).toBe('WORKFLOW_FORMAT_REMOVED');
    await request(app).post('/api/workflows/executions/new/_restart').expect(200);
    expect(v2.resumeFromTerminated.mock.calls.map(c => c[0])).toEqual(['new']);
  });

  it('names the failed step and says whether the run may start again', async () => {
    states.set('new', {
      executionId: 'new',
      workflowId: 'new-wf',
      status: 'failed',
      engine: 'v2',
      data: { topic: 'leases' },
      errors: [{ stepId: 'find', code: 'RATE_LIMITED', message: 'HTTP 429 from the provider' }]
    });
    const res = await request(app).get('/api/workflows/executions/new').expect(200);
    expect(res.body.failure).toMatchObject({ code: 'RATE_LIMITED', category: 'model_unavailable' });
    expect(res.body.mayRunAgain).toBe(true);
  });

  it('starts a new run with the inputs of an earlier one and names it', async () => {
    states.set('new', {
      executionId: 'new',
      workflowId: 'new-wf',
      status: 'failed',
      engine: 'v2',
      data: { topic: 'leases', language: 'de', _workflow: { triggeredBy: 'schedule' }, _x: 1 }
    });
    const res = await request(app).post('/api/workflows/executions/new/_run-again').expect(201);
    expect(res.headers.location).toBe('/api/workflows/executions/v2-exec');
    expect(res.body.executionId).toBe('v2-exec');
    const [workflow, data, options] = v2.start.mock.calls.at(-1);
    expect(workflow.id).toBe('new-wf');
    expect(data).toEqual({ topic: 'leases', language: 'de' });
    expect(options.triggeredBy).toBeUndefined();
  });

  it.each([
    ['a run from a chat', { data: { _chatId: 'c1' } }],
    ['a test', { data: { _workflow: { test: true } } }],
    ['a run of the removed engine', { engine: undefined, data: {} }]
  ])('does not start %s again', async (_name, change) => {
    states.set('new', {
      executionId: 'new',
      workflowId: 'new-wf',
      status: 'failed',
      engine: 'v2',
      ...change
    });
    const res = await request(app).post('/api/workflows/executions/new/_run-again').expect(409);
    expect(res.body.code).toBe('CONFLICT');
    expect(v2.start).not.toHaveBeenCalled();
  });

  it('does not start the run of somebody else again', async () => {
    executions.set('new', { executionId: 'new', userId: 'grace', status: 'failed' });
    await request(app).post('/api/workflows/executions/new/_run-again').expect(403);
    expect(v2.start).not.toHaveBeenCalled();
  });

  it('deletes a run of steps and one of the old engine', async () => {
    executions.set('old', { executionId: 'old', userId: 'ada', status: 'completed' });
    await request(app).delete('/api/workflows/executions/old').expect(204);
    await request(app).delete('/api/workflows/executions/new').expect(204);
    expect(v2.deleteExecution.mock.calls.map(c => c[0])).toEqual(['old', 'new']);
  });
});

describe('the live stream of an execution', () => {
  /** Opens the stream, reads until `until` matches the text so far, and closes it. */
  async function readStream(id, until) {
    const server = app.listen(0);
    const controller = new AbortController();
    try {
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/workflows/executions/${id}/stream`, {
        signal: controller.signal
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const deadline = Date.now() + 2000;
      while (!until(text) && Date.now() < deadline) {
        const timeout = new Promise(resolve =>
          setTimeout(() => resolve({ timedOut: true }), Math.max(deadline - Date.now(), 1))
        );
        const chunk = await Promise.race([reader.read(), timeout]);
        if (chunk.timedOut || chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text;
    } finally {
      controller.abort();
      await new Promise(resolve => server.close(resolve));
    }
  }

  it('ends the stream of a run that finished before the stream opened', async () => {
    executions.set('done', { executionId: 'done', userId: 'ada', status: 'completed' });
    states.set('done', { executionId: 'done', status: 'completed' });
    const text = await readStream('done', t => t.includes('run/ended'));
    expect(text).toContain('event: run/ended');
    expect(text).toMatch(/"status":"completed"/);
  });

  it('sends no end for a run that is still running', async () => {
    executions.set('busy', { executionId: 'busy', userId: 'ada', status: 'running' });
    states.set('busy', { executionId: 'busy', status: 'running' });
    const text = await readStream('busy', t => t.includes('run/ended'));
    expect(text).toContain('stream/connected');
    expect(text).not.toContain('run/ended');
  });
});

describe('the stored format', () => {
  it('accepts a version 2 file and still accepts a legacy file', () => {
    expect(validateWorkflow(V2).success).toBe(true);
    expect(validateWorkflow(LEGACY).success).toBe(true);
  });

  it('refuses a mixed file, an unknown version and an unknown step kind as an unsupported format', () => {
    for (const workflow of [
      { ...V2, nodes: LEGACY.nodes, edges: LEGACY.edges },
      { ...LEGACY, steps: [] },
      { ...V2, schemaVersion: 3 },
      { ...LEGACY, schemaVersion: 1 },
      {
        ...V2,
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'p', kind: 'prompt' }
        ]
      }
    ]) {
      const result = validateWorkflow(workflow);
      expect(result.success).toBe(false);
      expect(result.unsupportedFormat).toBe(true);
    }
  });

  it('does not start a workflow in an unsupported format', async () => {
    const broken = { ...V2, id: 'broken-wf', steps: [{ id: 'x', kind: 'teleport' }] };
    configStore.listDocuments.mockResolvedValue([{ data: broken }]);
    await request(app).post('/api/workflows/broken-wf/execute').send({}).expect(404);
    expect(v2.start).not.toHaveBeenCalled();
  });
});
