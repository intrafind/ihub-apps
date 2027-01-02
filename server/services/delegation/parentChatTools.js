// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools a sub-agent looks up what its parent's chat holds with: the
 * uploaded files, the sources and the created files of earlier answers, the
 * workflow runs and the conversation handed over (`chat/chatContextTools.js`).
 *
 * A sub-agent works in a hidden chat of its own. iHub names the parent's chat
 * in the call's context (`contextChatId`), after the model's arguments, and the
 * tools read that chat; every call authorizes it for the user again.
 *
 * They are offered whatever the parent's turn offers: a turn that brings a
 * file has its text in the prompt and no tool to read it.
 *
 * @module services/delegation/parentChatTools
 */
import configCache from '../../configCache.js';
import { toolRuleFor } from '../../utils/toolApproval.js';
import { chatContextInventory, chatContextToolsFor } from '../chat/chatContextTools.js';

/**
 * @param {Object} params
 * @param {string} params.chatId - the parent's chat
 * @param {Object} params.user
 * @param {Object} params.app - a rule of it, or of the platform, can keep a tool away; an app
 *   that sends no chat history offers the files only
 * @param {string} [params.language]
 * @returns {Promise<Object[]>} localized tool definitions, for what the chat holds
 */
export async function parentChatTools({ chatId, user, app, language }) {
  const held = await chatContextInventory({ chatId, user });
  if (!held) return [];
  const inventory =
    app.sendChatHistory === false ? { files: held.files, tables: held.tables } : held;
  const platform = configCache.getPlatform?.() || null;
  return chatContextToolsFor({ inventory, language }).filter(
    tool => toolRuleFor(tool, app, platform)?.decision !== 'deny'
  );
}
