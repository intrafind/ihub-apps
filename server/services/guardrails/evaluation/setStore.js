// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The evaluation sets of content guardrails (#4433).
 *
 * The shipped sets are read in place from `server/defaults/guardrail-eval/`
 * (`index.json` lists them); they are never copied into `contents/`, so an
 * update brings the new version with it (`IMPORT_ONLY_DEFAULT_FILES`). They
 * are read-only.
 *
 * An admin's own sets (slice 4) are one document each in `guardrail-eval-sets`
 * (name, language, counts, content hash) and one blob per version of their
 * texts, encrypted with a data key of their own that the configured key
 * provider wraps, bound to the set id and the version (as a project item's
 * text). No person is recorded: who made or changed a set is in the audit log.
 *
 * A set id is looked up in the index, never turned into a path, so an id such
 * as `../../config/platform` finds nothing.
 *
 * @module services/guardrails/evaluation/setStore
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { projectSettings } from '../../projects/projectSettings.js';
import { kindsOf, toJsonl } from './setImport.js';

export const SETS_NAMESPACE = RUNTIME_NAMESPACES.guardrailEvalSets;

/** Own sets an installation keeps at most. */
export const MAX_CUSTOM_SETS = 50;

/** Languages a set can be in: those of the shipped sets and the UI. */
export const SET_LANGUAGES = Object.freeze(['de', 'en', 'fr', 'es', 'it', 'nl', 'other']);

const SHIPPED_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../defaults/guardrail-eval'
);

let shippedIndex = null;
const entriesCache = new Map();

/**
 * @typedef {Object} EvalSetMeta
 * @property {string} id
 * @property {{en: string, de: string}|string} name
 * @property {'findings'|'verdicts'} type
 * @property {string} language
 * @property {boolean} shipped
 * @property {number} entries
 * @property {Record<string, number>} kinds - Expected findings by kind
 * @property {string} contentHash
 * @property {string} [revision] - Own sets: the version a change names in `If-Match`
 * @property {number} [version]
 * @property {string} [licence]
 */

async function loadShippedIndex(dir = SHIPPED_DIR) {
  if (shippedIndex && shippedIndex.dir === dir) return shippedIndex.sets;
  const raw = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8'));
  const sets = (raw.sets || []).map(set => ({
    id: set.id,
    name: set.name,
    type: set.type,
    language: set.language,
    shipped: true,
    entries: set.entries,
    kinds: set.kinds,
    contentHash: set.contentHash,
    version: set.version,
    licence: set.licence,
    file: set.file
  }));
  shippedIndex = { dir, sets };
  return sets;
}

function publicMeta(set) {
  const { file: _file, ...meta } = set;
  return meta;
}

/** A set id that sorts by creation time: `set_<time base36><random>`. */
export function newSetId(now = Date.now()) {
  return `set_${now.toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
}

/** Whether a string can be the id of an own set; anything else is never looked up. */
export function isCustomSetId(value) {
  return typeof value === 'string' && /^set_[0-9a-z]{9}[0-9a-f]{8}$/.test(value);
}

let facetsForTests = null;

function documents() {
  return facetsForTests?.documents ?? readFacet(getStorage(), 'documents');
}

function blobs() {
  return facetsForTests?.blobs ?? readFacet(getStorage(), 'blobs');
}

/** The hash of a set's content: its entries as JSONL. */
export function contentHashOf(entries) {
  return `sha256:${createHash('sha256').update(toJsonl(entries)).digest('hex')}`;
}

/** What the texts' ciphertext and their wrapped key are bound to. */
function associatedDataOf(setId, versionId) {
  return `ihub/guardrail-eval-sets/default/${setId}/${versionId}`;
}

function keyProvider(id) {
  // The provider that protects project texts protects these too: an
  // installation configures one place for keys of stored texts.
  return getKeyProvider(id || projectSettings(configCache.getPlatform?.()).encryption.keyProvider);
}

/** Store the texts of a set as a new encrypted blob; returns the block the document records. */
async function sealEntries(setId, entries) {
  const versionId = `${Date.now().toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
  const blobKey = `${setId}__${versionId}`;
  const aad = associatedDataOf(setId, versionId);
  const dataKey = newDataKey();
  const provider = keyProvider();
  const { keyId, wrapped } = await provider.wrap(dataKey, aad);
  const ciphertext = encrypt(Buffer.from(toJsonl(entries), 'utf8'), dataKey, aad, {
    segmentBytes: DEFAULT_SEGMENT_BYTES
  });
  await blobs().put(SETS_NAMESPACE, blobKey, ciphertext, {
    contentType: 'application/octet-stream'
  });
  return {
    blobKey,
    versionId,
    format: FORMAT_ID,
    segmentBytes: DEFAULT_SEGMENT_BYTES,
    key: { provider: provider.id, keyId, wrapped: wrapped.toString('base64') }
  };
}

async function openEntries(doc) {
  const block = doc.texts;
  if (!block?.blobKey || block.format !== FORMAT_ID) return null;
  const blob = await blobs().get(SETS_NAMESPACE, block.blobKey);
  if (!blob) return null;
  const aad = associatedDataOf(doc.id, block.versionId);
  const dataKey = await keyProvider(block.key?.provider).unwrap(
    Buffer.from(block.key?.wrapped || '', 'base64'),
    block.key?.keyId,
    aad
  );
  const plaintext = decrypt(blob.data, dataKey, aad, {
    segmentBytes: block.segmentBytes || DEFAULT_SEGMENT_BYTES
  });
  return plaintext
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

/**
 * The version of an own set as a whole (name, language and texts): what a
 * change must name in `If-Match`, so a rename made meanwhile conflicts too.
 */
export function revisionOf(doc) {
  return createHash('sha256')
    .update(JSON.stringify([doc.name, doc.language, doc.contentHash, doc.updatedAt]))
    .digest('hex')
    .slice(0, 32);
}

function customMeta(doc) {
  const { texts: _texts, ...meta } = doc;
  return { ...meta, revision: revisionOf(doc) };
}

/** Creates run one after another, so two at once cannot pass the limit together. */
let createChain = Promise.resolve();

async function customDocs() {
  const docs = [];
  let cursor = null;
  do {
    const page = await documents().list(SETS_NAMESPACE, {
      includeData: true,
      limit: 200,
      ...(cursor ? { cursor } : {})
    });
    for (const doc of page.items || []) if (doc.data) docs.push(doc.data);
    cursor = page.nextCursor;
  } while (cursor);
  // Newest first.
  return docs.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/**
 * Every set, shipped sets first, then own sets, newest first.
 *
 * @returns {Promise<EvalSetMeta[]>}
 */
export async function listSets() {
  const shipped = (await loadShippedIndex()).map(publicMeta);
  return [...shipped, ...(await customDocs()).map(customMeta)];
}

/**
 * One set's metadata.
 *
 * @param {string} setId
 * @returns {Promise<EvalSetMeta|null>}
 */
export async function getSet(setId) {
  if (typeof setId !== 'string') return null;
  if (isCustomSetId(setId)) {
    const doc = await documents().get(SETS_NAMESPACE, setId);
    return doc?.data ? customMeta(doc.data) : null;
  }
  const found = (await loadShippedIndex()).find(set => set.id === setId);
  return found ? publicMeta(found) : null;
}

function readOnly(setId) {
  return new ServiceError('GUARDRAIL_EVAL_SET_READ_ONLY', 'Shipped sets cannot be changed', {
    details: { setId }
  });
}

function notFound(setId) {
  return new ServiceError('GUARDRAIL_EVAL_SET_NOT_FOUND', 'No evaluation set with this id', {
    details: { setId }
  });
}

/**
 * Store a new own set.
 *
 * @param {{name: string, language: string, entries: Array<Object>}} input - Checked entries
 * @returns {Promise<EvalSetMeta>}
 */
export function createSet(input) {
  const next = createChain.then(() => createSetNow(input));
  createChain = next.catch(() => {});
  return next;
}

async function createSetNow({ name, language, entries }) {
  if ((await customDocs()).length >= MAX_CUSTOM_SETS) {
    throw new ServiceError('GUARDRAIL_EVAL_SET_LIMIT', 'Too many own evaluation sets', {
      details: { max: MAX_CUSTOM_SETS }
    });
  }
  const id = newSetId();
  const texts = await sealEntries(id, entries);
  const now = new Date().toISOString();
  const doc = {
    id,
    name,
    type: 'findings',
    language,
    shipped: false,
    entries: entries.length,
    kinds: kindsOf(entries),
    contentHash: contentHashOf(entries),
    createdAt: now,
    updatedAt: now,
    texts
  };
  try {
    await documents().put(SETS_NAMESPACE, id, doc, { etag: null });
  } catch (error) {
    await blobs()
      .delete(SETS_NAMESPACE, texts.blobKey)
      .catch(() => {});
    throw error;
  }
  return customMeta(doc);
}

/**
 * Replace the name, language and texts of an own set.
 *
 * @param {string} setId
 * @param {{name: string, language: string, entries: Array<Object>}} input
 * @param {{ifMatch: string}} options - The revision the change was made on
 * @returns {Promise<EvalSetMeta>}
 */
export async function updateSet(setId, { name, language, entries }, { ifMatch }) {
  if (!isCustomSetId(setId)) {
    if (await getSet(setId)) throw readOnly(setId);
    throw notFound(setId);
  }
  const current = await documents().get(SETS_NAMESPACE, setId);
  if (!current?.data) throw notFound(setId);
  if (ifMatch !== revisionOf(current.data)) {
    throw new ServiceError('GUARDRAIL_EVAL_SET_CHANGED', 'The set changed meanwhile', {
      details: { setId }
    });
  }
  const contentHash = contentHashOf(entries);
  const unchangedTexts = contentHash === current.data.contentHash;
  const texts = unchangedTexts ? current.data.texts : await sealEntries(setId, entries);
  const doc = {
    ...current.data,
    name,
    language,
    entries: entries.length,
    kinds: kindsOf(entries),
    contentHash,
    updatedAt: new Date().toISOString(),
    texts
  };
  try {
    await documents().put(SETS_NAMESPACE, setId, doc, { etag: current.etag });
  } catch (error) {
    if (!unchangedTexts)
      await blobs()
        .delete(SETS_NAMESPACE, texts.blobKey)
        .catch(() => {});
    if (error?.name === 'EtagMismatchError') {
      throw new ServiceError('GUARDRAIL_EVAL_SET_CHANGED', 'The set changed meanwhile', {
        details: { setId }
      });
    }
    throw error;
  }
  if (!unchangedTexts) {
    await blobs()
      .delete(SETS_NAMESPACE, current.data.texts?.blobKey)
      .catch(() => {});
  }
  return customMeta(doc);
}

/**
 * Delete an own set and its texts. The caller deletes its runs.
 *
 * @param {string} setId
 * @returns {Promise<boolean>} Whether there was a set
 */
export async function deleteSet(setId) {
  if (!isCustomSetId(setId)) {
    if (await getSet(setId)) throw readOnly(setId);
    return false;
  }
  const current = await documents().get(SETS_NAMESPACE, setId);
  if (!current?.data) return false;
  // The record first: a set whose texts are gone is never listed.
  await documents().delete(SETS_NAMESPACE, setId);
  // The set is gone once its record is: a blob left behind is unreadable
  // without the record's wrapped key, and is not worth failing the delete.
  if (current.data.texts?.blobKey) {
    await blobs()
      .delete(SETS_NAMESPACE, current.data.texts.blobKey)
      .catch(() => {});
  }
  return true;
}

/**
 * The entries of a set, in file order: `{ id, text, expect, tags }` for a
 * findings set, `{ id, text, expect: 'allow'|'block', categories }` for a
 * verdict set. Texts are NFC-normalised.
 *
 * @param {string} setId
 * @returns {Promise<Array<Object>|null>} `null` for an unknown set
 */
export async function readEntries(setId) {
  if (typeof setId !== 'string') return null;
  if (isCustomSetId(setId)) {
    // Own texts are decrypted for each run and never kept in memory.
    const doc = (await documents().get(SETS_NAMESPACE, setId))?.data;
    if (!doc) return null;
    return openEntries(doc);
  }
  const found = (await loadShippedIndex()).find(set => set.id === setId);
  if (!found) return null;
  const cached = entriesCache.get(found.id);
  if (cached && cached.contentHash === found.contentHash) return cached.entries;
  const body = await readFile(path.join(SHIPPED_DIR, path.basename(found.file)), 'utf8');
  const entries = body
    .split('\n')
    .filter(line => line.trim())
    .map(line => {
      const entry = JSON.parse(line);
      return { ...entry, text: String(entry.text).normalize('NFC') };
    });
  entriesCache.set(found.id, { contentHash: found.contentHash, entries });
  return entries;
}

/**
 * For tests: forget what was read, and optionally use other storage facets.
 *
 * @param {{documents?: Object, blobs?: Object}} [facets]
 */
export function _resetSetStoreForTests(facets = null) {
  shippedIndex = null;
  entriesCache.clear();
  facetsForTests = facets;
}
