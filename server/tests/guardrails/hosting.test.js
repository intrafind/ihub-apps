// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Guardrails for models outside the company only.
 *
 * Pinned here: a guardrail with `appliesTo.externalModelsOnly` skips a model
 * marked `hosting: "internal"` and still applies to every other model,
 * including one without `hosting` (a new cloud model is covered); the model
 * schema takes the field; the request path passes the model's hosting on.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appliesTo, compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';
import { modelConfigSchema } from '../../validators/modelConfigSchema.js';

function guardrail(appliesToValue) {
  return compileGuardrail(
    guardrailSchema.parse({
      id: 'test',
      name: { en: 'Test' },
      stages: ['input'],
      detectors: [{ type: 'builtin', patterns: ['iban'] }],
      action: 'block',
      message: { en: 'Found something.' },
      appliesTo: appliesToValue
    })
  );
}

describe('appliesTo.externalModelsOnly', () => {
  const external = guardrail({ platform: true, externalModelsOnly: true });

  it('skips an internal model', () => {
    assert.equal(appliesTo(external, { modelId: 'local', modelHosting: 'internal' }), false);
  });

  it('applies to an external model and to a model without hosting', () => {
    assert.equal(appliesTo(external, { modelId: 'gpt', modelHosting: 'external' }), true);
    assert.equal(appliesTo(external, { modelId: 'new' }), true);
  });

  it('keeps the other targets: an app guardrail still needs its app', () => {
    const appOnly = guardrail({ apps: ['hr'], externalModelsOnly: true });
    assert.equal(appliesTo(appOnly, { appId: 'hr', modelHosting: 'external' }), true);
    assert.equal(appliesTo(appOnly, { appId: 'other', modelHosting: 'external' }), false);
    assert.equal(appliesTo(appOnly, { appId: 'hr', modelHosting: 'internal' }), false);
  });

  it('without the option, internal models are checked too', () => {
    assert.equal(
      appliesTo(guardrail({ platform: true }), { modelId: 'local', modelHosting: 'internal' }),
      true
    );
  });

  it('is not enough on its own to say where a guardrail applies', () => {
    assert.equal(
      guardrailSchema.safeParse({
        id: 'x',
        name: { en: 'X' },
        stages: ['input'],
        detectors: [{ type: 'builtin', patterns: ['iban'] }],
        action: 'block',
        message: { en: 'X' },
        appliesTo: { externalModelsOnly: true }
      }).success,
      false
    );
  });
});

describe('model hosting', () => {
  it('the model schema takes internal and external and nothing else', () => {
    const shape =
      modelConfigSchema.shape?.hosting ?? modelConfigSchema._def?.schema?.shape?.hosting;
    assert.ok(shape, 'hosting is part of the model schema');
    assert.equal(shape.safeParse('internal').success, true);
    assert.equal(shape.safeParse('external').success, true);
    assert.equal(shape.safeParse('cloud').success, false);
  });

  it('the request check passes the model hosting to the resolver', () => {
    const seen = [];
    const guardrails = createContentGuardrails({
      resolve: (stage, call) => {
        seen.push(call.modelHosting);
        return [];
      },
      secrets: () => [],
      record: async () => 0,
      configIdentity: () => 'fixed'
    });
    guardrails.checkInput({
      messages: [{ role: 'user', content: 'Hi' }],
      model: { id: 'local', hosting: 'internal' }
    });
    guardrails.createOutputFilter({ model: { id: 'local', hosting: 'internal' } });
    assert.deepEqual(seen, ['internal', 'internal']);
  });
});
