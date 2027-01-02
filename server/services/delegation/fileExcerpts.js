// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How much of the chat's files a sub-agent gets with its task.
 *
 * One file gives at most `subAgents.maxFileChars` characters. All files of one
 * sub-agent together stay within {@link WINDOW_SHARE} of the model's context
 * window and {@link TOKEN_SHARE} of the tokens the sub-agent may use: it reads
 * its files again in every round, so files that fill either leave it nothing
 * to work with. A short file leaves its unused part to the longer ones.
 *
 * @module services/delegation/fileExcerpts
 */

import { estimateTokensSampled } from '../../../shared/tokenEstimator.js';

/** Characters of one file when no `maxFileChars` is set. */
export const DEFAULT_MAX_FILE_CHARS = 80000;

const WINDOW_SHARE = 0.4;
const TOKEN_SHARE = 1 / 3;

/** Characters per token, on the careful side: German text and tables have fewer than English. */
const CHARS_PER_TOKEN = 3;

/**
 * Characters all files of one sub-agent may have together.
 *
 * @param {{contextWindow?: number, tokenBudget?: number}} params - what is unknown or
 *   unlimited does not count
 * @returns {number} Infinity when neither is known
 */
export function fileCharsInAll({ contextWindow, tokenBudget }) {
  const tokens = [
    [contextWindow, WINDOW_SHARE],
    [tokenBudget, TOKEN_SHARE]
  ]
    .filter(([value]) => Number.isFinite(value) && value > 0)
    .map(([value, share]) => value * share);
  return tokens.length ? Math.floor(Math.min(...tokens) * CHARS_PER_TOKEN) : Infinity;
}

/**
 * How many times more tokens a character of this text takes than {@link CHARS_PER_TOKEN}
 * assumes: 1 for most texts, about 3 for Chinese or Japanese.
 *
 * @param {string} text
 * @returns {number} at least 1
 */
export function weightOf(text) {
  return text ? Math.max(1, (estimateTokensSampled(text) * CHARS_PER_TOKEN) / text.length) : 1;
}

/**
 * The characters each file gives: at most `perFile`, and at most `inAll`
 * together, shared so that the shortest files are whole first.
 *
 * @param {number[]} lengths - characters of the files
 * @param {{perFile: number, inAll: number, weights?: number[]}} limits - `weights`: how much
 *   more of `inAll` a character of each file takes ({@link weightOf})
 * @returns {number[]} in the order of `lengths`
 */
export function shareOfFiles(lengths, { perFile, inAll, weights = [] }) {
  const shares = new Array(lengths.length).fill(0);
  let left = inAll;
  const weight = index => weights[index] ?? 1;
  const need = index => Math.min(lengths[index], perFile) * weight(index);
  const shortestFirst = lengths.map((_, index) => index).sort((a, b) => need(a) - need(b));
  shortestFirst.forEach((index, position) => {
    const fair = Math.floor(left / (lengths.length - position) / weight(index));
    shares[index] = Math.min(lengths[index], perFile, fair);
    left -= shares[index] * weight(index);
  });
  return shares;
}

/**
 * A file as a sub-agent reads it in its first message: its name, its id where the sub-agent
 * can open it itself, the text it is given, and a note when the file goes on or when only its
 * beginning was read at the upload. One that does not know its file is cut reports half of it
 * as the whole.
 *
 * @param {{id?: string, name: string, text: string, totalChars?: number, note?: string}} file
 * @param {{canOpen?: boolean, canReadOn?: boolean}} [options] - whether the sub-agent has a tool
 *   for its files, and whether it is `chat_files_read`
 * @returns {string}
 */
export function fileForChild(
  { id, name, text, totalChars = text.length, note },
  { canOpen = false, canReadOn = false } = {}
) {
  const title = canOpen && id ? `File "${name}" (fileId ${id})` : `File "${name}"`;
  const notes = [];
  if (text.length < totalChars) {
    notes.push(
      `The file goes on: you have the first ${text.length} of ${totalChars} characters of its text.`
    );
    if (canReadOn && id) {
      notes.push(
        `When the task needs more of it, read on with chat_files_read, fileId "${id}", offset ${text.length}.`
      );
    }
  }
  if (note) notes.push(note);
  const ending = notes.length
    ? `\n\n[${notes.join(' ')} Say in your report which part you did not read.]`
    : '';
  return `${title}:\n${text}${ending}`;
}

/**
 * The first `maxChars` characters of a file of the chat, read page by page.
 *
 * @param {(offset: number) => Promise<Object>} readPage - one page of `chat_files_read`
 * @param {number} maxChars
 * @returns {Promise<{name?: string, text: string, totalChars?: number, note?: string}|null>}
 *   null when the file cannot be read
 */
export async function readUpTo(readPage, maxChars) {
  let text = '';
  let first = null;
  let offset = 0;
  while (offset !== undefined) {
    const page = await readPage(offset);
    if (!page || page.error || typeof page.text !== 'string') return null;
    first ??= page;
    text += page.text;
    offset = text.length < maxChars && page.nextOffset > offset ? page.nextOffset : undefined;
  }
  return { name: first.name, text, totalChars: first.totalChars, note: first.note };
}
