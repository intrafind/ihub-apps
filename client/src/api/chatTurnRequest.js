// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The route and body of a chat message: the one place the route is chosen, for
 * the JSON POST (`sendAppChatMessage`) and the POST that streams its turn
 * (`useAppChat`'s `openTurn`) alike.
 *
 * - `messagesRoute`: `POST /api/chats/{chatId}/messages` with the one new
 *   message, sent with `onBusy: 'supersede'`, so a message while an answer is
 *   being written stops it and starts its own turn, as the app chat POST does.
 *   The web client uses it when the server advertises it
 *   (`platformConfig.chats.messagesRoute`).
 * - otherwise: the app chat POST, `POST /api/apps/{appId}/chat/{chatId}` with
 *   `messages`. The Office add-in and the browser extension stay on it.
 *
 * @param {Object} turn
 * @param {string} turn.appId
 * @param {string} turn.chatId
 * @param {Object[]} turn.messages - The new message, as the only element
 * @param {Object} [turn.params] - The rest of the body (model, style, …)
 * @param {boolean} [turn.messagesRoute=false]
 * @returns {{path: string, body: Object}} `path` relative to `/api`
 */
export const chatTurnRequest = ({
  appId,
  chatId,
  messages,
  params = {},
  messagesRoute = false
}) => {
  if (messagesRoute) {
    return {
      path: `chats/${chatId}/messages`,
      body: { ...params, appId, message: messages[messages.length - 1], onBusy: 'supersede' }
    };
  }
  return { path: `apps/${appId}/chat/${chatId}`, body: { messages, ...params } };
};
