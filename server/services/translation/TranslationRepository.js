// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where translations are kept: one document per translation, filed under its
 * owner, and the file with all its texts as blobs.
 *
 * Every write happens under the lock of the translation and only while its
 * document exists, so a job that still runs when somebody deletes the
 * translation cannot bring a text back.
 *
 * @module services/translation/TranslationRepository
 */
import { randomUUID } from 'node:crypto';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkBlobs, walkDocuments } from '../../storage/walk.js';
import { isValidId } from '../../utils/pathSecurity.js';

const NAMESPACE = RUNTIME_NAMESPACES.translations;
const FILES = BLOB_NAMESPACES.translationFiles;
const LOCK_OPTIONS = { ttlMs: 60_000, waitMs: 20_000 };
/** Building a large deck takes seconds; a second build waits for the first. */
const BUILD_LOCK_OPTIONS = { ttlMs: 180_000, waitMs: 170_000 };

const fileKey = (id, name) => `${id}__${name}`;

/** What is stored for a translation beside its document. */
export const TRANSLATION_FILES = Object.freeze({
  /** The uploaded file. It never changes. */
  original: 'original',
  /** Its texts, as read. */
  segments: 'segments',
  /** The cells of an Excel file, to look at them as tables. */
  sheets: 'sheets',
  /** Texts translated so far, while the job runs. */
  progress: 'progress',
  /** The translations, what was found in them, and what the person changed. */
  texts: 'texts',
  /** What was found while the result was written. */
  fit: 'fit',
  /** The translated file. */
  result: 'result',
  /** The two files as PDF, to look at them page by page. */
  originalPages: 'original-pages',
  resultPages: 'result-pages'
});

export class TranslationRepository {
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
    return this.locks.withLock(`translation:${id}`, work, LOCK_OPTIONS);
  }

  /** Run one build of the result at a time. */
  withBuild(id, work) {
    return this.locks.withLock(`translation-build:${id}`, work, BUILD_LOCK_OPTIONS);
  }

  /** Turn one of the two files into pages at a time; a second request waits and finds them. */
  withPages(id, side, work) {
    return this.locks.withLock(`translation-pages:${id}:${side}`, work, BUILD_LOCK_OPTIONS);
  }

  /**
   * @param {string} ownerId
   * @param {Object} record
   * @param {{ original: Buffer, segments: Object, sheets?: Object[] }} files
   * @returns {Promise<Object>} The stored record with its `id`.
   */
  async create(ownerId, record, { original, segments, sheets }) {
    const id = `tr_${randomUUID().replaceAll('-', '')}`;
    const now = new Date().toISOString();
    const data = { ...record, id, ownerId, createdAt: now, updatedAt: now };
    try {
      await this.blobs.put(FILES, fileKey(id, TRANSLATION_FILES.original), original);
      await this._putJson(id, TRANSLATION_FILES.segments, segments);
      if (sheets) await this._putJson(id, TRANSLATION_FILES.sheets, sheets);
      await this.documents.put(NAMESPACE, id, data, { ownerId, etag: null });
    } catch (error) {
      await this._deleteFiles(id).catch(() => {});
      throw error;
    }
    return data;
  }

  /** @returns {Promise<Object|null>} Also null for an id that cannot be one. */
  async get(id) {
    return isValidId(id) ? ((await this.documents.get(NAMESPACE, id))?.data ?? null) : null;
  }

  /** The translations of a person, the newest first. */
  async list(ownerId) {
    const records = [];
    for await (const doc of walkDocuments(this.documents, NAMESPACE, {
      ownerId,
      includeData: true
    })) {
      if (doc.data?.ownerId === ownerId) records.push(doc.data);
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Change a translation, and files with it.
   *
   * @param {string} id
   * @param {(record: Object) => (Object|null|Promise<Object|null>)} change - The changed fields;
   *   null leaves everything as it is.
   * @param {Object<string, Buffer|Object>} [files] - Written before the document; a Buffer as it
   *   is, anything else as JSON.
   * @returns {Promise<Object|null>} The stored record; null when it is gone or was left as it is.
   */
  update(id, change, files = {}) {
    return this._locked(id, async () => {
      const record = await this.get(id);
      const changes = record && (await change(record));
      if (!changes) return null;
      for (const [name, content] of Object.entries(files)) {
        if (Buffer.isBuffer(content)) await this.blobs.put(FILES, fileKey(id, name), content);
        else await this._putJson(id, name, content);
      }
      const data = { ...record, ...changes, updatedAt: new Date().toISOString() };
      await this.documents.put(NAMESPACE, id, data, { ownerId: record.ownerId });
      return data;
    });
  }

  /**
   * Read, change and store one JSON file together with the document.
   *
   * @param {string} id
   * @param {string} name
   * @param {(content: Object, record: Object) => (Object|null)} change - Changes `content` in
   *   place and returns the changed fields of the document; null leaves both.
   */
  async editJson(id, name, change) {
    return this._locked(id, async () => {
      const record = await this.get(id);
      const content = record && (await this.readJson(id, name));
      const changes = content && change(content, record);
      if (!changes) return null;
      await this._putJson(id, name, content);
      const data = { ...record, ...changes, updatedAt: new Date().toISOString() };
      await this.documents.put(NAMESPACE, id, data, { ownerId: record.ownerId });
      return data;
    });
  }

  /** @returns {Promise<Buffer|null>} */
  async readFile(id, name) {
    return (await this.blobs.get(FILES, fileKey(id, name)))?.data ?? null;
  }

  async readJson(id, name) {
    const data = await this.readFile(id, name);
    return data ? JSON.parse(data.toString('utf8')) : null;
  }

  _putJson(id, name, content) {
    return this.blobs.put(FILES, fileKey(id, name), JSON.stringify(content), {
      contentType: 'application/json'
    });
  }

  removeFile(id, name) {
    return this.blobs.delete(FILES, fileKey(id, name));
  }

  async _deleteFiles(id) {
    const keys = [];
    for await (const { key } of walkBlobs(this.blobs, FILES, { prefix: `${id}__` })) {
      keys.push(key);
    }
    for (const key of keys) await this.blobs.delete(FILES, key);
  }

  /** Remove a translation and everything stored for it. The document goes last: a delete that failed is repeated. */
  async remove(id) {
    if (!isValidId(id)) return;
    await this._locked(id, async () => {
      await this._deleteFiles(id);
      await this.documents.delete(NAMESPACE, id);
    });
  }

  /**
   * @param {(record: Object) => boolean} isExpired
   * @returns {Promise<{ scanned: number, expired: string[] }>}
   */
  async findExpired(isExpired) {
    const expired = [];
    let scanned = 0;
    for await (const doc of walkDocuments(this.documents, NAMESPACE, { includeData: true })) {
      scanned += 1;
      if (isExpired(doc.data)) expired.push(doc.key);
    }
    return { scanned, expired };
  }
}

let repository = null;
let repositoryOf = null;

/** The repository on the active storage provider. */
export function getTranslationRepository() {
  const provider = getStorage();
  if (!repository || repositoryOf !== provider) {
    repository = new TranslationRepository({
      documents: readFacet(provider, 'documents'),
      blobs: readFacet(provider, 'blobs'),
      locks: readFacet(provider, 'locks')
    });
    repositoryOf = provider;
  }
  return repository;
}
