// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The log lines of a model call inside an HTTP request carry the request's
 * id (reviewer finding RV1 on #4126).
 *
 * The logger adds the request context's `requestId` (the `X-Request-Id` a
 * user quotes) to a line only when the line has no `requestId` of its own.
 * LLMClient logged its own per-call id under that name, so its lines never
 * carried the request's id and `jq 'select(.requestId == "…")'` missed them.
 * The per-call id is now `llmRequestId` on a log line; the run ledger, the
 * usage record and the result keep `requestId`.
 *
 * How to run: `node --test server/tests/loop/llmClientRequestIdLog.test.js`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import winston from 'winston';
import { addLogTransport } from '../../utils/logger.js';
import { runWithContext } from '../../utils/requestContext.js';
import { makeClient, textResponse } from './helpers/llmFixtures.js';

const lines = [];
addLogTransport(
  new (class extends winston.Transport {
    log(info, callback) {
      lines.push(info);
      callback();
    }
  })()
);

const REQUEST_ID = '0d6c2f7e-1b2a-4c3d-8e4f-5a6b7c8d9e0f';

test('Given a model call inside a request that fails after its retries, when it logs, then each line carries the request id and the call id as llmRequestId', async () => {
  lines.length = 0;
  const { client } = makeClient({
    transport: async () => textResponse('busy', { status: 503 }),
    maxRetries: 1
  });
  // `runWithContext` returns nothing: wait for the call inside it.
  const failure = await new Promise(resolve =>
    runWithContext({ requestId: REQUEST_ID }, () =>
      client
        .execute({ modelId: 'oa', messages: [{ role: 'user', content: 'hi' }] })
        .then(() => resolve(null), resolve)
    )
  );
  assert.ok(failure, 'the call fails');
  const retried = lines.find(line => line.message === 'Transient LLM error — retrying');
  const failed = lines.find(
    line => line.message === 'LLM request failed after exhausting transient retries'
  );
  for (const line of [retried, failed]) {
    assert.ok(line, 'the line is logged');
    assert.equal(line.requestId, REQUEST_ID);
    assert.match(line.llmRequestId, /^req-/);
  }
  assert.equal(retried.llmRequestId, failed.llmRequestId);
});
