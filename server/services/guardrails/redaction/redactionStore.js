// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Storage of redaction jobs (#4436).
 *
 * A job is one document in `redaction-jobs`, filed under its owner, so "my
 * jobs" is an owner index read and every worker of a cluster sees the same
 * state. The document holds what the job is (state, format, counts, limits)
 * but no value: the original, the findings with their values, the result and
 * the label map are files in `redaction-files`, each encrypted with a data
 * key of the job's own that the configured key provider wraps, bound to the
 * job id and the file's name (as the texts of a project item).
 *
 * A job id is looked up, never turned into a path.
 *
 * @module services/guardrails/redaction/redactionStore
 */
import { randomBytes } from 'node:crypto';
import configCache from '../../../configCache.js';
import { getKeyProvider } from '../../../crypto/KeyProvider.js';
import {
  DEFAULT_SEGMENT_BYTES,
  FORMAT_ID,
  decrypt,
  encrypt,
  newDataKey
} from '../../../crypto/streamingAead.js';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { projectSettings } from '../../projects/projectSettings.js';

export const JOBS_NAMESPACE = RUNTIME_NAMESPACES.redactionJobs;
export const FILES_NAMESPACE = BLOB_NAMESPACES.redactionFiles;

/** The files a job can have. */
export const JOB_FILES = Object.freeze([
  'original',
  'findings',
  'result',
  'mapping',
  // PDF: the text of the pages and the box of each character (both hold the values).
  'layout',
  'boxes'
]);

let facetsForTests = null;

/** Tests: use these facets instead of the configured storage. */
export function _setRedactionFacetsForTests(facets) {
  facetsForTests = facets;
}

function documents() {
  return facetsForTests?.documents ?? readFacet(getStorage(), 'documents');
}

function blobs() {
  return facetsForTests?.blobs ?? readFacet(getStorage(), 'blobs');
}

/** A new job id: time-ordered, not guessable. */
export function newJobId(now = Date.now()) {
  return `rdj_${now.toString(36).padStart(9, '0')}${randomBytes(12).toString('hex')}`;
}

/** Whether a string can be a job id; anything else is never looked up. */
export function isJobId(value) {
  return typeof value === 'string' && /^rdj_[0-9a-z]{9}[0-9a-f]{24}$/.test(value);
}

function keyProvider(id) {
  // The provider that protects project texts protects these too.
  return getKeyProvider(id || projectSettings(configCache.getPlatform?.()).encryption.keyProvider);
}

function keyBinding(jobId) {
  return `ihub/redaction-jobs/default/${jobId}`;
}

function fileBinding(jobId, name, version) {
  return `ihub/redaction-files/default/${jobId}/${name}/${version}`;
}

/**
 * A new data key for a job, wrapped by the key provider: what the job
 * document records under `key`.
 *
 * @param {string} jobId
 * @returns {Promise<{dataKey: Buffer, key: {provider: string, keyId: string, wrapped: string}}>}
 */
export async function newJobKey(jobId) {
  const dataKey = newDataKey();
  const provider = keyProvider();
  const { keyId, wrapped } = await provider.wrap(dataKey, keyBinding(jobId));
  return {
    dataKey,
    key: { provider: provider.id, keyId, wrapped: wrapped.toString('base64') }
  };
}

async function dataKeyOf(job) {
  return keyProvider(job.key?.provider).unwrap(
    Buffer.from(job.key?.wrapped || '', 'base64'),
    job.key?.keyId,
    keyBinding(job.id)
  );
}

/**
 * Store one file of a job, encrypted. Each write is a new version under a new
 * key; the caller records the returned reference in the job document and
 * removes the version it replaced.
 *
 * @param {Object} job - The job document (needs `id` and `key`)
 * @param {string} name - One of {@link JOB_FILES}
 * @param {Buffer} bytes
 * @param {Buffer} [dataKey] - When the caller has it already
 * @returns {Promise<{blobKey: string, version: string, format: string, size: number}>}
 */
export async function putJobFile(job, name, bytes, dataKey = null) {
  const version = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
  const blobKey = `${job.id}__${name}__${version}`;
  const key = dataKey || (await dataKeyOf(job));
  const ciphertext = encrypt(bytes, key, fileBinding(job.id, name, version), {
    segmentBytes: DEFAULT_SEGMENT_BYTES
  });
  await blobs().put(FILES_NAMESPACE, blobKey, ciphertext, {
    contentType: 'application/octet-stream'
  });
  return { blobKey, version, format: FORMAT_ID, size: bytes.length };
}

/**
 * Read one file of a job, or null when it is gone.
 *
 * @param {Object} job
 * @param {string} name
 * @returns {Promise<Buffer|null>}
 */
export async function getJobFile(job, name) {
  const ref = job.files?.[name];
  if (!ref?.blobKey || ref.format !== FORMAT_ID) return null;
  const blob = await blobs().get(FILES_NAMESPACE, ref.blobKey);
  if (!blob) return null;
  const key = await dataKeyOf(job);
  return decrypt(blob.data, key, fileBinding(job.id, name, ref.version), {
    segmentBytes: DEFAULT_SEGMENT_BYTES
  });
}

/** Remove one stored file version; a file already gone is not an error. */
export async function removeBlob(blobKey) {
  if (!blobKey) return;
  await blobs()
    .delete(FILES_NAMESPACE, blobKey)
    .catch(() => {});
}

/** Remove every file a job has, by key prefix (also versions a crash left behind). */
export async function removeJobFiles(jobId) {
  const store = blobs();
  if (typeof store.deletePrefix === 'function') {
    await store.deletePrefix(FILES_NAMESPACE, `${jobId}__`).catch(() => {});
  }
}

/**
 * @param {string} jobId
 * @returns {Promise<{data: Object, etag: string}|null>}
 */
export async function readJob(jobId) {
  if (!isJobId(jobId)) return null;
  const doc = await documents().get(JOBS_NAMESPACE, jobId);
  return doc?.data ? { data: doc.data, etag: doc.etag } : null;
}

/** Store a new job document. */
export async function createJob(job) {
  await documents().put(JOBS_NAMESPACE, job.id, job, { ownerId: job.owner, etag: null });
}

/**
 * Change a job: `change` gets the stored document and returns the new one, or
 * null to leave it. Retried when another worker changed it meanwhile.
 *
 * @param {string} jobId
 * @param {(job: Object) => Object|null} change
 * @returns {Promise<Object|null>} The stored document after the change (or as it was)
 */
export async function updateJob(jobId, change) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await readJob(jobId);
    if (!current) return null;
    const next = change(current.data);
    if (!next) return current.data;
    try {
      await documents().put(JOBS_NAMESPACE, jobId, next, { etag: current.etag });
      return next;
    } catch (error) {
      if (error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH') continue;
      throw error;
    }
  }
  throw new Error('The redaction job kept changing');
}

/** Delete a job document; true when there was one. */
export async function deleteJobDocument(jobId) {
  if (!isJobId(jobId)) return false;
  const existing = await documents().get(JOBS_NAMESPACE, jobId);
  if (!existing) return false;
  await documents().delete(JOBS_NAMESPACE, jobId);
  return true;
}

/**
 * One page of an owner's jobs, oldest first by id.
 *
 * @param {string} owner
 * @param {{limit?: number, cursor?: string}} [options]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function listJobsOf(owner, { limit = 50, cursor } = {}) {
  const page = await documents().list(JOBS_NAMESPACE, {
    ownerId: owner,
    limit,
    ...(cursor ? { cursor } : {})
  });
  return {
    items: page.items.map(item => item.data).filter(Boolean),
    nextCursor: page.nextCursor || null
  };
}

/** Every job document (the retention sweep). */
export async function* allJobs() {
  const store = documents();
  if (typeof store.scan === 'function') {
    for await (const item of store.scan(JOBS_NAMESPACE)) {
      if (item?.data) yield item.data;
    }
    return;
  }
  let cursor;
  do {
    const page = await store.list(JOBS_NAMESPACE, { limit: 200, ...(cursor ? { cursor } : {}) });
    for (const item of page.items) if (item?.data) yield item.data;
    cursor = page.nextCursor;
  } while (cursor);
}
