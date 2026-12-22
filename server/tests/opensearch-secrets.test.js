// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The password and API key of the shared OpenSearch connection
 * (`platform.opensearch`) are platform secrets: encrypted when `platform.json`
 * is saved, decrypted into the cache, and redacted when an admin reads the
 * configuration.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const scratch = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-opensearch-secrets-'));
process.env.CONTENTS_DIR = path.join(scratch, 'contents');
fsSync.mkdirSync(path.join(scratch, 'contents', 'config'), { recursive: true });

const { encryptPlatformSecrets, decryptPlatformSecrets } =
  await import('../utils/configSecrets.js');
const { SECRET_MARKER, redactForRead } = await import('../utils/redactedSecrets.js');
const { platformConfigSchema } = await import('../validators/platformConfigSchema.js');
const { default: tokenStorageService } = await import('../services/TokenStorageService.js');

before(async () => {
  await tokenStorageService.initializeEncryptionKey();
});

after(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

describe('OpenSearch secrets at rest', () => {
  it('encrypts the password and API key on save and decrypts them into the cache', async () => {
    const input = {
      opensearch: { url: 'https://os:9200', username: 'ihub', password: 'pw', apiKey: 'key' }
    };
    const stored = await encryptPlatformSecrets(input);
    assert.equal(input.opensearch.password, 'pw', 'the argument is not modified');
    assert.ok(tokenStorageService.isEncrypted(stored.opensearch.password));
    assert.ok(tokenStorageService.isEncrypted(stored.opensearch.apiKey));
    assert.equal(stored.opensearch.username, 'ihub');
    assert.equal(await encryptPlatformSecrets(stored), stored, 'a second save changes nothing');

    const cached = decryptPlatformSecrets(structuredClone(stored));
    assert.deepEqual(cached.opensearch, input.opensearch);
  });

  it('keeps an environment placeholder as it is', async () => {
    const input = { opensearch: { url: 'https://os:9200', password: '${OPENSEARCH_PASSWORD}' } };
    assert.equal(await encryptPlatformSecrets(input), input);
  });

  it('redacts both secrets on an admin read', () => {
    const read = redactForRead({
      opensearch: { url: 'https://os:9200', password: 'x', apiKey: 'y' }
    });
    assert.deepEqual(read.opensearch, {
      url: 'https://os:9200',
      password: SECRET_MARKER,
      apiKey: SECRET_MARKER
    });
  });

  it('is optional in the platform schema and never written by a save that lacks it', () => {
    const parsed = platformConfigSchema.parse({});
    assert.equal(parsed.opensearch, undefined);
  });
});
