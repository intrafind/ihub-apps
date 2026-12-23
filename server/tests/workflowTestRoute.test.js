// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/workflows/_test`: the admin workflow editor runs the workflow as
 * it stands there. Content admins only, and a stored workflow only by someone
 * who may change it; the engine is told that the run is a test; the triggers
 * of the draft stay out; nothing is saved. A caller of the normal start route
 * cannot mark a run as a test.
 *
 * Native ESM: run with `node --experimental-vm-modules` (the test scripts do).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const realSse = await import('../utils/sseChannel.js');
jest.unstable_mockModule('../utils/sseChannel.js', () => ({
  ...realSse,
  startInactiveClientSweep: () => {}
}));
const realAcknowledgement = await import('../middleware/aiAcknowledgementRequired.js');
jest.unstable_mockModule('../middleware/aiAcknowledgementRequired.js', () => ({
  ...realAcknowledgement,
  aiAcknowledgementRequired: (req, res, next) => next()
}));
const registered = new Map();
jest.unstable_mockModule('../services/workflow/ExecutionRegistry.js', () => ({
  getExecutionRegistry: () => ({ register: (id, meta) => registered.set(id, meta) }),
  default: class {}
}));

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ workflows: true });

const DRAFT = {
  id: '',
  name: { en: 'Greeting' },
  description: { en: 'Greets' },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { who: { type: 'text', required: true } } },
    {
      id: 'hello',
      kind: 'write-result',
      name: 'hello.md',
      template: 'Hello {{who}}',
      variables: { who: 'input.who' }
    }
  ]
};
const start = jest.fn(async () => ({
  executionId: 'wf-exec-1',
  status: 'running',
  createdAt: '2026-12-22T10:00:00.000Z'
}));
let stored = [];
let user;
configStore.listDocuments = async () => stored;
const write = jest.spyOn(configStore, 'writeJson').mockImplementation(async () => {});

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = user;
  next();
});
registerWorkflowRoutes(app, { workflowEngine: {}, workflowEngineV2: { start } });
app.use(errorHandler);

const ADMIN = { id: 'admin', groups: ['admins'], isAdmin: true, isContentAdmin: true };
const test_ = body => request(app).post('/api/workflows/_test').send(body);

describe('POST /api/workflows/_test', () => {
  beforeEach(() => {
    user = ADMIN;
    stored = [];
    start.mockClear();
    registered.clear();
  });

  test('starts the unsaved draft as a test for the caller, without its triggers', async () => {
    const res = await test_({
      workflow: { ...DRAFT, triggers: [{ id: 't', type: 'schedule', cron: '0 6 * * *' }] },
      initialData: { who: 'Ada' },
      language: 'de'
    });
    expect(res.status).toBe(201);
    expect(res.headers.location).toMatch(/\/api\/workflows\/executions\/wf-exec-1$/);
    expect(res.body).toEqual({
      executionId: 'wf-exec-1',
      status: 'running',
      workflowId: 'unsaved-draft',
      startedAt: '2026-12-22T10:00:00.000Z'
    });
    const [workflow, data, options] = start.mock.calls[0];
    expect(workflow.id).toBe('unsaved-draft');
    expect(workflow.triggers).toBeUndefined();
    expect(data).toEqual({ who: 'Ada', language: 'de' });
    expect(options).toEqual({ user: ADMIN, test: true });
    expect(registered.get('wf-exec-1')).toMatchObject({ userId: 'admin', source: 'test' });
    expect(write).not.toHaveBeenCalled();
  });

  test('keeps the id of a stored workflow, and refuses who may not change it', async () => {
    const saved = { ...DRAFT, id: 'greeting' };
    stored = [{ key: 'greeting', path: 'workflows/greeting.json', data: saved }];
    expect((await test_({ workflow: saved })).body.workflowId).toBe('greeting');
    user = {
      id: 'editor',
      groups: ['editors'],
      isAdmin: false,
      isContentAdmin: true,
      permissions: { contentAdminAccess: true, contentAdmin: { workflows: ['other'] } }
    };
    start.mockClear();
    expect((await test_({ workflow: saved })).status).toBe(403);
    user = { id: 'ada', groups: ['users'], permissions: {} };
    expect((await test_({ workflow: DRAFT })).status).toBe(403);
    expect(start).not.toHaveBeenCalled();
  });

  test('refuses a workflow that does not validate, and a legacy one', async () => {
    const invalid = await test_({ workflow: { ...DRAFT, steps: [] } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_FAILED');
    const { steps: _steps, schemaVersion: _version, ...rest } = DRAFT;
    const legacy = await test_({ workflow: { ...rest, nodes: [], edges: [] } });
    expect(legacy.status).toBe(400);
    expect((await test_({ workflow: DRAFT, extra: 1 })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  test('a normal start cannot call itself a test', async () => {
    stored = [
      { key: 'greeting', path: 'workflows/greeting.json', data: { ...DRAFT, id: 'greeting' } }
    ];
    user = { ...ADMIN, permissions: { workflows: new Set(['*']) } };
    await request(app)
      .post('/api/workflows/greeting/execute')
      .send({ initialData: { who: 'Ada' }, options: { test: true } })
      .expect(200);
    expect(start.mock.calls[0][2].test).toBeUndefined();
  });
});
