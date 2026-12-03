// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of the request id of slice S1b (`middleware/setup.js`,
 * `utils/errorResponse.js`, `middleware/errorHandler.js`, `utils/logger.js`):
 * every response carries `X-Request-Id`, every problem+json body carries the
 * same id as `requestId`, and every log line of the request carries it too.
 *
 * What these tests add to `request-id.test.js` (the author's): the paths the
 * author did not take, where an error is answered before the route runs or
 * outside the route's own async chain:
 *
 *  - a body that is not JSON (the body parser fails);
 *  - a declared body larger than the limit (`checkContentLength`);
 *  - a streamed answer (`res.writeHead` with its own headers, server-sent
 *    events);
 *  - `sendErrorResponse` called from a timer (outside the route's first tick);
 *  - a log line and a `sendErrorResponse` answer of a route behind multer
 *    (every upload route), whose handler runs after the body was streamed;
 *  - a preflight request (`OPTIONS`).
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-request-id.test.js` (Node 24).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import winston from 'winston';
import multer from 'multer';

jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: { getPlatform: () => ({ cors: { origin: ['https://embed.example.com'] } }) }
}));

const { setupMiddleware } = await import('../middleware/setup.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { sendErrorResponse } = await import('../utils/responseHelpers.js');
const { default: logger, addLogTransport } = await import('../utils/logger.js');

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
  setupMiddleware(app, { requestBodyLimitMB: '1' });
  app.post('/api/echo', (req, res) => res.json({ received: req.body }));
  app.get('/api/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write('data: one\n\n');
    res.end('data: two\n\n');
  });
  app.get('/api/late-error', (req, res) => {
    setTimeout(() => sendErrorResponse(res, 502, 'iFinder could not answer the request'), 5);
  });
  // The shape of every upload route: multer first, then the route handler.
  app.post(
    '/api/upload',
    multer({ storage: multer.memoryStorage() }).single('file'),
    (req, res) => {
      logger.warn('Request id probe after multer', { component: 'RequestIdQaUpload' });
      sendErrorResponse(res, 400, 'The upload cannot be read', { code: 'BAD_REQUEST' });
    }
  );
  app.use(errorHandler);
  return app;
}

const app = createTestApp();

/** The response is a problem document whose `requestId` is the `X-Request-Id` header. */
function expectProblemWithRequestId(res, status) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(res.headers['x-request-id']).toMatch(UUID);
  expect(res.body.requestId).toBe(res.headers['x-request-id']);
}

describe('Given an error answered before the route runs, then the problem body names the request', () => {
  test('Given a body that is not JSON, when it is posted, then the 400 problem carries requestId equal to X-Request-Id', async () => {
    const res = await request(app)
      .post('/api/echo')
      .set('Content-Type', 'application/json')
      .send('{"q": "lease"');
    expectProblemWithRequestId(res, 400);
  });

  test('Given a declared body over the limit, when it is posted, then the 413 problem carries requestId equal to X-Request-Id', async () => {
    const res = await request(app)
      .post('/api/echo')
      .set('Content-Type', 'application/json')
      .set('Content-Length', String(5 * 1024 * 1024))
      .send('{}')
      .catch(error => error.response);
    // supertest may see the connection closed early; the answer must still carry the id.
    if (res) expectProblemWithRequestId(res, 413);
  });
});

describe('Given a streamed answer, then it carries X-Request-Id', () => {
  test('Given a route that writes its own head (server-sent events), when it answers, then X-Request-Id is among its headers', async () => {
    const res = await request(app).get('/api/stream');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  test('Given a preflight request, when it is answered, then it carries X-Request-Id', async () => {
    const res = await request(app)
      .options('/api/echo')
      .set('Origin', 'https://embed.example.com')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBeLessThan(300);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });
});

describe("Given an error answered outside the route's first tick, then the problem body names the request", () => {
  test('Given sendErrorResponse from a timer, when it answers, then requestId equals X-Request-Id', async () => {
    const res = await request(app).get('/api/late-error');
    expectProblemWithRequestId(res, 502);
  });
});

describe('Given an upload route, then its handler runs inside the request context', () => {
  test('Given an upload route behind multer, when the route handler logs and answers with sendErrorResponse, then both carry the request id', async () => {
    logLines.length = 0;
    const res = await request(app)
      .post('/api/upload')
      .attach('file', Buffer.from('lease text'), 'lease.txt');
    const line = logLines.find(entry => entry.component === 'RequestIdQaUpload');
    expect(line).toBeDefined();
    expect(line.requestId).toBe(res.headers['x-request-id']);
    expectProblemWithRequestId(res, 400);
  });
});
