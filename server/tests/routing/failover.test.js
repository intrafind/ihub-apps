// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Failover when a model is busy or down (#4516, concept
 * `concepts/auto-model-routing-2026-12/`, "When a model is busy or down").
 *
 * Pinned here: only load and outage failures fail over (never a bad request,
 * a guardrail block, a usage limit or a missing key); a candidate is never
 * cleared lower, never external when the model was internal, never below the
 * chat's level, and has what the turn needs; a model picked by hand fails over
 * only to its own list, "Automatisch" also to the other models it could pick
 * and always on its own; a model that failed three times is skipped for the
 * cooldown; `LLMClient.execute` switches in `auto`, offers the model in `ask`,
 * passes over a candidate that cannot take the turn, and stays on the new
 * model for the rest of the turn; the answer and `run/ended` name the model
 * that answered and why, and the offer reaches the chat as `failoverModel`.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { modelRoutingConfigSchema } from '../../validators/modelRoutingConfigSchema.js';
import { modelConfigSchema } from '../../validators/modelConfigSchema.js';
import {
  buildFailoverPlan,
  failoverCandidates,
  failoverModeFor,
  failoverNeeds,
  failoverReasonOf,
  mayTakeOver
} from '../../services/routing/failover.js';
import {
  isCircuitOpen,
  receiveRemoteFailureForTests,
  recordModelFailure,
  resetModelCircuitsForTests
} from '../../services/routing/modelCircuit.js';
import { LLMError, LLM_ERROR_CODES } from '../../services/loop/contracts/errors.js';
import { LLMClient } from '../../services/loop/LLMClient.js';
import { withFailoverOffer } from '../../services/chat/chatErrors.js';
import { answerFields, answeringModel, publicFailover } from '../../services/run/hosts/ChatHost.js';
import { runEndedData, streamErrorData } from '../../services/loop/contracts/sseV2.js';

const LEVELS = [{ id: 'public' }, { id: 'internal' }, { id: 'confidential' }];

const POLICY = modelRoutingConfigSchema.parse({
  levels: [
    { id: 'public', name: { en: 'Public' } },
    { id: 'internal', name: { en: 'Internal' } },
    { id: 'confidential', name: { en: 'Confidential' } }
  ]
});

const model = (id, extra = {}) => ({
  id,
  provider: 'openai',
  modelType: 'chat',
  enabled: true,
  name: { en: id },
  ...extra
});

const EU_GPT = model('eu-gpt', {
  dataHandling: { maxSensitivity: 'internal' },
  failover: { models: ['cloud-low', 'cloud-same', 'onprem'] }
});
const CLOUD_LOW = model('cloud-low', { dataHandling: { maxSensitivity: 'public' } });
const CLOUD_SAME = model('cloud-same', { dataHandling: { maxSensitivity: 'internal' } });
const ONPREM = model('onprem', {
  dataHandling: { maxSensitivity: 'confidential', hosting: 'internal' }
});
const ONPREM_2 = model('onprem-2', {
  dataHandling: { maxSensitivity: 'confidential', hosting: 'internal' }
});
const MODELS = [EU_GPT, CLOUD_LOW, CLOUD_SAME, ONPREM, ONPREM_2];

const httpError = status =>
  new LLMError(`HTTP ${status}`, {
    code: status === 429 ? LLM_ERROR_CODES.RATE_LIMITED : LLM_ERROR_CODES.PROVIDER_ERROR,
    status
  });

beforeEach(() => resetModelCircuitsForTests());
afterEach(() => resetModelCircuitsForTests());

describe('failover: the configuration', () => {
  it('defaults to ask, takes per-app modes and refuses an unknown mode', () => {
    assert.equal(POLICY.failover.mode, 'ask');
    assert.equal(POLICY.failover.maxWaitSeconds, 20);
    assert.deepEqual(POLICY.failover.circuit, {
      failures: 3,
      windowSeconds: 60,
      cooldownSeconds: 60
    });
    const withApp = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'auto', appModes: { hr: 'off' } }
    });
    assert.equal(failoverModeFor(withApp, 'hr'), 'off');
    assert.equal(failoverModeFor(withApp, 'chat'), 'auto');
    assert.equal(failoverModeFor(null, 'chat'), 'ask');
    assert.equal(
      modelRoutingConfigSchema.safeParse({ levels: POLICY.levels, failover: { mode: 'always' } })
        .success,
      false
    );
  });

  it('takes hosting and a failover list on a model', () => {
    const parsed = modelConfigSchema.safeParse({
      id: 'onprem',
      modelId: 'mistral',
      url: 'http://localhost:1/v1/chat/completions',
      provider: 'openai',
      name: { en: 'Mistral' },
      description: { en: 'On site' },
      dataHandling: { maxSensitivity: 'confidential', hosting: 'internal' },
      failover: { models: ['onprem-2'] }
    });
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.equal(parsed.data.dataHandling.hosting, 'internal');
    assert.deepEqual(parsed.data.failover.models, ['onprem-2']);
  });
});

describe('failover: which failures move the turn', () => {
  it('moves on load and outages', () => {
    assert.equal(failoverReasonOf(httpError(429)), 'rate_limit');
    assert.equal(failoverReasonOf(httpError(503)), 'overloaded');
    assert.equal(failoverReasonOf(httpError(529)), 'overloaded');
    assert.equal(failoverReasonOf(httpError(502)), 'unavailable');
    assert.equal(
      failoverReasonOf(
        new LLMError('refused', { code: LLM_ERROR_CODES.NETWORK, providerCode: 'ECONNREFUSED' })
      ),
      'unavailable'
    );
    assert.equal(
      failoverReasonOf(new LLMError('slow', { code: LLM_ERROR_CODES.TIMEOUT })),
      'timeout'
    );
  });

  it('never moves on what says something about the request or the person', () => {
    for (const status of [400, 401, 403, 404, 413, 500]) {
      assert.equal(failoverReasonOf(httpError(status)), null, `HTTP ${status}`);
    }
    for (const code of [
      LLM_ERROR_CODES.QUOTA_EXCEEDED,
      LLM_ERROR_CODES.GUARDRAIL_BLOCKED,
      LLM_ERROR_CODES.CONTENT_POLICY,
      LLM_ERROR_CODES.CONTEXT_WINDOW_EXCEEDED,
      LLM_ERROR_CODES.ABORTED,
      LLM_ERROR_CODES.INVALID_REQUEST
    ]) {
      assert.equal(failoverReasonOf(new LLMError('x', { code })), null, code);
    }
    // The caller's own deadline for the whole call is no outage of the model.
    for (const providerCode of ['TIMEOUT', 'WALL_CLOCK']) {
      assert.equal(
        failoverReasonOf(new LLMError('late', { code: LLM_ERROR_CODES.TIMEOUT, providerCode })),
        null,
        providerCode
      );
    }
    assert.equal(
      failoverReasonOf(
        new LLMError('idle', { code: LLM_ERROR_CODES.TIMEOUT, providerCode: 'STREAM_IDLE_TIMEOUT' })
      ),
      'timeout'
    );
    // A host name that does not resolve is a setup mistake.
    assert.equal(
      failoverReasonOf(new LLMError('dns', { code: LLM_ERROR_CODES.NETWORK, providerCode: 'DNS' })),
      null
    );
  });
});

describe('failover: who may take over', () => {
  it('is never cleared lower than the model it replaces', () => {
    assert.equal(mayTakeOver({ levels: LEVELS, original: EU_GPT, candidate: CLOUD_LOW }), false);
    assert.equal(mayTakeOver({ levels: LEVELS, original: EU_GPT, candidate: CLOUD_SAME }), true);
  });

  it('never moves an internal model to an external one, even when it is cleared as high', () => {
    const cloudHigh = model('cloud-high', { dataHandling: { maxSensitivity: 'confidential' } });
    assert.equal(mayTakeOver({ levels: LEVELS, original: ONPREM, candidate: cloudHigh }), false);
    assert.equal(mayTakeOver({ levels: LEVELS, original: ONPREM, candidate: ONPREM_2 }), true);
  });

  it("is cleared for the chat's level when the turn was routed", () => {
    assert.equal(
      mayTakeOver({
        levels: LEVELS,
        original: CLOUD_LOW,
        candidate: CLOUD_SAME,
        chatLevel: 'confidential'
      }),
      false
    );
  });

  it('has what the turn needs: tools, pictures, room for the conversation', () => {
    const small = model('small', {
      dataHandling: { maxSensitivity: 'internal' },
      contextWindow: 1000,
      supportsTools: false
    });
    assert.equal(
      mayTakeOver({ levels: LEVELS, original: EU_GPT, candidate: small, needs: { tools: true } }),
      false
    );
    assert.equal(
      mayTakeOver({ levels: LEVELS, original: EU_GPT, candidate: small, needs: { vision: true } }),
      false
    );
    assert.equal(
      mayTakeOver({ levels: LEVELS, original: EU_GPT, candidate: small, needs: { tokens: 5000 } }),
      false
    );
    const needs = failoverNeeds({
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }],
      tools: true
    });
    assert.equal(needs.vision, true);
    assert.equal(needs.tools, true);
  });

  it("tries only a hand-picked model's own list, in its order", () => {
    const list = failoverCandidates({ policy: POLICY, models: MODELS, original: EU_GPT });
    assert.deepEqual(
      list.map(m => m.id),
      ['cloud-same', 'onprem']
    );
    assert.deepEqual(
      failoverCandidates({ policy: POLICY, models: MODELS, original: CLOUD_SAME }),
      []
    );
  });

  it('tries the other models "Automatisch" could pick for a routed turn', () => {
    const list = failoverCandidates({
      policy: POLICY,
      models: MODELS,
      original: ONPREM,
      routed: true,
      chatLevel: 'confidential'
    });
    assert.deepEqual(
      list.map(m => m.id),
      ['onprem-2']
    );
  });

  it('lets "Automatisch" fall back only on models it may pick (router.candidates)', () => {
    const narrow = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      router: { candidates: ['onprem'] }
    });
    assert.deepEqual(
      failoverCandidates({
        policy: narrow,
        models: MODELS,
        original: ONPREM,
        routed: true,
        chatLevel: 'confidential'
      }),
      []
    );
  });

  it("keeps room for the call's output cap in the candidate's window", () => {
    const small = model('small', {
      dataHandling: { maxSensitivity: 'internal' },
      contextWindow: 4096,
      maxOutputTokens: 4096
    });
    const base = { levels: LEVELS, original: CLOUD_SAME, candidate: small };
    assert.equal(mayTakeOver({ ...base, needs: { tokens: 1000 } }), true);
    assert.equal(mayTakeOver({ ...base, needs: { tokens: 1000, maxTokens: 8192 } }), false);
  });

  it('leaves out a model whose circuit is open', () => {
    for (let i = 0; i < 3; i++) recordModelFailure('cloud-same');
    assert.equal(isCircuitOpen('cloud-same'), true);
    assert.deepEqual(
      failoverCandidates({ policy: POLICY, models: MODELS, original: EU_GPT }).map(m => m.id),
      ['onprem']
    );
  });
});

describe('failover: the plan of a turn', () => {
  it('is off without a list for a hand-picked model, and when the app switches it off', () => {
    assert.equal(buildFailoverPlan({ policy: POLICY, models: MODELS, model: CLOUD_SAME }), null);
    const off = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { appModes: { hr: 'off' } }
    });
    assert.equal(
      buildFailoverPlan({ policy: off, models: MODELS, app: { id: 'hr' }, model: EU_GPT }),
      null
    );
  });

  it("reads an app's mode only from the app's own entry", () => {
    const off = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'off' }
    });
    assert.equal(failoverModeFor(off, 'constructor'), 'off');
    assert.equal(failoverModeFor(off, '__proto__'), 'off');
    assert.equal(
      buildFailoverPlan({ policy: off, models: MODELS, app: { id: 'constructor' }, model: EU_GPT }),
      null
    );
  });

  it('knows whether another model could take over, leaving out the ones tried', () => {
    const plan = buildFailoverPlan({ policy: POLICY, models: MODELS, model: EU_GPT });
    assert.equal(plan.hasCandidate(EU_GPT, new Set(['eu-gpt'])), true);
    assert.equal(plan.hasCandidate(ONPREM, new Set(['eu-gpt', 'cloud-same', 'onprem'])), false);
  });

  it('asks for a hand-picked model and switches on its own for "Automatisch"', () => {
    assert.equal(buildFailoverPlan({ policy: POLICY, models: MODELS, model: EU_GPT }).mode, 'ask');
    const routed = buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: ONPREM,
      routing: { level: 'confidential' }
    });
    assert.equal(routed.mode, 'auto');
  });

  it("in enforce mode, takes over only with a model cleared for the chat's level", () => {
    // An approval let EU-GPT (internal) answer a confidential chat: its backups
    // must be cleared for confidential themselves.
    const plan = buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: EU_GPT,
      level: 'confidential'
    });
    assert.equal(plan.next(EU_GPT, new Set()).id, 'onprem');
    const unleveled = buildFailoverPlan({ policy: POLICY, models: MODELS, model: EU_GPT });
    assert.equal(unleveled.next(EU_GPT, new Set()).id, 'cloud-same');
  });

  it('keeps the accepted retry on the model named, even with "every time in this chat"', () => {
    const plan = buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: EU_GPT,
      askOnly: true,
      autoForChat: true
    });
    assert.equal(plan.mode, 'ask');
  });

  it('switches on its own in a chat whose person chose "every time in this chat"', () => {
    const forChat = { policy: POLICY, models: MODELS, model: EU_GPT, autoForChat: true };
    assert.equal(buildFailoverPlan(forChat).mode, 'auto');
    // Only where the app asks: an app with failover off stays off.
    const off = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'off' }
    });
    assert.equal(buildFailoverPlan({ ...forChat, policy: off }), null);
  });
});

describe('failover: the circuit', () => {
  it('opens after three failures within the window and closes after the cooldown', () => {
    let now = 1_000_000;
    resetModelCircuitsForTests({ clock: () => now });
    recordModelFailure('eu-gpt');
    recordModelFailure('eu-gpt');
    assert.equal(isCircuitOpen('eu-gpt'), false);
    assert.equal(recordModelFailure('eu-gpt'), true);
    assert.equal(isCircuitOpen('eu-gpt'), true);
    now += 61_000;
    assert.equal(isCircuitOpen('eu-gpt'), false);
  });

  it('keeps counting through answers in between: only the window lets failures go', () => {
    let now = 1_000_000;
    resetModelCircuitsForTests({ clock: () => now });
    recordModelFailure('eu-gpt');
    now += 1_000;
    recordModelFailure('eu-gpt');
    now += 1_000;
    assert.equal(recordModelFailure('eu-gpt'), true);
  });

  it('counts failures another worker reported', () => {
    let now = 1_000_000;
    resetModelCircuitsForTests({ clock: () => now });
    receiveRemoteFailureForTests({ modelId: 'eu-gpt', at: now, circuit: null });
    receiveRemoteFailureForTests({ modelId: 'eu-gpt', at: now, circuit: null });
    assert.equal(isCircuitOpen('eu-gpt'), false);
    assert.equal(recordModelFailure('eu-gpt'), true);
  });

  it('ignores a failure another worker reports after its window ended', () => {
    let now = 1_000_000;
    resetModelCircuitsForTests({ clock: () => now });
    recordModelFailure('eu-gpt');
    now += 1_000;
    recordModelFailure('eu-gpt');
    receiveRemoteFailureForTests({ modelId: 'eu-gpt', at: now - 62_000, circuit: null });
    assert.equal(isCircuitOpen('eu-gpt'), false, 'a stale failure opens nothing');
    now += 1_000;
    assert.equal(recordModelFailure('eu-gpt'), true, 'the recent ones still count');
  });

  it('forgets failures older than the window', () => {
    let now = 1_000_000;
    resetModelCircuitsForTests({ clock: () => now });
    recordModelFailure('eu-gpt');
    recordModelFailure('eu-gpt');
    now += 61_000;
    assert.equal(recordModelFailure('eu-gpt'), false);
    assert.equal(isCircuitOpen('eu-gpt'), false);
  });
});

/** An LLMClient whose model calls fail or answer as the test says, per model id. */
function scriptedClient(script) {
  const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
  const calls = [];
  client._executeOn = async params => {
    calls.push(params.model.id);
    const outcome = script[params.model.id];
    if (outcome instanceof Error) throw outcome;
    return { answeredBy: params.model.id };
  };
  return { client, calls };
}

describe('failover: LLMClient.execute', () => {
  const messages = [{ role: 'user', content: 'hi' }];

  it('switches on its own in auto and stays on the new model for the rest of the turn', async () => {
    const switched = [];
    const plan = buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: ONPREM,
      routing: { level: 'confidential' },
      onSwitch: info => switched.push(info)
    });
    const { client, calls } = scriptedClient({ onprem: httpError(503) });
    const first = await client.execute({ model: ONPREM, messages, failover: plan });
    assert.equal(first.answeredBy, 'onprem-2');
    assert.equal(switched.length, 1);
    assert.equal(switched[0].reason, 'overloaded');
    assert.equal(switched[0].to.id, 'onprem-2');
    // The next call of the same turn goes to the new model at once.
    const second = await client.execute({ model: ONPREM, messages, failover: plan });
    assert.equal(second.answeredBy, 'onprem-2');
    assert.deepEqual(calls, ['onprem', 'onprem-2', 'onprem-2']);
  });

  it('offers the model in ask and sends nothing to it', async () => {
    const plan = buildFailoverPlan({ policy: POLICY, models: MODELS, model: EU_GPT });
    const { client, calls } = scriptedClient({ 'eu-gpt': httpError(429) });
    await assert.rejects(client.execute({ model: EU_GPT, messages, failover: plan }), err => {
      assert.deepEqual(err.failover, { model: 'cloud-same', reason: 'rate_limit' });
      return true;
    });
    assert.deepEqual(calls, ['eu-gpt']);
  });

  it('never fails over a bad request', async () => {
    const plan = buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: ONPREM,
      routing: { level: 'confidential' }
    });
    const { client, calls } = scriptedClient({ onprem: httpError(400) });
    await assert.rejects(client.execute({ model: ONPREM, messages, failover: plan }), err => {
      assert.equal(err.failover, undefined);
      return true;
    });
    assert.deepEqual(calls, ['onprem']);
  });

  it('passes over a candidate that cannot take the turn and tells the first failure', async () => {
    const auto = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'auto' }
    });
    const plan = buildFailoverPlan({ policy: auto, models: MODELS, model: EU_GPT });
    const first = httpError(503);
    const { client, calls } = scriptedClient({
      'eu-gpt': first,
      'cloud-same': new LLMError('limit', { code: LLM_ERROR_CODES.QUOTA_EXCEEDED })
    });
    const stream = await client.execute({ model: EU_GPT, messages, failover: plan });
    assert.equal(stream.answeredBy, 'onprem');
    assert.deepEqual(calls, ['eu-gpt', 'cloud-same', 'onprem']);
  });

  it('passes over a backup refused at send time after skipping a model in its break', async () => {
    const auto = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'auto' }
    });
    for (let i = 0; i < 3; i += 1) recordModelFailure('eu-gpt');
    assert.equal(isCircuitOpen('eu-gpt'), true);
    const plan = buildFailoverPlan({ policy: auto, models: MODELS, model: EU_GPT });
    const { client, calls } = scriptedClient({
      'cloud-same': new LLMError('flagged', { code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED })
    });
    const stream = await client.execute({ model: EU_GPT, messages, failover: plan });
    assert.equal(stream.answeredBy, 'onprem');
    assert.deepEqual(calls, ['cloud-same', 'onprem']);
  });

  it('goes back to the model in its break when every backup refuses at send time', async () => {
    const auto = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'auto' }
    });
    for (let i = 0; i < 3; i += 1) recordModelFailure('eu-gpt');
    const switched = [];
    const plan = buildFailoverPlan({
      policy: auto,
      models: MODELS,
      model: { ...EU_GPT, failover: { models: ['cloud-same'] } },
      onSwitch: info => switched.push(info)
    });
    const blocked = () => new LLMError('flagged', { code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED });
    const { client, calls } = scriptedClient({ 'cloud-same': blocked() });
    const stream = await client.execute({ model: EU_GPT, messages, failover: plan });
    assert.equal(stream.answeredBy, 'eu-gpt');
    assert.deepEqual(calls, ['cloud-same', 'eu-gpt']);
    plan.confirm();
    assert.equal(switched.length, 0, 'going back records no switch');
  });

  it('never offers or switches to a candidate the usage limit or a guardrail refuses', async () => {
    const vetted = [];
    const guardrails = {
      checkInput: call => {
        vetted.push({ model: call.model.id, record: call.record });
        assert.equal(call.messages.at(-1).content, `disclosed:${call.model.id}`);
        if (call.model.id === 'onprem') {
          throw new LLMError('blocked', { code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED });
        }
        return { verdict: 'pass' };
      }
    };
    const quota = {
      assert: async (_user, candidate) => {
        if (candidate.id === 'cloud-same') {
          throw new LLMError('limit', { code: LLM_ERROR_CODES.QUOTA_EXCEEDED });
        }
      }
    };
    const plan = buildFailoverPlan({
      policy: POLICY,
      models: [...MODELS, model('onprem-3', { dataHandling: ONPREM.dataHandling })],
      model: { ...EU_GPT, failover: { models: ['cloud-same', 'onprem', 'onprem-3'] } }
    });
    const client = new LLMClient({
      usage: null,
      quota,
      contentGuardrails: guardrails,
      // The AI disclosure the call would add is part of what is vetted.
      guardrail: (list, target) => [...list, { role: 'system', content: `disclosed:${target.id}` }]
    });
    const calls = [];
    client._executeOn = async params => {
      calls.push(params.model.id);
      throw httpError(503);
    };
    await assert.rejects(
      client.execute({
        model: EU_GPT,
        messages,
        failover: plan,
        options: { user: { id: 'alice' } }
      }),
      err => {
        assert.deepEqual(err.failover, { model: 'onprem-3', reason: 'overloaded' });
        return true;
      }
    );
    assert.deepEqual(calls, ['eu-gpt'], 'nothing is sent to a candidate that is vetted');
    // The over-limit model is not checked further; the guardrail check records nothing.
    assert.deepEqual(vetted, [
      { model: 'onprem', record: false },
      { model: 'onprem-3', record: false }
    ]);
  });

  it('counts a load failure towards the circuit, with or without a plan', async () => {
    const { client } = scriptedClient({ 'eu-gpt': httpError(503) });
    for (let i = 0; i < 3; i++) {
      await assert.rejects(client.execute({ model: EU_GPT, messages }));
    }
    assert.equal(isCircuitOpen('eu-gpt'), true);
  });
});

/** A stream that yields `chunks`, then throws `error` if given. */
function scriptedStream(chunks, error = null) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
      if (error) throw error;
    }
  };
}

describe('failover: up to the first words of the answer', () => {
  const messages = [{ role: 'user', content: 'hi' }];
  const routedPlan = onSwitch =>
    buildFailoverPlan({
      policy: POLICY,
      models: MODELS,
      model: ONPREM,
      routing: { level: 'confidential' },
      onSwitch
    });

  it('moves on when the stream fails before its first chunk', async () => {
    const switched = [];
    const plan = routedPlan(info => switched.push(info.to.id));
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    client._executeOn = async params =>
      params.model.id === 'onprem'
        ? scriptedStream([], httpError(503))
        : scriptedStream([{ content: ['hello'] }]);
    const stream = await client.execute({ model: ONPREM, messages, failover: plan });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.deepEqual(chunks, [{ content: ['hello'] }]);
    assert.deepEqual(switched, ['onprem-2']);
    assert.equal(plan.answerStarted, true);
  });

  it('never moves once the person saw text, not even in a later step', async () => {
    const plan = routedPlan();
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    let call = 0;
    client._executeOn = async () => {
      call += 1;
      if (call === 1) return scriptedStream([{ content: ['Let me look.'] }]);
      throw httpError(503);
    };
    for await (const chunk of await client.execute({ model: ONPREM, messages, failover: plan })) {
      assert.ok(chunk);
    }
    await assert.rejects(client.execute({ model: ONPREM, messages, failover: plan }), err => {
      assert.equal(err.status, 503);
      assert.equal(err.failover, undefined);
      return true;
    });
    assert.equal(call, 2);
  });

  it('records a switch only once the model that took over answers', async () => {
    const switched = [];
    const auto = modelRoutingConfigSchema.parse({
      levels: POLICY.levels,
      failover: { mode: 'auto' }
    });
    const plan = buildFailoverPlan({
      policy: auto,
      models: MODELS,
      model: EU_GPT,
      onSwitch: info => switched.push(info.to.id)
    });
    const { client } = scriptedClient({
      'eu-gpt': httpError(503),
      'cloud-same': httpError(503),
      onprem: httpError(503)
    });
    await assert.rejects(client.execute({ model: EU_GPT, messages, failover: plan }));
    assert.deepEqual(switched, []);
  });

  it('hands a stop on as a stop, never as the earlier failure', async () => {
    const plan = routedPlan();
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    client._executeOn = async params => {
      if (params.model.id === 'onprem') throw httpError(503);
      throw new LLMError('aborted', { code: LLM_ERROR_CODES.ABORTED });
    };
    await assert.rejects(client.execute({ model: ONPREM, messages, failover: plan }), err => {
      assert.equal(err.code, LLM_ERROR_CODES.ABORTED);
      return true;
    });
  });

  it('counts a failure by model id towards the circuit without a plan', async () => {
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    client.findModel = id => (id === 'eu-gpt' ? EU_GPT : null);
    client._executeOn = async () => {
      throw httpError(503);
    };
    for (let i = 0; i < 3; i++) {
      await assert.rejects(client.execute({ modelId: 'eu-gpt', messages }));
    }
    assert.equal(isCircuitOpen('eu-gpt'), true);
  });

  it('caps the output of the model that took over at what it can write', async () => {
    const plan = routedPlan();
    const client = new LLMClient({ usage: null, quota: null, contentGuardrails: null });
    const caps = [];
    client._executeOn = async params => {
      caps.push([params.model.id, params.options?.maxTokens]);
      if (params.model.id === 'onprem') throw httpError(503);
      return { ok: true };
    };
    const small = { ...ONPREM_2, maxOutputTokens: 1000 };
    const models = MODELS.map(entry => (entry.id === 'onprem-2' ? small : entry));
    const capped = buildFailoverPlan({
      policy: POLICY,
      models,
      model: ONPREM,
      routing: { level: 'confidential' }
    });
    await client.execute({
      model: ONPREM,
      messages,
      options: { maxTokens: 8000 },
      failover: capped
    });
    assert.deepEqual(caps, [
      ['onprem', 8000],
      ['onprem-2', 1000]
    ]);
    assert.ok(plan);
  });
});

describe('failover: what the chat is told and keeps', () => {
  it('stores the model that answered and why', () => {
    const fields = answerFields({
      model: { id: 'eu-gpt' },
      failover: { model: 'onprem', requested: 'eu-gpt', reason: 'overloaded', mode: 'auto' }
    });
    assert.equal(fields.model, 'onprem');
    assert.deepEqual(fields.failover, { requested: 'eu-gpt', reason: 'overloaded', mode: 'auto' });
    assert.equal(publicFailover(null), null);
  });

  it('records the model that took over as the writer of the answer', () => {
    const model = { id: 'eu-gpt' };
    assert.equal(answeringModel(model, null), model);
    assert.equal(answeringModel(model, { model: 'eu-gpt' }), model);
    assert.equal(answeringModel(model, { model: 'not-configured' }).id, 'not-configured');
  });

  it('names the model on run/ended and the offer on the error frames', () => {
    const ended = runEndedData.parse({
      status: 'completed',
      model: 'onprem',
      failover: { requested: 'eu-gpt', reason: 'overloaded', mode: 'auto' }
    });
    assert.equal(ended.model, 'onprem');
    const err = Object.assign(httpError(503), {
      failover: { model: 'onprem', reason: 'overloaded' }
    });
    const failure = withFailoverOffer({ failureCause: 'serverError' }, err);
    assert.deepEqual(failure, { failureCause: 'serverError', failoverModel: 'onprem' });
    assert.deepEqual(withFailoverOffer(null, err), { failoverModel: 'onprem' });
    assert.equal(withFailoverOffer(null, httpError(503)), null);
    const frame = streamErrorData.parse({ code: 'E', message: 'busy', ...failure });
    assert.equal(frame.failoverModel, 'onprem');
  });
});
