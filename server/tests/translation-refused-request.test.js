// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A request a provider refuses is normally saved for diagnosis, with the provider's words in the
 * log. A translation carries a person's document: nothing of it may stay behind.
 *
 * Run: node --test server/tests/translation-refused-request.test.js
 */
import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const contentsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-translation-refused-'));
process.env.CONTENTS_DIR = contentsDir;

const { LLMClient } = await import('../services/loop/LLMClient.js');
const { createTranslationCall } = await import('../services/translation/translationCall.js');
const { default: logger } = await import('../utils/logger.js');

const MARKER = 'Dear Ms Example, your contract ends';
const model = {
  id: 'refusing',
  modelId: 'refusing',
  provider: 'openai',
  url: 'http://127.0.0.1:9/v1/chat/completions',
  enabled: true
};
const messages = [{ role: 'user', content: MARKER }];

/** A client whose provider refuses every request and repeats it in the refusal. */
const refusingClient = () =>
  new LLMClient({
    quota: null,
    usage: null,
    apiKeyVerifier: { verifyApiKey: async () => ({ success: true, apiKey: 'k' }) },
    transport: async () =>
      new Response(JSON.stringify({ error: { message: `Cannot process "${MARKER}"` } }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      })
  });

const written = { lines: [] };
const originals = {};
for (const level of ['info', 'warn', 'error']) {
  originals[level] = logger[level];
  logger[level] = (message, meta) => written.lines.push(JSON.stringify({ message, meta }));
}

after(() => {
  Object.assign(logger, originals);
  fs.rmSync(contentsDir, { recursive: true, force: true });
});

const filesWithMarker = () =>
  fs
    .readdirSync(contentsDir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .filter(file => fs.readFileSync(file, 'utf8').includes('Dear Ms Example'));

const logsMarker = () => written.lines.some(line => line.includes('Dear Ms Example'));

it('a refused translation leaves no text on disk or in the log', async () => {
  const complete = createTranslationCall({ llmClient: refusingClient(), model });
  await assert.rejects(complete({ messages, sourceTokens: 10 }), { name: 'LLMError', status: 400 });
  assert.deepEqual(filesWithMarker(), []);
  assert.equal(logsMarker(), false);
  assert.ok(
    written.lines.some(line => line.includes('LLM request failed')),
    'the failure itself is in the log'
  );
});

it('any other refused call is still saved for diagnosis', async () => {
  const call = refusingClient().complete({ model, messages, telemetry: { autoRun: false } });
  await assert.rejects(call, { name: 'LLMError' });
  assert.equal(filesWithMarker().length, 1);
  assert.equal(logsMarker(), true);
});
