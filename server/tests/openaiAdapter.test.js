// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import assert from 'assert';
import OpenAIAdapter from '../adapters/openai.js';
import OpenAIResponsesAdapter from '../adapters/openai-responses.js';
import logger from '../utils/logger.js';

const model = {
  modelId: 'gpt-4',
  url: 'https://api.openai.com/v1/chat/completions',
  provider: 'openai'
};
const messages = [{ role: 'user', content: 'test' }];

const req = await OpenAIAdapter.createCompletionRequest(model, messages, 'key', {
  responseFormat: 'json'
});

assert.deepStrictEqual(req.body.response_format, { type: 'json_object' });
logger.info('OpenAI adapter structured output test passed');

// OpenAI refuses a strict schema with an optional field, so only a schema that requires all is strict.
const properties = { a: { type: 'string' }, b: { type: 'string' } };
const strictOf = async (adapter, required) => {
  const { body } = await adapter.createCompletionRequest(model, messages, 'key', {
    responseSchema: { type: 'object', properties, required, additionalProperties: false }
  });
  return (body.response_format?.json_schema ?? body.text.format).strict;
};
for (const adapter of [OpenAIAdapter, OpenAIResponsesAdapter]) {
  assert.strictEqual(await strictOf(adapter, ['a', 'b']), true);
  assert.strictEqual(await strictOf(adapter, ['a']), false);
}
logger.info('Strict schema test passed');
