// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The background job of an export of chats: read one chat after the other and write them into
 * ZIP files (`docs/chat-export.md`).
 *
 * Every finished ZIP file is recorded with the last chat in it. A job that goes on after a
 * restart keeps these files and begins with the next chat.
 *
 * No title, text, file name or person reaches the log, a metric or a span.
 *
 * @module services/chatExport/chatExportJob
 */
import fs from 'node:fs/promises';
import configCache from '../../configCache.js';
import { isGovernanceMember } from '../../../shared/governance.js';
import { isActiveChatExport } from '../../../shared/chatExport.js';
import { latestRatings } from '../../feedbackStorage.js';
import { describeBlobStorage } from '../../storage/bootstrap.js';
import { resolveFilesystemBaseDir } from '../../storage/providers/filesystem/index.js';
import { recordChatExport } from '../../telemetry/metrics.js';
import { withSpan } from '../../telemetry/spans.js';
import { localUsersFile } from '../../utils/contentsPath.js';
import logger from '../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { loadUsersFresh } from '../../utils/userManager.js';
import { getAppVersion } from '../../utils/versionHelper.js';
import { logAudit } from '../AuditLogService.js';
import tokenStorageService from '../TokenStorageService.js';
import { downloadName, uniqueArchivePath } from '../artifacts/artifactZip.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { chatRetentionSettings, isOwnChatExportAllowed } from '../chat/chatPersistence.js';
import { clientMessages } from '../loop/clientProjection.js';
import { chatFilePolicy } from '../chatFiles/chatFilePolicy.js';
import { safeArchivePath } from '../documents/generatedFiles.js';
import { notifyChatExportEnded } from '../notifications/producers.js';
import { currentHold, isLeaseLost } from '../run/jobs/fencing.js';
import { releasesRun } from '../run/jobs/abortCodes.js';
import { readmeOf, chatJson, chatMarkdown, overviewJson } from './chatExportFormat.js';
import { ChatExportError } from './chatExportError.js';
import { getChatExportRepository } from './ChatExportRepository.js';
import { fileBytesOf, personLookup, selectChats } from './chatSelection.js';
import {
  CHAT_EXPORT_CHUNK_BYTES,
  CHAT_EXPORT_FREE_BYTES,
  CHAT_EXPORT_KEEP_MS,
  CHAT_EXPORT_PART_BYTES
} from './chatExportSettings.js';
import { createZipPart } from './zipPart.js';

const COMPONENT = 'ChatExportJob';

/** How often the page learns how far the export is. */
const PROGRESS_MS = 3000;

/** What the text of a message takes at most in the archive, on average, in both its forms. */
const BYTES_PER_MESSAGE = 8 * 1024;

const json = value => JSON.stringify(value, null, 2);

/** Free bytes where iHub stores files; null when that is no local disk. */
async function freeDiskBytes() {
  if (describeBlobStorage().provider !== 'default') return null;
  const dir = resolveFilesystemBaseDir(configCache.getPlatform()?.storage?.filesystem);
  const { bavail, bsize } = await fs.statfs(dir);
  return Number(bavail) * Number(bsize);
}

const readUsers = async () =>
  (await loadUsersFresh(localUsersFile(configCache.getPlatform()?.localAuth))).users || {};

/** The periods after which iHub deletes, as they apply now. */
function retentionNow() {
  const chats = chatRetentionSettings(configCache.getPlatform());
  return {
    chatDays: chats.retentionDays,
    chatsPerPerson: chats.maxChatsPerUser,
    messagesPerChat: chats.maxMessagesPerChat,
    temporaryChatHours: chats.temporaryRetentionHours,
    uploadedOriginalDays: chatFilePolicy().originalRetentionDays,
    note: 'A value of 0 or less means no limit. Groups can have other periods.'
  };
}

/**
 * The files of a chat as archive entries, one at a time: an uploaded file, or its text when
 * the original is gone, and every file iHub made.
 *
 * @yields {{file: Object, data?: Buffer}} `file` as `chat.json` lists it
 */
async function* filesOf(chats, chatId) {
  const used = new Set();
  const entry = (name, fallback) =>
    uniqueArchivePath(
      `files/${safeArchivePath(name).split('/').pop() || safeArchivePath(fallback)}`,
      used
    );
  const uploads = chats.fileStore();
  const uploadScope = chats.fileScope(chatId);
  for (const { id, name, mimeType } of await uploads.list(uploadScope)) {
    const file = { id, name, mimeType, origin: 'uploaded' };
    const original = await uploads.getOriginal(uploadScope, id);
    if (original?.data) {
      yield { file: { ...file, path: entry(name, id) }, data: original.data };
      continue;
    }
    const text = (await uploads.getText(uploadScope, id))?.text;
    if (text) {
      const kept = { ...file, path: entry(`${name}.txt`, id), textOnly: true };
      yield { file: kept, data: Buffer.from(text) };
    } else {
      yield { file: { ...file, missing: true } };
    }
  }
  const made = chats.artifactStore();
  const madeScope = chats.artifactScope(chatId);
  for (const artifact of await made.list(madeScope)) {
    const { id, name, mimeType } = artifact;
    const file = { id, name: name || downloadName(artifact), mimeType, origin: 'made' };
    const data = (await made.get(madeScope, id))?.data;
    if (data) yield { file: { ...file, path: entry(file.name, id) }, data };
    else yield { file: { ...file, missing: true } };
  }
}

/** Files a message names that are not stored any more. */
function goneFiles(messages, files) {
  const known = new Set(files.map(({ id }) => id));
  const gone = new Map();
  for (const message of messages) {
    for (const [list, origin] of [
      [message.attachments, 'uploaded'],
      [message.artifacts, 'made']
    ]) {
      for (const file of Array.isArray(list) ? list : []) {
        const id = file?.id;
        if (!id || known.has(id)) continue;
        gone.set(id, { id, name: file.name, origin, missing: true });
      }
    }
  }
  return [...gone.values()];
}

/**
 * The latest rating of an answer of a chat. A rating names the answer by its stored id or, when
 * the person gave it before opening the chat again, by the id of its question.
 */
function ratingsOfChat(ratings, chatId, messages) {
  const questionOfRun = new Map(
    messages
      .filter(({ role, runId, clientMessageId }) => role === 'user' && runId && clientMessageId)
      .map(({ runId, clientMessageId }) => [runId, clientMessageId])
  );
  return ({ role, id, runId }) => {
    if (role !== 'assistant') return null;
    const byAnswer = ratings.get(`${chatId}|${id}`);
    const byQuestion = ratings.get(`${chatId}|${questionOfRun.get(runId)}`);
    if (!byAnswer || !byQuestion) return byAnswer || byQuestion || null;
    return (byQuestion.timestamp || '') > (byAnswer.timestamp || '') ? byQuestion : byAnswer;
  };
}

/**
 * Write one chat into the ZIP file.
 *
 * @returns {Promise<{messages: number, files: number, missingFiles: number}|null>} Null when
 *   the chat was deleted meanwhile.
 */
async function writeChat(zip, chatId, { chats, personOf, ratings, isOwn }) {
  const chat = await chats.getChat(chatId);
  if (!chat) return null;
  const stored = (await chats.getMessages(chatId)).messages;
  // What the person's own client gets of a message, without what iHub keeps for itself.
  const messages = isOwn ? clientMessages(stored) : stored;
  const folder = `chats/${String(chat.createdAt || 'unknown').slice(0, 10)}_${chatId}`;
  const changed = new Date(chat.lastMessageAt || chat.createdAt);
  const files = [];
  for await (const { file, data } of filesOf(chats, chatId)) {
    files.push(file);
    if (data) await zip.add(`${folder}/${file.path}`, data, changed);
  }
  files.push(...goneFiles(messages, files));
  const content = chatJson({
    chat,
    messages,
    person: personOf(chat.ownerId ?? null),
    files,
    ratingOfMessage: ratingsOfChat(ratings, chatId, messages)
  });
  await zip.add(`${folder}/chat.json`, json(content), changed);
  await zip.add(`${folder}/chat.md`, chatMarkdown(content), changed);
  const missingFiles = files.filter(file => file.missing).length;
  return { messages: messages.length, files: files.length - missingFiles, missingFiles };
}

/**
 * Ask the right again: a job can start long after the request, or go on after a restart.
 *
 * @param {Object} record
 * @param {Object|undefined} starter - The stored user. People who sign in elsewhere can have none.
 */
function checkRight({ scope }, starter) {
  if (scope === 'own') {
    if (!isOwnChatExportAllowed(configCache.getPlatform()) || starter?.active === false) {
      throw new ChatExportError('EXPORT_RIGHT_LOST', 'People may not export their chats');
    }
    return;
  }
  if (!isGovernanceMember(starter) || starter.active === false) {
    throw new ChatExportError('EXPORT_RIGHT_LOST', 'The person is no member of Governance');
  }
}

/** Write the whole export. */
async function writeExport(record, { repository, chats, signal, limits }) {
  const { id } = record;
  const users = await readUsers();
  checkRight(record, users[record.ownerId]);
  const isOwn = record.scope === 'own';

  /** Change the document, unless the export was deleted or another process took over. */
  const save = async changes => {
    await currentHold()?.check('step');
    const updated = await repository.update(id, current =>
      current.jobRunId === record.jobRunId ? changes : null
    );
    if (!updated) throw new ChatExportError('EXPORT_GONE', 'The export is gone');
  };

  const [found, nameOfOwner] = await Promise.all([
    selectChats(chats.documents, record),
    personLookup(users)
  ]);
  // An app that allows no exports keeps its chats out of what its users take with them.
  // An app that is no longer published keeps its rule; an app that is gone has none.
  const apps = isOwn ? configCache.getApps(true)?.data || [] : [];
  const selected = found.filter(
    chat => findByIdCaseInsensitive(apps, chat.appId)?.features?.export !== false
  );
  const self = users[record.userId]
    ? nameOfOwner(record.userId)
    : { id: record.userId, kind: 'person', name: record.personName };
  const personOf = isOwn ? () => self : nameOfOwner;
  const parts = [...record.parts];
  const counts = { chats: 0, messages: 0, files: 0, missingFiles: 0, ...record.counts };
  if (isOwn) counts.leftOutChats = found.length - selected.length;
  let done = record.lastChatId ? selected.filter(chat => chat.id <= record.lastChatId).length : 0;
  const open = selected.slice(done);
  await save({
    status: 'running',
    startedAt: record.startedAt || new Date().toISOString(),
    progress: { done, total: selected.length }
  });
  // What an interrupted job left behind.
  await repository.removeFiles(id, parts);

  const free = await limits.freeBytes();
  if (free !== null) {
    const messages = open.reduce((sum, chat) => sum + chat.messages, 0);
    const needed = (await fileBytesOf(chats.documents, open)) + messages * BYTES_PER_MESSAGE;
    if (free < needed + limits.keepFreeBytes) {
      throw new ChatExportError('EXPORT_NO_SPACE', 'There is too little free disk space');
    }
  }

  const ratings = await latestRatings(new Set(open.map(chat => chat.id)));
  const password = record.password ? tokenStorageService.decryptString(record.password) : null;
  const begin = () => {
    const file = repository.newFile();
    const zip = createZipPart({
      password,
      chunkBytes: limits.chunkBytes,
      putChunk: (number, data) => repository.putChunk(id, file, number, data)
    });
    return { file, zip };
  };
  let current = begin();
  const finishPart = async () => {
    parts.push({ file: current.file, ...(await current.zip.close()) });
  };

  let savedAt = Date.now();
  for (const { id: chatId } of open) {
    signal.throwIfAborted();
    let written;
    try {
      written = await writeChat(current.zip, chatId, { chats, personOf, ratings, isOwn });
    } catch (error) {
      // An export without this chat would look complete, so it fails; the log names the chat.
      logger.warn('A chat could not be exported', {
        component: COMPONENT,
        exportId: id,
        chatId,
        cause: error?.code || error?.name
      });
      throw error;
    }
    done += 1;
    if (written) {
      counts.chats += 1;
      for (const [name, count] of Object.entries(written)) counts[name] += count;
    }
    const progress = { done, total: selected.length };
    if (current.zip.contentBytes() >= limits.partBytes) {
      await finishPart();
      await save({ parts, counts, lastChatId: chatId, progress });
      current = begin();
      savedAt = Date.now();
    } else if (Date.now() - savedAt >= limits.progressMs) {
      await save({ progress });
      savedAt = Date.now();
    }
  }

  signal.throwIfAborted();
  const people = new Map();
  for (const { ownerId } of selected) {
    const person = personOf(ownerId);
    people.set(person.id, person);
  }
  await current.zip.add('people.json', json({ people: [...people.values()] }));
  await current.zip.add('README.md', readmeOf(record));
  await current.zip.add(
    'overview.json',
    json(
      overviewJson({
        record,
        counts: { ...counts, people: people.size },
        parts: parts.length + 1,
        retention: retentionNow(),
        ihubVersion: getAppVersion()
      })
    )
  );
  await finishPart();
  await save({ ...endedNow('done'), parts, counts, progress: { done, total: selected.length } });
  return counts;
}

/** The fields of an export that ended. The password is not needed any more. */
function endedNow(status, code = null) {
  const now = Date.now();
  return {
    status,
    error: code ? { code } : null,
    password: null,
    finishedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CHAT_EXPORT_KEEP_MS).toISOString()
  };
}

/** Record that an export failed, remove its files and tell the person. */
async function fail(repository, record, code) {
  const failed = await repository.update(record.id, current =>
    current.jobRunId === record.jobRunId && isActiveChatExport(current.status)
      ? { ...endedNow('failed', code), parts: [] }
      : null
  );
  if (!failed) return;
  await repository.removeFiles(record.id).catch(() => {});
  announceEnd(failed);
}

/** The audit entry and the notification of an export that ended. */
function announceEnd(record) {
  const succeeded = record.status === 'done';
  logAudit({
    actor: { id: record.ownerId, name: record.ownerName },
    action: 'export',
    resource: 'chatExport',
    resourceId: record.id,
    result: succeeded ? 'success' : 'failure',
    summary: succeeded
      ? `Finished an export of ${record.counts.chats} chat(s)`
      : 'An export of chats failed',
    details: succeeded ? record.counts : { error: record.error.code }
  });
  void notifyChatExportEnded(record);
}

/**
 * Run an export as the holder of its job (`run/jobs/recipes.js`).
 *
 * @param {Object} params - What the executor hands a host.
 * @param {Object} [deps] - For tests.
 * @returns {Promise<{ state: string, code: string }|{ release: true }>}
 */
export async function executeChatExportJob(
  { head, signal },
  { repository = getChatExportRepository(), chats = getChatRepository(), limits = {} } = {}
) {
  const record = await repository.get(head.recipe.exportId);
  if (record?.jobRunId !== head.runId || !isActiveChatExport(record.status)) {
    return { state: 'cancelled', code: 'EXPORT_GONE' };
  }
  const started = Date.now();
  return withSpan(
    'export_chats',
    { root: true, attributes: { 'ihub.chat_export.scope': record.scope } },
    async span => {
      let outcome = 'done';
      let code = 'DONE';
      try {
        await writeExport(record, {
          repository,
          chats,
          signal,
          limits: {
            chunkBytes: CHAT_EXPORT_CHUNK_BYTES,
            partBytes: CHAT_EXPORT_PART_BYTES,
            keepFreeBytes: CHAT_EXPORT_FREE_BYTES,
            progressMs: PROGRESS_MS,
            freeBytes: freeDiskBytes,
            ...limits
          }
        });
        announceEnd(await repository.get(record.id));
      } catch (error) {
        if (releasesRun(signal.reason)) return { release: true };
        if (isLeaseLost(error)) return { state: 'failed', code: 'LEASE_LOST' };
        if (signal.reason?.code === 'STOP_REQUESTED' || error?.code === 'EXPORT_GONE') {
          outcome = 'cancelled';
          code = 'EXPORT_GONE';
          // Written between the delete and the stop of this job.
          if (!(await repository.get(record.id))) await repository.removeFiles(record.id);
        } else {
          // Interrupted for another reason: the job goes on elsewhere.
          if (signal.aborted) return { state: 'failed', code: 'INTERRUPTED' };
          outcome = 'failed';
          code = error instanceof ChatExportError ? error.code : 'EXPORT_FAILED';
          await fail(repository, record, code);
          span.setAttributes({ 'error.type': code });
          logger.warn('An export of chats failed', {
            component: COMPONENT,
            exportId: record.id,
            error: code,
            cause: error?.code || error?.name
          });
        }
      }
      recordChatExport({
        scope: record.scope,
        outcome,
        seconds: (Date.now() - started) / 1000
      });
      return { state: outcome, code };
    }
  );
}

/** The job ended without its host: record it where the person sees it. */
export async function chatExportJobEnded(
  head,
  { state } = {},
  { repository = getChatExportRepository() } = {}
) {
  const record = await repository.get(head.recipe.exportId);
  if (state === 'done' || record?.jobRunId !== head.runId) return;
  if (isActiveChatExport(record.status)) await fail(repository, record, 'EXPORT_FAILED');
}
