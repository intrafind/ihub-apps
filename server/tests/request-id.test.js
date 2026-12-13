// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every response carries the id of its request as `X-Request-Id`, and every
 * problem+json body carries the same id as the extension member `requestId`
 * (docs/error-responses.md): a user quotes it, an admin finds the request's
 * log lines and audit entries by it. The id is minted by the server; one a
 * client sends is not echoed (it would reach the logs untrusted).
 *
 * Slice S1b of the iFinder project browser (the iFinder errors name their
 * cause, and the request they belong to).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import winston from 'winston';

jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: { getPlatform: () => ({}) }
}));

const { setupMiddleware } = await import('../middleware/setup.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { ServiceError } = await import('../utils/ServiceError.js');
const { toErrorResponse } = await import('../utils/errorResponse.js');
const { getContext } = await import('../utils/requestContext.js');
const { default: logger, addLogTransport } = await import('../utils/logger.js');

/** What reaches the log, after the logger merged the request context in. */
const logLines = [];
addLogTransport(
  new (class extends winston.Transport {
    log(info, callback) {
      logLines.push(info);
      callback();
    }
  })()
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function createTestApp() {
  const app = express();
  setupMiddleware(app, {});
  app.get('/api/ok', (req, res) => res.json({ requestId: getContext()?.requestId }));
  app.get('/api/logs', (req, res) => {
    logger.warn('Request id probe', { component: 'RequestIdTest' });
    res.status(204).end();
  });
  app.get('/api/bad', () => {
    throw new ServiceError('VALIDATION_FAILED', 'Invalid query', {
      details: [{ path: ['q'], code: 'QUERY_SYNTAX', message: 'cannot be read' }]
    });
  });
  app.get('/api/upstream', () => {
    throw new ServiceError('UPSTREAM_ERROR', 'iFinder could not answer the request');
  });
  app.get('/api/crash', () => {
    throw new Error('ECONNREFUSED 10.0.0.7:8443 secret path');
  });
  app.use(errorHandler);
  return app;
}

const app = createTestApp();

describe('Given any request, then the response names it', () => {
  test('Given a successful request, then the response carries X-Request-Id, the id of the request context', async () => {
    const res = await request(app).get('/api/ok');
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toMatch(UUID);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  test('Given two requests, then each has its own id', async () => {
    const first = await request(app).get('/api/ok');
    const second = await request(app).get('/api/ok');
    expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
  });

  test('Given a client that sends X-Request-Id, then the server mints its own', async () => {
    const res = await request(app).get('/api/ok').set('X-Request-Id', 'client-chosen<script>');
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  test('Given an unknown route, then the 404 carries X-Request-Id', async () => {
    const res = await request(app).get('/api/nothing-here');
    expect(res.status).toBe(404);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });
});

describe('Given a request that logs, then its log line carries the same id', () => {
  test('the log line of a request holds requestId equal to X-Request-Id', async () => {
    logLines.length = 0;
    const res = await request(app).get('/api/logs');
    const line = logLines.find(entry => entry.component === 'RequestIdTest');
    expect(line).toBeDefined();
    expect(line.requestId).toBe(res.headers['x-request-id']);
  });
});

describe('Given a request that fails, then the problem body carries requestId', () => {
  test.each([
    ['a 400 validation problem', '/api/bad', 400],
    ['a 502 upstream problem', '/api/upstream', 502],
    ['a 500 from an unexpected error', '/api/crash', 500]
  ])('Given %s, then requestId equals X-Request-Id', async (_label, path, status) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.headers['x-request-id']).toMatch(UUID);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    expect(res.body.code).toEqual(expect.any(String));
  });

  test('Given a 500, then the detail stays generic while the request id is there to quote', async () => {
    const res = await request(app).get('/api/crash');
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.7');
    expect(res.body.requestId).toMatch(UUID);
  });
});

describe('toErrorResponse outside a request', () => {
  test('without a request context, the body has no requestId', () => {
    const { body } = toErrorResponse(new ServiceError('NOT_FOUND', 'Document not found'));
    expect(body).not.toHaveProperty('requestId');
  });

  test('an explicit request id is used', () => {
    const { body } = toErrorResponse(new ServiceError('NOT_FOUND', 'Document not found'), {
      requestId: 'req-1'
    });
    expect(body.requestId).toBe('req-1');
  });

  test('the RFC 6749 shape of the OAuth endpoints stays as it is', () => {
    const { body } = toErrorResponse(new ServiceError('BAD_REQUEST', 'bad'), {
      rfc: true,
      requestId: 'req-1'
    });
    expect(body).not.toHaveProperty('requestId');
  });
});
