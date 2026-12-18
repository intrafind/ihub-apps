// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `npm run storage:encrypt` (server/storage/commands/encryptBlobs.js): the
 * conversion of blobs stored before storage encryption was switched on, on
 * local disk and in a bucket of the in-repo fake S3 server.
 *
 * A dry run writes nothing; a run leaves only envelopes behind and records
 * its completion (the state record on local disk, the key check object in the
 * bucket); a second run encrypts nothing; the server then reads the blobs and
 * refuses plaintext.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const scratch = fsSync.mkdtempSync(path.join(os.tmpdir(), 'ihub-storage-encrypt-'));
process.env.CONTENTS_DIR = path.join(scratch, 'contents');
process.env.TOKEN_ENCRYPTION_KEY = 'e5'.repeat(32);
fsSync.mkdirSync(path.join(scratch, 'contents', 'config'), { recursive: true });

const keyModule = await import('../crypto/KeyProvider.js');
const { isBlobEnvelope } = await import('../storage/EncryptingBlobStore.js');
const { composeBlobBackend, resolveBlobStorageConfig, atRestStateOf, probeBlobStorage } =
  await import('../storage/index.js');
const { FilesystemStorageProvider } =
  await import('../storage/providers/filesystem/FilesystemStorageProvider.js');
const { FilesystemBlobStore } =
  await import('../storage/providers/filesystem/FilesystemBlobStore.js');
const { readAtRestState } = await import('../storage/atRest/state.js');
const { formatEncryptBlobs, main, runEncryptBlobs } =
  await import('../storage/commands/encryptBlobs.js');
const { startFakeS3Server } = await import('./support/fakeS3Server.js');
const { createS3BlobBackend } = await import('../storage/providers/s3/index.js');
const { parseFlags } = await import('../storage/commands/commandSupport.js');

const ACCESS_KEY_ID = 'AKIDSTORAGEENCRYPT';
const SECRET_ACCESS_KEY = 'storage-encrypt-test-secret';
const BUCKET = 'ihub-test';

let s3;
let caseNumber = 0;

before(async () => {
  s3 = await startFakeS3Server({ buckets: [BUCKET], accessKeyId: ACCESS_KEY_ID });
  await keyModule.ensureMasterKey();
});

after(async () => {
  await s3.close();
  await fs.rm(scratch, { recursive: true, force: true });
});

const SEED = [
  ['chat-files', 'chat__a__f1.txt', 'the first file'],
  ['chat-files', 'chat__a__f2.bin', crypto.randomBytes(3000)],
  ['artifacts', 'chat__a__art1', 'an artifact payload']
];

function installation({ blobsProvider = 'default', encryption = true } = {}) {
  caseNumber += 1;
  const prefix = `case${caseNumber}`;
  const baseDir = path.join(scratch, prefix, 'data');
  return {
    prefix,
    baseDir,
    local: new FilesystemBlobStore(baseDir),
    platformConfig: {
      storage: {
        provider: 'filesystem',
        filesystem: { baseDir },
        encryption: { enabled: encryption },
        blobs: {
          provider: blobsProvider,
          s3: {
            endpoint: s3.endpoint,
            bucket: BUCKET,
            prefix,
            accessKeyId: ACCESS_KEY_ID,
            secretAccessKey: SECRET_ACCESS_KEY,
            maxAttempts: 1
          }
        }
      }
    }
  };
}

describe('storage:encrypt on local disk', () => {
  it('refuses to run while storage encryption is off', async () => {
    const setup = installation({ encryption: false });
    const report = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(report.status, 'error');
    assert.equal(report.error.code, 'STORAGE_ENCRYPTION_OFF');
    assert.match(formatEncryptBlobs(report), /Nothing was encrypted/);
  });

  it('counts in a dry run, encrypts in a run, records completion, and is idempotent', async () => {
    const setup = installation();
    for (const [ns, key, data] of SEED) await setup.local.put(ns, key, data);

    const dry = await runEncryptBlobs({
      platformConfig: setup.platformConfig,
      env: {},
      dryRun: true
    });
    assert.equal(dry.status, 'ok');
    assert.equal(dry.totals.encrypted, 3);
    assert.equal(dry.totals.remaining, 3);
    assert.equal(dry.recorded, false);
    assert.equal(await readAtRestState(setup.baseDir), null);
    for (const [ns, key, data] of SEED) {
      assert.deepEqual((await setup.local.get(ns, key)).data, Buffer.from(data));
    }
    assert.match(formatEncryptBlobs(dry), /3 blob\(s\) .* would be encrypted/);

    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'ok', JSON.stringify(run.error));
    assert.equal(run.totals.encrypted, 3);
    assert.equal(run.totals.remaining, 0);
    assert.equal(run.recorded, true);
    for (const [ns, key] of SEED) {
      const stored = (await setup.local.get(ns, key)).data;
      assert.ok(isBlobEnvelope(stored, stored.length), `${ns}/${key} is encrypted`);
    }
    const state = await readAtRestState(setup.baseDir);
    assert.equal(state.state, 'complete');
    assert.equal(state.facets.blobs, 1);
    assert.match(formatEncryptBlobs(run), /Result: complete\. 3 encrypted/);

    const again = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(again.status, 'ok');
    assert.equal(again.totals.encrypted, 0);
    assert.equal(again.totals.alreadyEncrypted, 3);
  });

  it('leaves a store the server reads, and that refuses plaintext from then on', async () => {
    const setup = installation();
    for (const [ns, key, data] of SEED) await setup.local.put(ns, key, data);
    assert.equal(
      (await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} })).status,
      'ok'
    );

    const base = new FilesystemStorageProvider({
      baseDir: setup.baseDir,
      flushIntervalMs: 25,
      fenceSweepIntervalMs: 0
    });
    const atRestState = await atRestStateOf(base);
    const blobs = resolveBlobStorageConfig(setup.platformConfig, {}, { atRestState });
    assert.equal(blobs.encryption.plaintextReads, 'reject');
    const provider = composeBlobBackend(base, blobs, { env: {}, atRestState });
    await provider.initialize();
    try {
      for (const [ns, key, data] of SEED) {
        assert.deepEqual((await provider.blobs.get(ns, key)).data, Buffer.from(data));
      }
      // A plaintext file placed behind the server's back is refused.
      await setup.local.put('chat-files', 'chat__a__planted', 'planted');
      await assert.rejects(provider.blobs.get('chat-files', 'chat__a__planted'), {
        code: 'CORRUPT_BLOB'
      });
    } finally {
      await provider.shutdown();
    }
  });
});

describe('storage:encrypt on S3', () => {
  it('encrypts plaintext objects, writes the key check object, and the bucket then passes the check', async () => {
    const setup = installation({ blobsProvider: 's3' });
    for (const [ns, key, data] of SEED) {
      s3.rawPut(BUCKET, `${setup.prefix}/default/${ns}/${key}`, data);
    }

    const refused = await probeBlobStorage({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(refused.status, 'error');
    assert.equal(refused.error.code, 'REMOTE_BLOBS_PLAINTEXT');

    const dry = await runEncryptBlobs({
      platformConfig: setup.platformConfig,
      env: {},
      dryRun: true
    });
    assert.equal(dry.status, 'ok', JSON.stringify(dry.error));
    assert.equal(dry.totals.encrypted, 3);
    assert.ok(!s3.rawObjects(BUCKET, `${setup.prefix}/`).some(o => o.key.includes('_ihub')));

    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'ok', JSON.stringify(run.error));
    assert.equal(run.totals.encrypted, 3);
    assert.equal(run.recorded, true);
    assert.equal(run.location.bucket, BUCKET);
    for (const [ns, key] of SEED) {
      const stored = s3.rawGet(BUCKET, `${setup.prefix}/default/${ns}/${key}`);
      assert.ok(isBlobEnvelope(stored, stored.length), `${ns}/${key} is encrypted`);
    }
    assert.ok(
      s3
        .rawObjects(BUCKET, `${setup.prefix}/`)
        .some(o => o.key === `${setup.prefix}/default/_ihub/keycheck`)
    );

    const checked = await probeBlobStorage({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(checked.status, 'ok', JSON.stringify(checked.error));
  });

  it('exits with 2 for an unknown argument', async () => {
    let printed = '';
    const code = await main(['--everything'], { out: text => (printed += text), env: {} });
    assert.equal(code, 2);
    assert.match(printed, /Unknown argument: --everything/);
  });
});

describe('storage:encrypt and the S3 encryption state', () => {
  /** A started S3 backend of an installation, with encryption on or off. */
  async function startBackend(setup, enabled, loadKeys = async () => keyModule) {
    const backend = createS3BlobBackend(setup.platformConfig.storage.blobs.s3, {
      encryption: { enabled, plaintextReads: 'reject' },
      loadKeys,
      env: {}
    });
    await backend.initialize();
    return backend;
  }

  it('refuses a start with encryption on after files were uploaded while it was off, until storage:encrypt ran', async () => {
    const setup = installation({ blobsProvider: 's3' });
    const on = await startBackend(setup, true);
    await on.blobs.put('chat-files', 'chat__a__before', 'encrypted');
    await on.shutdown();

    const off = await startBackend(setup, false);
    await off.blobs.put('chat-files', 'chat__a__during', 'plain');
    await off.shutdown();

    const refused = createS3BlobBackend(setup.platformConfig.storage.blobs.s3, {
      encryption: { enabled: true, plaintextReads: 'reject' },
      loadKeys: async () => keyModule,
      env: {}
    });
    await assert.rejects(refused.initialize(), { probeCode: 'REMOTE_BLOBS_PLAINTEXT' });
    await refused.shutdown();

    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'ok', JSON.stringify(run.error));
    assert.equal(run.totals.encrypted, 1);
    assert.equal(run.totals.alreadyEncrypted, 1);
    assert.ok(
      !s3.rawObjects(BUCKET, `${setup.prefix}/`).some(o => o.key.endsWith('plaintext-written')),
      'the marker is gone once nothing is plaintext'
    );
    const again = await startBackend(setup, true);
    assert.equal((await again.blobs.get('chat-files', 'chat__a__during')).data.toString(), 'plain');
    await again.shutdown();
  });

  it('writes no key check object over blobs encrypted under a key it does not hold', async () => {
    const setup = installation({ blobsProvider: 's3' });
    const otherProvider = new keyModule.LocalFileKeyProvider({
      readMasterKey: () => 'f6'.repeat(32),
      readPreviousKey: () => null
    });
    const other = createS3BlobBackend(setup.platformConfig.storage.blobs.s3, {
      encryption: { enabled: true, plaintextReads: 'reject' },
      loadKeys: async () => ({
        ensureMasterKey: async () => ({ initialized: true, source: 'file' }),
        getKeyProvider: () => otherProvider,
        openConfigSecret: value => value
      }),
      env: {}
    });
    await other.initialize();
    await other.blobs.put('chat-files', 'chat__a__elsewhere', 'sealed elsewhere');
    await other.shutdown();
    s3.rawDelete(BUCKET, `${setup.prefix}/default/_ihub/keycheck`);

    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'error');
    assert.equal(run.error.code, 'BLOB_KEY_MISMATCH');
    assert.equal(run.totals.foreign, 1);
    assert.equal(run.recorded, false);
    assert.ok(
      !s3.rawObjects(BUCKET, `${setup.prefix}/`).some(o => o.key.endsWith('_ihub/keycheck')),
      'no key check object was written'
    );
  });

  it('checks the key against an existing key check object before it encrypts anything', async () => {
    const setup = installation({ blobsProvider: 's3' });
    // Another installation's master key.
    const provider = new keyModule.LocalFileKeyProvider({
      readMasterKey: () => 'b2'.repeat(32),
      readPreviousKey: () => null
    });
    const otherKeys = {
      ensureMasterKey: async () => ({
        initialized: true,
        source: 'env',
        keyId: await provider.currentKeyId()
      }),
      getKeyProvider: () => provider,
      openConfigSecret: value => value
    };
    const other = await startBackend(setup, true, async () => otherKeys);
    await other.shutdown();
    s3.rawPut(BUCKET, `${setup.prefix}/default/chat-files/chat__a__plain`, 'plain');

    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'error');
    assert.equal(run.error.code, 'BLOB_KEY_MISMATCH');
    assert.equal(run.partial, false);
    assert.match(formatEncryptBlobs(run), /Nothing was encrypted/);
    assert.equal(
      s3.rawGet(BUCKET, `${setup.prefix}/default/chat-files/chat__a__plain`).toString(),
      'plain',
      'nothing was rewritten'
    );
  });

  it('encrypts an empty plaintext object (a ranged read of it answers 416)', async () => {
    const setup = installation({ blobsProvider: 's3' });
    s3.rawPut(BUCKET, `${setup.prefix}/default/chat-files/chat__a__empty`, '');
    const run = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(run.status, 'ok', JSON.stringify(run.error));
    assert.equal(run.totals.encrypted, 1);
    const backend = await startBackend(setup, true);
    assert.equal((await backend.blobs.get('chat-files', 'chat__a__empty')).data.length, 0);
    await backend.shutdown();
  });

  it('refuses a value on a switch instead of reading it as off', async () => {
    assert.deepEqual(parseFlags(['--dry-run=yes'], ['dry-run']).unknown, ['--dry-run=yes']);
    assert.deepEqual(parseFlags(['--namespace=a'], ['namespace'], ['namespace']).flags, {
      namespace: 'a'
    });
    let printed = '';
    const code = await main(['--dry-run=true'], { out: text => (printed += text), env: {} });
    assert.equal(code, 2);
    assert.match(printed, /Unknown argument: --dry-run=true/);
  });
});

describe('a local store whose key check object is lost', () => {
  async function start(setup) {
    const base = new FilesystemStorageProvider({
      baseDir: setup.baseDir,
      flushIntervalMs: 25,
      fenceSweepIntervalMs: 0
    });
    const atRestState = await atRestStateOf(base);
    const blobs = resolveBlobStorageConfig(setup.platformConfig, {}, { atRestState });
    return composeBlobBackend(base, blobs, { env: {}, atRestState });
  }

  async function encryptedMixedStore() {
    const setup = installation();
    await setup.local.put('chat-files', 'chat__a__old.txt', 'written before encryption');
    const provider = await start(setup);
    await provider.initialize();
    try {
      await provider.blobs.put('chat-files', 'chat__a__new.txt', 'written encrypted');
    } finally {
      await provider.shutdown();
    }
    return setup;
  }

  it('records a store that still holds plaintext as converting, with its key', async () => {
    const setup = await encryptedMixedStore();
    const state = await readAtRestState(setup.baseDir);
    assert.equal(state.state, 'converting');
    assert.deepEqual(state.facets, {});
    assert.equal(state.keyId, await keyModule.getKeyProvider().currentKeyId());
  });

  it('refuses to start with encryption on instead of writing a new key check object', async () => {
    const setup = await encryptedMixedStore();
    await fs.rm(path.join(setup.baseDir, '.at-rest-keycheck'));
    const provider = await start(setup);
    try {
      await assert.rejects(provider.initialize(), {
        code: 'STORAGE_UNAVAILABLE',
        message: /"keycheck" \(BLOB_KEY_CHECK_MISSING\): Encrypted blobs exist/
      });
      await assert.rejects(fs.access(path.join(setup.baseDir, '.at-rest-keycheck')));
    } finally {
      await provider.shutdown();
    }
  });

  it('keeps storage:encrypt from writing a new key check object too', async () => {
    const setup = await encryptedMixedStore();
    await fs.rm(path.join(setup.baseDir, '.at-rest-keycheck'));
    const report = await runEncryptBlobs({ platformConfig: setup.platformConfig, env: {} });
    assert.equal(report.status, 'error');
    await assert.rejects(fs.access(path.join(setup.baseDir, '.at-rest-keycheck')));
    assert.equal((await readAtRestState(setup.baseDir)).state, 'converting');
  });

  it('still opens the encrypted blobs with encryption off', async () => {
    const setup = await encryptedMixedStore();
    await fs.rm(path.join(setup.baseDir, '.at-rest-keycheck'));
    setup.platformConfig.storage.encryption.enabled = false;
    const provider = await start(setup);
    await provider.initialize();
    try {
      assert.equal(
        (await provider.blobs.get('chat-files', 'chat__a__new.txt')).data.toString(),
        'written encrypted'
      );
      assert.equal(
        (await provider.blobs.get('chat-files', 'chat__a__old.txt')).data.toString(),
        'written before encryption'
      );
    } finally {
      await provider.shutdown();
    }
  });
});
