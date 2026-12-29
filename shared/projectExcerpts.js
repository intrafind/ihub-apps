// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The block of project excerpts a user message can start with, and how to tell
 * it from what the user wrote.
 *
 * The server puts the block in front of the rendered message
 * (`server/services/knowledge/messageExcerpts.js`) and marks the message with
 * {@link PROJECT_EXCERPTS_FLAG}. Code that needs the user's own words (a
 * guardrail, a stored conversation, a request for plan changes) takes them with
 * {@link splitProjectExcerpts}. The flag, not the tag alone, decides: a user who
 * types the tag stays the author of that text.
 *
 * Pure and dependency-free.
 *
 * @module shared/projectExcerpts
 */

/** Tag of the block. */
export const PROJECT_EXCERPTS_TAG = 'project-excerpts';

/** Field of a prepared message that starts with a block. Never sent to a provider. */
export const PROJECT_EXCERPTS_FLAG = '_projectExcerpts';

const OPEN = `<${PROJECT_EXCERPTS_TAG}>`;
const CLOSE = `</${PROJECT_EXCERPTS_TAG}>`;

/**
 * Put a block in front of a prepared user message, in place.
 *
 * @param {{content: string}} message
 * @param {string} block - The rendered block, tags included.
 */
export function prependProjectExcerpts(message, block) {
  message.content = message.content ? `${block}\n\n${message.content}` : block;
  message[PROJECT_EXCERPTS_FLAG] = true;
}

/**
 * Split the text of a prepared message into its block of excerpts and the rest.
 *
 * @param {Object|null|undefined} message
 * @param {string} [text] - The message's text, when it is not `message.content`.
 * @returns {{excerpts: string, rest: string}} `excerpts` is '' for a message without a block.
 *
 * @example
 * splitProjectExcerpts(message).rest; // what the user wrote, with their files
 */
export function splitProjectExcerpts(message, text = message?.content) {
  const content = typeof text === 'string' ? text : '';
  if (message?.[PROJECT_EXCERPTS_FLAG] !== true || !content.startsWith(OPEN)) {
    return { excerpts: '', rest: content };
  }
  // The text inside is escaped, so the first closing tag is the block's own.
  const end = content.indexOf(CLOSE);
  if (end === -1) return { excerpts: '', rest: content };
  const at = end + CLOSE.length;
  return { excerpts: content.slice(0, at), rest: content.slice(at).replace(/^\n\n/, '') };
}
