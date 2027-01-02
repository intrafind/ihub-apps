// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools a sub-agent opens the files it was given with: `chat_files_read`
 * for the rest of a long file, `chat_files_query` to calculate with a table.
 *
 * They are offered whatever the parent's turn offers: a turn that brings a
 * file has its text in the prompt and no tool to read it, and may still hand
 * the file over. They reach no more than the parent gave away: each call is
 * held to the files of the `delegate` call (`params.handedFiles`, set by iHub
 * after the model's arguments, `tools/chatFiles.js`), and the chat is
 * authorized for the user again.
 *
 * @module services/delegation/handedFiles
 */
import configCache from '../../configCache.js';
import { toolRuleFor } from '../../utils/toolApproval.js';
import {
  CHAT_CONTEXT_TOOL_IDS_BY_KIND,
  CHAT_FILES_READ_TOOL_ID,
  chatContextToolsFor
} from '../chat/chatContextTools.js';
import { isTableFile } from '../tables/tableFiles.js';

const TOOL_IDS = [CHAT_FILES_READ_TOOL_ID, ...CHAT_CONTEXT_TOOL_IDS_BY_KIND.tables];

/**
 * @param {Object} params
 * @param {Array<{name: string}>} params.files - the files handed over
 * @param {Object} params.app - a rule of it, or of the platform, can keep a tool away
 * @param {string} [params.language]
 * @returns {Object[]} localized tool definitions, none without files
 */
export function handedFileTools({ files, app, language }) {
  if (files.length === 0) return [];
  const platform = configCache.getPlatform?.() || null;
  return chatContextToolsFor({
    inventory: { files: true, tables: files.some(file => isTableFile(file.name)) },
    language
  }).filter(
    tool => TOOL_IDS.includes(tool.id) && toolRuleFor(tool, app, platform)?.decision !== 'deny'
  );
}
