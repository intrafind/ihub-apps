// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The scope of a run (`utils/runScope.js`): its ids reach every log line
 * written inside it (`utils/logger.js`) and the attributes of a model-call span
 * (`telemetry/attributes.js`), and nothing outside it.
 *
 * Run: node --test server/tests/runScope.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { currentRunScope, withRunScope, RUN_SCOPE_FIELDS } from '../utils/runScope.js';
import logger from '../utils/logger.js';
import { runWithContext } from '../utils/requestContext.js';
import { runSpanAttributes } from '../telemetry/attributes.js';
import {
  configureIdentity,
  principalSpanAttributes,
  pseudonymise,
  resetIdentityForTests,
  setPseudonymKeySource
} from '../telemetry/identity.js';

/** The JSON log lines written while `fn` runs. */
async function linesOf(fn) {
  const lines = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const text = String(chunk);
    for (const line of text.split('\n')) {
      if (line.includes('"run-scope-test"')) lines.push(JSON.parse(line));
    }
    return write(chunk, ...rest);
  };
  try {
    await fn();
    // The console transport writes on the next tick.
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    process.stdout.write = write;
  }
  return lines;
}

const IDS = {
  runId: 'chat-1',
  parentRunId: 'chat-0',
  kind: 'chat',
  principalId: 'u1',
  agentId: null,
  chatId: 'c1',
  modelId: 'm1'
};

test('a scope carries the ids of the run, without the empty ones, only inside it', async () => {
  assert.deepEqual(RUN_SCOPE_FIELDS, [
    'runId',
    'parentRunId',
    'kind',
    'principalId',
    'agentId',
    'chatId',
    'modelId'
  ]);
  assert.equal(currentRunScope(), null);
  const inside = await withRunScope(IDS, async () => {
    await Promise.resolve();
    return currentRunScope();
  });
  assert.deepEqual(
    { ...inside },
    {
      runId: 'chat-1',
      parentRunId: 'chat-0',
      kind: 'chat',
      principalId: 'u1',
      chatId: 'c1',
      modelId: 'm1'
    }
  );
  assert.ok(Object.isFrozen(inside));
  assert.equal(currentRunScope(), null);
});

test('a run started inside another has a scope of its own', () => {
  withRunScope(IDS, () => {
    withRunScope({ runId: 'subagent-1', parentRunId: 'chat-1', kind: 'subagent' }, () => {
      assert.equal(currentRunScope().runId, 'subagent-1');
      assert.equal(currentRunScope().parentRunId, 'chat-1');
    });
    assert.equal(currentRunScope().runId, 'chat-1');
  });
});

test('a log line inside a run carries its ids; one the caller set wins; none outside', async () => {
  configureIdentity({ spans: { userIdMode: 'clear' } });
  const lines = await linesOf(async () => {
    await withRunScope(IDS, async () => {
      logger.info('inside', { component: 'run-scope-test' });
      logger.info('own id', { component: 'run-scope-test', runId: 'mine' });
    });
    logger.info('outside', { component: 'run-scope-test' });
  }).finally(resetIdentityForTests);
  const [inside, own, outside] = lines;
  assert.equal(inside.message, 'inside');
  assert.deepEqual(
    [
      inside.runId,
      inside.parentRunId,
      inside.kind,
      inside.principalId,
      inside.chatId,
      inside.modelId
    ],
    ['chat-1', 'chat-0', 'chat', 'u1', 'c1', 'm1']
  );
  assert.equal('agentId' in inside, false);
  assert.equal(own.runId, 'mine');
  assert.equal(own.kind, 'chat');
  assert.equal(outside.message, 'outside');
  assert.equal('runId' in outside, false);
});

test('the span of a model call carries the ids of its run as attributes', () => {
  configureIdentity({ spans: { userIdMode: 'clear' } });
  try {
    assert.deepEqual(runSpanAttributes({ ...IDS, agentId: 'agent-7' }), {
      'ihub.run.id': 'chat-1',
      'ihub.run.parent_id': 'chat-0',
      'ihub.run.kind': 'chat',
      'ihub.principal.id': 'u1',
      'ihub.agent.id': 'agent-7'
    });
    assert.deepEqual(runSpanAttributes(null), {});
  } finally {
    resetIdentityForTests();
  }
});

test('whom the run acts as follows the user id mode of the spans', () => {
  setPseudonymKeySource(() => 'a'.repeat(64));
  try {
    const hashed = runSpanAttributes(IDS)['ihub.principal.id'];
    assert.equal(hashed, pseudonymise('u1', 'user'));
    assert.notEqual(hashed, 'u1');
    configureIdentity({ spans: { userIdMode: 'off' } });
    const off = runSpanAttributes(IDS);
    assert.equal('ihub.principal.id' in off, false);
    assert.equal(off['ihub.run.id'], 'chat-1');
  } finally {
    resetIdentityForTests();
  }
});

/** The `principalId` of a line written inside a run as `u1`, or `absent`. */
async function principalOnLine(extra = {}) {
  const [line] = await linesOf(() =>
    withRunScope(IDS, () => logger.info('who', { component: 'run-scope-test', ...extra }))
  );
  return 'principalId' in line ? line.principalId : 'absent';
}

test('whom a run acts as is on a log line only as the user id mode of the spans allows', async () => {
  setPseudonymKeySource(() => 'b'.repeat(64));
  try {
    const hashed = await principalOnLine();
    assert.match(hashed, /^[0-9a-f]{32}$/);
    assert.notEqual(hashed, 'u1');
    assert.equal(hashed, principalSpanAttributes('u1')['ihub.principal.id']);

    configureIdentity({ spans: { userIdMode: 'off' } });
    assert.equal(await principalOnLine(), 'absent');

    configureIdentity({ spans: { userIdMode: 'clear' } });
    assert.equal(await principalOnLine(), 'u1');
  } finally {
    resetIdentityForTests();
  }
});

test('a principalId the caller sets follows the same user id mode', async () => {
  const callerSet = { principalId: 'set-by-caller' };
  const outside = async () => {
    const [line] = await linesOf(() =>
      logger.info('who', { component: 'run-scope-test', ...callerSet })
    );
    return 'principalId' in line ? line.principalId : 'absent';
  };
  resetIdentityForTests();
  try {
    // No key yet: left out, never in clear text.
    assert.equal(await principalOnLine(callerSet), 'absent');
    assert.equal(await outside(), 'absent');

    setPseudonymKeySource(() => 'b'.repeat(64));
    const hashed = pseudonymise('set-by-caller', 'user');
    assert.equal(await principalOnLine(callerSet), hashed);
    assert.equal(await outside(), hashed);
    // A caller's empty value is left out, not replaced by whom the run acts as.
    assert.equal(await principalOnLine({ principalId: '' }), 'absent');

    configureIdentity({ spans: { userIdMode: 'off' } });
    assert.equal(await principalOnLine(callerSet), 'absent');
    assert.equal(await outside(), 'absent');

    configureIdentity({ spans: { userIdMode: 'clear' } });
    assert.equal(await principalOnLine(callerSet), 'set-by-caller');
    assert.equal(await outside(), 'set-by-caller');
  } finally {
    resetIdentityForTests();
  }
});

test('without a key yet, whom a run acts as is left out of a log line, never in clear text', async () => {
  resetIdentityForTests();
  assert.equal(await principalOnLine(), 'absent');
});

/** The lines `logger.error(err)` writes for each error, inside a run (and a request). */
async function errorLines(errors) {
  // An Error passed alone carries no component: find its lines by the run id.
  const lines = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    for (const line of String(chunk).split('\n')) {
      if (line.includes('"error-run"')) lines.push(JSON.parse(line));
    }
    return write(chunk, ...rest);
  };
  try {
    await withRunScope({ ...IDS, runId: 'error-run' }, () =>
      runWithContext({ userId: 'u1' }, () => {
        for (const err of errors) logger.error(err);
      })
    );
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    process.stdout.write = write;
  }
  return lines;
}

test('an Error logged alone inside a run keeps its message, name and stack', async () => {
  const plain = new Error('offline');
  const own = Object.assign(new Error('refused'), { code: 'ECONNREFUSED', kind: 'mine' });
  // In clear mode the request's user is on the line as userId, so the test
  // also shows that the request context is still merged into such a line.
  configureIdentity({ spans: { userIdMode: 'clear' } });
  const [first, second] = await errorLines([plain, own]).finally(resetIdentityForTests);
  assert.equal(first.message, 'offline');
  assert.equal(first.name, 'Error');
  assert.match(first.stack, /offline/);
  assert.equal(first.runId, 'error-run');
  assert.equal(first.userId, 'u1');
  assert.equal(second.message, 'refused');
  assert.equal(second.code, 'ECONNREFUSED');
  assert.equal(second.kind, 'mine');
  assert.equal(second.runId, 'error-run');
  assert.deepEqual(Object.keys(plain), []);
  assert.deepEqual(Object.keys(own), ['code', 'kind']);
});
