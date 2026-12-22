// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/workflows/_draft`: the conversation of the admin workflow editor.
 * Content admins only; a bad conversation is refused before the model is
 * called; a good one returns the draft and stores nothing.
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
const realGenerator = await import('../services/appGenerator.js');
jest.unstable_mockModule('../services/appGenerator.js', () => ({
  ...realGenerator,
  pickDraftModel: () => ({ id: 'stub-model' })
}));

const { default: configCache } = await import('../configCache.js');
const { default: registerWorkflowRoutes } = await import('../routes/workflow/workflowRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

configCache.getFeatures = () => ({ workflows: true });

const complete = jest.fn(async () => ({
  content: JSON.stringify({ steps: [{ id: 'sum', task: 'Two lines.' }], reply: 'Done.' })
}));
let user;
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = user;
  next();
});
registerWorkflowRoutes(app, { workflowEngine: {}, llmClient: { complete } });
app.use(errorHandler);

const ADMIN = { id: 'admin', groups: ['admins'], isAdmin: true, isContentAdmin: true };
const BODY = {
  messages: [{ role: 'user', text: 'Make the summary shorter' }],
  workflow: {
    steps: [
      { id: 'start', kind: 'start' },
      { id: 'sum', kind: 'agent-step', instructions: 'Sum it up.' }
    ]
  },
  language: 'en'
};
const draft = body => request(app).post('/api/workflows/_draft').send(body);

describe('POST /api/workflows/_draft', () => {
  beforeEach(() => {
    user = ADMIN;
    complete.mockClear();
  });

  test('returns the draft of a content admin', async () => {
    const res = await draft(BODY);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      steps: [{ id: 'sum', task: 'Two lines.' }],
      reply: 'Done.'
    });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  test('refuses someone who is no content admin, and a bad conversation, without a model call', async () => {
    const bad = await draft({ ...BODY, messages: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    user = { id: 'ada', groups: ['users'], permissions: {} };
    expect((await draft(BODY)).status).toBe(403);
    expect(complete).not.toHaveBeenCalled();
  });
});
