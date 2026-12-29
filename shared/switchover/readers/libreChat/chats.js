// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText } from '../../ledger.js';
import { isObject, isText, listOf } from './values.js';

/**
 * Questions people asked, with the answers they got.
 *
 * @module shared/switchover/readers/libreChat/chats
 */

const messageText = message =>
  (isText(message.text)
    ? message.text
    : listOf(message.content)
        .filter(part => part?.type === 'text')
        .map(({ text }) => (typeof text === 'string' ? text : text?.value) || '')
        .join('\n')
  ).trim();

const newestLast = (a, b) => asText(a.createdAt || '').localeCompare(asText(b.createdAt || ''));

/** Conversation → its messages and its agent, from exported chats and the two collections. */
function chatsOf(context) {
  const chats = new Map();
  const seen = new Set();
  const chatOf = id => {
    if (!chats.has(id)) chats.set(id, { messages: [], agent: '' });
    return chats.get(id);
  };
  const add = (chat, message) => {
    if (!isObject(message)) return;
    if (!seen.has(message.messageId)) {
      if (message.messageId) seen.add(message.messageId);
      chat.messages.push(message);
    }
    listOf(message.children).forEach(child => add(chat, child));
  };
  for (const { value } of context.of.chat) {
    const chat = chatOf(value.conversationId);
    if ('messageId' in value) add(chat, value);
    else {
      chat.agent ||= value.agent_id || value.options?.agent_id || '';
      [...listOf(value.messages), ...listOf(value.messagesTree)].forEach(one => add(chat, one));
    }
  }
  return chats;
}

export function readChats(context) {
  if (context.of.chat.length === 0) return;
  const byAgent = new Map(context.assistants.map(assistant => [assistant.key, assistant]));
  let taken = 0;
  for (const { messages, agent } of chatsOf(context).values()) {
    const ids = new Set(messages.map(({ messageId }) => messageId));
    // Only the first question: a later one needs the chat before it.
    const question = messages
      .filter(
        ({ isCreatedByUser, parentMessageId }) => isCreatedByUser && !ids.has(parentMessageId)
      )
      .sort(newestLast)[0];
    // A question about an attached file cannot be asked again without the file.
    if (!question || !messageText(question) || listOf(question.files).length > 0) continue;
    const answer = messages
      .filter(
        message =>
          !message.isCreatedByUser &&
          !message.error &&
          !message.unfinished &&
          messageText(message) &&
          (message.parentMessageId
            ? message.parentMessageId === question.messageId
            : message === messages[messages.indexOf(question) + 1])
      )
      .sort(newestLast)
      .at(-1);
    if (!answer) continue;
    // People can change the agent within a chat; the answer names the one that wrote it.
    const id = asText(answer.model || '').startsWith('agent_') ? answer.model : agent;
    const assistant = byAgent.get(id);
    if (!assistant) continue;
    assistant.pastAnswers ??= [];
    assistant.pastAnswers.push({
      question: messageText(question),
      answer: messageText(answer),
      ...(question.createdAt && { at: question.createdAt })
    });
    taken += 1;
  }
  if (taken === 0) return;
  context.ledger.note({
    what:
      taken === 1
        ? say`1 question with its old answer`
        : say`${taken} questions with their old answers`,
    outcome: 'info',
    why: say`The first question of each chat with an imported agent, for the comparison. Questions with attached files are left out.`
  });
}
