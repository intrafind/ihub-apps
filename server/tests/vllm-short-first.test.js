// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import VLLMAdapter, { shortFirstPriority } from '../adapters/vllm.js';

const model = {
  modelId: 'Qwen/Qwen3-8B',
  url: 'http://localhost:8000/v1/chat/completions',
  provider: 'local'
};
const ask = chars => [{ role: 'user', content: 'x'.repeat(chars) }];

describe('vLLM short prompts first', () => {
  test('sends no priority unless the model asks for it', async () => {
    for (const m of [model, { ...model, shortPromptsFirst: false }]) {
      const { body } = await VLLMAdapter.createCompletionRequest(m, ask(10), 'key', {});
      expect(body).not.toHaveProperty('priority');
    }
  });

  test('sends an integer priority when it is on', async () => {
    const { body } = await VLLMAdapter.createCompletionRequest(
      { ...model, shortPromptsFirst: true },
      ask(1001),
      'key',
      {}
    );
    expect(Number.isSafeInteger(body.priority)).toBe(true);
  });

  test('a short prompt overtakes a long one, but not forever', () => {
    const long = shortFirstPriority(ask(400_000), 0); // about 100,000 tokens: 25 s
    expect(shortFirstPriority(ask(4_000), 20_000)).toBeLessThan(long);
    expect(shortFirstPriority(ask(4_000), 26_000)).toBeGreaterThan(long);
  });

  test('counts text parts and ignores image data', () => {
    const parts = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'x'.repeat(4000) },
          { type: 'image_url', image_url: { url: 'x'.repeat(1e6) } }
        ]
      },
      { role: 'assistant', content: null }
    ];
    expect(shortFirstPriority(parts, 0)).toBe(250);
  });
});
