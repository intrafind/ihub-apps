// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { limitFrom, offsetCursor, offsetFromCursor } from './utils/pagination.js';
import fs from 'node:fs/promises';
import { loadJson } from './configLoader.js';
import logger from './utils/logger.js';
import { createJsonlAppender } from './utils/jsonlAppender.js';
import { getContentsPath } from './utils/contentsPath.js';
import { atomicWriteFile } from './utils/atomicWrite.js';

const dataFile = getContentsPath('data', 'feedback.jsonl');

let trackingEnabled = true;
let configLoaded = false;

const appender = createJsonlAppender({
  getFilePath: () => dataFile,
  component: 'FeedbackStorage'
});

async function loadConfig() {
  if (configLoaded) return;
  try {
    const cfg = await loadJson('config/platform.json');
    trackingEnabled = cfg?.features?.feedbackTracking !== false;
  } catch {
    trackingEnabled = true;
  }
  configLoaded = true;
}

export function storeFeedback({
  messageId,
  appId,
  chatId,
  modelId,
  rating,
  comment = '',
  contentSnippet = '',
  conversationId = null,
  ifinderMessageId = null,
  baseUrl = null,
  scale = null,
  runId = null
}) {
  // Load config asynchronously if not loaded yet
  if (!configLoaded) {
    loadConfig().catch(err =>
      logger.error('Failed to load feedback config', { component: 'FeedbackStorage', error: err })
    );
  }

  if (!trackingEnabled || !messageId) return;
  const entry = {
    timestamp: new Date().toISOString(),
    messageId,
    appId,
    chatId,
    modelId,
    rating,
    comment,
    contentSnippet,
    conversationId,
    ifinderMessageId,
    baseUrl,
    // How the user rated (`thumbs` or `stars`; null: stars, before thumbs existed).
    scale,
    // The run that gave the answer, when the person who rated it owns that run.
    runId
  };
  appender.append(entry);
}

export async function reloadConfig() {
  configLoaded = false;
  await loadConfig();
}

/**
 * Drop feedback entries older than `retentionDays`. A non-positive value
 * (e.g. the default `-1`) disables cleanup entirely so admins can keep
 * feedback history forever.
 *
 * Entries are filtered by their ISO `timestamp` field; malformed lines are
 * preserved verbatim (we can't reason about their age safely) so admins can
 * inspect/repair them out-of-band rather than have cleanup silently delete
 * them. Read-filter-rewrite is serialised against the appender's flush by a
 * write lock so a concurrent append cannot be overwritten.
 *
 * @param {number} retentionDays
 * @returns {Promise<{removed: number, kept: number}>}
 */
export async function cleanupFeedback(retentionDays) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return { removed: 0, kept: 0 };
  }
  return appender.withWriteLock(async () => {
    // Drain any queued entries into the on-disk file first so they're included
    // in the read-filter pass below. Done under the lock so a new append()
    // can't slip in between drain and rewrite.
    try {
      await appender.drainToDisk();
    } catch {
      // A drain failure is logged elsewhere; continue with what's on disk.
    }

    let content;
    try {
      content = await fs.readFile(dataFile, 'utf8');
    } catch {
      return { removed: 0, kept: 0 };
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const lines = content.split('\n').filter(Boolean);
    const retained = [];
    let removed = 0;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry?.timestamp && entry.timestamp < cutoff) {
          removed += 1;
          continue;
        }
        retained.push(line);
      } catch {
        // Preserve malformed lines — we can't reason about their age safely.
        retained.push(line);
      }
    }

    if (removed > 0) {
      const out = retained.length > 0 ? retained.join('\n') + '\n' : '';
      // Replaced as a whole: a crash or a concurrent reader (another worker
      // listing feedback) never sees a truncated file.
      await atomicWriteFile(dataFile, out);
      logger.info('Feedback cleanup removed expired entries', {
        component: 'FeedbackStorage',
        removed,
        kept: retained.length
      });
    }
    return { removed, kept: retained.length };
  });
}

/**
 * The key a rating is superseded by: the same message of the same chat. A
 * user who changes from thumbs up to thumbs down sends a second entry; the
 * latest one counts.
 *
 * @param {Object} entry - A stored feedback entry
 * @returns {string|null} `chatId|messageId`, or null when the entry names no message
 */
export function feedbackKey(entry) {
  return entry?.messageId ? `${entry.chatId || ''}|${entry.messageId}` : null;
}

/**
 * One page of stored feedback, newest first, with only the latest rating of
 * each message (`feedbackKey`): an earlier rating of the same message is left
 * out, so the list matches the summary.
 *
 * The cursor names the line the next page ends before, so entries appended
 * meanwhile do not shift the pages that follow.
 *
 * @param {{limit?: number, cursor?: string|null}} [opts]
 * @returns {Promise<{items: Object[], nextCursor: string|null, total: number}>}
 *   `total` counts the entries that are shown (latest per message)
 */
export async function readFeedbackPage({ limit = 100, cursor = null } = {}) {
  const pageSize = limitFrom(limit, { fallback: 100, max: 500 });
  const before = cursor ? offsetFromCursor(cursor) : null;
  try {
    await appender.flush();
  } catch {
    // Show what is on disk.
  }
  let content;
  try {
    content = await fs.readFile(dataFile, 'utf8');
  } catch {
    return { items: [], nextCursor: null, total: 0 };
  }
  const lines = content.split('\n').filter(line => line.trim());
  // Newest first: the first entry seen for a key is its latest.
  const entries = new Array(lines.length).fill(null);
  const seen = new Set();
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // Skip a malformed line.
    }
    const key = feedbackKey(entry);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    entries[i] = entry;
    total += 1;
  }
  const end = before === null ? lines.length : Math.min(before, lines.length);
  const items = [];
  let i = end - 1;
  for (; i >= 0 && items.length < pageSize; i--) {
    if (entries[i]) items.push(entries[i]);
  }
  // Another page only when an entry that is shown lies below this one.
  let more = false;
  for (let j = i; j >= 0; j--) {
    if (entries[j]) {
      more = true;
      break;
    }
  }
  return { items, nextCursor: more ? offsetCursor(i + 1) : null, total };
}

/**
 * The latest rating of each rated message in these chats.
 *
 * @param {Set<string>} chatIds
 * @returns {Promise<Map<string, Object>>} By {@link feedbackKey}
 */
export async function latestRatings(chatIds) {
  const ratings = new Map();
  try {
    await appender.flush();
  } catch {
    // Read what is on disk.
  }
  let content;
  try {
    content = await fs.readFile(dataFile, 'utf8');
  } catch {
    return ratings;
  }
  for (const line of content.split('\n')) {
    try {
      const entry = JSON.parse(line);
      if (chatIds.has(entry?.chatId) && entry.messageId) ratings.set(feedbackKey(entry), entry);
    } catch {
      // Skip an empty or malformed line.
    }
  }
  return ratings;
}

/**
 * The latest rating of the answer a run gave. Only an entry with the id of the run counts:
 * it is stored for the owner of the run alone, while anybody who sees the answer in a shared
 * chat can rate the same message.
 *
 * ponytail: reads the whole file for one rating, as the feedback page does.
 *
 * @param {string} runId
 * @returns {Promise<Object|null>} The stored entry; null when the owner did not rate it
 */
export async function feedbackOfRun(runId) {
  if (!runId) return null;
  try {
    await appender.flush();
  } catch {
    // Read what is on disk.
  }
  let content;
  try {
    content = await fs.readFile(dataFile, 'utf8');
  } catch {
    return null;
  }
  for (const line of content.split('\n').reverse()) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.runId === runId) return entry;
    } catch {
      // Skip a malformed line.
    }
  }
  return null;
}
