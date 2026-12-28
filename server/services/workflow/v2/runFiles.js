// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files a run keeps as they are, for steps with skills: the originals of
 * its uploaded files, and what its steps made of them. Both are artifacts of
 * the run (`resultArtifacts.js`), so they are read with the rights of the run
 * and go with it.
 *
 * A step names no chat, but its tools look for files in one. The run service
 * gives them the chat id `workflow:<executionId>`, which no stored chat can
 * have: {@link runOfStepChat} finds the run again.
 *
 * @module services/workflow/v2/runFiles
 */
import {
  isRunFile,
  skillFileTypeOf,
  workflowUsesSkills
} from '../../../../shared/workflowFiles.js';
import { generatedFileKind } from '../../../../shared/generatedFiles.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { runArtifactScope } from './resultArtifacts.js';

const COMPONENT = 'WorkflowRunFiles';
const STEP_CHAT_PREFIX = 'workflow:';

/** The largest original a run keeps, as a chat takes it. */
const MAX_ORIGINAL_BYTES = 50 * 1024 * 1024;

/** The chat id the tools of a run's steps work with. */
export function stepChatIdOf(executionId) {
  return `${STEP_CHAT_PREFIX}${executionId}`;
}

/** The run a step's chat id stands for, or null for the id of a chat. */
export function runOfStepChat(chatId) {
  if (typeof chatId !== 'string' || !chatId.startsWith(STEP_CHAT_PREFIX)) return null;
  const executionId = chatId.slice(STEP_CHAT_PREFIX.length);
  return isValidId(executionId) ? executionId : null;
}

const nameOf = entry => entry?.fileName || entry?.name || '';

/** The original a chat keeps of an attached file, or null. */
async function originalInChat({ entry, chatId }) {
  const fileId = entry.fileId || entry.id;
  if (!chatId || typeof fileId !== 'string' || !isValidId(fileId)) return null;
  const { getChatFileRepository } = await import('../../chatFiles/ChatFileRepository.js');
  const repository = getChatFileRepository();
  if (!repository?.isAvailable?.()) return null;
  return (await repository.getOriginal({ type: 'chat', id: chatId }, fileId))?.data || null;
}

/** The bytes of one file: sent with the start, or kept by the chat it was attached to. */
async function originalOf(entry, chatId, readChatFile) {
  if (typeof entry.original === 'string') return Buffer.from(entry.original, 'base64');
  const kept = await readChatFile({ entry, chatId });
  return kept ? Buffer.from(kept) : null;
}

/**
 * Keep the originals of a run's file inputs that a skill can work on, and
 * take them out of the start data: a run's state holds texts only.
 *
 * @param {Object} params
 * @param {Object} params.workflow
 * @param {Object} params.data - The start data; not changed.
 * @param {string} params.executionId
 * @param {string|null} [params.chatId] - The chat the run started from, checked by the caller.
 * @param {import('../../artifacts/ArtifactRepository.js').ArtifactRepository|null} params.store
 * @param {Function} [params.readChatFile] - For tests.
 * @returns {Promise<Object>} The start data without the originals. `_originals` names the kept
 *   file of each entry by input (`{ deck: ['<artifact id>', null] }`), as two files may have
 *   the same name.
 * @throws {ServiceError} `STORAGE_UNAVAILABLE` or `PAYLOAD_TOO_LARGE`
 */
export async function keepInputOriginals({
  workflow,
  data,
  executionId,
  chatId = null,
  store,
  readChatFile = originalInChat
}) {
  const start = (workflow?.steps || []).find(step => step?.kind === 'start');
  const keeps = workflowUsesSkills(workflow);
  // Only the server says which files it kept.
  const { _originals: _claimed, ...next } = data || {};
  const originals = {};
  for (const [name, input] of Object.entries(start?.inputs || {})) {
    if (input?.type !== 'files' || !data?.[name]) continue;
    const isList = Array.isArray(data[name]);
    const entries = isList ? data[name] : [data[name]];
    const texts = [];
    const ids = [];
    for (const [position, entry] of entries.entries()) {
      ids[position] = null;
      if (!entry || typeof entry !== 'object') {
        texts.push(entry);
        continue;
      }
      const { original: _original, ...text } = entry;
      texts.push(text);
      const mimeType = keeps ? skillFileTypeOf(nameOf(entry)) : null;
      if (mimeType) {
        ids[position] = await keepOriginal({
          entry,
          mimeType,
          executionId,
          chatId,
          store,
          readChatFile
        });
      }
    }
    next[name] = isList ? texts : texts[0];
    if (ids.some(Boolean)) originals[name] = ids;
  }
  return Object.keys(originals).length > 0 ? { ...next, _originals: originals } : next;
}

/** Keep one original; its artifact id, or null when the file has none. */
async function keepOriginal({ entry, mimeType, executionId, chatId, store, readChatFile }) {
  const bytes = await originalOf(entry, chatId, readChatFile);
  if (!bytes?.length) return null;
  if (bytes.length > MAX_ORIGINAL_BYTES) {
    throw new ServiceError('PAYLOAD_TOO_LARGE', 'A file of this workflow is larger than 50 MB');
  }
  const kept = store?.isAvailable?.()
    ? await store.put(runArtifactScope(executionId), {
        kind: generatedFileKind(mimeType),
        mimeType,
        data: bytes,
        name: nameOf(entry),
        runId: executionId
      })
    : null;
  if (!kept) {
    throw new ServiceError(
      'STORAGE_UNAVAILABLE',
      'The files of this workflow cannot be stored on this installation'
    );
  }
  return kept.id;
}

/**
 * Keep the files the tools of a step made. A step that ran before (its server
 * stopped) finds the file of that attempt and keeps it once.
 *
 * @param {Object} params
 * @param {string} params.executionId
 * @param {Array<{name: string, mimeType: string, bytes: number, data: string}>} params.files
 * @param {import('../../artifacts/ArtifactRepository.js').ArtifactRepository|null} params.store
 * @returns {Promise<Array<{name: string, mimeType: string, bytes: number, artifactId: string}>>}
 * @throws {ServiceError} `STORAGE_UNAVAILABLE`: a file that cannot be kept is lost, so the step failed.
 */
export async function keepStepFiles({ executionId, files, store }) {
  if (!files?.length) return [];
  const scope = runArtifactScope(executionId);
  const earlier = store?.isAvailable?.() ? await store.list(scope) : [];
  const kept = [];
  for (const { name, mimeType, data } of files) {
    const bytes = Buffer.from(data, 'base64');
    let stored = earlier.find(entry => entry.name === name && entry.bytes === bytes.length);
    if (!stored && store?.isAvailable?.()) {
      stored = await store.put(scope, {
        kind: generatedFileKind(mimeType),
        mimeType,
        data: bytes,
        name,
        runId: executionId
      });
    }
    if (!stored) {
      throw new ServiceError(
        'STORAGE_UNAVAILABLE',
        'The file this step made cannot be stored on this installation'
      );
    }
    kept.push({ name, mimeType, bytes: bytes.length, artifactId: stored.id });
  }
  return kept;
}

/** Every file in a value, at any depth: a For each has one list per entry. */
function filesIn(value, found = []) {
  if (isRunFile(value)) found.push(value);
  else if (Array.isArray(value)) value.forEach(item => filesIn(item, found));
  else if (value && typeof value === 'object') {
    Object.values(value).forEach(item => filesIn(item, found));
  }
  return found;
}

/**
 * The results of a run with the files its steps made: the workflow's author
 * need not name them, a file somebody asked for is always part of the result.
 *
 * @param {Object<string, unknown>} results
 * @param {Object<string, Object>} steps - The steps of the run with their `output`.
 * @returns {Object<string, unknown>}
 */
export function withStepFiles(results, steps) {
  const named = new Set(filesIn(results).map(({ artifactId }) => artifactId));
  const files = new Map();
  for (const { output } of Object.values(steps || {})) {
    for (const file of filesIn(output)) {
      if (!named.has(file.artifactId)) files.set(file.artifactId, file);
    }
  }
  if (files.size === 0) return results;
  const key = Object.hasOwn(results, 'files') ? 'stepFiles' : 'files';
  return { ...results, [key]: [...files.values()] };
}

/**
 * The files of a run's results with their bytes, for a chat to keep as its own.
 *
 * @param {Object} params
 * @param {string} params.executionId
 * @param {Object<string, unknown>|null} params.results
 * @param {import('../../artifacts/ArtifactRepository.js').ArtifactRepository|null} params.store
 * @returns {Promise<Array<{id: string, name: string, mimeType: string, bytes: number, data: string}>>}
 */
export async function runFilesForChat({ executionId, results, store }) {
  const files = [];
  for (const { name, mimeType, bytes, artifactId } of filesIn(results)) {
    const artifact = await store?.get(runArtifactScope(executionId), artifactId);
    if (!artifact) {
      logger.warn('A file of a workflow execution is no longer stored', {
        component: COMPONENT,
        executionId
      });
      continue;
    }
    const data = Buffer.from(artifact.data).toString('base64');
    files.push({ id: artifactId, name, mimeType, bytes, data });
  }
  return files;
}
