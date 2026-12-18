// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import tokenStorageService from '../services/TokenStorageService.js';
import { LocalFileKeyProvider, openConfigSecret } from '../crypto/KeyProvider.js';
import { blobRoundTrip } from '../storage/localBlobBackend.js';

const KEY_A = crypto.randomBytes(32).toString('hex');
const KEY_B = crypto.randomBytes(32).toString('hex');

describe('LocalFileKeyProvider without a current key', () => {
  const aad = 'chat-files/k';

  it('wraps nothing with the previous key, but still unwraps with it', async () => {
    const writer = new LocalFileKeyProvider({
      readMasterKey: () => KEY_A,
      readPreviousKey: () => null
    });
    const dataKey = crypto.randomBytes(32);
    const { keyId, wrapped } = await writer.wrap(dataKey, aad);

    const previousOnly = new LocalFileKeyProvider({
      readMasterKey: () => null,
      readPreviousKey: () => KEY_A
    });
    await assert.rejects(() => previousOnly.currentKeyId(), { reason: 'not-initialized' });
    await assert.rejects(() => previousOnly.wrap(dataKey, aad), { reason: 'not-initialized' });
    assert.deepEqual(await previousOnly.unwrap(wrapped, keyId, aad), dataKey);
    assert.deepEqual(await previousOnly.knownKeyIds(), [keyId]);
  });
});

describe('openConfigSecret after a key change', () => {
  const saved = {
    key: tokenStorageService.encryptionKey,
    previous: process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS
  };
  afterEach(() => {
    tokenStorageService.encryptionKey = saved.key;
    if (saved.previous === undefined) delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
    else process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = saved.previous;
  });

  it('opens a secret encrypted with the previous key', () => {
    tokenStorageService.encryptionKey = KEY_A;
    const stored = tokenStorageService.encryptString('s3-secret');
    tokenStorageService.encryptionKey = KEY_B;
    process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = `${KEY_A}\n`;
    assert.equal(openConfigSecret(stored), 's3-secret');
  });

  it('still fails when neither key opens it', () => {
    tokenStorageService.encryptionKey = KEY_A;
    const stored = tokenStorageService.encryptString('s3-secret');
    tokenStorageService.encryptionKey = KEY_B;
    delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
    assert.throws(() => openConfigSecret(stored), /Failed to decrypt/);
  });
});

describe('blobRoundTrip cleanup', () => {
  function stores({ putError = null, deleteError = null } = {}) {
    const objects = new Map();
    const blobs = {
      put: async (ns, key, data) => {
        if (putError) throw putError;
        objects.set(key, data);
      },
      get: async (ns, key) => (objects.has(key) ? { data: objects.get(key) } : null)
    };
    const inner = {
      deletePrefix: async (ns, prefix) => {
        if (deleteError) throw deleteError;
        objects.delete(prefix);
        return 1;
      }
    };
    return { blobs, inner, objects };
  }

  it('passes and leaves nothing behind when the store deletes', async () => {
    const { blobs, inner, objects } = stores();
    await blobRoundTrip(blobs, inner);
    assert.equal(objects.size, 0);
  });

  it('fails when the test object cannot be removed', async () => {
    const denied = Object.assign(new Error('delete denied'), { probeCode: 'S3_ACCESS_DENIED' });
    const { blobs, inner } = stores({ deleteError: denied });
    await assert.rejects(() => blobRoundTrip(blobs, inner), denied);
  });

  it('keeps the first failure when the cleanup fails too', async () => {
    const putError = new Error('put failed');
    const { blobs, inner } = stores({ putError, deleteError: new Error('delete denied') });
    await assert.rejects(() => blobRoundTrip(blobs, inner), putError);
  });
});
