// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How sensitive a chat is while one of its routed turns runs, for every model
 * call made for that chat (`LLMClient`): the turn's own calls and its helper
 * calls (context compaction, the goal check, the tool-approval review), which
 * carry the chat's id but not the routing decision. A call to a model that is
 * not cleared for the level is refused there, never sent.
 *
 * Held in the process that runs the turn, and let go when the turn ends. A
 * call made after that (a chat title) names the level itself
 * (`contentLevel`).
 *
 * @module services/routing/chatLevels
 */

const held = new Map();

/**
 * Hold a chat's level while a routed turn of it runs.
 *
 * @param {string} chatId
 * @param {string|null|undefined} level
 * @returns {() => void} Lets go of it
 */
export function holdChatLevel(chatId, level) {
  if (typeof chatId !== 'string' || !chatId || typeof level !== 'string' || !level) {
    return () => {};
  }
  const entry = { level };
  const entries = held.get(chatId) || [];
  entries.push(entry);
  held.set(chatId, entries);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(chatId) || []).filter(item => item !== entry);
    if (left.length > 0) held.set(chatId, left);
    else held.delete(chatId);
  };
}

/**
 * The level of a chat whose routed turn runs now, or null. With two turns of
 * one chat held at once (a turn and the leftover after it), the later one's.
 *
 * @param {string|null|undefined} chatId
 * @returns {string|null}
 */
export function chatLevelOf(chatId) {
  if (typeof chatId !== 'string' || !chatId) return null;
  const entries = held.get(chatId);
  return entries?.length ? entries[entries.length - 1].level : null;
}
