// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which uploaded files hold tables `chat_files_query` can calculate with.
 *
 * @module services/tables/tableFiles
 */
import { normalizeFiles } from '../../../shared/promptContext.js';

const TABLE_NAME = /\.(csv|tsv|xlsx|xls|ods)$/i;

/** Whether a file is a table, by its name. */
export function isTableFile(name) {
  return TABLE_NAME.test(String(name || ''));
}

/** Whether a table is plain text, so its stored text is as good as the file. */
export function isTextTable(name) {
  return /\.(csv|tsv)$/i.test(String(name || ''));
}

/**
 * Whether a stored file can be calculated with: a workbook only while its
 * original is kept, because its stored text is no workbook.
 *
 * @param {{name: string, hasOriginal?: boolean}} file
 * @returns {boolean}
 */
export function isQueryable({ name, hasOriginal }) {
  return isTableFile(name) && (isTextTable(name) || hasOriginal !== false);
}

/**
 * Whether a message of this request carries a stored table file. The id says
 * that it is stored: a file sent inline cannot be read by a tool.
 *
 * @param {Array<Object>} messages
 * @returns {boolean}
 */
export function hasTableFiles(messages) {
  return (Array.isArray(messages) ? messages : []).some(message =>
    normalizeFiles(message?.fileData).some(isStoredTable)
  );
}

const isStoredTable = file =>
  Boolean(file.fileId || file.id) &&
  isQueryable({ name: file.fileName || file.name, hasOriginal: file.hasOriginal });

/** Characters from which a table is sent as an excerpt, and how long the excerpt is. */
const EXCERPT_FROM_CHARS = 20_000;
const EXCERPT_CHARS = 2_000;

/**
 * The messages with an `excerpt` on each large stored table: its first rows and how to
 * go on. The whole text went out again with every step of the answer, although the
 * model calculates with the tool; a small model ran into its rate limit that way.
 * `content` stays, for whoever needs the file itself. Only for a turn that offers
 * `chat_files_query`; without a large table the messages come back as they are.
 *
 * @param {Array<Object>} messages
 * @returns {Array<Object>}
 */
export function excerptTables(messages) {
  const isLarge = message => normalizeFiles(message?.fileData).some(isLargeTable);
  if (!messages.some(isLarge)) return messages;
  return messages.map(message => {
    const files = normalizeFiles(message?.fileData);
    if (!isLarge(message)) return message;
    const fileData = files.map(file =>
      isLargeTable(file) ? { ...file, excerpt: excerptOf(file.content) } : file
    );
    return { ...message, fileData: Array.isArray(message.fileData) ? fileData : fileData[0] };
  });
}

const isLargeTable = file =>
  isStoredTable(file) &&
  file.omitted !== true &&
  typeof file.content === 'string' &&
  file.content.length > EXCERPT_FROM_CHARS;

function excerptOf(text) {
  const start = text.slice(0, EXCERPT_CHARS);
  const lastRow = start.lastIndexOf('\n');
  const rows = lastRow > 0 ? start.slice(0, lastRow) : start;
  return (
    `${rows}\n[Only the beginning: ${rows.length} of ${text.length} characters. Use ` +
    'chat_files_query for the rest: without sql it lists every table with its columns, ' +
    'with sql it calculates or returns the rows you need. chat_files_read returns the text.]'
  );
}
