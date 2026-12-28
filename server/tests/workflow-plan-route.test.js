// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/runs/{runId}/plan` (#3788): the steps of the definition a
 * version 2 run executes. The run's read check decides who may see it; a run
 * that is not a version 2 workflow has no plan (404); a run whose definition
 * is gone answers 409 `WORKFLOW_DEFINITION_MISSING`. `GET .../plan/revisions`
 * and `.../plan/revisions/{n}` list and show the revisions of the plan.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { auth: { ok: true, meta: {} }, values: { ok: true, meta: {} }, intent: null };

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
    if (intent === 'values') return state.values;
    state.intent = intent;
    return state.auth;
  },
  authorizeInteraction: async () => true,
  governanceAccessToInteraction: async () => null,
  isInteractionOfNoPerson: async () => false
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

const stored = { state: null, record: RECORD, revisions: [] };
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
    },
    revisions: async () => stored.revisions,
    revision: async (_runId, n) => stored.revisions.find(entry => entry.revision === n) ?? null
  }
};

const app = express();
app.use(express.json());
registerRunRoutes(app, deps);
app.use(errorHandler);

beforeEach(() => {
  state.auth = { ok: true, meta: {} };
  state.values = { ok: true, meta: {} };
  state.intent = null;
  stored.state = {
    engine: 'v2',
    status: 'running',
    steps: { start: { status: 'completed' }, report: { status: 'running' } }
  };
  stored.record = RECORD;
  stored.revisions = [];
});

describe('GET /api/runs/:runId/plan', () => {
  it('returns the steps of the definition the run started with', async () => {
    const res = await request(app).get('/api/runs/run1/plan').expect(200);
    expect(state.intent).toBe('read');
    expect(res.body).toEqual({
      runId: 'run1',
      status: 'running',
      valuesAvailable: true,
      revision: 1,
      definitionHash: 'sha256:abc',
      locked: true,
      leftOut: null,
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

describe('GET /api/runs/:runId/plan/steps/:stepId', () => {
  it('returns what a step read and returned, not to be cached', async () => {
    stored.state = {
      engine: 'v2',
      status: 'completed',
      data: { topic: 'Rent' },
      steps: {
        start: { status: 'completed', output: { topic: 'Rent' } },
        report: {
          status: 'completed',
          startedAt: '2026-12-22T10:00:01.000Z',
          completedAt: '2026-12-22T10:00:02.000Z',
          output: { artifact: { name: 'r.md', text: 'Rent' } }
        }
      }
    };
    const res = await request(app).get('/api/runs/run1/plan/steps/report?lang=de').expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body).toMatchObject({
      id: 'report',
      title: 'Bericht',
      status: 'completed',
      inputs: [
        {
          name: 'topic',
          from: [{ kind: 'input', title: 'topic' }],
          value: 'Rent',
          shortened: false
        }
      ],
      output: { value: { artifact: { name: 'r.md', text: 'Rent' } }, shortened: false },
      loop: null
    });
  });

  it('refuses someone who may read the run but does not own it, such as an admin', async () => {
    state.values = { ok: false, status: 403 };
    const plan = await request(app).get('/api/runs/run1/plan').expect(200);
    expect(plan.body.valuesAvailable).toBe(false);
    const res = await request(app).get('/api/runs/run1/plan/steps/report').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('answers 404 for an unknown step and 400 for a malformed item', async () => {
    await request(app).get('/api/runs/run1/plan/steps/nope').expect(404);
    await request(app).get('/api/runs/run1/plan/steps/report?item=0').expect(400);
  });
});

describe('GET /api/runs/:runId/plan/revisions', () => {
  const PLANNED = {
    ...RECORD,
    revision: 2,
    definitionHash: 'sha256:two',
    createdAt: '2026-12-19T10:00:00.000Z',
    source: { kind: 'workflow', workflowId: 'wf', locked: false }
  };
  const REVISIONS = [
    {
      v: 1,
      executionId: 'run1',
      revision: 1,
      definitionHash: 'sha256:one',
      definition: { steps: RECORD.definition.steps.slice(0, 2) },
      cause: null,
      changes: null,
      createdAt: '2026-12-19T10:00:00.000Z'
    },
    {
      v: 1,
      executionId: 'run1',
      revision: 2,
      definitionHash: 'sha256:two',
      definition: RECORD.definition,
      cause: { callId: 'call-1', toolId: 'plan_set' },
      changes: { added: ['tidy'], changed: [], removed: [], kept: ['start', 'report'] },
      createdAt: '2026-12-19T10:01:00.000Z'
    }
  ];

  it('lists the revisions of a planned run, oldest first, with their causes', async () => {
    stored.record = PLANNED;
    stored.revisions = REVISIONS;
    const res = await request(app).get('/api/runs/run1/plan/revisions').expect(200);
    expect(state.intent).toBe('read');
    expect(res.body).toEqual({
      items: [
        {
          revision: 1,
          definitionHash: 'sha256:one',
          cause: null,
          changes: null,
          titles: null,
          stepCount: 2,
          createdAt: '2026-12-19T10:00:00.000Z'
        },
        {
          revision: 2,
          definitionHash: 'sha256:two',
          cause: { callId: 'call-1', toolId: 'plan_set' },
          changes: { added: ['tidy'], changed: [], removed: [], kept: ['start', 'report'] },
          titles: { added: ['Write result'], changed: [], removed: [] },
          stepCount: 3,
          createdAt: '2026-12-19T10:01:00.000Z'
        }
      ],
      nextCursor: null,
      locked: false
    });
  });

  it('lists the one revision of a locked run: the definition it started with', async () => {
    const res = await request(app).get('/api/runs/run1/plan/revisions').expect(200);
    expect(res.body.locked).toBe(true);
    expect(res.body.items).toEqual([
      {
        revision: 1,
        definitionHash: 'sha256:abc',
        cause: null,
        changes: null,
        titles: null,
        stepCount: 3
      }
    ]);
  });

  it('names what each revision changed by step titles in the language asked for, with the reason', async () => {
    stored.record = { ...PLANNED, revision: 3 };
    stored.revisions = [
      ...REVISIONS,
      {
        v: 1,
        executionId: 'run1',
        revision: 3,
        definitionHash: 'sha256:three',
        definition: {
          steps: [
            RECORD.definition.steps[0],
            { ...RECORD.definition.steps[2], title: { en: 'Tidy up', de: 'Aufräumen' } },
            { id: 'plan-reapproval-1', kind: 'ask-person', question: 'Go on?' }
          ]
        },
        cause: { callId: 'call-2', toolId: 'plan_close_step', reason: 'The report exists.' },
        changes: {
          added: ['plan-reapproval-1'],
          changed: ['tidy'],
          removed: ['report'],
          kept: ['start']
        },
        createdAt: '2026-12-19T10:02:00.000Z'
      }
    ];
    const res = await request(app).get('/api/runs/run1/plan/revisions?lang=de').expect(200);
    const third = res.body.items[2];
    expect(third.cause.reason).toBe('The report exists.');
    // The approval the server adds is no change of the plan a person reads.
    expect(third.titles).toEqual({ added: [], changed: ['Aufräumen'], removed: ['Bericht'] });
  });

  it('shows one revision with its steps, without statuses', async () => {
    stored.record = PLANNED;
    stored.revisions = REVISIONS;
    const res = await request(app).get('/api/runs/run1/plan/revisions/1?lang=de').expect(200);
    expect(res.body).toEqual({
      runId: 'run1',
      revision: 1,
      definitionHash: 'sha256:one',
      cause: null,
      changes: null,
      createdAt: '2026-12-19T10:00:00.000Z',
      steps: [
        { id: 'start', kind: 'start', title: 'Start', parent: null, after: [], chatVisible: false },
        {
          id: 'report',
          kind: 'write-result',
          title: 'Bericht',
          parent: null,
          after: [],
          chatVisible: true
        }
      ]
    });
  });

  it('answers 404 for a revision the plan does not have and 400 for a malformed number', async () => {
    stored.record = PLANNED;
    stored.revisions = REVISIONS;
    let res = await request(app).get('/api/runs/run1/plan/revisions/3').expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
    res = await request(app).get('/api/runs/run1/plan/revisions/0').expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    await request(app).get('/api/runs/run1/plan/revisions/abc').expect(400);
  });

  it('applies the run read check to the revisions', async () => {
    state.auth = { ok: false, status: 403 };
    await request(app).get('/api/runs/run1/plan/revisions').expect(403);
    await request(app).get('/api/runs/run1/plan/revisions/1').expect(403);
  });
});
