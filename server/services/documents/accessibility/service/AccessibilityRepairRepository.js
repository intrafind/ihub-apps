// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where repairs are kept: a document per repair, a document per file of it,
 * and the files themselves with their plans as blobs.
 *
 * An archive can hold thousands of files, so the document of the repair holds
 * only their counts. Every write happens under the lock of the repair and only
 * while its document exists: a job that still runs when somebody deletes the
 * repair cannot bring a file back. The document of a repair is the first thing
 * that is stored of it, so whatever has none is left over.
 *
 * @module services/documents/accessibility/service/AccessibilityRepairRepository
 */
import { randomUUID } from 'node:crypto';
import { FILE_STATUSES } from '../../../../../shared/pdfAccessibility/repair.js';
import { getStorage, readFacet } from '../../../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../../../storage/namespaces.js';
import { walkBlobs, walkDocuments } from '../../../../storage/walk.js';
import { isValidId } from '../../../../utils/pathSecurity.js';

const REPAIRS = RUNTIME_NAMESPACES.accessibilityRepairs;
const FILES = RUNTIME_NAMESPACES.accessibilityRepairFiles;
const CONTENTS = BLOB_NAMESPACES.accessibilityRepairContents;
const LOCK_OPTIONS = { ttlMs: 60_000, waitMs: 20_000 };
/** Writing a large file again takes minutes; a second request waits for the first. */
const BUILD_LOCK_OPTIONS = { ttlMs: 900_000, waitMs: 600_000 };
const NUMBER_LENGTH = 6;
/** Its files are still being stored. Nobody sees it, but it has its place. */
const RECEIVING = 'receiving';
export const isReceiving = ({ status }) => status === RECEIVING;

/** What is stored for a file beside its document. */
export const FILE_CONTENTS = Object.freeze({
  /** As uploaded. It never changes. */
  original: 'original',
  result: 'result',
  /** The structure, the words for pictures and the report. */
  plan: 'plan',
  /** What a screen reader says, in its order (`readingView` of the engine). */
  reading: 'reading',
  /** What a person can correct on each page (`pageBlocks.js`), for one version of the plan. */
  blocks: 'blocks'
});

export const fileIdOf = number => String(number).padStart(NUMBER_LENGTH, '0');
const fileKey = (id, fileId) => `${id}__${fileId}`;
const contentKey = (id, fileId, name) => `${id}__${fileId}__${name}`;

/** How many files are in each state, and what their pages add up to. */
export function countsOf(files) {
  const counts = {
    files: files.length,
    ...Object.fromEntries(FILE_STATUSES.map(status => [status, 0])),
    pages: 0,
    pagesToCheck: 0
  };
  for (const file of files) {
    counts[file.status] += 1;
    counts.pages += file.pages || 0;
    counts.pagesToCheck += file.pagesToCheck || 0;
  }
  return counts;
}

function changedCounts(counts, before, after) {
  const next = { ...counts };
  next[before.status] -= 1;
  next[after.status] += 1;
  next.pages += (after.pages || 0) - (before.pages || 0);
  next.pagesToCheck += (after.pagesToCheck || 0) - (before.pagesToCheck || 0);
  return next;
}

export class AccessibilityRepairRepository {
  /** @param {{ documents?: Object, blobs?: Object, locks?: Object }} [facets] */
  constructor({ documents = null, blobs = null, locks = null } = {}) {
    this.documents = documents;
    this.blobs = blobs;
    this.locks = locks;
  }

  isAvailable() {
    return Boolean(this.documents && this.blobs && this.locks);
  }

  _locked(id, work) {
    return this.locks.withLock(`accessibility-repair:${id}`, work, LOCK_OPTIONS);
  }

  /** Write a file again, one request at a time. */
  withBuild(id, fileId, work) {
    return this.locks.withLock(
      `accessibility-repair-build:${id}:${fileId}`,
      work,
      BUILD_LOCK_OPTIONS
    );
  }

  /**
   * Store a repair with its files. They come one at a time, so an archive is
   * never whole in memory.
   *
   * @param {string} ownerId
   * @param {Object} record
   * @param {AsyncIterable<{ data?: Buffer }>} entries - `data` is stored, the rest is the document
   *   of the file.
   * @param {{ most?: number }} [options] - Repairs a person keeps at most.
   * @returns {Promise<Object|null>} The stored record with its `id`; null when there are as many
   *   already.
   */
  async create(ownerId, record, entries, { most = Infinity } = {}) {
    const now = new Date().toISOString();
    const id = `ar_${randomUUID().replaceAll('-', '')}`;
    const begun = { ...record, status: RECEIVING, id, ownerId, createdAt: now, updatedAt: now };
    // Under a lock: many uploads at once would all see the same free place.
    const hasPlace = await this.locks.withLock(
      `accessibility-repairs-of:${ownerId}`,
      async () => {
        if ((await this._ofOwner(ownerId)).length >= most) return false;
        await this.documents.put(REPAIRS, id, begun, { ownerId, etag: null });
        return true;
      },
      LOCK_OPTIONS
    );
    if (!hasPlace) return null;
    const files = [];
    try {
      for await (const { data, ...file } of entries) {
        const fileId = fileIdOf(files.length + 1);
        if (data) {
          await this.blobs.put(CONTENTS, contentKey(id, fileId, FILE_CONTENTS.original), data);
        }
        const stored = { ...file, id: fileId, repairId: id, ownerId, updatedAt: now };
        await this.documents.put(FILES, fileKey(id, fileId), stored, { ownerId, etag: null });
        files.push(stored);
      }
      return await this._locked(id, async () => {
        // Removed during the upload, for example with the account.
        if (!(await this._read(id))) throw new Error('The repair was removed');
        return this._put(begun, { status: record.status, counts: countsOf(files) });
      });
    } catch (error) {
      await this.remove(id).catch(() => {});
      throw error;
    }
  }

  async _read(id) {
    return isValidId(id) ? ((await this.documents.get(REPAIRS, id))?.data ?? null) : null;
  }

  /** @returns {Promise<Object|null>} Also null for an id that cannot be one. */
  async get(id) {
    const record = await this._read(id);
    return record && !isReceiving(record) ? record : null;
  }

  /** The repairs of a person, the newest first. */
  async list(ownerId) {
    return (await this._ofOwner(ownerId))
      .filter(record => !isReceiving(record))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async _ofOwner(ownerId) {
    const records = [];
    for await (const { data } of walkDocuments(this.documents, REPAIRS, {
      ownerId,
      includeData: true
    })) {
      if (data?.ownerId === ownerId) records.push(data);
    }
    return records;
  }

  async getFile(id, fileId) {
    if (!isValidId(id) || !isValidId(fileId)) return null;
    return (await this.documents.get(FILES, fileKey(id, fileId)))?.data ?? null;
  }

  /** Every file of a repair, in the order they came. */
  async files(id) {
    const files = [];
    for await (const { data } of walkDocuments(this.documents, FILES, {
      prefix: `${id}__`,
      includeData: true
    })) {
      files.push(data);
    }
    return files.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Files `offset` to `offset + limit`: they are numbered, so nothing else is read. */
  async filesFrom(id, offset, limit) {
    const files = await Promise.all(
      Array.from({ length: limit }, (_, at) => this.getFile(id, fileIdOf(offset + at + 1)))
    );
    return files.filter(Boolean);
  }

  /**
   * Change a repair.
   *
   * @param {string} id
   * @param {(record: Object) => (Object|null|Promise<Object|null>)} change - The changed fields;
   *   null leaves everything as it is.
   * @returns {Promise<Object|null>} The stored record; null when it is gone or was left as it is.
   */
  update(id, change) {
    return this._locked(id, async () => {
      const record = await this.get(id);
      const changes = record && (await change(record));
      return changes ? this._put(record, changes) : null;
    });
  }

  async _put(record, changes) {
    const data = { ...record, ...changes, updatedAt: new Date().toISOString() };
    await this.documents.put(REPAIRS, record.id, data, { ownerId: record.ownerId });
    return data;
  }

  /**
   * Change a file of a repair, its contents with it, and the counts of the repair.
   *
   * @param {string} id
   * @param {string} fileId
   * @param {(file: Object, record: Object) => (Object|null|Promise<Object|null>)} change
   * @param {Object<string, Buffer|Object>} [contents] - A Buffer as it is, anything else as JSON.
   *   Read after `change`, which can fill it with what it read under the lock.
   * @returns {Promise<Object|null>} The stored file; null when it is gone or was left as it is.
   */
  updateFile(id, fileId, change, contents = {}) {
    return this._locked(id, async () => {
      const [record, file] = await Promise.all([this.get(id), this.getFile(id, fileId)]);
      const changes = record && file && (await change(file, record));
      if (!changes) return null;
      for (const [name, content] of Object.entries(contents)) {
        await this.blobs.put(
          CONTENTS,
          contentKey(id, fileId, name),
          Buffer.isBuffer(content) ? content : JSON.stringify(content)
        );
      }
      const data = { ...file, ...changes, updatedAt: new Date().toISOString() };
      // The counts first: whoever sees the changed file then sees counts that fit it.
      await this._put(record, { counts: changedCounts(record.counts, file, data) });
      await this.documents.put(FILES, fileKey(id, fileId), data, { ownerId: record.ownerId });
      return data;
    });
  }

  /** @returns {Promise<Buffer|null>} */
  async read(id, fileId, name) {
    return (await this.blobs.get(CONTENTS, contentKey(id, fileId, name)))?.data ?? null;
  }

  async readJson(id, fileId, name) {
    const data = await this.read(id, fileId, name);
    return data ? JSON.parse(data.toString('utf8')) : null;
  }

  async _deleteFiles(id) {
    const contents = [];
    for await (const { key } of walkBlobs(this.blobs, CONTENTS, { prefix: `${id}__` })) {
      contents.push(key);
    }
    for (const key of contents) await this.blobs.delete(CONTENTS, key);
    const files = [];
    for await (const { key } of walkDocuments(this.documents, FILES, {
      prefix: `${id}__`,
      includeData: false
    })) {
      files.push(key);
    }
    for (const key of files) await this.documents.delete(FILES, key);
  }

  /** Remove a repair with all its files. Its document goes last: a delete that failed is repeated. */
  async remove(id) {
    if (!isValidId(id)) return;
    await this._locked(id, async () => {
      await this._deleteFiles(id);
      await this.documents.delete(REPAIRS, id);
    });
  }

  /**
   * @param {(record: Object) => boolean} isExpired
   * @returns {Promise<{ scanned: number, expired: string[] }>}
   */
  async findExpired(isExpired) {
    const expired = [];
    let scanned = 0;
    for await (const { key, data } of walkDocuments(this.documents, REPAIRS, {
      includeData: true
    })) {
      scanned += 1;
      if (isExpired(data)) expired.push(key);
    }
    return { scanned, expired };
  }

  /** Remove files and contents without a repair: a delete that did not reach the end. */
  async removeOrphans() {
    const ids = new Set();
    for (const walk of [
      walkDocuments(this.documents, FILES, { includeData: false }),
      walkBlobs(this.blobs, CONTENTS)
    ]) {
      for await (const { key } of walk) ids.add(key.split('__')[0]);
    }
    for (const id of ids) if (!(await this._read(id))) await this._deleteFiles(id);
  }
}

let repository = null;
let repositoryOf = null;

/** The repository on the active storage provider. */
export function getAccessibilityRepairRepository() {
  const provider = getStorage();
  if (!repository || repositoryOf !== provider) {
    repository = new AccessibilityRepairRepository({
      documents: readFacet(provider, 'documents'),
      blobs: readFacet(provider, 'blobs'),
      locks: readFacet(provider, 'locks')
    });
    repositoryOf = provider;
  }
  return repository;
}
