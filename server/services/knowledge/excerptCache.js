// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An LRU of what a question found in a project, for the excerpts that stand
 * next to the questions of a chat: every turn asks for the excerpts of every
 * earlier question again, and only the newest one needs a search.
 *
 * Keys start with the project's id and carry the fingerprint of the texts that
 * were searched, so a changed document or another reader's set of documents is
 * another key. Held to a count and to the characters the entries stand for:
 * they are document text in memory, like the search indexes.
 *
 * @module services/knowledge/excerptCache
 */

/** Most questions kept per server process. */
export const EXCERPT_CACHE_MAX_ENTRIES = 1000;

/** Most characters of document text kept per server process (about 40 MB). */
export const EXCERPT_CACHE_MAX_CHARS = 20_000_000;

/** The text of a hit is held twice: as it is, and as a rendered section. */
function charsOf(hits) {
  return hits.reduce((sum, hit) => sum + (hit.text?.length || 0) + (hit.section?.length || 0), 0);
}

/**
 * @param {{maxEntries?: number, maxChars?: number}} [limits]
 * @returns {{get: (key: string) => Array|null, set: (key: string, hits: Array) => void,
 *   evictProject: (projectId?: string) => void, size: () => {entries: number, chars: number}}}
 */
export function createExcerptCache({
  maxEntries = EXCERPT_CACHE_MAX_ENTRIES,
  maxChars = EXCERPT_CACHE_MAX_CHARS
} = {}) {
  const entries = new Map();
  let chars = 0;
  const drop = key => {
    chars -= entries.get(key)?.chars || 0;
    entries.delete(key);
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      entries.delete(key);
      entries.set(key, entry);
      return entry.hits;
    },
    set(key, hits) {
      drop(key);
      const weight = charsOf(hits);
      if (weight > maxChars) return;
      entries.set(key, { hits, chars: weight });
      chars += weight;
      while (entries.size > maxEntries || chars > maxChars) drop(entries.keys().next().value);
    },
    /** Forget what was found in a project, or everything without one. */
    evictProject(projectId) {
      for (const key of [...entries.keys()]) {
        if (!projectId || key.startsWith(`${projectId}:`)) drop(key);
      }
    },
    size: () => ({ entries: entries.size, chars })
  };
}
