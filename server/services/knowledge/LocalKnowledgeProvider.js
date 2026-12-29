// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * LocalKnowledgeProvider — BM25 over the stored text of a local project
 * (spec 2 §2). The retrieval is `server/sources/documentRetrieval.js`, the
 * code that already searches the support bot's documentation: heading
 * sections, 6 000-character parts, BM25 with title and path weights, over
 * every ready item of a project as one corpus.
 *
 * The corpus index lives in an LRU keyed by the project and a fingerprint of
 * its items (their text hashes, or for link items the fetched text), so a
 * change to any item rebuilds it and nothing is ever indexed from anything but
 * stored or freshly fetched text. The LRU, the build and the ranking run on the
 * project's search thread (`searchPool.js`), off the event loop. A rebuild costs
 * about a second per 10 MB of text, whatever the item count: 200 items of
 * 40 000 characters (8 MB) take under a second, 200 items of 1 MB about
 * twenty. There is no persistent index, so the first search after a change
 * pays it once.
 *
 * @module services/knowledge/LocalKnowledgeProvider
 */
import { createHash } from 'node:crypto';
import {
  RESULT_BUDGET_CHARS,
  getContentStats,
  selectContent
} from '../../sources/documentRetrieval.js';
import { getProjectService } from '../projects/ProjectService.js';
import { KnowledgeProvider } from './KnowledgeProvider.js';
import { getItemText } from './ItemTextService.js';
import { KnowledgeError, docOf, isUsable, withheldDocOf } from './types.js';
import { mayNameItems, mayNameUnreadItem } from '../projects/projectItemLinks.js';
import configCache from '../../configCache.js';
import { projectSettings } from '../projects/projectSettings.js';
import { searchIndexCacheChars } from '../../utils/cacheBudgets.js';
import projectActivityTracker from '../../telemetry/ProjectActivityTracker.js';
import {
  countIndexBuild,
  countIndexCacheEvictions,
  countIndexCacheHit,
  countIndexCacheMiss,
  setIndexCacheSizeProbe
} from './indexCacheStats.js';
import {
  recordExcerptCacheLookup,
  registerExcerptCacheObservers
} from '../../telemetry/metrics.js';
import { createExcerptCache } from './excerptCache.js';
import { evictSearchIndexes, searchCacheSize, searchProjectIndex } from './searchPool.js';

/**
 * Corpus indexes kept per process, and the characters they may stand for
 * together — a share of this process's heap limit (utils/cacheBudgets.js).
 * Both come from `platform.json` → `projects.indexCache` (#3650), read when the
 * cache is used so the configuration need not be loaded at import time; absent,
 * they are 32 entries and the built-in heap budget.
 *
 * @param {Object} [platformConfig] - Platform configuration; the loaded one by default
 * @returns {{maxEntries: number, maxChars: number}}
 */
export function indexCacheLimits(platformConfig = configCache.getPlatform?.()) {
  const { indexCache: settings } = projectSettings(platformConfig);
  return {
    maxEntries: settings.maxEntries,
    maxChars: searchIndexCacheChars(undefined, settings.maxHeapShare)
  };
}

setIndexCacheSizeProbe(() => ({ ...searchCacheSize(), ...indexCacheLimits() }));

/** What questions asked before found, for the excerpts next to them. */
const excerptCache = createExcerptCache();
registerExcerptCacheObservers({ getStats: () => excerptCache.size() });

/** Test and cascade hook: forget every cached index of a project (or all). */
export function evictProjectIndex(projectId) {
  evictSearchIndexes(projectId);
  excerptCache.evictProject(projectId);
}

/**
 * Items read at the same time when a project's texts are gathered. A link item
 * is a round trip to its source (an iFinder document is two), a smart
 * collection holds up to 200 of them, and read one after the other they would
 * outlast the request that asked.
 */
const TEXT_CONCURRENCY = 6;

/**
 * What an item that cannot be read now (`isUsable` false: still processing,
 * failed, ...) is reported as. A reader who may not use the item's source
 * (an iFinder item, without the grant) is not told its name, as for a read
 * that is refused: the name is the adder's and can be a document title or
 * search terms. Import and migration can store any status, so this holds for
 * every status, not only the ones a writer sets today. Such an item is not
 * read, so a link's original is not loaded either: for a reader without the
 * grant a link is unnamed too ({@link mayNameUnreadItem}, fail closed).
 *
 * @param {Object} item - A stored item.
 * @param {Object|undefined} user - The reader.
 * @returns {{document: string, name?: string, reason: string, code?: string}}
 */
function notReadyEntry(item, user) {
  return {
    document: item.id,
    ...(mayNameUnreadItem(item, user) ? { name: item.name } : {}),
    reason: item.status,
    ...(item.error?.code ? { code: item.error.code } : {})
  };
}

/** Bytes a text takes inside a JSON document: UTF-8, quotes and escapes included. */
function serializedBytes(text) {
  return Buffer.byteLength(JSON.stringify(text), 'utf8');
}

function hash(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

export class LocalKnowledgeProvider extends KnowledgeProvider {
  /**
   * @param {Object} [options]
   * @param {boolean} [options.readOnly=false] - The projects it serves cannot be
   *   written to: `write` is off and `put` and `remove` refuse. A smart
   *   collection of the iFinder tier is served this way.
   * @param {boolean} [options.loadAll=true] - Whether the planner may load every
   *   document into the prompt. Off, the project is searched, never loaded in
   *   full: a collection of up to 200 iFinder documents is read when a question
   *   needs it, not on every turn.
   */
  constructor({ readOnly = false, loadAll = true } = {}) {
    super();
    this.readOnly = readOnly === true;
    this.canLoadAll = loadAll !== false;
  }

  get id() {
    return 'local';
  }

  capabilities(_project) {
    return {
      loadAll: this.canLoadAll,
      iterate: true,
      search: true,
      passages: true,
      preview: 'text',
      write: !this.readOnly
    };
  }

  /**
   * The usable items of a project, with their text, and the ones that are
   * not usable with the reason. Link items are fetched here (with the
   * reader's rights), so one call serves search, read and load-all alike.
   *
   * @param {Object} project
   * @param {import('./KnowledgeProvider.js').KnowledgeContext} ctx
   * @param {{itemIds?: string[]}} [options]
   * @returns {Promise<{texts: Array<{item: Object, text: string, truncated: boolean,
   *   failed: string[]}>, unavailable: Array}>} `truncated`: the source handed over only
   *   the start of the document; `failed`: documents of an iFinder search it could not fetch
   */
  async texts(project, ctx, { itemIds } = {}) {
    const wanted = itemIds ? new Set(itemIds) : null;
    const items = (project.items || []).filter(item => !wanted || wanted.has(item.id));
    // One slot per item, in the project's order, filled by a few readers at a time.
    const slots = new Array(items.length);
    let next = 0;
    const read = async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        slots[index] = await this._textOf(project, items[index], ctx);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(TEXT_CONCURRENCY, items.length) }, () => read())
    );
    const texts = [];
    const unavailable = [];
    for (const slot of slots) {
      if (slot.text) texts.push(slot.text);
      else unavailable.push(slot.unavailable);
    }
    return { texts, unavailable };
  }

  /** One item as a text, or as the reason it has none. Never throws. */
  async _textOf(project, item, ctx) {
    if (!isUsable(item)) return { unavailable: notReadyEntry(item, ctx?.user) };
    try {
      const { text, truncated, failed = [] } = await getItemText(project, item, ctx);
      return { text: { item, text, truncated: truncated === true, failed } };
    } catch (error) {
      return {
        unavailable: {
          document: item.id,
          // A reader who may not use the item's source is not told its name
          // (`ItemTextService` marks that refusal `unnamed`, and so a link whose
          // original it could not load for a reader without the iFinder grant).
          ...(error?.unnamed === true ? {} : { name: item.name }),
          reason: error instanceof KnowledgeError ? error.code : 'ERROR',
          message: error.message
        }
      };
    }
  }

  /** The cache key of a corpus: its items, by their stored hash where there is one. */
  _indexKey(project, ctx, entries) {
    const fingerprint = hash(
      entries
        .map(
          ({ item, text }) =>
            `${item.id}:${item.text?.sha256 || hash(text)}:${item.storage === 'link' && item.kind.startsWith('ifinder') ? ctx.user?.id || '' : ''}`
        )
        .join('|')
    );
    return `${project.id}:${fingerprint}`;
  }

  /**
   * The usable items of a project with what their index key needs: a stored
   * text with a recorded hash is not read (`text: null`), so one iFinder link
   * among 1,000 web pages does not cost 1,000 decryptions a search. The other
   * items (a link, a text without a hash) are read here.
   *
   * @param {Object} project
   * @param {string[]|undefined} itemIds
   * @param {import('./KnowledgeProvider.js').KnowledgeContext} ctx - The reader: an
   *   item they may not read is listed unavailable without its name
   *   ({@link notReadyEntry}).
   * @returns {Promise<{texts: Array, unavailable: Array}>} As {@link texts}
   */
  async _keyEntries(project, itemIds, ctx) {
    const wanted = itemIds ? new Set(itemIds) : null;
    const items = (project.items || []).filter(item => !wanted || wanted.has(item.id));
    const hashed = item => isUsable(item) && item.storage === 'text' && item.text?.sha256;
    const toRead = items.filter(item => !hashed(item)).map(item => item.id);
    const read = toRead.length
      ? await this.texts(project, ctx, { itemIds: toRead })
      : { texts: [], unavailable: [] };
    const readById = new Map(read.texts.map(entry => [entry.item.id, entry]));
    const texts = items
      .map(item =>
        hashed(item)
          ? { item, text: null, truncated: item.text.truncated === true, failed: [] }
          : readById.get(item.id)
      )
      .filter(Boolean);
    return { texts, unavailable: read.unavailable };
  }

  /**
   * Rank the project's corpus on its search thread (`searchPool.js`). The thread
   * is asked by key first; the texts are loaded (and sent) only when it does not
   * hold the index, so searching a large, unchanged project neither decrypts it
   * again nor copies it.
   *
   * @returns {Promise<{texts: Array, unavailable: Array, key: string, found: Object}>}
   */
  async _rank(project, ctx, itemIds, request) {
    return this._rankEntries(project, ctx, await this._keyEntries(project, itemIds, ctx), request);
  }

  /** {@link _rank} for entries that are gathered already ({@link _keyEntries}). */
  async _rankEntries(project, ctx, entries, request) {
    const limits = indexCacheLimits();
    const warmKey = this._indexKey(project, ctx, entries.texts);
    let found = await searchProjectIndex(project.id, { ...request, key: warmKey, limits });
    if (!found.miss) {
      countIndexCacheHit();
      return { ...entries, key: warmKey, found };
    }
    // The stored texts now, beside those read for the key: a stored text that
    // cannot be read is unavailable, and the key is that of the rest.
    const missing = entries.texts.filter(entry => entry.text === null).map(({ item }) => item.id);
    const loaded = missing.length
      ? await this.texts(project, ctx, { itemIds: missing })
      : { texts: [], unavailable: [] };
    const loadedById = new Map(loaded.texts.map(entry => [entry.item.id, entry]));
    const texts = entries.texts
      .map(entry => (entry.text === null ? loadedById.get(entry.item.id) : entry))
      .filter(Boolean);
    const unavailable = [...entries.unavailable, ...loaded.unavailable];
    const key = this._indexKey(project, ctx, texts);
    if (key !== warmKey) found = await searchProjectIndex(project.id, { ...request, key, limits });
    if (found.miss) {
      found = await searchProjectIndex(project.id, {
        ...request,
        key,
        limits,
        docs: texts.map(({ item, text }) => ({ id: item.id, name: item.name, text }))
      });
    }
    if (found.buildSeconds === null) countIndexCacheHit();
    else {
      countIndexCacheMiss();
      countIndexBuild(found.buildSeconds);
      // Only drops made to fit the limits count; `evictProjectIndex` is an
      // invalidation after a change, not cache pressure.
      countIndexCacheEvictions(found.evicted);
    }
    return { texts, unavailable, key, found };
  }

  _assertWritable(project) {
    if (this.readOnly) {
      throw new KnowledgeError('NOT_SUPPORTED', 'This project is read-only', {
        projectId: project?.id
      });
    }
  }

  /**
   * The project's items as `KnowledgeDoc`s (`knowledge_list`), usable ones
   * first. An item the reader may not read for lack of the iFinder grant is
   * listed without its name, title, description or URL
   * ({@link withheldDocOf}): its name is the adder's and can be search terms
   * or a document title. So is a link, which is named after its original,
   * when its original is such an item or cannot be loaded for that reader
   * (`mayNameItem`: the link does not record its original's kind, so it
   * fails closed).
   *
   * @param {Object} project
   * @param {{user?: Object}} [ctx]
   * @param {{cursor?: string|null, limit?: number}} [options]
   * @returns {Promise<{items: Object[], nextCursor: string|null}>}
   */
  async list(project, ctx, { cursor = null, limit = 100 } = {}) {
    // Sorted by the name the reader is shown: sorting by a withheld item's own
    // name would tell its place among the others, and so its name.
    // Each source project of the links is read once (`mayNameItems`).
    const named = await mayNameItems(project, project.items || [], ctx?.user);
    const items = (project.items || [])
      .map((item, index) => ({
        usable: isUsable(item),
        doc: named[index] ? docOf(project, item) : withheldDocOf(project, item)
      }))
      .sort(
        (a, b) =>
          Number(b.usable) - Number(a.usable) ||
          String(a.doc.name).localeCompare(String(b.doc.name))
      )
      .map(entry => entry.doc);
    const start = cursor ? Math.max(0, Number(cursor) || 0) : 0;
    const page = items.slice(start, start + limit);
    const nextCursor = start + limit < items.length ? String(start + limit) : null;
    return { items: page, nextCursor };
  }

  /**
   * @param {{query: string, limit?: number, itemIds?: string[], docIds?: string[],
   *   budgetChars?: number}} [options] - `itemIds` limits which items are loaded and
   *   indexed (a different index per subset); `docIds` only filters the ranked hits of
   *   the project's one cached index, so a caller that wants "everything but the
   *   pinned documents" does not pay for a second index; `sections` adds each hit's
   *   excerpt `section` and `sectionTokens` (the scope planner's excerpts);
   *   `minRelativeScore` leaves out what scores below that share of the best match
   */
  async search(
    project,
    ctx,
    {
      query,
      limit = 8,
      itemIds,
      docIds,
      budgetChars = RESULT_BUDGET_CHARS,
      sections = false,
      minRelativeScore,
      passages = false,
      context
    } = {}
  ) {
    projectActivityTracker.recordProjectUse(project);
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) throw new KnowledgeError('INVALID_REF', 'A query is needed', { projectId: project.id });
    const { texts, unavailable, found } = await this._rank(project, { ...ctx, query: q }, itemIds, {
      query: q,
      limit,
      budgetChars,
      docIds: docIds ? [...docIds] : undefined,
      sections,
      minRelativeScore,
      passages,
      context
    });
    const byId = new Map(texts.map(({ item }) => [item.id, item]));
    const hits = found.hits.map(hit => ({
      ...hit,
      projectId: project.id,
      name: byId.get(hit.docId)?.name || ''
    }));
    const partial = texts.filter(entry => entry.truncated).map(entry => entry.item.id);
    const missing = texts.filter(entry => entry.failed.length).map(entry => entry.item.id);
    return {
      hits,
      unavailable,
      retrieval: {
        mode: 'search',
        query: q,
        documents: texts.length,
        // Searched as far as their source handed them over, not to the end.
        ...(partial.length ? { truncatedDocuments: partial } : {}),
        // Searched without the documents their source could not fetch.
        ...(missing.length ? { incompleteDocuments: missing } : {}),
        totalSections: found.totalSections,
        totalTokens: found.totalTokens,
        returnedTokens: Math.round(hits.reduce((sum, hit) => sum + hit.chars, 0) / 4)
      }
    };
  }

  /**
   * What each question of a chat finds. The documents are read once, with the
   * reader's rights, however many questions there are; a question that was asked
   * of the same texts before is answered from the cache. The cache key holds the
   * fingerprint of the texts this reader could read just now, so a reader never
   * gets a hit from a document they cannot read.
   *
   * @param {Object} project
   * @param {import('./KnowledgeProvider.js').KnowledgeContext} ctx
   * @param {Array<string|null>} queries
   * @param {{limit: number, docIds: string[], budgetChars: number, sections: boolean,
   *   minRelativeScore: number}} options - As for {@link search}
   * @returns {Promise<Array<Array<Object>|null>>} Hits per query; null where there is none
   */
  async searchMany(project, ctx, queries, options) {
    projectActivityTracker.recordProjectUse(project);
    if (!queries.some(Boolean)) return queries.map(() => null);
    let entries = await this._keyEntries(project, undefined, ctx);
    let key = this._indexKey(project, ctx, entries.texts);
    const names = new Map((project.items || []).map(item => [item.id, item.name]));
    const settings = hash(
      JSON.stringify([
        options.limit,
        options.budgetChars,
        options.sections === true,
        options.minRelativeScore ?? null,
        options.passages === true,
        options.docIds || null
      ])
    );
    const out = [];
    // One after the other: a long chat must not queue all its questions on the
    // search thread at once, and only the first one finds the index missing.
    for (const asked of queries) {
      if (!asked) {
        out.push(null);
        continue;
      }
      const { query, context } = typeof asked === 'string' ? { query: asked } : asked;
      // One encoding for all: a question typed like one with context must not find its hits.
      const said = JSON.stringify([query, ...(context || [])]);
      let hits = excerptCache.get(`${key}:${settings}:${said}`);
      recordExcerptCacheLookup(hits ? 'hit' : 'miss');
      if (!hits) {
        const ranked = await this._rankEntries(project, ctx, entries, {
          ...options,
          query,
          context
        });
        entries = { texts: ranked.texts, unavailable: ranked.unavailable };
        key = ranked.key;
        hits = ranked.found.hits;
        excerptCache.set(`${key}:${settings}:${said}`, hits);
      }
      out.push(
        hits.map(hit => ({ ...hit, projectId: project.id, name: names.get(hit.docId) || '' }))
      );
    }
    return out;
  }

  /**
   * One document, or a section of it, within a budget: `budgetBytes` bounds
   * the text as it serializes into a JSON result (UTF-8, escapes included),
   * `budgetChars` in characters. A document over the budget comes back as
   * its outline (with `focus`, the sections that answer the question and the
   * outline of the rest), and a section read names the id it continues at.
   */
  async read(
    project,
    ctx,
    { itemId },
    { section, focus, budgetChars = RESULT_BUDGET_CHARS, budgetBytes } = {}
  ) {
    projectActivityTracker.recordProjectUse(project);
    const item = (project.items || []).find(entry => entry.id === itemId);
    if (!item)
      throw new KnowledgeError('ITEM_NOT_FOUND', 'Document not found', {
        projectId: project.id,
        itemId
      });
    const { text, truncated, failed = [] } = await getItemText(project, item, ctx);
    const selected = selectContent(text, {
      section,
      focus,
      hint: 'Read a section in full with `section` set to its id.',
      name: item.name,
      ...(Number.isFinite(budgetBytes)
        ? { budgetChars: budgetBytes, measure: serializedBytes }
        : { budgetChars })
    });
    return {
      doc: docOf(project, item),
      text: selected.content,
      // For the sources panel, not for the model: not part of `retrieval`.
      passages: selected.passages || [],
      // The source handed over only the start of the document, or lacks
      // documents it could not fetch: even a `full` read is not the whole of
      // it, and no section reaches the rest.
      retrieval: {
        ...selected.retrieval,
        ...(truncated ? { sourceTruncated: true } : {}),
        ...(failed.length ? { sourceFailed: failed.length } : {})
      }
    };
  }

  async loadAll(project, ctx, { itemIds } = {}) {
    projectActivityTracker.recordProjectUse(project);
    const { texts, unavailable } = await this.texts(project, ctx, { itemIds });
    let tokens = 0;
    const docs = texts.map(({ item, text, truncated, failed }) => {
      // A stored text was counted when it was extracted: that figure belongs to
      // exactly this text, so it is neither hashed nor tokenized again.
      const counted = item.storage === 'text' ? item.text?.tokens : undefined;
      const itemTokens = Number.isFinite(counted) ? counted : getContentStats(text).tokens;
      tokens += itemTokens;
      return {
        doc: docOf(project, item),
        text,
        tokens: itemTokens,
        ...(truncated ? { truncated: true, sourceTruncated: true } : {}),
        ...(failed.length ? { sourceFailed: failed.length } : {})
      };
    });
    return { docs, unavailable, tokens };
  }

  /**
   * Store a text as a document of the project.
   *
   * @param {Object} project
   * @param {import('./KnowledgeProvider.js').KnowledgeContext} ctx
   * @param {{name: string, text: string, contentType?: string, pinned?: boolean,
   *   wait?: boolean, authorize?: (project: Object) => boolean}} input - `wait: false`
   *   returns the `pending` document at once; omitted, the text is stored inline as
   *   before. `authorize` is checked again on the current project under the
   *   repository's lock, so a writer who lost the right since the caller's
   *   check cannot add the document (`PROJECT_ACCESS_CHANGED`).
   * @returns {Promise<import('./KnowledgeProvider.js').KnowledgeDoc>}
   */
  async put(
    project,
    ctx,
    { name, text, contentType = 'text/markdown', pinned = false, wait, authorize }
  ) {
    this._assertWritable(project);
    const service = getProjectService();
    const { item } = await service.addItem(
      project.id,
      { kind: 'upload', ref: { contentType }, name, text, pinned },
      { user: ctx.user, authorize, origin: 'written', run: ctx.run || null, wait }
    );
    evictProjectIndex(project.id);
    return docOf(project, item);
  }

  async remove(project, ctx, { itemId }) {
    this._assertWritable(project);
    const service = getProjectService();
    await service.removeItem(project.id, itemId, { user: ctx.user });
    evictProjectIndex(project.id);
    return true;
  }
}

export default LocalKnowledgeProvider;
