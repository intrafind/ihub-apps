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
    normalizeFiles(message?.fileData).some(
      file =>
        (file.fileId || file.id) &&
        isQueryable({ name: file.fileName || file.name, hasOriginal: file.hasOriginal })
    )
  );
}
