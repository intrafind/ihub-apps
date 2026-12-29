// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where cases are kept: one document per case, filed under its owner, and its files as blobs.
 *
 * The document holds the state, counts and references. Everything that says something about the
 * case (title, reference, file names, page texts, model answers, result, review) is encrypted with
 * a data key of the case's own, which the key provider wraps.
 *
 * Every write happens under the lock of the case and only while its document exists, so a job that
 * still runs when somebody deletes the case cannot bring a text back.
 *
 * @module services/investigation/InvestigationRepository
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import configCache from '../../configCache.js';
import { getKeyProvider } from '../../crypto/KeyProvider.js';
import { decrypt, encrypt, newDataKey } from '../../crypto/streamingAead.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkBlobs, walkDocuments } from '../../storage/walk.js';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { projectSettings } from '../projects/projectSettings.js';

const NAMESPACE = RUNTIME_NAMESPACES.investigations;
const FILES = BLOB_NAMESPACES.investigationFiles;
const LOCK_OPTIONS = { ttlMs: 60_000, waitMs: 30_000 };
const ANSWER = 'answer-';

/** The files of a case beside its documents' page texts. */
export const CASE_FILES = Object.freeze({
  /** The list of the documents: names, page counts, where their texts are. */
  documents: 'documents',
  /** What the last finished run made. */
  result: 'result',
  /** What a person decided about it. */
  review: 'review'
});

const keyBinding = id => `ihub/investigations/default/${id}`;
const fileBinding = (id, name, version) =>
  `ihub/investigation-files/default/${id}/${name}/${version}`;
const newVersion = () => `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
const toBytes = content => Buffer.from(JSON.stringify(content), 'utf8');
const fromBytes = bytes => JSON.parse(bytes.toString('utf8'));

export class InvestigationRepository {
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
    return this.locks.withLock(`investigation:${id}`, work, LOCK_OPTIONS);
  }

  _keyOf(record) {
    return getKeyProvider(record.key.provider).unwrap(
      Buffer.from(record.key.wrapped, 'base64'),
      record.key.keyId,
      keyBinding(record.id)
    );
  }

  /** The stored document with its title and reference readable. */
  async _open(stored) {
    if (!stored) return null;
    const { sealed, ...record } = stored;
    const key = await this._keyOf(stored);
    const open = decrypt(
      Buffer.from(sealed.data, 'base64'),
      key,
      fileBinding(stored.id, 'case', sealed.version)
    );
    return { ...record, ...fromBytes(open) };
  }

  _seal({ title, reference, ...record }, key) {
    const version = newVersion();
    const data = encrypt(
      toBytes({ title, reference }),
      key,
      fileBinding(record.id, 'case', version)
    );
    return { ...record, sealed: { version, data: data.toString('base64') } };
  }

  /**
   * @param {string} ownerId
   * @param {{ title: string, reference?: string, language: string }} info
   * @param {(cases: Object[]) => void} [check] - Gets the person's cases; throws when there is no room.
   * @returns {Promise<Object>} The case with its `id`.
   */
  async create(ownerId, info, check = () => {}) {
    // One at a time per person, so two requests cannot both take the last place.
    return this.locks.withLock(
      `investigation-owner:${ownerId}`,
      async () => {
        check(await this.list(ownerId));
        return this._create(ownerId, info);
      },
      LOCK_OPTIONS
    );
  }

  async _create(ownerId, { title, reference = '', language }) {
    const id = `inv_${randomUUID().replaceAll('-', '')}`;
    const provider = getKeyProvider(
      projectSettings(configCache.getPlatform?.()).encryption.keyProvider
    );
    const dataKey = newDataKey();
    const { keyId, wrapped } = await provider.wrap(dataKey, keyBinding(id));
    const now = new Date().toISOString();
    const record = {
      id,
      ownerId,
      title,
      reference,
      language,
      status: 'new',
      key: { provider: provider.id, keyId, wrapped: wrapped.toString('base64') },
      files: {},
      documentCount: 0,
      pageCount: 0,
      nextDocument: 1,
      /** Counts the changes of the documents: a result of an earlier number is outdated. */
      documentsRevision: 0,
      createdAt: now,
      updatedAt: now
    };
    await this.documents.put(NAMESPACE, id, this._seal(record, dataKey), { ownerId, etag: null });
    return record;
  }

  /** @returns {Promise<Object|null>} Also null for an id that cannot be one. */
  async get(id) {
    return isValidId(id) ? this._open((await this.documents.get(NAMESPACE, id))?.data) : null;
  }

  /** The cases of a person, the newest change first. */
  async list(ownerId) {
    const records = [];
    for await (const { data } of walkDocuments(this.documents, NAMESPACE, {
      ownerId,
      includeData: true
    })) {
      if (data?.ownerId === ownerId) records.push(await this._open(data));
    }
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Change a case, and files with it.
   *
   * @param {string} id
   * @param {(record: Object) => (Object|null|Promise<Object|null>)} change - The changed fields,
   *   and under `files` the new contents by name (null removes one). Null leaves everything.
   * @returns {Promise<Object|null>} The stored case; null when it is gone or was left as it is.
   */
  update(id, change) {
    return this._locked(id, async () => {
      const record = await this.get(id);
      const changes = record && (await change(record));
      if (!changes) return null;
      const { files: contents = {}, ...fields } = changes;
      const key = await this._keyOf(record);
      const files = { ...record.files };
      const replaced = [];
      for (const [name, content] of Object.entries(contents)) {
        if (files[name]) replaced.push(files[name]);
        delete files[name];
        if (content !== null) files[name] = await this._putFile(id, name, content, key);
      }
      const next = { ...record, ...fields, files, updatedAt: new Date().toISOString() };
      await this.documents.put(NAMESPACE, id, this._seal(next, key), { ownerId: record.ownerId });
      await this._discard(replaced);
      return next;
    });
  }

  /**
   * Delete files the case no longer names. What is stored is already right, so a failure is only
   * logged: the files go with the case at the latest.
   */
  async _discard(refs) {
    for (const { blobKey } of refs) {
      try {
        await this.blobs.delete(FILES, blobKey);
      } catch (error) {
        logger.warn('A replaced file of a case is not removed yet', {
          component: 'InvestigationRepository',
          error: error?.code || error?.name
        });
      }
    }
  }

  async _putFile(id, name, content, key) {
    const version = newVersion();
    const blobKey = `${id}__${name}__${version}`;
    await this.blobs.put(
      FILES,
      blobKey,
      encrypt(toBytes(content), key, fileBinding(id, name, version)),
      { contentType: 'application/octet-stream' }
    );
    return { name, blobKey, version };
  }

  async _readRef(record, ref) {
    const blob = ref && (await this.blobs.get(FILES, ref.blobKey));
    if (!blob) return null;
    const key = await this._keyOf(record);
    return fromBytes(decrypt(blob.data, key, fileBinding(record.id, ref.name, ref.version)));
  }

  /** One of {@link CASE_FILES}; null when there is none. */
  async readFile(record, name) {
    const content = await this._readRef(record, record.files[name]);
    if (content !== null || !record.files[name]) return content;
    // Replaced since the case was read: the newer case names the newer file.
    const newer = await this.get(record.id);
    return newer ? this._readRef(newer, newer.files[name]) : null;
  }

  async listDocuments(record) {
    return (await this.readFile(record, CASE_FILES.documents)) || [];
  }

  /** The pages of a document of {@link listDocuments}. */
  async readPages(record, { text }) {
    return (await this._readRef(record, text)) || [];
  }

  /**
   * Add documents that were read. Their ids are given here, `D01`, `D02`, and never used again.
   *
   * @param {string} id
   * @param {Array<{ title: string, fileName: string, pages: Array<{ page: number, text: string }>,
   *   pagesKnown: boolean, truncated?: boolean, origin?: Object }>} added
   * @param {(record: Object, added: Object[]) => void} [check] - Throws when the case must not change.
   * @returns {Promise<Object[]|null>} The list entries of the new documents; null when the case is gone.
   */
  async addDocuments(id, added, check = () => {}) {
    // The numbers first: the texts are written without holding the lock.
    let first;
    const reserved = await this.update(id, record => {
      check(record, added);
      first = record.nextDocument;
      return { nextDocument: first + added.length };
    });
    if (!reserved) return null;
    const key = await this._keyOf(reserved);
    const entries = [];
    try {
      for (const [index, { pages, ...facts }] of added.entries()) {
        const docId = `D${String(first + index).padStart(2, '0')}`;
        const text = await this._putFile(id, `doc-${docId}`, pages, key);
        entries.push({
          id: docId,
          ...facts,
          pageCount: pages.length,
          emptyPages: pages.filter(page => !page.text.trim()).length,
          addedAt: new Date().toISOString(),
          text
        });
      }
      const updated = await this.update(id, async record => {
        check(record, added);
        const documents = [...(await this.listDocuments(record)), ...entries];
        return this._withDocuments(record, documents);
      });
      if (updated) return entries;
    } catch (error) {
      await this._removeTexts(entries);
      throw error;
    }
    await this._removeTexts(entries);
    return null;
  }

  /** @returns {Promise<boolean|null>} Whether it was there; null when the case is gone. */
  async removeDocument(id, docId, check = () => {}) {
    let removed = null;
    const updated = await this.update(id, async record => {
      check(record);
      const documents = await this.listDocuments(record);
      removed = documents.find(entry => entry.id === docId);
      return removed
        ? this._withDocuments(
            record,
            documents.filter(entry => entry !== removed)
          )
        : { status: record.status };
    });
    if (!updated) return null;
    if (removed) await this._removeTexts([removed]);
    return Boolean(removed);
  }

  _withDocuments(record, documents) {
    return {
      documentCount: documents.length,
      pageCount: documents.reduce((sum, entry) => sum + entry.pageCount, 0),
      documentsRevision: record.documentsRevision + 1,
      files: { [CASE_FILES.documents]: documents }
    };
  }

  _removeTexts(entries) {
    return this._discard(entries.map(({ text }) => text));
  }

  /**
   * The model answers of a running job, under a keyed hash of their request: after a restart the
   * job asks only what it has not asked yet.
   *
   * @param {Object} record
   * @returns {Promise<{ get: (request: Object) => Promise<Object|null>,
   *   put: (request: Object, answer: Object) => Promise<void> }>}
   */
  async answers(record) {
    const key = await this._keyOf(record);
    // Keyed: a plain hash would let a reader of the storage test a guess at the text.
    const nameOf = request =>
      ANSWER + createHmac('sha256', key).update(JSON.stringify(request)).digest('hex').slice(0, 48);
    const refOf = request => {
      const name = nameOf(request);
      return { name, version: '0', blobKey: `${record.id}__${name}` };
    };
    return {
      get: async request => {
        const { name, version, blobKey } = refOf(request);
        const blob = await this.blobs.get(FILES, blobKey);
        return blob && fromBytes(decrypt(blob.data, key, fileBinding(record.id, name, version)));
      },
      put: async (request, answer) => {
        const { name, version, blobKey } = refOf(request);
        const data = encrypt(toBytes(answer), key, fileBinding(record.id, name, version));
        await this._locked(record.id, async () => {
          const current = (await this.documents.get(NAMESPACE, record.id))?.data;
          if (current?.jobRunId !== record.jobRunId) return;
          await this.blobs.put(FILES, blobKey, data, { contentType: 'application/octet-stream' });
        });
      }
    };
  }

  /** Remove the model answers of a run that ended, unless a new one has started on the case. */
  removeAnswers(id, jobRunId) {
    return this._locked(id, async () => {
      const current = (await this.documents.get(NAMESPACE, id))?.data;
      if (current && current.jobRunId !== jobRunId) return;
      await this._deleteBlobs(`${id}__${ANSWER}`);
    });
  }

  async _deleteBlobs(prefix) {
    const keys = [];
    for await (const { key } of walkBlobs(this.blobs, FILES, { prefix })) keys.push(key);
    for (const key of keys) await this.blobs.delete(FILES, key);
  }

  /**
   * Remove a case with everything stored for it. The document goes last: a delete that failed is
   * repeated.
   *
   * @param {string} id
   * @param {(record: Object) => boolean} [isDue] - Asked under the lock, with the stored document:
   *   false leaves the case.
   * @returns {Promise<boolean>} Whether it was removed.
   */
  async remove(id, isDue = null) {
    if (!isValidId(id)) return false;
    return this._locked(id, async () => {
      if (isDue) {
        const current = (await this.documents.get(NAMESPACE, id))?.data;
        if (!current || !isDue(current)) return false;
      }
      await this._deleteBlobs(`${id}__`);
      await this.documents.delete(NAMESPACE, id);
      return true;
    });
  }

  /**
   * @param {(record: Object) => boolean} isExpired - Gets the stored document, without the title.
   * @returns {Promise<{ scanned: number, expired: string[] }>}
   */
  async findExpired(isExpired) {
    const expired = [];
    let scanned = 0;
    for await (const { key, data } of walkDocuments(this.documents, NAMESPACE, {
      includeData: true
    })) {
      scanned += 1;
      if (isExpired(data)) expired.push(key);
    }
    return { scanned, expired };
  }
}

let repository = null;
let repositoryOf = null;

/** The repository on the active storage provider. */
export function getInvestigationRepository() {
  const provider = getStorage();
  if (!repository || repositoryOf !== provider) {
    repository = new InvestigationRepository({
      documents: readFacet(provider, 'documents'),
      blobs: readFacet(provider, 'blobs'),
      locks: readFacet(provider, 'locks')
    });
    repositoryOf = provider;
  }
  return repository;
}
