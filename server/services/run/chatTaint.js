// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat that a tainted run wrote into (#3785). A run that read content from
 * outside iHub's control can carry what it read into its answer, and every
 * later run reads that answer back. So the chat records `taintedAt` when a
 * tainted run stores its answer in it (`chatMaterializer.js`), and every later
 * run in that chat that nobody watches starts tainted ({@link startsTainted}).
 * A run a person started is attended and governed by its approval mode as
 * before; the record is never cleared.
 *
 * @module services/run/chatTaint
 */

/** The chat field that says when a tainted run first wrote into the chat. */
export const TAINTED_AT_FIELD = 'taintedAt';

/**
 * Whether a tainted run wrote into the chat.
 *
 * @param {Object|null|undefined} chat - the stored chat
 * @returns {boolean}
 */
export function chatIsTainted(chat) {
  return typeof chat?.[TAINTED_AT_FIELD] === 'string' && chat[TAINTED_AT_FIELD] !== '';
}

/**
 * The fields that record a tainted run's write into a chat: `taintedAt` once,
 * the first time; nothing for a run that is not tainted.
 *
 * @param {Object|null|undefined} chat - the chat as stored
 * @param {boolean} tainted - whether the run that writes is tainted
 * @param {string} [at] - ISO time
 * @returns {Object}
 */
export function taintPatchOf(chat, tainted, at = new Date().toISOString()) {
  if (tainted !== true || chatIsTainted(chat)) return {};
  return { [TAINTED_AT_FIELD]: at };
}

/**
 * Whether a run starts tainted: the event that woke it carries untrusted
 * content, or it runs unattended in a chat a tainted run wrote into.
 *
 * @param {Object} params
 * @param {Object|null} [params.chat] - the chat the run answers in
 * @param {{taint?: boolean}|null} [params.envelope] - the event that woke it
 * @param {boolean} params.unattended - nobody watches the run
 * @returns {boolean}
 */
export function startsTainted({ chat = null, envelope = null, unattended }) {
  if (envelope?.taint === true) return true;
  return unattended === true && chatIsTainted(chat);
}
