// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The keys of a model's endpoints are stored, shown and kept like the key of
 * the model itself; and which endpoint lists are accepted.
 */
import './support/scratchContents.js';
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { default: tokenStorageService } = await import('../services/TokenStorageService.js');
const { KEY_MASK, maskModelSecrets, prepareModelSecrets, withoutModelSecrets } =
  await import('../utils/modelSecrets.js');
const { modelConfigSchema } = await import('../validators/modelConfigSchema.js');
const { collectInstallationSecrets } = await import('../services/guardrails/detectors/secrets.js');
const { inspectModelApiKey } = await import('../utils.js');
const { endpointModel } = await import('../../shared/modelEndpoints.js');

const A = 'http://gpu-a:8000/v1/chat/completions';
const B = 'http://gpu-b:8000/v1/chat/completions';
const model = (endpoints, extra = {}) => ({
  id: 'qwen',
  modelId: 'qwen',
  name: { en: 'Qwen' },
  description: { en: 'Qwen' },
  provider: 'openai',
  endpoints,
  ...extra
});
const save = (next, stored) => {
  const copy = structuredClone(next);
  prepareModelSecrets(copy, stored);
  return copy;
};

before(() => tokenStorageService.initializeEncryptionKey());

describe('keys of the endpoints', () => {
  it('are encrypted on a save, used decrypted, and never shown', () => {
    const stored = save(model([{ url: A, apiKey: 'key-of-gpu-a-0123456789' }, { url: B }]));
    assert.ok(tokenStorageService.isEncrypted(stored.endpoints[0].apiKey));
    assert.equal(
      inspectModelApiKey(endpointModel(stored, 0), { quiet: true }).apiKey,
      'key-of-gpu-a-0123456789'
    );
    assert.deepEqual(maskModelSecrets(stored).endpoints, [
      { url: A, apiKeyMasked: KEY_MASK, apiKeySet: true },
      { url: B, apiKeySet: false }
    ]);
    assert.deepEqual(withoutModelSecrets(stored).endpoints, [{ url: A }, { url: B }]);
    assert.ok(
      collectInstallationSecrets({ models: [stored], providers: [], env: {}, keys: [] }).includes(
        'key-of-gpu-a-0123456789'
      )
    );
  });

  it('stay when the mask comes back, in any order', () => {
    const stored = save(
      model([
        { url: A, apiKey: 'a' },
        { url: B, apiKey: 'b' }
      ])
    );
    const [a, b] = stored.endpoints.map(({ apiKey }) => apiKey);
    const next = save(
      model([
        { url: B, apiKey: KEY_MASK, apiKeySet: true },
        { url: A, apiKey: KEY_MASK, apiKeySet: true, concurrency: 20 }
      ]),
      stored
    );
    assert.deepEqual(next.endpoints, [
      { url: B, apiKey: b },
      { url: A, apiKey: a, concurrency: 20 }
    ]);
  });

  it('do not follow to another address or provider', () => {
    const stored = save(model([{ url: A, apiKey: 'a' }]));
    const masked = { apiKey: KEY_MASK };
    const refused = { code: 'VALIDATION_FAILED' };
    assert.throws(() => save(model([{ url: B, ...masked }]), stored), refused);
    assert.throws(
      () => save(model([{ url: A, ...masked }], { provider: 'local' }), stored),
      refused
    );
  });

  it("leave the model's own key to addresses it was given for", () => {
    const stored = save(model([{ url: A }], { apiKey: 'm' }));
    const same = save(model([{ url: A, concurrency: 5 }], { apiKey: KEY_MASK }), stored);
    assert.equal(same.apiKey, stored.apiKey);
    assert.throws(() => save(model([{ url: A }, { url: B }], { apiKey: KEY_MASK }), stored), {
      code: 'VALIDATION_FAILED'
    });
    // An endpoint with a key of its own never gets the model's.
    const own = save(model([{ url: A }, { url: B, apiKey: 'b' }], { apiKey: KEY_MASK }), stored);
    assert.equal(own.apiKey, stored.apiKey);
    // From one URL to a list with the same address.
    const { endpoints: _none, ...single } = stored;
    assert.equal(
      save(model([{ url: A }], { apiKey: KEY_MASK }), { ...single, url: A }).apiKey,
      stored.apiKey
    );
  });
});

describe('an address from the environment', () => {
  it('keeps its keys when the admin page sends back its value', () => {
    process.env.TEST_GPU_URL = A;
    try {
      const reference = '${TEST_GPU_URL}';
      const own = save(model([{ url: reference, apiKey: 'a' }]));
      const kept = save(model([{ url: A, apiKey: KEY_MASK }]), own);
      assert.equal(kept.endpoints[0].apiKey, own.endpoints[0].apiKey);
      assert.throws(() => save(model([{ url: B, apiKey: KEY_MASK }]), own), {
        code: 'VALIDATION_FAILED'
      });
      const shared = save(model([{ url: reference }], { apiKey: 'm' }));
      assert.equal(save(model([{ url: A }], { apiKey: KEY_MASK }), shared).apiKey, shared.apiKey);
    } finally {
      delete process.env.TEST_GPU_URL;
    }
  });
});

describe('the endpoints of a model', () => {
  const problemsOf = config =>
    modelConfigSchema.safeParse(config).error?.issues.map(({ message }) => message) ?? [];

  it('are accepted instead of a url, with ${ENV} references', () => {
    assert.deepEqual(problemsOf(model([{ url: A }, { url: '${GPU_B}', concurrency: 20 }])), []);
  });

  it('are refused beside a url, twice, empty, or on another kind of model', () => {
    assert.match(problemsOf(model([{ url: A }], { url: A }))[0], /not both/);
    assert.match(problemsOf(model([{ url: A }, { url: A }]))[0], /only once/);
    assert.equal(problemsOf(model([])).length, 1);
    assert.match(problemsOf(model([{ url: 'ws://gpu' }]))[0], /http/);
    assert.match(problemsOf(model([{ url: A }], { modelType: 'transcription' }))[0], /chat model/);
    assert.match(problemsOf(model([{ url: A }], { provider: 'bedrock' }))[0], /Bedrock/);
  });
});
