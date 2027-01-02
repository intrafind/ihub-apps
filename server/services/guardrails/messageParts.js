// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parts of a model request a guardrail can read (`scope`): the system
 * prompt, the person's own message, the files that came with it, and the
 * turns before it.
 *
 * The text of an uploaded or attached file is already inside the user message
 * when it reaches `LLMClient`: `shared/promptContext.js` renders each one as a
 * `<content type="document" …>…</content>` block. Those blocks are the
 * `attachments` part; the rest of the last user message is `userMessage`.
 *
 * The project excerpts a user message can start with (`shared/projectExcerpts.js`)
 * are not the person's words and no file of theirs: they stay in the
 * `systemPrompt` part, where they are when they stand in the system prompt.
 *
 * @module services/guardrails/messageParts
 */
import { splitProjectExcerpts } from '../../../shared/projectExcerpts.js';

/** A rendered document block, from its opening tag to its closing tag. */
const OPEN_TAG = '<content';
const CLOSE_TAG = '</content>';
const DOCUMENT_TYPE = /^<content\s+type="document"[\s>]/;

/**
 * Where the next document block starts and ends, scanned with indexOf so the
 * cost stays linear on any input (a user writes it).
 *
 * @param {string} text
 * @param {number} from
 * @returns {{start: number, end: number}|null}
 */
function nextDocumentBlock(text, from) {
  let start = text.indexOf(OPEN_TAG, from);
  while (start !== -1) {
    // Look only at the tag's head: `<content` + whitespace + `type="document"`.
    if (DOCUMENT_TYPE.test(text.slice(start, start + 64))) {
      const tagEnd = text.indexOf('>', start);
      if (tagEnd === -1) return null;
      const close = text.indexOf(CLOSE_TAG, tagEnd);
      if (close === -1) return null;
      return { start, end: close + CLOSE_TAG.length };
    }
    start = text.indexOf(OPEN_TAG, start + OPEN_TAG.length);
  }
  return null;
}

/**
 * The plain text of a message's content: a string, or the text parts of an
 * array of content parts.
 *
 * @param {*} content
 * @returns {string}
 */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string') return part.text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Split the last user message into what the person wrote and the files.
 *
 * @param {string} text
 * @returns {{userMessage: string, attachments: string}}
 */
export function splitUserMessage(text) {
  const attachments = [];
  let userMessage = '';
  let at = 0;
  for (let block = nextDocumentBlock(text, 0); block; block = nextDocumentBlock(text, at)) {
    userMessage += text.slice(at, block.start);
    attachments.push(text.slice(block.start, block.end));
    at = block.end;
  }
  userMessage += text.slice(at);
  return { userMessage: userMessage.trim(), attachments: attachments.join('\n') };
}

/**
 * The parts of a request, in the shape `GuardrailChain.checkText` reads.
 * Parts without text are left out. Tool results are not a part of this story
 * (tool stages come with #4434).
 *
 * @param {Array<{role: string, content: *}>} messages - Generic messages
 * @returns {Array<{part: string, text: string}>}
 */
export function partsFromMessages(messages) {
  if (!Array.isArray(messages)) return [];
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUser = i;
      break;
    }
  }
  const system = [];
  const history = [];
  let current = { userMessage: '', attachments: '' };
  messages.forEach((message, index) => {
    const { excerpts, rest: text } = splitProjectExcerpts(message, textOf(message?.content));
    if (excerpts) system.push(excerpts);
    if (!text) return;
    if (message.role === 'system') system.push(text);
    else if (index === lastUser) current = splitUserMessage(text);
    else if (message.role === 'user' || message.role === 'assistant') history.push(text);
  });
  return [
    { part: 'systemPrompt', text: system.join('\n\n') },
    { part: 'userMessage', text: current.userMessage },
    { part: 'attachments', text: current.attachments },
    { part: 'history', text: history.join('\n\n') }
  ].filter(part => part.text);
}
