// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `npm run storage:encrypt`: encrypt the blobs that were stored in plaintext
 * before `storage.encryption.enabled` was switched on.
 *
 * It works on the configured blob storage: the data directory on local disk
 * (`storage.blobs.provider: "default"`) or the bucket (`"s3"`). Every blob
 * that is not encrypted yet is read and written back encrypted, at the same
 * key; blobs that already are encrypted are left alone.
 *
 * When nothing is left in plaintext it records that:
 * - on local disk in the state record `<dataDir>/.at-rest.json`, after which
 *   the server refuses a plaintext blob instead of serving it;
 * - in the bucket by writing the key check object, without which a server
 *   with encryption on does not start on a bucket that holds blobs.
 *
 * Idempotent: an interrupted run is simply run again. **Run it while every
 * server is stopped**: between reading a plaintext blob and writing it back
 * there is no compare-and-set, so a write of the server to the same key in
 * that moment would be lost.
 *
 * @module storage/commands/encryptBlobs
 */
import { blobErrorHint } from '../blobOperatorGuide.js';
import { createLocalKeyCheckStore } from '../atRest/localKeyCheck.js';
import { readAtRestState, writeAtRestState } from '../atRest/state.js';
import { encryptExistingBlobs } from '../encryptExistingBlobs.js';
import {
  DEFAULT_BLOB_BACKEND,
  classifyBlobError,
  createBlobBackend,
  failedBlobProbe,
  resolveBlobStorageConfig
} from '../index.js';
import { checkMasterKey, createLocalBlobBackend } from '../localBlobBackend.js';
import {
  formatByteSize,
  formatNumber,
  loadKeys,
  loadPlatformConfigFromDisk,
  openLocalBlobs,
  parseFlags,
  quietServerLog
} from './commandSupport.js';

const USAGE = `Usage: npm run storage:encrypt [-- --dry-run] [-- --json]

Encrypts the stored files (uploads, extracted text, artifacts, evidence) that
were stored before storage encryption was switched on, on local disk or in the
bucket configured in contents/config/platform.json. Stop every server first.
Exit code 0: every blob is encrypted. Exit code 1: not.

  --dry-run   count what would be encrypted, write nothing
  --json      print the result as one JSON object
  --verbose   also print the server's own log lines
`;

/** The ids of the master keys this installation holds; null (no `foreign` count) when unknown. */
async function knownKeyIdsOf(keyModule) {
  try {
    return await keyModule.getKeyProvider().knownKeyIds();
  } catch {
    return null;
  }
}

/**
 * The result of {@link runEncryptBlobs}.
 *
 * @typedef {Object} EncryptBlobsReport
 * @property {'ok'|'error'} status - `ok` when no plaintext blob is left (in a
 *   dry run: when the storage could be read) and the run was not interrupted.
 * @property {boolean} dryRun
 * @property {string} provider - Blob backend.
 * @property {Object} [location] - Endpoint host, bucket, region, prefix (S3).
 * @property {{code: string, detail: string, hint: string}|null} error
 * @property {Object} totals - scanned, encrypted, alreadyEncrypted, failed,
 *   remaining, foreign, plaintextBytes.
 * @property {Record<string, Object>} namespaces
 * @property {boolean} aborted
 * @property {boolean} recorded - Whether the completion was recorded.
 * @property {boolean} [partial] - With `error`: blobs may have been encrypted before it.
 */

/**
 * Run the conversion for a configuration.
 *
 * @param {Object} [options]
 * @param {Object} [options.platformConfig] - Platform configuration (raw file).
 * @param {Object} [options.env=process.env]
 * @param {boolean} [options.dryRun=false]
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.onProgress] - See `encryptExistingBlobs`.
 * @param {() => Promise<Object>} [options.keys] - Key module loader (tests).
 * @returns {Promise<EncryptBlobsReport>} Never rejects for storage that is not usable.
 */
export async function runEncryptBlobs({
  platformConfig = {},
  env = process.env,
  dryRun = false,
  signal,
  onProgress,
  keys = loadKeys
} = {}) {
  const blobs = resolveBlobStorageConfig(platformConfig, env);
  const base = {
    dryRun,
    provider: blobs.provider,
    totals: null,
    namespaces: {},
    aborted: false,
    recorded: false
  };
  const refuse = (code, detail, hint = blobErrorHint(code), extra = {}) => ({
    ...base,
    ...extra,
    status: 'error',
    error: { code, detail, hint }
  });

  if (!blobs.encryption.enabled) {
    return refuse(
      'STORAGE_ENCRYPTION_OFF',
      'storage.encryption.enabled is off: there is nothing to encrypt the blobs for.',
      'Set storage.encryption.enabled to true in contents/config/platform.json first.'
    );
  }
  // The conversion reads plaintext and writes ciphertext.
  const encryption = { enabled: true, plaintextReads: 'accept' };

  let local;
  try {
    local = openLocalBlobs(platformConfig, env);
  } catch (error) {
    const { code, detail } = classifyBlobError(error);
    return refuse(code, detail);
  }

  let keyModule;
  try {
    keyModule = await keys();
    await keyModule.ensureMasterKey({ create: !dryRun });
  } catch (error) {
    return refuse(
      'BLOB_KEY_MISSING',
      `The master key could not be loaded: ${error?.message || error}`,
      'Restore contents/.encryption-key, or start once without --dry-run to create one.'
    );
  }
  const loadKeyModule = async () => keyModule;

  let backend;
  const isLocal = blobs.provider === DEFAULT_BLOB_BACKEND;
  try {
    if (isLocal) {
      if (!local.blobs) {
        return refuse(
          'BLOB_STORAGE_ERROR',
          `The "${local.provider}" storage provider keeps no blobs that could be encrypted.`
        );
      }
      backend = createLocalBlobBackend(local.blobs, {
        encryption,
        loadKeys: loadKeyModule,
        keyCheckStore: local.baseDir
          ? createLocalKeyCheckStore({ baseDir: local.baseDir, legacy: local.blobs })
          : null,
        // The same gate as a start: a store recorded as holding encrypted
        // blobs never gets a new key check object.
        baseDir: local.baseDir || null,
        atRestState: local.baseDir ? await readAtRestState(local.baseDir) : null
      });
    } else {
      backend = createBlobBackend(blobs.provider, blobs.config, {
        platformConfig: blobs.platformConfig,
        // No lock manager: nothing else deletes in this process.
        locks: null,
        encryption,
        loadKeys: loadKeyModule,
        createMasterKey: !dryRun,
        env
      });
    }
  } catch (error) {
    const { code, detail } = failedBlobProbe(blobs.provider, error).error;
    return refuse(code, detail);
  }
  const location = backend.describe().location;
  const at = location ? { location } : {};

  let started = false;
  try {
    // Nothing is sealed with a key that would be gone after a restart, or
    // that is not the key the store was written with: both are checked
    // before the first write.
    if (!dryRun) await checkMasterKey(keyModule);
    // On local disk the key check object is written first: a blob that is
    // encrypted under a key without it would make the key unverifiable. A
    // bucket gets it at the end, once it holds no plaintext blob; an existing
    // one is only checked here.
    if (isLocal && !dryRun) await backend.ensureKeyCheck();
    if (!isLocal) await backend.verifyExistingKey();

    started = !dryRun;
    const result = await encryptExistingBlobs(backend.blobs, {
      dryRun,
      signal,
      onProgress,
      knownKeyIds: await knownKeyIdsOf(keyModule)
    });
    const { namespaces, aborted, ...totals } = result;
    const complete = totals.remaining === 0 && !aborted;

    let recorded = false;
    if (complete && !dryRun) {
      if (isLocal) {
        if (local.baseDir) {
          const previous = await readAtRestState(local.baseDir);
          await writeAtRestState(local.baseDir, {
            ...(previous || {}),
            state: 'complete',
            facets: { ...(previous?.state === 'off' ? {} : previous?.facets), blobs: 1 },
            keyId: await keyModule.getKeyProvider().currentKeyId(),
            completedAt: new Date().toISOString()
          });
          recorded = true;
        }
      } else if (totals.foreign > 0) {
        // Envelopes under a key that is not here: a new key check object
        // would let a start accept a bucket whose blobs it cannot open.
        recorded = false;
      } else {
        // Every object is an envelope now, so adopting the bucket is safe.
        await backend.ensureKeyCheck({ adopt: true });
        recorded = true;
      }
    }
    return {
      ...base,
      ...at,
      status:
        (complete && (isLocal || dryRun || totals.foreign === 0)) ||
        (dryRun && totals.failed === 0 && !aborted)
          ? 'ok'
          : 'error',
      error:
        complete && !isLocal && !dryRun && totals.foreign > 0
          ? {
              code: 'BLOB_KEY_MISMATCH',
              detail:
                'The bucket holds blobs encrypted under a master key this installation does not ' +
                'hold, so no key check object was written. Restore that key (as ' +
                'TOKEN_ENCRYPTION_KEY_PREVIOUS) and run the command again, or use an empty prefix.',
              hint: blobErrorHint('BLOB_KEY_MISMATCH')
            }
          : null,
      totals,
      namespaces,
      aborted,
      recorded
    };
  } catch (error) {
    const { code, detail } = classifyBlobError(error);
    return refuse(error?.probeCode || code, detail, undefined, { ...at, partial: started });
  } finally {
    await backend.shutdown().catch(() => {});
  }
}

/**
 * The report as the lines the command prints.
 *
 * @param {EncryptBlobsReport} report
 * @returns {string}
 */
export function formatEncryptBlobs(report) {
  const lines = [
    `Blob encryption on "${report.provider}"${report.dryRun ? ' (dry run: nothing is written)' : ''}`,
    'Run this while every server is stopped: a file the server writes during the run can be lost.',
    ''
  ];
  if (report.location) {
    const { endpointHost, bucket, region, prefix } = report.location;
    lines.push(
      `  target  ${endpointHost}   bucket ${bucket}   prefix ${prefix || '(none)'}   region ${region}`,
      ''
    );
  }
  if (report.error) {
    lines.push(
      `${
        report.partial
          ? 'The run stopped; blobs encrypted before the stop stay encrypted.'
          : report.totals?.encrypted > 0
            ? `${formatNumber(report.totals.encrypted)} blob(s) were encrypted.`
            : 'Nothing was encrypted.'
      } ${report.error.code}: ${report.error.detail}`,
      report.error.hint || '',
      '',
      'Result: failed.'
    );
    return `${lines.join('\n')}\n`;
  }

  const done = report.dryRun ? 'to encrypt' : 'encrypted';
  const header = ['namespace', 'found', done, 'already', 'failed'];
  const row = (name, counts) => [
    name,
    formatNumber(counts.scanned),
    formatNumber(counts.encrypted),
    formatNumber(counts.alreadyEncrypted),
    formatNumber(counts.failed)
  ];
  const rows = Object.entries(report.namespaces).map(([name, counts]) => row(name, counts));
  rows.push(row('total', report.totals));
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map(cells => cells[column].length))
  );
  const render = cells =>
    `  ${cells.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join('  ')}`;
  lines.push(render(header), ...rows.map(render), '');

  if (report.totals.foreign > 0) {
    lines.push(
      `${formatNumber(report.totals.foreign)} blob(s) are encrypted under a master key this installation ` +
        'does not hold. They cannot be read until that key is restored.',
      ''
    );
  }
  if (report.totals.failed > 0) {
    lines.push('The server log lines (--verbose) name the blobs that failed.', '');
  }
  if (report.aborted) lines.push('The run was interrupted. Run the command again to continue.', '');

  if (report.dryRun) {
    lines.push(
      `Result: ${formatNumber(report.totals.encrypted)} blob(s) (${formatByteSize(report.totals.plaintextBytes)}) ` +
        'would be encrypted. Run again without --dry-run.'
    );
  } else if (report.status === 'ok') {
    lines.push(
      `Result: complete. ${formatNumber(report.totals.encrypted)} encrypted, ` +
        `${formatNumber(report.totals.alreadyEncrypted)} already encrypted. ` +
        (report.provider === DEFAULT_BLOB_BACKEND
          ? 'From now on the server refuses a file on local disk that is not encrypted.'
          : 'The key check object is written; the server can start on this bucket.')
    );
  } else {
    lines.push('Result: not complete. Correct the cause and run the command again.');
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The command.
 *
 * @param {string[]} [argv] - Arguments after the script name.
 * @param {Object} [io]
 * @param {(text: string) => void} [io.out] - Receives the output.
 * @param {Object} [io.env=process.env]
 * @param {AbortSignal} [io.signal] - Stops the run before the next blob.
 * @returns {Promise<number>} The exit code: 0 complete, 1 not, 2 wrong usage.
 */
export async function main(
  argv = process.argv.slice(2),
  { out = text => process.stdout.write(text), env = process.env, signal } = {}
) {
  const { flags, unknown } = parseFlags(argv, ['dry-run', 'json', 'verbose', 'help']);
  if (flags.help || unknown.length > 0) {
    const problem = unknown.length > 0 ? `Unknown argument: ${unknown.join(' ')}\n\n` : '';
    out(`${problem}${USAGE}`);
    return problem ? 2 : 0;
  }
  quietServerLog(flags.verbose === true);
  let report;
  try {
    report = await runEncryptBlobs({
      platformConfig: await loadPlatformConfigFromDisk(),
      env,
      dryRun: flags['dry-run'] === true,
      signal
    });
  } catch (error) {
    out(
      flags.json
        ? `${JSON.stringify({ status: 'error', error: { code: 'BLOB_STORAGE_ERROR', detail: error.message } })}\n`
        : `The blob encryption could not run: ${error.message}\n`
    );
    return 1;
  }
  out(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatEncryptBlobs(report));
  return report.status === 'ok' ? 0 : 1;
}
