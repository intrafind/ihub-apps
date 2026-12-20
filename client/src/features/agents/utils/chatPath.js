// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isAgentId } from '../../../../../shared/agentDefinition.js';

/**
 * The address of a stored chat: a chat of an agent opens under the agent
 * (`/agents/{agentId}/chats/{chatId}`), any other under its app
 * (`/apps/{appId}/c/{chatId}`).
 *
 * @param {string} appId - The app the chat runs with; an agent's id for an agent's chat.
 * @param {string} chatId
 * @returns {string}
 */
export function storedChatPath(appId, chatId) {
  const app = encodeURIComponent(appId);
  const chat = encodeURIComponent(chatId);
  return isAgentId(appId) ? `/agents/${app}/chats/${chat}` : `/apps/${app}/c/${chat}`;
}
