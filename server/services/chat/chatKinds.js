// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which stored chats a person sees as their chats.
 *
 * Two kinds of chat are stored like any other but are not the owner's
 * conversations:
 *
 * - a **temporary** chat (`temporary: true`), the one its owner asked not to
 *   keep;
 * - a **sub-agent chat** (`kind: 'delegate'`, #3196): the hidden chat a
 *   sub-agent works in while it does part of a run for its parent chat
 *   (`parentChatId`). The person reaches it through the parent chat only, and
 *   it is deleted with the parent.
 *
 * {@link isListableChat} is the one predicate every place that lists or counts
 * an owner's chats asks: the chat list and the project pages
 * (`ChatRepository`), the count rule of the retention sweep
 * (`chatRetention.js`), the admin statistics (`chatAdminStats.js`), and the
 * chat sharing route. A new listing asks it too
 * (`server/tests/chat-listable-call-sites.test.js` keeps the list).
 *
 * @module services/chat/chatKinds
 */

/** The `kind` of a sub-agent's hidden chat. */
export const DELEGATE_CHAT_KIND = 'delegate';

/**
 * Whether a chat is a sub-agent's hidden chat.
 *
 * @param {Object|null|undefined} chat - Chat document data.
 * @returns {boolean}
 */
export function isDelegateChat(chat) {
  return Boolean(chat) && chat.kind === DELEGATE_CHAT_KIND;
}

/**
 * Whether a chat is one of its owner's conversations: listed, counted against
 * `chats.maxChatsPerUser`, and part of the chat history figures.
 *
 * @param {Object|null|undefined} chat - Chat document data.
 * @returns {boolean}
 */
export function isListableChat(chat) {
  return Boolean(chat) && chat.temporary !== true && !isDelegateChat(chat);
}
