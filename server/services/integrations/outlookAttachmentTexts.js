// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of long attachments, kept for a few minutes in this process. A long
 * text is read in parts, and each part would otherwise load the whole file from
 * Outlook and extract it again.
 *
 * The key holds the person, so a text never reaches someone else. The caller
 * still asks Outlook for the attachment on every read: who lost access to the
 * mail gets nothing from here.
 *
 * @module services/integrations/outlookAttachmentTexts
 */

const KEPT_FOR_MS = 5 * 60 * 1000;
const MAX_TEXTS = 20;
/** All texts together; a longer single text is not kept. */
export const MAX_KEPT_CHARS = 10_000_000;

/** @type {Map<string, {found: Object, timer: NodeJS.Timeout}>} the oldest first */
const kept = new Map();
let keptChars = 0;

function drop(key) {
  const entry = kept.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  kept.delete(key);
  keptChars -= entry.found.text.length;
}

/**
 * @param {string[]} parts - Installation, person, mailbox, message, attachment
 * @returns {string}
 */
export const attachmentKey = parts => JSON.stringify(parts);

/** @param {string} key @returns {{text: string}|undefined} */
export const keptText = key => kept.get(key)?.found;

/**
 * Keep an extracted text; the oldest ones make room for it.
 *
 * @param {string} key - From {@link attachmentKey}
 * @param {{text: string, pages?: number, truncated?: boolean}} found
 */
export function keepText(key, found) {
  drop(key);
  if (found.text.length > MAX_KEPT_CHARS) return;
  while (kept.size >= MAX_TEXTS || keptChars + found.text.length > MAX_KEPT_CHARS) {
    drop(kept.keys().next().value);
  }
  const timer = setTimeout(() => drop(key), KEPT_FOR_MS);
  timer.unref?.();
  kept.set(key, { found, timer });
  keptChars += found.text.length;
}

/** Forget every text (tests). */
export function forgetTexts() {
  for (const key of [...kept.keys()]) drop(key);
}
