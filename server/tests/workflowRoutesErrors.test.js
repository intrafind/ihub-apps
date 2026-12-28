// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The workflow execution routes answer errors through the global error
 * middleware (`application/problem+json`: `{ type, title, status, detail, code, details? }`): a missing or foreign execution, an
 * unsafe id, a delete of a running execution, and a cancel the engine refuses.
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
  getByUser: async () =>
    Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, status: 'completed', userId: 'ada' })),
  setArchived: async (id, archived) => {
    executions.set(id, { ...executions.get(id), archived, updatedAt: '2026-12-26' });
    return executions.get(id);
  },
  list: async ({ limit, offset }) => ({
    executions: Array.from({ length: Math.max(Math.min(limit, 7 - offset), 0) }, (_, i) => ({
      id: `x${offset + i}`,
      userId: offset + i === 0 ? 'system' : 'grace',
      inputPreview: { question: 'private' },
      pendingCheckpoint: { message: 'private' }
    })),
    total: 7,
    stats: { total: 7 }
  })
};

jest.unstable_mockModule('../services/workflow/ExecutionRegistry.js', () => ({
  getExecutionRegistry: () => registry,
  default: class {}
}));
const webhooks = {
  ref: null,
  fired: { fired: true, executionId: 'x', status: 'running', startedAt: '2026-12-28T20:00:00.000Z' }
};
const realTaskWebhooks = await import('../services/scheduler/tasks/taskWebhooks.js');
const nonces = new Map();
jest.unstable_mockModule('../services/scheduler/tasks/taskWebhooks.js', () => ({
  ...realTaskWebhooks,
  getWebhookNonceStore: () => ({
    isAvailable: () => true,
    claim: async ({ nonceHash, ...record }) => {
      const nonce = nonces.get(nonceHash);
      if (nonce) return { created: false, nonce };
      nonces.set(nonceHash, record);
      return { created: true, nonce: record };
    },
    markDone: async (nonce, nonceHash) => nonces.set(nonceHash, { ...nonce, done: true }),
    release: async (_webhookId, nonceHash) => nonces.delete(nonceHash)
  })
}));
jest.unstable_mockModule('../services/workflow/triggers/TriggerManager.js', () => ({
  getTriggerManager: () => ({
    resolveWebhook: async () => webhooks.ref,
    fireTrigger: async () => webhooks.fired
  })
}));
const realSse = await import('../utils/sseChannel.js');
// The module starts an interval at import; the test must not keep the process alive.
jest.unstable_mockModule('../utils/sseChannel.js', () => ({
  ...realSse,
  startInactiveClientSweep: () => {}
}));
const realAuth = await import('../middleware/authRequired.js');
jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  ...realAuth,
  authRequired: (req, res, next) => {
    const admin = req.headers['x-test-admin'] === '1';
    const contentAdmin = admin || req.headers['x-test-content-admin'] === '1';
    // `x-test-grants`: the workflows the content admin's groups grant.
    const grants = req.headers['x-test-grants'];
    req.user = {
      id: 'ada',
      groups: [],
      isAdmin: admin,
      isContentAdmin: contentAdmin,
      ...(grants ? { permissions: { workflows: new Set(grants.split(',')) } } : {})
    };
    next();
  }
}));
// The AI usage notice is not what these cases are about.
jest.unstable_mockModule('../middleware/aiAcknowledgementRequired.js', () => ({
  aiAcknowledgementRequired: (req, res, next) => next(),
  default: (req, res, next) => next()
}));
jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));
jest.unstable_mockModule('../middleware/contentAdminAuth.js', () => ({
  contentAdminAuth: (req, res, next) => next()
}));
const realAudit = await import('../services/AuditLogService.js');
const logAudit = jest.fn();
jest.unstable_mockModule('../services/AuditLogService.js', () => ({ ...realAudit, logAudit }));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: registerTriggerRoutes } = await import('../routes/workflow/triggerRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ workflows: true });

const engine = {
  cancelAnywhere: jest.fn(),
  deleteExecution: jest.fn(),
  getState: jest.fn(),
  resumeFromTerminated: jest.fn()
};

const app = express();
app.use(express.json());
registerWorkflowRoutes(app, { workflowEngine: engine });
registerTriggerRoutes(app);
app.use(errorHandler);

beforeEach(() => {
  executions.clear();
  logAudit.mockReset();
  engine.cancelAnywhere.mockReset();
  engine.deleteExecution.mockReset();
  engine.getState.mockReset();
  engine.resumeFromTerminated.mockReset();
});

describe('workflow execution routes', () => {
  it('answers an unsafe execution id with BAD_REQUEST', async () => {
    const res = await request(app).delete('/api/workflows/executions/bad%20id').expect(400);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toEqual({
      type: 'urn:ihub:problem:BAD_REQUEST',
      title: 'The request is not valid.',
      status: 400,
      detail: 'Invalid executionId',
      code: 'BAD_REQUEST'
    });
  });

  it('answers an unknown execution with NOT_FOUND', async () => {
    const res = await request(app).post('/api/workflows/executions/nope/_cancel').expect(404);
    expect(res.body).toEqual({
      type: 'urn:ihub:problem:NOT_FOUND',
      title: 'The requested resource was not found.',
      status: 404,
      detail: 'Execution not found',
      code: 'NOT_FOUND'
    });
  });

  it('refuses someone else’s execution with FORBIDDEN', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'grace', status: 'completed' });
    const res = await request(app).delete('/api/workflows/executions/run1').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(engine.deleteExecution).not.toHaveBeenCalled();
  });

  it('refuses to delete a running execution with EXECUTION_ACTIVE', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'running' });
    const res = await request(app).delete('/api/workflows/executions/run1').expect(409);
    expect(res.body.code).toBe('EXECUTION_ACTIVE');
    expect(executions.has('run1')).toBe(true);
  });

  it('maps an engine that finds the execution active while deleting to EXECUTION_ACTIVE', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'completed' });
    engine.deleteExecution.mockRejectedValue(
      Object.assign(new Error('active'), { code: 'EXECUTION_ACTIVE' })
    );
    const res = await request(app).delete('/api/workflows/executions/run1').expect(409);
    expect(res.body.code).toBe('EXECUTION_ACTIVE');
  });

  it('deletes a finished execution', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'completed' });
    engine.deleteExecution.mockResolvedValue();
    await request(app).delete('/api/workflows/executions/run1').expect(204);
    expect(executions.has('run1')).toBe(false);
  });

  it('lets an admin archive the run of somebody else without showing what it holds', async () => {
    executions.set('run1', {
      executionId: 'run1',
      userId: 'grace',
      inputPreview: { question: 'private' }
    });
    const res = await request(app)
      .patch('/api/workflows/executions/run1')
      .set('x-test-admin', '1')
      .send({ archived: true })
      .expect(200);
    expect(res.body).toEqual({ executionId: 'run1', archived: true, updatedAt: '2026-12-26' });
  });

  describe('what an admin does to the run of somebody else is written to the audit log', () => {
    const url = '/api/workflows/executions/run1';
    const asAdmin = call => call.set('x-test-admin', '1');
    const seed = (userId, status = 'running') => {
      executions.set('run1', { executionId: 'run1', workflowId: 'summary', userId, status });
      engine.getState.mockResolvedValue({ executionId: 'run1', status, engine: 'v2' });
      engine.cancelAnywhere.mockResolvedValue({ executionId: 'run1', status: 'cancelled' });
      engine.resumeFromTerminated.mockResolvedValue({ executionId: 'run1', status: 'running' });
      engine.deleteExecution.mockResolvedValue();
    };
    const entries = () => logAudit.mock.calls.map(([{ req: _req, ...entry }]) => entry);
    const entryOf = (event, action, summary, principalId = 'grace') => ({
      action,
      resource: 'run',
      resourceId: 'run1',
      summary,
      result: 'success',
      details: { event, runKind: 'workflow', workflowId: 'summary', principalId }
    });

    it('a cancel, without the reason the admin sent', async () => {
      seed('grace');
      await asAdmin(request(app).post(`${url}/_cancel`))
        .send({ reason: 'free text about Grace' })
        .expect(200);
      expect(entries()).toEqual([
        entryOf('stop', 'update', 'Admin stopped a run that is not their own')
      ]);
      expect(logAudit.mock.calls[0][0].req.user.id).toBe('ada');
    });

    it('a cancel of a run that had ended says that nothing was running', async () => {
      seed('grace', 'completed');
      await asAdmin(request(app).post(`${url}/_cancel`)).expect(200);
      expect(entries()[0].summary).toBe('Admin sent a stop to a run; nothing was running');
    });

    it('a cancel that fails', async () => {
      seed('grace');
      engine.cancelAnywhere.mockRejectedValue(new Error('/srv/secret/path exploded'));
      await asAdmin(request(app).post(`${url}/_cancel`)).expect(500);
      expect(entries()).toHaveLength(1);
      expect(entries()[0].result).toBe('failure');
      expect(JSON.stringify(entries())).not.toContain('secret');
    });

    it('a delete', async () => {
      seed('grace', 'completed');
      await asAdmin(request(app).delete(url)).expect(204);
      expect(entries()).toEqual([
        entryOf('delete', 'delete', 'Admin deleted a run that is not their own')
      ]);
    });

    it('moving it into the archive and out of it', async () => {
      seed('grace', 'completed');
      await asAdmin(request(app).patch(url)).send({ archived: true }).expect(200);
      await asAdmin(request(app).patch(url)).send({ archived: false }).expect(200);
      expect(entries().map(entry => entry.details.event)).toEqual(['archive', 'unarchive']);
    });

    it('starting a run of no person again; the run of a person is refused', async () => {
      seed('system', 'failed');
      await asAdmin(request(app).post(`${url}/_restart`)).expect(200);
      expect(entries()).toEqual([
        entryOf('rerun', 'update', 'Admin started a run that is not their own again', 'system')
      ]);

      seed('grace', 'failed');
      engine.resumeFromTerminated.mockClear();
      const refused = await asAdmin(request(app).post(`${url}/_restart`)).expect(403);
      expect(refused.body.code).toBe('FORBIDDEN');
      expect(engine.resumeFromTerminated).not.toHaveBeenCalled();
      expect(entries()).toHaveLength(1);
    });

    it('nothing is written for the owner, an admin or not', async () => {
      seed('ada', 'failed');
      await request(app).post(`${url}/_restart`).expect(200);
      await asAdmin(request(app).post(`${url}/_restart`)).expect(200);
      await asAdmin(request(app).post(`${url}/_cancel`)).expect(200);
      await request(app).patch(url).send({ archived: true }).expect(200);
      await asAdmin(request(app).delete(url)).expect(204);
      expect(entries()).toEqual([]);
    });

    it('anyone else is refused, and nothing is written', async () => {
      seed('grace', 'failed');
      await request(app).post(`${url}/_restart`).expect(403);
      await request(app).post(`${url}/_cancel`).expect(403);
      await request(app).patch(url).send({ archived: true }).expect(403);
      await request(app).delete(url).expect(403);
      expect(entries()).toEqual([]);
    });
  });

  it('answers a cancel the engine cannot find with NOT_FOUND and hides other failures', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'running' });
    engine.cancelAnywhere.mockRejectedValueOnce(
      Object.assign(new Error('gone'), { code: 'EXECUTION_NOT_FOUND' })
    );
    const missing = await request(app).post('/api/workflows/executions/run1/_cancel').expect(404);
    expect(missing.body.code).toBe('NOT_FOUND');

    engine.cancelAnywhere.mockRejectedValueOnce(new Error('/srv/secret/path exploded'));
    const failed = await request(app).post('/api/workflows/executions/run1/_cancel').expect(500);
    expect(failed.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(failed.body)).not.toContain('/srv/secret');
  });

  it('refuses to restart a run of the removed Agent Factory with CONFLICT', async () => {
    // Cancelled at the upgrade (AGENT_FACTORY_REMOVED); an admin may open it.
    executions.set('run1', { executionId: 'run1', userId: 'agent:legacy', status: 'cancelled' });
    engine.getState.mockResolvedValue({
      executionId: 'run1',
      status: 'cancelled',
      data: { _agent: { profileId: 'legacy', triggeredBy: { userId: 'ada' } } }
    });
    const res = await request(app)
      .post('/api/workflows/executions/run1/_restart')
      .set('x-test-admin', '1')
      .expect(409);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('CONFLICT');
    expect(res.body.details).toEqual({ reason: 'AGENT_FACTORY_REMOVED' });
    expect(engine.resumeFromTerminated).not.toHaveBeenCalled();
  });

  it('restarts a plain run whose data holds the artifacts the artifact store wrote', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'failed' });
    engine.getState.mockResolvedValue({
      executionId: 'run1',
      status: 'failed',
      engine: 'v2',
      data: { _agent: { artifacts: [{ name: 'report.md' }] } }
    });
    engine.resumeFromTerminated.mockResolvedValue({
      executionId: 'run1',
      status: 'running',
      currentNodes: ['end']
    });
    const res = await request(app).post('/api/workflows/executions/run1/_restart').expect(200);
    expect(res.body).toEqual({ executionId: 'run1', status: 'running', currentNodes: ['end'] });
    expect(engine.resumeFromTerminated).toHaveBeenCalledTimes(1);
  });

  it('answers a restart of a run whose definition is gone with WORKFLOW_DEFINITION_MISSING', async () => {
    executions.set('run1', { executionId: 'run1', userId: 'ada', status: 'failed' });
    engine.getState.mockResolvedValue({
      executionId: 'run1',
      status: 'failed',
      engine: 'v2',
      data: {}
    });
    engine.resumeFromTerminated.mockRejectedValue(
      Object.assign(new Error('The definition of execution run1 is missing'), {
        code: 'WORKFLOW_DEFINITION_MISSING'
      })
    );
    const res = await request(app).post('/api/workflows/executions/run1/_restart').expect(409);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('WORKFLOW_DEFINITION_MISSING');
  });

  it('answers an archive request without a boolean with BAD_REQUEST', async () => {
    const res = await request(app)
      .patch('/api/workflows/executions/run1')
      .send({ archived: 'yes' })
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.detail).toBe('archived must be a boolean');
  });
});

describe('workflow webhook route', () => {
  const hook = () =>
    request(app).post('/api/workflows/wf1/webhooks/t1').set('x-hub-signature-256', 'sha256=0');
  const refOf = (config, valid) => ({
    workflowId: 'wf1',
    triggerId: 't1',
    personal: false,
    workflow: { id: 'wf1', steps: [] },
    trigger: { config, verifyRawSignature: () => valid }
  });

  it('answers an unknown trigger with NOT_FOUND', async () => {
    webhooks.ref = null;
    const res = await hook().send('{}').expect(404);
    expect(res.body).toEqual({
      type: 'urn:ihub:problem:NOT_FOUND',
      title: 'The requested resource was not found.',
      status: 404,
      detail: 'Webhook trigger not found',
      code: 'NOT_FOUND'
    });
  });

  it('refuses a trigger without a secret, and a wrong signature', async () => {
    webhooks.ref = refOf({}, false);
    const noSecret = await hook().send('{}').expect(401);
    expect(noSecret.body.code).toBe('AUTH_REQUIRED');

    webhooks.ref = refOf({ secret: 's' }, false);
    const badSignature = await hook().send('{}').expect(401);
    expect(badSignature.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect(badSignature.body.detail).toBe('The signature does not match');
  });

  it('refuses a body that is not JSON with BAD_REQUEST', async () => {
    webhooks.ref = refOf({ secret: 's' }, true);
    const res = await hook().set('content-type', 'text/plain').send('not json').expect(400);
    expect(res.body).toEqual({
      type: 'urn:ihub:problem:BAD_REQUEST',
      title: 'The request is not valid.',
      status: 400,
      detail: 'Invalid JSON body',
      code: 'BAD_REQUEST'
    });
  });

  it('answers 503 UNATTENDED_RUNS_PAUSED while an admin paused unattended runs', async () => {
    webhooks.ref = refOf({ secret: 's' }, true);
    const { fired } = webhooks;
    webhooks.fired = { held: true };
    try {
      const res = await hook().send('{}').expect(503);
      expect(res.body.code).toBe('UNATTENDED_RUNS_PAUSED');
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    } finally {
      webhooks.fired = fired;
    }
    // The held call was given back: the same call starts the run now.
    const taken = await hook().send('{}').expect(202);
    expect(taken.body).toEqual({
      executionId: expect.stringMatching(/^wf-exec-/),
      workflowId: 'wf1',
      status: 'running',
      startedAt: '2026-12-28T20:00:00.000Z'
    });
    expect(taken.headers.location).toBe(`/api/workflows/executions/${taken.body.executionId}`);

    const again = await hook().send('{}').expect(409);
    expect(again.body.code).toBe('WEBHOOK_REPLAYED');
    expect(again.body.details).toEqual({ executionId: taken.body.executionId });
  });

  it('pages my executions by cursor as { items, nextCursor }', async () => {
    const first = await request(app).get('/api/workflows/my-executions?limit=2').expect(200);
    expect(first.body.items.map(e => e.id)).toEqual(['e0', 'e1']);
    const last = await request(app)
      .get('/api/workflows/my-executions')
      .query({ limit: 4, cursor: first.body.nextCursor })
      .expect(200);
    // The cursor stands for position 2: the next page of four holds the three left.
    expect(last.body.items.map(e => e.id)).toEqual(['e2', 'e3', 'e4']);
    expect(last.body.nextCursor).toBeNull();
  });

  it('pages the admin execution list by cursor and keeps total and stats', async () => {
    const first = await request(app)
      .get('/api/admin/workflows/executions?status=all&limit=5')
      .expect(200);
    expect(first.body.items).toHaveLength(5);
    expect(first.body).toMatchObject({ total: 7, stats: { total: 7 } });
    expect(first.body.executions).toBeUndefined();
    // What a person entered stays out; a run of no person keeps it.
    expect(first.body.items.map(e => 'inputPreview' in e || 'pendingCheckpoint' in e)).toEqual([
      true,
      false,
      false,
      false,
      false
    ]);
    const second = await request(app)
      .get('/api/admin/workflows/executions')
      .query({ status: 'all', limit: 5, cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items.map(e => e.id)).toEqual(['x5', 'x6']);
    expect(second.body.nextCursor).toBeNull();
  });

  it('refuses a cursor it did not issue with INVALID_CURSOR', async () => {
    const res = await request(app).get('/api/workflows/my-executions?cursor=bogus').expect(400);
    expect(res.body.code).toBe('INVALID_CURSOR');
  });
});

describe('GET /api/workflows/:id', () => {
  const workflow = { id: 'wf-off', name: { en: 'Off' }, enabled: false };

  beforeEach(() => {
    jest.spyOn(configStore, 'listDocuments').mockResolvedValue([{ data: workflow }]);
  });
  afterEach(() => jest.restoreAllMocks());

  it('hides a disabled workflow from a regular user', async () => {
    const res = await request(app).get('/api/workflows/wf-off').expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('answers a disabled workflow to an admin, so the Location of a create resolves', async () => {
    const res = await request(app)
      .get('/api/workflows/wf-off')
      .set('x-test-admin', '1')
      .expect(200);
    expect(res.body.id).toBe('wf-off');
  });

  it('answers a disabled workflow to a content admin whose groups grant it, who edits it', async () => {
    const res = await request(app)
      .get('/api/workflows/wf-off')
      .set('x-test-content-admin', '1')
      .set('x-test-grants', 'wf-off')
      .expect(200);
    expect(res.body.id).toBe('wf-off');
  });

  it('answers a disabled workflow no group grants to a content admin as not found (#4339)', async () => {
    await request(app)
      .get('/api/workflows/wf-off')
      .set('x-test-content-admin', '1')
      .set('x-test-grants', 'other')
      .expect(404);
  });
});
