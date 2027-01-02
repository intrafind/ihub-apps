// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The question a turn is about, for reading long text with the question in
 * mind (`focus`). Built from the user's own messages, with no model call.
 *
 * @module services/knowledge/focusQuery
 */

import { STEER_MARKER } from '../../../shared/steerMarker.js';

/** Longest focus query, in characters; longer is cut, never refused. */
export const MAX_FOCUS_CHARS = 500;

/** A message shorter than this is a follow-up that needs the one before it. */
const SHORT_MESSAGE_CHARS = 40;
const SHORT_MESSAGE_WORDS = 6;

/**
 * A focus: whitespace collapsed, cut at {@link MAX_FOCUS_CHARS}. Empty when it
 * is not a usable string, which means "no focus".
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeFocus(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > MAX_FOCUS_CHARS ? text.slice(0, MAX_FOCUS_CHARS).trimEnd() : text;
}

/** The text of a user message, when it is plain text. */
function userText(message) {
  if (message?.role !== 'user' || typeof message.content !== 'string') return '';
  return normalizeFocus(message.content);
}

function isShort(text) {
  return text.length < SHORT_MESSAGE_CHARS || text.split(' ').length < SHORT_MESSAGE_WORDS;
}

/**
 * The query for a turn: the latest user message, and for a short follow-up
 * ("and in German?") the user message before it as well. Assistant text is
 * never part of it.
 *
 * @param {Array<{role: string, content: unknown}>} [messages] - The chat's
 *   messages as the user typed them (no expanded templates or file text)
 * @returns {string|null} Null when the user has said nothing to search for.
 */
export function focusQueryFromMessages(messages) {
  if (!Array.isArray(messages)) return null;
  const users = messages.filter(message => message?.role === 'user');
  // The latest message itself: one without text (a file-only submit) has no
  // question, whatever the user asked before.
  const latest = userText(users.at(-1));
  if (!latest) return null;
  const previous = users.slice(0, -1).map(userText).filter(Boolean).at(-1) || '';
  const query = isShort(latest) && previous ? `${latest} ${previous}` : latest;
  return normalizeFocus(query) || null;
}

/**
 * The query of every user message of a chat, as {@link focusQueryFromMessages}
 * gave it on the turn that message was the latest: what a turn asks depends only
 * on the messages up to it, so the list of a later turn starts with the list of
 * an earlier one.
 *
 * @param {Array<{role: string, content: unknown}>} [messages]
 * @returns {Array<string|null>} One entry per message, by index: null for a
 *   message that is not the user's, has no text, or was sent into a running
 *   answer (it was never a turn of its own).
 *
 * @example
 * focusQueriesFromMessages([
 *   { role: 'user', content: 'How long is the notice period for tenants?' },
 *   { role: 'assistant', content: 'Three months.' },
 *   { role: 'user', content: 'And for landlords?' }
 * ]);
 * // ['How long is …?', null, 'And for landlords? How long is …?']
 */
export function focusQueriesFromMessages(messages) {
  if (!Array.isArray(messages)) return [];
  let previous = [];
  return messages.map(message => {
    if (message?.role !== 'user') return null;
    const query = focusQueryFromMessages([...previous, message]);
    // Only the latest text before a message can join its query.
    if (userText(message)) previous = [message];
    const steered = typeof message.content === 'string' && message.content.startsWith(STEER_MARKER);
    return steered ? null : query;
  });
}

/** User messages before the latest one that still say what a follow-up is about. */
const MAX_CONTEXT_MESSAGES = 3;

/**
 * The question of a turn and the user's questions before it, apart, for a search
 * that weighs them (`collectPassages`). Unlike {@link focusQueryFromMessages}, a
 * short question that stands on its own is not diluted, and a long follow-up
 * ("What if I cannot come to the office in person?") still brings its topic.
 *
 * @param {Array<{role: string, content: unknown}>} [messages]
 * @returns {{query: string, context: string[]}|null} `context` latest first.
 */
export function focusFromMessages(messages) {
  if (!Array.isArray(messages)) return null;
  const last = messages.findLastIndex(message => message?.role === 'user');
  return focusPerMessage(messages.slice(0, last + 1)).at(-1) ?? null;
}

/** The focus of every message in one pass: a long chat must not be read once per message. */
function focusPerMessage(messages) {
  let context = [];
  return messages.map(message => {
    const query = userText(message);
    if (!query) return null;
    const focus = { query, context };
    context = [query, ...context].slice(0, MAX_CONTEXT_MESSAGES);
    return focus;
  });
}

/**
 * {@link focusFromMessages} for every user message of a chat, as on the turn it was
 * the latest one: the entry of a message never depends on a later one.
 *
 * @param {Array<{role: string, content: unknown}>} [messages]
 * @returns {Array<{query: string, context: string[]}|null>} By message index; null
 *   where {@link focusQueriesFromMessages} has null.
 */
export function focusesFromMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const focuses = focusPerMessage(messages);
  return focusQueriesFromMessages(messages).map((query, index) => (query ? focuses[index] : null));
}
