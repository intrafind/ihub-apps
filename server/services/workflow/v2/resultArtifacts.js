// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files a finished version 2 run produced (the artifacts of its Write
 * result steps), kept in the artifact store.
 *
 * A run's results name each file by its text. At the end of the run every
 * file is also stored as an artifact of the run (`{ type: 'run', id:
 * executionId }`), and the result records its `artifactId`, so the file can be
 * downloaded on its own and goes with the run when the run is deleted.
 *
 * A run started from a chat hands the same files to the answer it writes
 * there ({@link resultFilesForChat}): they are stored as artifacts of the chat
 * and show as download cards, which later turns and workflows read like any
 * other file of the chat.
 *
 * @module services/workflow/v2/resultArtifacts
 */
import { randomUUID } from 'node:crypto';
import logger from '../../../utils/logger.js';

const COMPONENT = 'WorkflowResultArtifacts';

/** The artifact scope of a run. */
export function runArtifactScope(executionId) {
  return { type: 'run', id: executionId };
}

/** The file type of each format a Write result step writes. */
const FORMATS = Object.freeze({
  markdown: Object.freeze({ extension: 'md', mimeType: 'text/markdown' }),
  text: Object.freeze({ extension: 'txt', mimeType: 'text/plain' }),
  json: Object.freeze({ extension: 'json', mimeType: 'application/json' })
});

/** Most files of one run that are stored. */
export const MAX_RESULT_FILES = 20;

/** Whether a result value is the file of a Write result step. */
export function isResultFile(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    typeof value.text === 'string'
  );
}

/** The format of a result file: its own, else Markdown. */
function formatOf(file) {
  return Object.hasOwn(FORMATS, file.format) ? FORMATS[file.format] : FORMATS.markdown;
}

/**
 * The name a result file is downloaded under: its name, with the extension
 * of its format when it has none.
 *
 * @param {{name: string, format?: string}} file
 * @returns {string}
 */
export function resultFileName(file) {
  const name = String(file.name || '').trim() || 'result';
  const { extension } = formatOf(file);
  return /\.[A-Za-z0-9]{1,12}$/.test(name) ? name : `${name}.${extension}`;
}

/** The media type a result file is stored as. */
export function resultFileMediaType(file) {
  return formatOf(file).mimeType;
}

/**
 * Every result file of a run, in the order of its results: a result that is
 * a file, and each file of a result that is a list (a For each that wrote one
 * per item). At most {@link MAX_RESULT_FILES}.
 *
 * @param {Object<string, unknown>|null} results
 * @returns {Array<{key: string, index: number|null, file: Object}>}
 */
export function resultFilesOf(results) {
  const out = [];
  for (const [key, value] of Object.entries(results || {})) {
    if (isResultFile(value)) out.push({ key, index: null, file: value });
    else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (isResultFile(item)) out.push({ key, index, file: item });
      });
    }
    if (out.length >= MAX_RESULT_FILES) return out.slice(0, MAX_RESULT_FILES);
  }
  return out;
}

/** The results with `artifactId` set on the files that were stored. */
function withArtifactIds(results, stored) {
  const next = { ...results };
  for (const { key, index, artifactId } of stored) {
    if (index === null) {
      next[key] = { ...next[key], artifactId };
      continue;
    }
    // Copied once per list, so the results handed in stay as they were.
    if (next[key] === results[key]) next[key] = [...results[key]];
    next[key][index] = { ...next[key][index], artifactId };
  }
  return next;
}

/**
 * Store the result files of a run as its artifacts. A file stored by an
 * earlier attempt of the same end (a server that stopped before the end was
 * written) is found by its name and size and kept, not stored twice.
 *
 * Never throws: a file that could not be stored stays in the results without
 * an `artifactId`, and the run still ends.
 *
 * @param {Object} params
 * @param {string} params.executionId
 * @param {Object<string, unknown>} params.results
 * @param {import('../../artifacts/ArtifactRepository.js').ArtifactRepository|null} params.store
 * @returns {Promise<{results: Object, stored: string[]}>} The results with
 *   the artifact ids, and the ids stored by this call.
 */
export async function storeRunResults({ executionId, results, store }) {
  const files = resultFilesOf(results);
  if (files.length === 0 || !store?.isAvailable?.()) return { results, stored: [] };
  const scope = runArtifactScope(executionId);
  let earlier = [];
  try {
    earlier = await store.list(scope);
  } catch {
    earlier = [];
  }
  const taken = new Set();
  const placed = [];
  const stored = [];
  for (const { key, index, file } of files) {
    const name = resultFileName(file);
    const bytes = Buffer.byteLength(file.text, 'utf8');
    const reuse = earlier.find(
      entry => !taken.has(entry.id) && entry.name === name && entry.bytes === bytes
    );
    if (reuse) {
      taken.add(reuse.id);
      placed.push({ key, index, artifactId: reuse.id });
      continue;
    }
    if (bytes === 0) continue;
    try {
      const descriptor = await store.put(scope, {
        kind: 'document',
        mimeType: resultFileMediaType(file),
        data: Buffer.from(file.text, 'utf8'),
        name,
        runId: executionId
      });
      if (descriptor?.id) {
        placed.push({ key, index, artifactId: descriptor.id });
        stored.push(descriptor.id);
      }
    } catch (error) {
      logger.warn('A result file of a workflow execution could not be stored', {
        component: COMPONENT,
        executionId,
        error: error?.code || error?.message
      });
    }
  }
  return { results: withArtifactIds(results, placed), stored };
}

/**
 * The artifact ids a run's results name.
 *
 * @param {Object<string, unknown>|null} results
 * @returns {string[]}
 */
export function resultArtifactIdsOf(results) {
  return resultFilesOf(results)
    .map(({ file }) => file.artifactId)
    .filter(id => typeof id === 'string' && id.length > 0);
}

/**
 * Remove the stored result files of a run. Best effort, never throws.
 *
 * @param {Object} params
 * @param {string} params.executionId
 * @param {string[]} params.artifactIds
 * @param {import('../../artifacts/ArtifactRepository.js').ArtifactRepository|null} params.store
 * @returns {Promise<number>}
 */
export async function removeRunResults({ executionId, artifactIds, store }) {
  if (!artifactIds?.length || !store?.deleteMany) return 0;
  try {
    return await store.deleteMany(runArtifactScope(executionId), artifactIds);
  } catch (error) {
    logger.warn('The result files of a workflow execution could not be removed', {
      component: COMPONENT,
      executionId,
      error: error?.code || error?.message
    });
    return 0;
  }
}

/**
 * A name no earlier file of the answer has: a For each that writes
 * `Report.md` for each item gives `Report.md`, `Report (2).md`, and so on.
 *
 * @param {string} name
 * @param {Set<string>} taken - The names given so far, lower case; the new one is added.
 * @returns {string}
 */
export function uniqueName(name, taken) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let number = 2; taken.has(candidate.toLowerCase()); number += 1) {
    candidate = `${stem} (${number})${extension}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * The result files of a run as the files of a chat answer: one download card
 * each, with its bytes, for the chat to store as its own artifacts. Each
 * has a name of its own ({@link uniqueName}).
 *
 * @param {Object<string, unknown>|null} results
 * @returns {Array<{id: string, name: string, mimeType: string, bytes: number, data: string}>}
 */
export function resultFilesForChat(results) {
  const taken = new Set();
  return resultFilesOf(results)
    .filter(({ file }) => file.text.length > 0)
    .map(({ file }) => {
      const data = Buffer.from(file.text, 'utf8');
      return {
        id: randomUUID().replaceAll('-', ''),
        name: uniqueName(resultFileName(file), taken),
        mimeType: resultFileMediaType(file),
        bytes: data.length,
        data: data.toString('base64')
      };
    });
}
