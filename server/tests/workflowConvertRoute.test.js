// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/workflows/{id}/_convert` (#3774): returns a draft of steps made
 * from a legacy workflow and the report of what each node became. It saves
 * nothing, names a legacy tool by the integration action that offers it, and
 * refuses a workflow that is not a legacy one (`WORKFLOW_FORMAT_UNSUPPORTED`)
 * or that does not exist.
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
jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));
jest.unstable_mockModule('../middleware/contentAdminAuth.js', () => ({
  contentAdminAuth: (req, res, next) => next()
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
jest.unstable_mockModule('../services/integrations/integrationTools.js', () => ({
  discoverIntegrationTools: async () => [
    { id: 'draw_flow', _integration: { instanceId: 'diagrams', action: 'draw_flow' } }
  ]
}));

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ workflows: true });
configCache.refreshWorkflowsCache = () => {};

const stored = new Map();
const writes = [];
configStore.listDocuments = async () =>
  [...stored.entries()].map(([key, data]) => ({ key, path: `workflows/${key}.json`, data }));
configStore.writeJson = async relPath => {
  writes.push(relPath);
};

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = { id: 'admin', groups: ['admins'], isAdmin: true, isContentAdmin: true };
  next();
});
registerWorkflowRoutes(app, { workflowEngine: {} });
app.use(errorHandler);

const LEGACY = {
  id: 'old-flow',
  name: { en: 'Old flow', de: 'Alter Ablauf' },
  description: { en: 'A legacy workflow' },
  version: '1.0.0',
  nodes: [
    {
      id: 'start',
      type: 'start',
      config: { inputVariables: [{ name: 'topic', type: 'string' }] }
    },
    {
      id: 'ask',
      type: 'prompt',
      config: { prompt: { en: 'About {{topic}}', de: 'Über {{topic}}' }, outputVariable: 'text' }
    },
    {
      id: 'draw',
      type: 'tool',
      config: { toolId: 'draw_flow', parameters: { title: '{{text}}' } }
    },
    { id: 'end', type: 'end', config: { output: 'text' } }
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'ask' },
    { id: 'e2', source: 'ask', target: 'draw' },
    { id: 'e3', source: 'draw', target: 'end' }
  ]
};

beforeEach(() => {
  stored.clear();
  writes.length = 0;
  stored.set('old-flow', LEGACY);
});

describe('converting a legacy workflow', () => {
  it('returns the draft and the report, in the language asked for, and saves nothing', async () => {
    const res = await request(app)
      .post('/api/workflows/old-flow/_convert')
      .send({ language: 'de' })
      .expect(200);
    expect(res.body.workflow.id).toBe('old-flow-steps');
    expect(res.body.workflow.schemaVersion).toBe(2);
    expect(res.body.workflow.enabled).toBe(false);
    const ask = res.body.workflow.steps.find(step => step.id === 'ask');
    expect(ask.instructions).toBe('Über {{topic}}');
    const draw = res.body.workflow.steps.find(step => step.id === 'draw');
    expect(draw.action).toBe('diagrams:draw_flow');
    expect(res.body.report.map(entry => entry.nodeId)).toEqual(['start', 'ask', 'draw', 'end']);
    expect(res.body.report.find(entry => entry.nodeId === 'draw').outcome).toBe('converted');
    expect(writes).toEqual([]);
  });

  it('refuses a workflow made of steps', async () => {
    stored.set('new-flow', {
      id: 'new-flow',
      name: { en: 'New' },
      description: { en: 'Steps' },
      schemaVersion: 2,
      steps: [{ id: 'start', kind: 'start', inputs: {} }]
    });
    const res = await request(app).post('/api/workflows/new-flow/_convert').send({}).expect(400);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('WORKFLOW_FORMAT_UNSUPPORTED');
  });

  it('answers 404 for a workflow that does not exist', async () => {
    await request(app).post('/api/workflows/nothing/_convert').send({}).expect(404);
  });
});
