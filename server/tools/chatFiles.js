// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `chat_files_list`, `chat_files_read` and `chat_files_query`: the files uploaded to the chat,
 * from the chat-file store (`services/chatFiles/ChatFileRepository.js`).
 * The files of earlier turns are inline only within a budget
 * (`shared/historyFileBudget.js`); a file left out is read here. See
 * `services/chat/chatContextTools.js`.
 *
 * A sub-agent works in a chat of its own and opens files of its parent's chat:
 * the ones it was given, named by iHub in `params.handedFiles`, and no others.
 *
 * @module tools/chatFiles
 */
import {
  NO_STORED_CHAT,
  chatContextError,
  pageOfText,
  readableChat,
  turnsOf
} from '../services/chat/chatContextTools.js';
import { uploadedFileScopes } from '../services/documents/templateFiles.js';
import { queryTables } from '../services/tables/queryTables.js';
import { isTableFile, isTextTable } from '../services/tables/tableFiles.js';

/** What one query returns at most. */
const MAX_ROWS = 200;
const MAX_RESULT_CHARS = 20_000;
/** What one query reads at most. */
const MAX_FILES = 10;
const MAX_BYTES = 30 * 1024 * 1024;

/** The chat's file store, the scopes and the files a call may read, or null. */
async function filesOf(params) {
  const handed = params.handedFiles;
  const chatId = handed ? handed.chatId : params.chatId;
  const readable = await readableChat({ chatId, user: params.user });
  if (!readable) return null;
  const store = readable.repository.fileStore();
  if (!store?.isAvailable?.()) return null;
  return {
    repository: readable.repository,
    store,
    chatId,
    scopes: uploadedFileScopes({ user: params.user, chatId }),
    mayOpen: fileId => !handed || handed.fileIds.includes(fileId)
  };
}

/** The turn each file was attached in, by file id. */
async function fileTurns(repository, chatId) {
  const { messages } = await repository.getMessages(chatId);
  const turns = turnsOf(messages);
  const byId = new Map();
  (messages || []).forEach((message, index) => {
    if (message?.role !== 'user' || !Array.isArray(message.attachments)) return;
    for (const attachment of message.attachments) {
      const id = attachment?.id || attachment?.fileId;
      if (typeof id === 'string' && !byId.has(id)) byId.set(id, turns[index]);
    }
  });
  return byId;
}

/**
 * `chat_files_list`
 *
 * @param {{query?: string, user: Object, chatId: string}} params
 */
export async function list(params) {
  try {
    const files = await filesOf(params);
    if (!files) return NO_STORED_CHAT;
    const query = typeof params.query === 'string' ? params.query.trim().toLowerCase() : '';
    const turns = await fileTurns(files.repository, files.chatId);
    const listed = [];
    for (const scope of files.scopes) {
      for (const file of await files.store.list(scope)) {
        // A picture the user attached is kept for its thumbnail, not as a document to read
        if (file.origin === 'image' || !files.mayOpen(file.id)) continue;
        if (
          query &&
          !String(file.name || '')
            .toLowerCase()
            .includes(query)
        )
          continue;
        listed.push({
          fileId: file.id,
          name: file.name,
          ...(file.formatLabel ? { format: file.formatLabel } : {}),
          bytes: file.bytes,
          ...(Number.isFinite(file.textBytes) ? { textBytes: file.textBytes } : {}),
          ...(file.pageImageCount ? { pageImages: file.pageImageCount } : {}),
          ...(file.origin && file.origin !== 'upload' ? { origin: file.origin } : {}),
          ...(turns.has(file.id) ? { turn: turns.get(file.id) } : {}),
          ...(file.createdAt ? { createdAt: file.createdAt } : {})
        });
      }
    }
    return listed.length
      ? { files: listed }
      : { files: [], note: query ? 'No file of this chat matches.' : 'This chat has no files.' };
  } catch (error) {
    return chatContextError(error.message || 'The files could not be listed.', 'LIST_FAILED');
  }
}

/**
 * `chat_files_read`
 *
 * @param {{fileId: string, offset?: number, user: Object, chatId: string}} params
 */
export async function read(params) {
  try {
    const fileId = typeof params.fileId === 'string' ? params.fileId.trim() : '';
    if (!fileId) return chatContextError('fileId is required', 'INVALID_REF');
    const files = await filesOf(params);
    if (!files) return NO_STORED_CHAT;
    let stored = null;
    for (const scope of files.mayOpen(fileId) ? files.scopes : []) {
      stored = await files.store.getText(scope, fileId);
      if (stored) break;
    }
    if (!stored) {
      return chatContextError(
        `This chat has no file with the id "${fileId}". List them with chat_files_list.`,
        'FILE_NOT_FOUND'
      );
    }
    const text = typeof stored.text === 'string' ? stored.text : '';
    if (!text) {
      return {
        fileId,
        name: stored.name,
        text: '',
        note:
          Array.isArray(stored.pageImages) && stored.pageImages.length > 0
            ? 'This file has no text layer (a scanned document): only its page images were kept, and they cannot be read with this tool.'
            : 'This file holds no text.'
      };
    }
    const page = pageOfText(text, params.offset);
    return {
      fileId,
      name: stored.name,
      ...(stored.formatLabel ? { format: stored.formatLabel } : {}),
      ...page,
      ...(stored.truncated
        ? { note: 'Only the beginning of this file was extracted when it was uploaded.' }
        : {}),
      ...(page.nextOffset !== undefined
        ? { continue: `More follows: call chat_files_read again with offset ${page.nextOffset}.` }
        : {})
    };
  } catch (error) {
    return chatContextError(error.message || 'The file could not be read.', 'READ_FAILED');
  }
}

/**
 * The bytes of a stored table. A text table whose original is gone is read from
 * its extracted text; a workbook is not, because that text is no workbook.
 */
async function tableBytes(store, scope, file) {
  const original = await store.getOriginal(scope, file.id);
  if (original?.data) return { bytes: Buffer.from(original.data) };
  if (!isTextTable(file.name)) return { missing: true };
  const stored = await store.getText(scope, file.id);
  return stored?.text
    ? { bytes: Buffer.from(stored.text, 'utf8'), truncated: stored.truncated === true }
    : { missing: true };
}

/**
 * The table files a query reads: the named ones, or the newest of the chat. A file that
 * does not fit is not even loaded; `mayGoOn` ends the reading between two files.
 */
async function tableFilesOf({ store, scopes, mayOpen }, fileIds, mayGoOn) {
  const files = [];
  const notes = [];
  let bytes = 0;
  for (const scope of scopes) {
    for (const file of await store.list(scope)) {
      if (!isTableFile(file.name) || !mayOpen(file.id)) continue;
      if (fileIds.length > 0 && !fileIds.includes(file.id)) continue;
      if (!mayGoOn()) return { files, notes };
      const size = (file.hasOriginal === false ? file.textBytes : file.bytes) || 0;
      const fits = files.length < MAX_FILES && bytes + size <= MAX_BYTES;
      const read = fits ? await tableBytes(store, scope, file) : null;
      if (read?.missing) {
        notes.push(
          `Only the text of "${file.name}" is stored, so it cannot be calculated with. ${
            file.originalDeletedAt
              ? 'Uploading it again helps.'
              : 'Uploading it again does not help; a CSV file works.'
          }`
        );
      } else if (!read || bytes + read.bytes.length > MAX_BYTES) {
        notes.push(
          `"${file.name}" was not read: too much data for one query. Name files by fileIds.`
        );
      } else {
        bytes += read.bytes.length;
        files.push({ name: file.name, bytes: read.bytes });
        if (read.truncated) {
          notes.push(
            `Only the beginning of "${file.name}" is stored, so totals over it are too low.`
          );
        }
      }
    }
  }
  return { files, notes };
}

/**
 * `chat_files_query`
 *
 * @param {{sql?: string, fileIds?: string[], user: Object, chatId: string, abortSignal?: AbortSignal}} params
 */
export async function query(params) {
  try {
    const chat = await filesOf(params);
    if (!chat) return NO_STORED_CHAT;
    const fileIds = (Array.isArray(params.fileIds) ? params.fileIds : []).map(String);
    let note = {};
    const answer = await queryTables({
      loadFiles: async mayGoOn => {
        const { files, notes } = await tableFilesOf(chat, fileIds, mayGoOn);
        if (notes.length > 0) note = { note: notes.join(' ') };
        return files;
      },
      sql: typeof params.sql === 'string' ? params.sql.trim() : '',
      maxRows: MAX_ROWS,
      maxChars: MAX_RESULT_CHARS,
      signal: params.abortSignal
    });
    if (!answer) {
      return {
        ...chatContextError(
          'No table file (CSV, TSV or Excel) of this chat can be read.',
          'FILE_NOT_FOUND'
        ),
        ...note
      };
    }
    if (answer.error) {
      const tables = (answer.tables || []).map(({ table, columns }) => ({ table, columns }));
      const more = answer.more ? { more: answer.more } : {};
      return { ...chatContextError(answer.error, 'QUERY_FAILED'), tables, ...more, ...note };
    }
    if (answer.tables) return { ...answer, ...note };
    return {
      columns: answer.columns,
      rows: answer.rows,
      ...(answer.more
        ? {
            truncated: `Only the first ${answer.rows.length} rows. Aggregate or add LIMIT and OFFSET.`
          }
        : {}),
      ...note
    };
  } catch (error) {
    return chatContextError(error.message || 'The tables could not be queried.', 'QUERY_FAILED');
  }
}
