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

  it('counts a load failure towards the circuit, with or without a plan', async () => {
    const { client } = scriptedClient({ 'eu-gpt': httpError(503) });
    for (let i = 0; i < 3; i++) {
      await assert.rejects(client.execute({ model: EU_GPT, messages }));
    }
    assert.equal(isCircuitOpen('eu-gpt'), true);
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
