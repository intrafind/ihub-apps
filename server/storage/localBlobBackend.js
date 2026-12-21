// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The default blob backend: the storage provider's own blob facet (the
 * filesystem blob store), behind the encrypting blob store.
 *
 * `storage.encryption.enabled` decides what a write stores:
 * - **on**: every blob is encrypted. Blobs that were stored before it was
 *   switched on are still plaintext and are read as they are, until
 *   `npm run storage:encrypt` has converted them and recorded that in the
 *   state record (`atRest/state.js`); from the next start on reads are strict
 *   (`plaintextReads: 'reject'`). A store that holds no blob at all when
 *   encryption is on (a fresh installation) is recorded as converted at once
 *   and read strictly from the first start.
 * - **off**: blobs are stored as they are. A blob encrypted earlier is still
 *   decrypted. An installation that never had encryption on is served exactly
 *   as by the blob store alone: nothing is inspected, nothing needs a key.
 *
 * @module storage/localBlobBackend
 */
import crypto from 'node:crypto';
import logger from '../utils/logger.js';
import { FORMAT_ID } from '../crypto/streamingAead.js';
import { EncryptingBlobStore } from './EncryptingBlobStore.js';
import { DEFAULT_BLOB_BACKEND } from './blobBackends.js';
import { blobProbeError, runBlobProbe } from './blobProbe.js';
import { KeyUnavailableError, StorageError } from './errors.js';
import { INTERNAL_BLOB_NAMESPACE } from './namespaces.js';
import { findLocalBlobLeftovers } from './localBlobLeftovers.js';
import { recordsSealedData, writeAtRestState } from './atRest/state.js';

const COMPONENT = 'BlobStorage';

/** Sources of a master key that is still there after a restart (`TokenStorageService.keySource`). */
const PERSISTENT_KEY_SOURCES = new Set(['env', 'file', 'generated']);

/**
 * The key step of a blob storage check: a master key that exists and will
 * still exist after a restart.
 *
 * @param {Object} keys - The key module (`crypto/KeyProvider.js`).
 * @param {Object} [options]
 * @param {boolean} [options.create=true] - Let the key service generate and
 *   save a key when there is none. False for a check that must change nothing.
 * @returns {Promise<string>} A sentence naming the key id and its source.
 * @throws {KeyUnavailableError} With `keyMissing: true`.
 */
export async function checkMasterKey(keys, { create = true } = {}) {
  let master;
  try {
    master = await keys.ensureMasterKey({ create });
  } catch (cause) {
    // An unusable key file, or a new key that cannot be saved: the key
    // service says which, and what to do.
    const error = new KeyUnavailableError(cause.message, { cause });
    error.keyMissing = true;
    throw error;
  }
  if (!master.initialized) {
    const error = new KeyUnavailableError(
      create
        ? 'No master key is available. Restore contents/.encryption-key from a backup or set ' +
            'TOKEN_ENCRYPTION_KEY; without it no encrypted blob can be read or written.'
        : 'No master key exists yet (contents/.encryption-key or TOKEN_ENCRYPTION_KEY). This ' +
            'check creates none; the first server start does.'
    );
    error.keyMissing = true;
    throw error;
  }
  // Only a key that is still there after a restart may seal anything: one
  // from the environment, read from the key file, or just saved to it. Any
  // other source (also none at all) is a key that lives in this process only.
  if (!PERSISTENT_KEY_SOURCES.has(master.source)) {
    const error = new KeyUnavailableError(
      'The master key exists in this process only: it is not the content of ' +
        'contents/.encryption-key and does not come from TOKEN_ENCRYPTION_KEY ' +
        `(source: ${master.source || 'unknown'}). Data encrypted now would be unreadable after ` +
        'a restart. Make the contents directory writable or set TOKEN_ENCRYPTION_KEY.'
    );
    error.keyMissing = true;
    throw error;
  }
  return `key ${master.keyId} (${master.source})`;
}

/**
 * The round-trip step of a blob storage check: write, read, compare and
 * remove one object in the internal namespace.
 *
 * @param {import('./BlobStore.js').BlobStore} blobs - The store callers use.
 * @param {import('./BlobStore.js').BlobStore} inner - The store behind it,
 *   which removes the object without a lock.
 * @returns {Promise<void>}
 * @throws {StorageError} `probeCode: 'S3_PROBE_MISMATCH'` when it reads back differently.
 */
export async function blobRoundTrip(blobs, inner) {
  const key = `probe-${crypto.randomUUID()}`;
  const payload = crypto.randomBytes(64);
  let failure = null;
  try {
    await blobs.put(INTERNAL_BLOB_NAMESPACE, key, payload);
    const read = await blobs.get(INTERNAL_BLOB_NAMESPACE, key);
    if (!read || !read.data.equals(payload)) {
      failure = new StorageError('A test object did not read back as written', {
        code: 'IO_ERROR'
      });
      failure.probeCode = 'S3_PROBE_MISMATCH';
    }
  } catch (error) {
    failure = error;
  }
  try {
    await inner.deletePrefix(INTERNAL_BLOB_NAMESPACE, key);
  } catch (cleanupError) {
    // A store that writes but cannot delete fails the check: every check
    // would leave an object behind. An earlier failure stays the answer.
    if (failure) {
      logger.warn('Could not remove the test object of the blob storage check', {
        component: COMPONENT,
        error: cleanupError.message
      });
    } else {
      failure = cleanupError;
    }
  }
  if (failure) throw failure;
}

/**
 * Build the default blob backend over a provider's blob facet.
 *
 * @param {import('./BlobStore.js').BlobStore} inner - The provider's blob facet.
 * @param {Object} context
 * @param {{enabled: boolean, plaintextReads: 'reject'|'accept'}} context.encryption
 * @param {() => Promise<Object>} context.loadKeys - Resolves with the key
 *   module (`crypto/KeyProvider.js`).
 * @param {Object} [context.keyCheckStore] - Where the key check object is
 *   kept (`atRest/localKeyCheck.js`); in the blob store itself without it.
 * @param {string|null} [context.baseDir] - The provider's data directory,
 *   which holds the state record. Without it nothing is recorded.
 * @param {Object|null} [context.atRestState] - The state record as read at start.
 * @returns {import('./blobBackends.js').BlobBackend}
 */
export function createLocalBlobBackend(
  inner,
  { encryption, loadKeys, keyCheckStore = null, baseDir = null, atRestState = null }
) {
  const enabled = encryption?.enabled === true;
  /** @type {Object|null} */
  let keys = null;
  let initialized = false;
  let lastProbe = null;

  const blobs = new EncryptingBlobStore({
    inner,
    encryptWrites: enabled,
    plaintextReads: encryption?.plaintextReads || 'reject',
    // The filesystem store has no size limit of its own; none is added here.
    maxBlobBytes: Number.MAX_SAFE_INTEGER,
    keyCheckStore,
    keyProvider: () => {
      if (!keys) throw new Error('the blob storage has not been initialized');
      return keys.getKeyProvider();
    }
  });

  /**
   * @param {Object} [options]
   * @param {boolean} [options.create=true] - Write the key check object (and
   *   the master key) when missing. False for a check that changes nothing.
   */
  async function ensureKeyCheck({ create = true } = {}) {
    keys = keys || (await loadKeys());
    await keys.ensureMasterKey({ create });
    // No "objects but no key check" rule here: an installation that switches
    // encryption on has plaintext blobs and no key check object yet. The
    // state record stands in for it: blobs recorded under a key that is not
    // here are never blessed by a new key check object.
    const recordedKeyId = atRestState?.keyId;
    if (recordedKeyId) {
      const known = await keys.getKeyProvider().knownKeyIds();
      if (known.length > 0 && !known.includes(recordedKeyId)) {
        throw new KeyUnavailableError(
          'The master key of this installation does not match the stored blobs: they were ' +
            `encrypted with key id ${recordedKeyId} (contents/.at-rest.json), the key present ` +
            `here has key id ${known[0]}. Restore the correct contents/.encryption-key (or ` +
            'TOKEN_ENCRYPTION_KEY); after a deliberate key change, set the old key as ' +
            'TOKEN_ENCRYPTION_KEY_PREVIOUS.',
          { keyId: recordedKeyId }
        );
      }
    }
    if (recordsSealedData(atRestState)) {
      // Blobs were encrypted here before, so a key check object was written
      // then. A new one would bless whatever key is present now, also when
      // blobs were written with another key since: it is never recreated.
      const result = await blobs.verifyKey({ create: false, migrate: create });
      if (result.status === 'absent') {
        throw new StorageError(
          'Encrypted blobs exist (contents/.at-rest.json records them), but the key check ' +
            'object .at-rest-keycheck next to it is missing, so it cannot be told whether the ' +
            'master key present here opens them. Restore .at-rest-keycheck from the backup ' +
            'taken with the data. Only if every encrypted blob is known to use the current ' +
            'master key: remove .at-rest.json, and the next start writes a new key check object.',
          { code: 'KEY_CHECK_MISSING' }
        );
      }
      return result;
    }
    return blobs.verifyKey({ create, migrate: create });
  }

  /**
   * With encryption on and plaintext still accepted: a store that holds no
   * blob has nothing to convert, so it is recorded as converted and read
   * strictly from now on. A store with plaintext blobs and no record is
   * recorded as converting. Never fails a start.
   */
  async function recordFreshStore() {
    if (!baseDir || !blobs.acceptsPlaintext) return;
    try {
      const keyId = await keys.getKeyProvider().currentKeyId();
      if ((await findLocalBlobLeftovers(inner, { cap: 1 })).length > 0) {
        // Plaintext blobs remain, and encrypted ones are written from now on.
        // Recorded, so that a start with encryption off, or one without the
        // key check object, still knows that envelopes exist.
        if (!atRestState) {
          await writeAtRestState(baseDir, { state: 'converting', facets: {}, keyId });
        }
        return;
      }
      await writeAtRestState(baseDir, {
        ...(atRestState || {}),
        state: 'complete',
        facets: { ...(atRestState?.state === 'off' ? {} : atRestState?.facets), blobs: 1 },
        keyId,
        completedAt: new Date().toISOString()
      });
      blobs.rejectPlaintext();
    } catch (error) {
      logger.warn('Could not record the encryption state of the blob store', {
        component: COMPONENT,
        error: error.message
      });
    }
  }

  /**
   * With encryption off after it was on: plaintext is written again, so the
   * record no longer says that the blobs are converted. The key id stays:
   * encrypted blobs still need that key.
   */
  async function recordSwitchedOff() {
    if (!baseDir || !atRestState || atRestState.state === 'off') return;
    try {
      await writeAtRestState(baseDir, {
        ...atRestState,
        state: 'off',
        facets: {},
        disabledAt: new Date().toISOString()
      });
    } catch (error) {
      // Plaintext written now would be refused by the next start with
      // encryption on, which still reads the old record as converted.
      logger.error('Could not record that blob encryption was switched off', {
        component: COMPONENT,
        error: error.message
      });
      throw new StorageError(
        'Blob encryption is switched off, but contents/.at-rest.json could not be updated to ' +
          'say so. Make the data directory writable, or switch encryption on again.',
        { code: 'IO_ERROR', cause: error }
      );
    }
  }

  async function probe({ createKeyCheck = false } = {}) {
    lastProbe = await runBlobProbe({
      provider: DEFAULT_BLOB_BACKEND,
      steps: enabled
        ? [
            {
              name: 'key',
              run: async () => {
                keys = keys || (await loadKeys());
                return checkMasterKey(keys, { create: createKeyCheck });
              }
            },
            {
              name: 'keycheck',
              run: async () =>
                `key check object ${(await ensureKeyCheck({ create: createKeyCheck })).status}`
            },
            { name: 'roundtrip', run: () => blobRoundTrip(blobs, inner) }
          ]
        : []
    });
    return lastProbe;
  }

  async function initialize() {
    if (initialized) return;
    if (enabled) {
      const result = await probe({ createKeyCheck: true });
      if (result.status !== 'ok') {
        logger.error('Blob storage check failed', {
          component: COMPONENT,
          provider: DEFAULT_BLOB_BACKEND,
          code: result.error.code,
          step: result.error.step,
          detail: result.error.detail
        });
        throw blobProbeError(result);
      }
      await recordFreshStore();
      logger.info('Blob storage ready: blobs are encrypted before they are written', {
        component: COMPONENT,
        provider: DEFAULT_BLOB_BACKEND,
        plaintextReads: blobs.acceptsPlaintext
          ? 'accepted (blobs from before are converted)'
          : 'refused'
      });
    } else if (await blobs.detectEnvelopes({ known: recordsSealedData(atRestState) })) {
      await recordSwitchedOff();
      // Encryption was on before: those blobs still need the key. Not having
      // it is not a reason to refuse a start with encryption off.
      try {
        keys = await loadKeys();
        await keys.ensureMasterKey();
      } catch (error) {
        logger.warn('Encrypted blobs exist, but the master key could not be loaded', {
          component: COMPONENT,
          error: error.message
        });
      }
      await probe();
    } else {
      await probe();
    }
    initialized = true;
  }

  return {
    name: DEFAULT_BLOB_BACKEND,
    remote: false,
    blobs,
    initialize,
    probe,
    ensureKeyCheck,
    get lastProbe() {
      return lastProbe;
    },
    describe: () => ({
      provider: DEFAULT_BLOB_BACKEND,
      encryption: enabled
        ? { scope: 'all', format: FORMAT_ID, keyProvider: 'local-file' }
        : { scope: 'none' }
    }),
    shutdown: async () => {}
  };
}
