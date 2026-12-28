// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Storage of the exports of chats: one document per export, filed under the person who
 * started it, and its ZIP files, each cut into blobs `<exportId>__<file>__<number>`.
 *
 * `file` is new for every ZIP file that is begun. So a process that was taken over and still
 * writes cannot mix its bytes into the file of its successor.
 *
 * @module services/chatExport/ChatExportRepository
 */
import { randomUUID } from 'node:crypto';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkBlobs, walkDocuments } from '../../storage/walk.js';

const NAMESPACE = RUNTIME_NAMESPACES.chatExports;
const FILES = BLOB_NAMESPACES.chatExportFiles;
const LOCK_OPTIONS = { ttlMs: 60_000, waitMs: 20_000 };
const ID = /^cex_[0-9a-f]{32}$/;

const newKey = () => randomUUID().replaceAll('-', '');
const chunkKey = (id, file, number) => `${id}__${file}__${String(number).padStart(6, '0')}`;

export class ChatExportRepository {
  /** @param {{ documents?: Object, blobs?: Object, locks?: Object }} [facets] */
  constructor({ documents = null, blobs = null, locks = null } = {}) {
    this.documents = documents;
    this.blobs = blobs;
    this.locks = locks;
  }

  isAvailable() {
    return Boolean(this.documents && this.blobs && this.locks);
  }

  _locked(name, work) {
    return this.locks.withLock(`chat-export:${name}`, work, LOCK_OPTIONS);
  }

  /** Run one start of a person's export at a time. */
  withOwner(ownerId, work) {
    return this._locked(`owner:${ownerId}`, work);
  }

  async create(ownerId, record) {
    const now = new Date().toISOString();
    const data = { ...record, id: `cex_${newKey()}`, ownerId, createdAt: now, updatedAt: now };
    await this.documents.put(NAMESPACE, data.id, data, { ownerId, etag: null });
    return data;
  }

  /** @returns {Promise<Object|null>} Also null for an id that cannot be one. */
  async get(id) {
    return ID.test(id) ? ((await this.documents.get(NAMESPACE, id))?.data ?? null) : null;
  }

  /** Every export, or those one person started, the newest first. */
  async list(ownerId) {
    const records = [];
    const options = { includeData: true, ...(ownerId === undefined ? {} : { ownerId }) };
    for await (const { data } of walkDocuments(this.documents, NAMESPACE, options)) {
      if (data) records.push(data);
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * @param {string} id
   * @param {(record: Object) => (Object|null)} change - The changed fields; null leaves it as it is.
   * @returns {Promise<Object|null>} The stored record; null when it is gone or was left as it is.
   */
  update(id, change) {
    return this._locked(id, async () => {
      const record = await this.get(id);
      const changes = record && change(record);
      if (!changes) return null;
      const data = { ...record, ...changes, updatedAt: new Date().toISOString() };
      await this.documents.put(NAMESPACE, id, data, { ownerId: record.ownerId });
      return data;
    });
  }

  /** The name of a new ZIP file of an export. */
  newFile() {
    return newKey();
  }

  putChunk(id, file, number, data) {
    return this.blobs.put(FILES, chunkKey(id, file, number), data, {
      contentType: 'application/octet-stream'
    });
  }

  /** The bytes of a stored ZIP file, one blob at a time. */
  async *readPart(id, { file, chunks }) {
    for (let number = 0; number < chunks; number += 1) {
      const blob = await this.blobs.get(FILES, chunkKey(id, file, number));
      if (!blob?.data) throw new Error('A part of the export is missing');
      yield blob.data;
    }
  }

  /** Remove the stored bytes of an export, except those of `keep`. */
  async removeFiles(id, keep = []) {
    const kept = new Set(keep.map(({ file }) => file));
    const keys = [];
    for await (const { key } of walkBlobs(this.blobs, FILES, { prefix: `${id}__` })) {
      if (!kept.has(key.split('__')[1])) keys.push(key);
    }
    for (const key of keys) await this.blobs.delete(FILES, key);
  }

  /** Remove files without an export, which a job that was stopped too late can leave. */
  async removeOrphans() {
    const ids = new Set();
    for await (const { key } of walkBlobs(this.blobs, FILES)) ids.add(key.split('__')[0]);
    for (const id of ids) if (!(await this.get(id))) await this.removeFiles(id);
  }

  /** Remove an export. The document goes last: a delete that failed is repeated. */
  async remove(id) {
    if (!ID.test(id)) return;
    await this._locked(id, async () => {
      await this.removeFiles(id);
      await this.documents.delete(NAMESPACE, id);
    });
  }
}

let repository = null;
let repositoryOf = null;

/** The repository on the active storage provider. */
export function getChatExportRepository() {
  const provider = getStorage();
  if (!repository || repositoryOf !== provider) {
    repository = new ChatExportRepository({
      documents: readFacet(provider, 'documents'),
      blobs: readFacet(provider, 'blobs'),
      locks: readFacet(provider, 'locks')
    });
    repositoryOf = provider;
  }
  return repository;
}
