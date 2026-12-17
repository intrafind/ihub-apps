// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Old node types can no longer be added (#3774): the admin save routes refuse
 * a new legacy workflow and a legacy workflow whose nodes of a type grew, with
 * `WORKFLOW_LEGACY_NODE_ADD` (400). Changing and removing existing nodes stays
 * possible, and a version 2 workflow saves as before.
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

const { default: configCache } = await import('../configCache.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { legacyNodeTypesAdded } = await import('../services/workflow/workflowSaveChecks.js');

configCache.getFeatures = () => ({ workflows: true });
configCache.refreshWorkflowsCache = () => {};

const stored = new Map();
configStore.listDocuments = async () =>
  [...stored.entries()].map(([key, data]) => ({ key, path: `workflows/${key}.json`, data }));
configStore.writeJson = async (relPath, data) => {
  stored.set(relPath.replace(/^workflows\//, '').replace(/\.json$/, ''), data);
};

const app = express();
app.use(express.json());
// The workflow routes check who may manage a workflow, so the request comes from an admin.
app.use((req, res, next) => {
  req.user = { id: 'admin', groups: ['admins'], isAdmin: true, isContentAdmin: true };
  next();
});
registerWorkflowRoutes(app, { workflowEngine: {} });
app.use(errorHandler);

const node = (id, type, config = {}) => ({
  id,
  type,
  name: { en: id },
  position: { x: 0, y: 0 },
  config
});

/** start → (middle nodes) → end, connected in a row. */
function legacy(middle = [node('ask', 'prompt', { prompt: 'Hi' })]) {
  const nodes = [node('start', 'start'), ...middle, node('end', 'end', { output: 'input' })];
  return {
    id: 'old-flow',
    name: { en: 'Old flow' },
    description: { en: 'A legacy workflow' },
    version: '1.0.0',
    nodes,
    edges: nodes.slice(1).map((target, index) => ({
      id: `e${index}`,
      source: nodes[index].id,
      target: target.id
    }))
  };
}

const v2 = {
  id: 'new-flow',
  name: { en: 'New flow' },
  description: { en: 'Built from steps' },
  version: '1.0.0',
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    { id: 'answer', kind: 'agent-step', instructions: 'Write about the topic' }
  ]
};

beforeEach(() => stored.clear());

describe('saving a legacy workflow', () => {
  it('refuses a new legacy workflow', async () => {
    const res = await request(app).post('/api/workflows').send(legacy()).expect(400);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('WORKFLOW_LEGACY_NODE_ADD');
    expect(res.body.details).toEqual({ nodeTypes: ['end', 'prompt', 'start'] });
    expect(stored.has('old-flow')).toBe(false);
  });

  it('refuses a save that adds a node of an old type', async () => {
    stored.set('old-flow', legacy());
    const grown = legacy([node('ask', 'prompt', { prompt: 'Hi' }), node('more', 'prompt')]);
    const res = await request(app).put('/api/workflows/old-flow').send(grown).expect(400);
    expect(res.body.code).toBe('WORKFLOW_LEGACY_NODE_ADD');
    expect(res.body.detail).toContain('prompt');
    expect(stored.get('old-flow').nodes).toHaveLength(3);
  });

  it('refuses a node that changes into a type the file has fewer of', async () => {
    stored.set('old-flow', legacy());
    const changed = legacy([node('ask', 'human', { message: { en: 'Go on?' } })]);
    const res = await request(app).put('/api/workflows/old-flow').send(changed).expect(400);
    expect(res.body.details).toEqual({ nodeTypes: ['human'] });
  });

  it('saves an edit of an existing node', async () => {
    stored.set('old-flow', legacy());
    const edited = legacy([node('ask', 'prompt', { prompt: 'Hello there' })]);
    await request(app).put('/api/workflows/old-flow').send(edited).expect(200);
    expect(stored.get('old-flow').nodes[1].config.prompt).toBe('Hello there');
  });

  it('saves the removal of a node', async () => {
    stored.set('old-flow', legacy([node('a', 'prompt'), node('b', 'prompt')]));
    await request(app)
      .put('/api/workflows/old-flow')
      .send(legacy([node('a', 'prompt')]))
      .expect(200);
    expect(stored.get('old-flow').nodes.map(entry => entry.id)).toEqual(['start', 'a', 'end']);
  });
});

describe('saving a version 2 workflow', () => {
  it('creates and updates it', async () => {
    await request(app).post('/api/workflows').send(v2).expect(201);
    const edited = {
      ...v2,
      steps: [...v2.steps, { id: 'more', kind: 'agent-step', instructions: 'More' }]
    };
    await request(app).put('/api/workflows/new-flow').send(edited).expect(200);
    expect(stored.get('new-flow').steps).toHaveLength(3);
  });
});

describe('legacyNodeTypesAdded', () => {
  it('counts per type and ignores version 2 workflows', () => {
    const before = { nodes: [{ type: 'start' }, { type: 'prompt' }] };
    expect(
      legacyNodeTypesAdded(before, { nodes: [{ type: 'start' }, { type: 'prompt' }] })
    ).toEqual([]);
    expect(legacyNodeTypesAdded(before, { nodes: [{ type: 'start' }] })).toEqual([]);
    expect(legacyNodeTypesAdded(null, { nodes: [{ type: 'start' }] })).toEqual(['start']);
    expect(legacyNodeTypesAdded(before, { schemaVersion: 2, steps: [] })).toEqual([]);
  });
});
