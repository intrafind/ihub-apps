// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Choosing the endpoint of a model with several servers: a chat stays on one,
 * a full or failing one is left, and what comes back is not flipped to.
 */
import '../support/scratchContents.js';
import { beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

const { default: configCache } = await import('../../configCache.js');
const { initializeMetrics } = await import('../../telemetry/metrics.js');
const { LLMError } = await import('../../services/loop/contracts/errors.js');
const { openEndpointRoute, rankEndpoints, endpointFailureOf, resetEndpointHealthForTests } =
  await import('../../services/loop/endpointRoute.js');
const { resetEndpointLoadForTests } = await import('../../services/loop/endpointLoad.js');
const { withRunScope, currentRootChat } = await import('../../utils/runScope.js');

const modelWith = (count, extra = {}) => ({
  id: 'qwen',
  provider: 'openai',
  modelId: 'qwen',
  endpoints: Array.from({ length: count }, (_, i) => ({
    url: `http://gpu-${i}:8000/v1/chat/completions`
  })),
  ...extra
});

let clock;
let counters;

function useModel(model) {
  configCache.cache.set('config/platform.json', { data: {} });
  configCache.cache.set('config/models.json', { data: [model] });
  return model;
}

/** Start a call and return its route; the call runs until `route.release()`. */
async function startCall(model, chat) {
  const route = openEndpointRoute(model, chat);
  await route.pick();
  return route;
}

/** The endpoint one whole call of a chat went to. */
async function endpointOfCall(model, chat) {
  const route = await startCall(model, chat);
  const { index } = route.current.endpoint;
  route.answered();
  route.release();
  return index;
}

beforeEach(() => {
  clock = 1_000_000;
  resetEndpointHealthForTests({ clock: () => clock });
  resetEndpointLoadForTests();
  counters = {};
  const meter = {
    createHistogram: () => ({ record() {} }),
    createCounter: name => (counters[name] = { add: mock.fn() }),
    createUpDownCounter: () => ({ add() {} }),
    createObservableGauge: () => ({ addCallback() {} })
  };
  initializeMetrics({ getMeter: () => meter });
});

const counted = name => counters[name].add.mock.calls.map(call => call.arguments[1]);

describe('affinity', () => {
  it('has no route for a model with a url', () => {
    assert.equal(openEndpointRoute({ id: 'm', url: 'http://one' }, 'chat'), null);
  });

  it('sends every call of a chat to the same endpoint and spreads the chats', async () => {
    const model = useModel(modelWith(4));
    const perEndpoint = [0, 0, 0, 0];
    for (let chat = 0; chat < 400; chat++) {
      const first = await endpointOfCall(model, `chat-${chat}`);
      assert.equal(await endpointOfCall(model, `chat-${chat}`), first);
      perEndpoint[first] += 1;
    }
    for (const chats of perEndpoint) assert.ok(chats > 60 && chats < 140, String(perEndpoint));
  });

  it('moves only the chats of an endpoint that was removed', () => {
    const { endpoints } = modelWith(4);
    for (let chat = 0; chat < 200; chat++) {
      const before = endpoints[rankEndpoints(endpoints, `c${chat}`)[0]].url;
      const left = endpoints.slice(0, 3);
      const after = left[rankEndpoints(left, `c${chat}`)[0]].url;
      if (before !== endpoints[3].url) assert.equal(after, before);
    }
  });

  it('gives a sub-agent the chat of the answer that started it', () => {
    withRunScope({ runId: 'r1', chatId: 'chat-1' }, () => {
      withRunScope({ runId: 'r2', parentRunId: 'r1', chatId: 'agent:r1:x' }, () => {
        assert.equal(currentRootChat(), 'chat-1');
      });
    });
    withRunScope({ runId: 'r3' }, () => assert.equal(currentRootChat(), 'r3'));
    assert.equal(currentRootChat(), null);
  });
});

describe('bounded load', () => {
  it('leaves a full endpoint, and the chat stays where it moved', async () => {
    const model = useModel(modelWith(2, { concurrency: 1 }));
    const home = await endpointOfCall(model, 'mine');
    // Another chat with the same first choice fills it.
    let other = 0;
    while (rankEndpoints(model.endpoints, `o${other}`)[0] !== home) other += 1;
    const busy = await startCall(model, `o${other}`);
    const moved = await endpointOfCall(model, 'mine');
    assert.notEqual(moved, home);
    busy.release();
    // The first endpoint is free again, but the history is cached on the other one now.
    assert.equal(await endpointOfCall(model, 'mine'), moved);
  });

  it('uses the concurrency of the endpoint before that of the model', async () => {
    const model = modelWith(2, { concurrency: 1 });
    model.endpoints[0].concurrency = 2;
    model.endpoints[1].concurrency = 2;
    useModel(model);
    const first = await startCall(model, 'a');
    const second = await startCall(model, 'a');
    assert.equal(second.current.endpoint.index, first.current.endpoint.index);
  });

  it('keeps the chat at home when only a call beside a running one overflows', async () => {
    const model = useModel(modelWith(2, { concurrency: 1 }));
    const answer = await startCall(model, 'mine');
    const home = answer.current.endpoint.index;
    const beside = await startCall(model, 'mine');
    assert.notEqual(beside.current.endpoint.index, home);
    beside.release();
    answer.release();
    assert.equal(await endpointOfCall(model, 'mine'), home);
  });

  it("goes to the chat's own endpoint when all are full", async () => {
    const model = useModel(modelWith(2, { concurrency: 1 }));
    const home = rankEndpoints(model.endpoints, 'mine')[0];
    const running = [await startCall(model, 'x'), await startCall(model, 'y')];
    assert.equal(new Set(running.map(r => r.current.endpoint.index)).size, 2);
    assert.equal(await endpointOfCall(model, 'mine'), home);
  });
});

describe('health', () => {
  it('skips a failed endpoint for 30 seconds, doubling up to 5 minutes', async () => {
    const model = useModel(modelWith(2));
    const breaks = [];
    const home = rankEndpoints(model.endpoints, 'c')[0];
    for (let round = 0; round < 6; round++) {
      // A chat that never moved, so each round asks the same endpoint first.
      resetEndpointLoadForTests();
      const route = await startCall(model, 'c');
      assert.equal(route.current.endpoint.index, home);
      route.failed('unavailable');
      const from = clock;
      for (;;) {
        clock += 1000;
        resetEndpointLoadForTests();
        const probe = await startCall(model, 'c');
        const { index } = probe.current.endpoint;
        probe.release();
        if (index === home) break;
      }
      breaks.push((clock - from) / 1000);
    }
    assert.deepEqual(breaks, [30, 60, 120, 240, 300, 300]);
  });

  it('forgets the failures once the endpoint answers', async () => {
    const model = useModel(modelWith(1));
    for (let round = 0; round < 2; round++) {
      const route = await startCall(model, 'c');
      route.failed('timeout');
      assert.equal(counted('ihub.model.endpoint.down_marks').length, round + 1);
      clock += 30_000;
      await endpointOfCall(model, 'c');
    }
  });

  it('tries each endpoint once, then the least recently failed one', async () => {
    const model = useModel(modelWith(3));
    const route = openEndpointRoute(model, 'c');
    const order = [];
    while (await route.pick()) {
      order.push(route.current.endpoint.index);
      clock += 1000;
      route.failed('unavailable');
    }
    assert.deepEqual(order, rankEndpoints(model.endpoints, 'c'));
    assert.equal(await endpointOfCall(model, 'other chat'), order[0]);
  });

  it('counts calls and breaks per endpoint, with closed labels only', async () => {
    const model = useModel(modelWith(2));
    const route = await startCall(model, 'secret-chat-id');
    const { index } = route.current.endpoint;
    route.failed('unavailable');
    await route.pick();
    route.answered();
    route.release();
    route.release();
    const labels = { 'gen_ai.request.model': 'qwen' };
    assert.deepEqual(counted('ihub.model.endpoint.calls'), [
      { ...labels, 'model.endpoint': String(index), 'endpoint.outcome': 'failed' },
      { ...labels, 'model.endpoint': String(1 - index), 'endpoint.outcome': 'answered' }
    ]);
    assert.deepEqual(counted('ihub.model.endpoint.down_marks'), [
      { ...labels, 'model.endpoint': String(index), 'failover.reason': 'unavailable' }
    ]);
  });
});

describe('endpointFailureOf', () => {
  const reasonOf = (fields, stopped) => endpointFailureOf(new LLMError('x', fields), stopped);

  it('blames the endpoint for connection errors, 5xx and 429', () => {
    assert.equal(reasonOf({ code: 'NETWORK', providerCode: 'ECONNREFUSED' }), 'unavailable');
    // A connection dropped mid-answer reads as aborted, though nobody stopped the call.
    assert.equal(reasonOf({ code: 'ABORTED' }, false), 'unavailable');
    assert.equal(reasonOf({ code: 'NETWORK', providerCode: 'DNS' }), 'unavailable');
    assert.equal(reasonOf({ code: 'TIMEOUT', providerCode: 'CONNECT_TIMEOUT' }), 'unavailable');
    assert.equal(reasonOf({ code: 'PROVIDER_ERROR', status: 500 }), 'unavailable');
    assert.equal(reasonOf({ code: 'PROVIDER_ERROR', status: 503 }), 'overloaded');
    assert.equal(reasonOf({ code: 'RATE_LIMITED', status: 429 }), 'rate_limit');
  });

  it("does not blame it for the request, a stop or the caller's deadline", () => {
    assert.equal(reasonOf({ code: 'INVALID_REQUEST', status: 400 }), null);
    assert.equal(reasonOf({ code: 'AUTH_FAILED', status: 401 }), null);
    assert.equal(reasonOf({ code: 'CONTEXT_WINDOW_EXCEEDED', status: 500 }), null);
    assert.equal(reasonOf({ code: 'ABORTED' }, true), null);
    assert.equal(reasonOf({ code: 'TIMEOUT', providerCode: 'TIMEOUT' }), null);
  });
});
