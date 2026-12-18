// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/runs/{runId}/plan` (#3788): the steps of the definition a
 * version 2 run executes. The run's read check decides who may see it; a run
 * that is not a version 2 workflow has no plan (404); a run whose definition
 * is gone answers 409 `WORKFLOW_DEFINITION_MISSING`.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { auth: { ok: true, meta: {} }, intent: null };

const realAuth = await import('../middleware/authRequired.js');
jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  ...realAuth,
  authRequired: (req, res, next) => {
    req.user = { id: 'ada', groups: [] };
    next();
  }
}));
jest.unstable_mockModule('../services/loop/runAccess.js', () => ({
  authorizeRun: async (_runId, _user, { intent }) => {
    state.intent = intent;
    return state.auth;
  },
  authorizeInteraction: async () => true
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { default: registerRunRoutes } = await import('../routes/runs.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const RECORD = {
  v: 1,
  executionId: 'run1',
  revision: 1,
  definitionHash: 'sha256:abc',
  definition: {
    id: 'wf',
    schemaVersion: 2,
    steps: [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
      {
        id: 'report',
        kind: 'write-result',
        title: { en: 'Report', de: 'Bericht' },
        name: 'r.md',
        template: '{{topic}}',
        variables: { topic: 'input.topic' }
      },
      {
        id: 'tidy',
        kind: 'write-result',
        name: 't.md',
        template: '{{r}}',
        variables: { r: 'steps.report.output.artifact.text' }
      }
    ]
  },
  source: { kind: 'workflow', workflowId: 'wf', locked: true }
};

const stored = { state: null, record: RECORD };
const deps = {
  workflowEngineV2: { getState: async () => stored.state },
  workflowDefinitions: {
    get: async () => {
      if (!stored.record) {
        const error = new Error('missing');
        error.code = 'WORKFLOW_DEFINITION_MISSING';
        throw error;
      }
      return stored.record;
    }
  }
};

const app = express();
app.use(express.json());
registerRunRoutes(app, deps);
app.use(errorHandler);

beforeEach(() => {
  state.auth = { ok: true, meta: {} };
  state.intent = null;
  stored.state = {
    engine: 'v2',
    status: 'running',
    steps: { start: { status: 'completed' }, report: { status: 'running' } }
  };
  stored.record = RECORD;
});

describe('GET /api/runs/:runId/plan', () => {
  it('returns the steps of the definition the run started with', async () => {
    const res = await request(app).get('/api/runs/run1/plan').expect(200);
    expect(state.intent).toBe('read');
    expect(res.body).toEqual({
      runId: 'run1',
      status: 'running',
      revision: 1,
      definitionHash: 'sha256:abc',
      locked: true,
      steps: [
        {
          id: 'start',
          kind: 'start',
          title: 'Start',
          status: 'completed',
          parent: null,
          after: [],
          chatVisible: false
        },
        {
          id: 'report',
          kind: 'write-result',
          title: 'Report',
          status: 'running',
          parent: null,
          after: [],
          chatVisible: true
        },
        {
          id: 'tidy',
          kind: 'write-result',
          title: 'Write result',
          status: 'pending',
          parent: null,
          after: ['report'],
          chatVisible: true
        }
      ]
    });
  });

  it('titles the steps in the language asked for', async () => {
    const res = await request(app).get('/api/runs/run1/plan?lang=de').expect(200);
    expect(res.body.steps.map(step => step.title)).toEqual([
      'Start',
      'Bericht',
      'Ergebnis schreiben'
    ]);
  });

  it('refuses a caller who may not read the run', async () => {
    state.auth = { ok: false, status: 403 };
    const res = await request(app).get('/api/runs/run1/plan').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    state.auth = { ok: false, status: 404 };
    await request(app).get('/api/runs/run1/plan').expect(404);
  });

  it('has no plan for a run that is not a version 2 workflow', async () => {
    stored.state = { status: 'running' };
    const res = await request(app).get('/api/runs/run1/plan').expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
    stored.state = null;
    await request(app).get('/api/runs/run1/plan').expect(404);
  });

  it('answers 409 when the definition of the run is gone', async () => {
    stored.record = null;
    const res = await request(app).get('/api/runs/run1/plan').expect(409);
    expect(res.body.code).toBe('WORKFLOW_DEFINITION_MISSING');
  });
});
