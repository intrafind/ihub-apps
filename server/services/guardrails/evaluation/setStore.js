// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The evaluation sets of content guardrails (#4433).
 *
 * The shipped sets are read in place from `server/defaults/guardrail-eval/`
 * (`index.json` lists them); they are never copied into `contents/`, so an
 * update brings the new version with it (`IMPORT_ONLY_DEFAULT_FILES`). They
 * are read-only. Custom sets (uploaded by an admin, stored encrypted) come with
 * a later slice.
 *
 * A set id is looked up in the index, never turned into a path, so an id such
 * as `../../config/platform` finds nothing.
 *
 * @module services/guardrails/evaluation/setStore
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/**
 * Every set, shipped sets first.
 *
 * @returns {Promise<EvalSetMeta[]>}
 */
export async function listSets() {
  return (await loadShippedIndex()).map(publicMeta);
}

/**
 * One set's metadata.
 *
 * @param {string} setId
 * @returns {Promise<EvalSetMeta|null>}
 */
export async function getSet(setId) {
  if (typeof setId !== 'string') return null;
  const found = (await loadShippedIndex()).find(set => set.id === setId);
  return found ? publicMeta(found) : null;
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

/** For tests: forget what was read. */
export function _resetSetStoreForTests() {
  shippedIndex = null;
  entriesCache.clear();
}
