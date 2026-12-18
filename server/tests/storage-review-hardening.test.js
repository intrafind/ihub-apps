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

describe('copy and S3 settings checks', async () => {
  const { main, formatCopyBlobs } = await import('../storage/commands/copyBlobs.js');
  const { resolveS3BlobConfig } = await import('../storage/providers/s3/s3Config.js');

  it('refuses an empty --namespace as wrong usage', async () => {
    let printed = '';
    const code = await main(['--namespace='], { out: text => (printed += text), env: {} });
    assert.equal(code, 2);
    assert.match(printed, /--namespace takes one of/);
  });

  it('advises removing only the copied namespaces after a partial copy', () => {
    const report = {
      dryRun: false,
      status: 'ok',
      allNamespaces: false,
      copiedNamespaces: ['chat-files'],
      provider: 's3',
      encryption: { enabled: true },
      totals: { found: 1, copied: 1, alreadyPresent: 0, conflicts: 0, failed: 0, bytes: 1 },
      namespaces: {},
      failures: [],
      aborted: false
    };
    const text = formatCopyBlobs(report);
    assert.match(text, /remove only the folders of the copied namespaces/);
    assert.match(text, /chat-files/);
    assert.doesNotMatch(text, /remove the blobs folder of the data directory/);
  });

  it('refuses a maxObjectBytes too small for the internal objects', () => {
    const raw = {
      endpoint: 'https://s3.example.com',
      bucket: 'ihub-test',
      accessKeyId: 'a',
      secretAccessKey: 's'
    };
    assert.throws(() => resolveS3BlobConfig({ ...raw, maxObjectBytes: 32 }), /from 1000 to/);
    assert.equal(resolveS3BlobConfig({ ...raw, maxObjectBytes: 1000 }).maxObjectBytes, 1000);
  });
});

describe('the read-only key check', () => {
  const saved = {
    key: tokenStorageService.encryptionKey,
    source: tokenStorageService.keySource,
    path: tokenStorageService.keyFilePath,
    env: process.env.TOKEN_ENCRYPTION_KEY
  };
  afterEach(() => {
    tokenStorageService.encryptionKey = saved.key;
    tokenStorageService.keySource = saved.source;
    tokenStorageService.keyFilePath = saved.path;
    if (saved.env === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = saved.env;
  });

  async function checkWith(keyFilePath) {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    tokenStorageService.encryptionKey = null;
    tokenStorageService.keyFilePath = keyFilePath;
    return tokenStorageService.initializeEncryptionKey({ create: false });
  }

  it('reports a key file it cannot read instead of a missing key', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-key-'));
    try {
      // A directory in place of the file fails the read with EISDIR, as a
      // file without read permission fails it with EACCES.
      await fs.mkdir(path.join(dir, '.encryption-key'));
      await assert.rejects(checkWith(path.join(dir, '.encryption-key')), /cannot be read/);
      await fs.writeFile(path.join(dir, 'bad-key'), 'not-a-key\n');
      await assert.rejects(checkWith(path.join(dir, 'bad-key')), /not a 64-character hex/);
      await checkWith(path.join(dir, 'missing'));
      assert.equal(tokenStorageService.encryptionKey, null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
