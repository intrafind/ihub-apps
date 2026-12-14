// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import SourceHandler from './SourceHandler.js';
import iFinder from '../tools/iFinder.js';
import { resolveBrowserProfile } from '../services/integrations/ifinder/browserProfile.js';
import { getProfileConfig } from '../services/integrations/ifinder/profileConfig.js';
import { addedFacetsFor, facetIdsOf } from '../services/integrations/ifinder/addedFields.js';
import {
  compileSearchFilters,
  compileSort,
  resolveSearchFilters
} from '../services/integrations/ifinder/filterCompiler.js';

/** What a document's text is cut to when the item names no length (the source schema default). */
export const DEFAULT_MAX_LENGTH = 10000;

/** How many documents a search reads when the item names no count. */
export const DEFAULT_MAX_RESULTS = 10;

/**
 * Where a saved search's stored filters sit in the item, for the issues of a
 * filter that no longer fits its profile.
 */
const STORED_FILTERS_PATH = Object.freeze(['ref', 'filters']);

/**
 * Whether a saved search carries filters to compile.
 *
 * @param {unknown} filters
 * @returns {boolean}
 */
function hasFilters(filters) {
  return Array.isArray(filters) && filters.length > 0;
}

/**
 * The error of a saved search whose stored filters no longer fit the search
 * profile it is read in (a facet the profile dropped, a value it can no longer
 * take): code `INVALID_REF`, which a reader reports as a broken item, never as
 * iFinder's failure. The message and the issues name no value (C37).
 *
 * @param {Array<Object>} issues - `resolveSearchFilters` issues: path and code, no value.
 * @returns {Error}
 */
function storedFiltersError(issues) {
  const error = new Error('The filters of this saved iFinder search no longer fit its profile');
  error.code = 'INVALID_REF';
  error.issues = issues.map(({ path, code }) => ({ path, code }));
  return error;
}

/**
 * The first non-empty value of a field iFinder returned with several values
 * (a document with two titles), or the value itself when it is not a list.
 *
 * @param {*} value
 * @returns {*} `undefined` for a list without a non-empty value.
 */
function firstValue(value) {
  if (!Array.isArray(value)) return value;
  return value.find(entry => entry !== null && entry !== undefined && String(entry).trim() !== '');
}

/**
 * An error of this handler around one of the iFinder layer: a message of ours
 * (no search terms) with the original as `cause`, and its `status`, `kind`,
 * `code` and `retryAfterMs` copied, so a reader classifies the failure by its
 * facts (`IFinderError.knowledgeCodeOf`), never by the text (plan 4.4, C8).
 *
 * @param {string} message - What failed; must not hold the query.
 * @param {unknown} cause
 * @returns {Error}
 */
export function wrapIFinderError(message, cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  if (cause && typeof cause === 'object') {
    if (Number.isInteger(cause.status)) error.status = cause.status;
    if (typeof cause.kind === 'string') error.kind = cause.kind;
    if (typeof cause.code === 'string') error.code = cause.code;
    if (Number.isFinite(cause.retryAfterMs)) error.retryAfterMs = cause.retryAfterMs;
  }
  return error;
}

/**
 * iFinder Source Handler
 *
 * Loads content from iFinder document management system using the existing
 * iFinder tool integration. Supports searching and retrieving documents
 * with user authentication and caching.
 */
class IFinderHandler extends SourceHandler {
  constructor(config = {}) {
    super(config);
    // Longer TTL for document content since it changes less frequently
    this.cacheConfig = { ttl: 7200, strategy: 'static', ...config.caching };
  }

  /**
   * The search a saved search runs, decided for the reader before every read
   * and before the cache is asked (security controls C37, C38, K8):
   *
   * - **With stored filters**, the profile is the reader's own: the one the
   *   item names, or the reader's default, and only one of the reader's list
   *   (`resolveBrowserProfile`, as the browser's search E3), else
   *   `INTEGRATION_SCOPE_NOT_ALLOWED` and no search. The filters are then
   *   compiled against that profile's facets (`getProfileConfig`, the same
   *   facets E3 judges a request by, fallback set included) and the fields of
   *   its "+ Add filter" list (`addedFields.js`, plan S14) by the same
   *   compiler as E3, never taken as stored strings. A filter that no longer
   *   fits throws `INVALID_REF`; while iFinder cannot tell the profile's
   *   facets (`fallbackReason: 'unavailable'`) or its field list, such a
   *   filter is a failed read instead, since the profile may still take it.
   * - **Without filters** the read is what it always was: the tool's profile
   *   rule (`resolveToolSearchProfile`) runs inside the search itself.
   * - **The sort** is compiled as E3 compiles it; none is iFinder's relevance.
   *
   * The profile list and the configuration are cached per user for minutes
   * (`iFinderSearchProfiles`), so this costs no iFinder request on most reads.
   *
   * @param {Object} params
   * @param {Array<Object>} [params.filters] - The item's stored `ref.filters`.
   * @param {string} [params.sort] - The item's stored `ref.sort`.
   * @param {string} [params.searchProfile] - The item's `ref.searchProfile`.
   * @param {Object} params.user - The reader.
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{searchProfile?: string, filter: string[], sort: string[]}>} What
   *   `iFinder.search` is called with: `searchProfile` only when filters fixed it.
   * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` for a profile the reader may not use.
   * @throws {Error} `code: 'INVALID_REF'` for stored filters that no longer fit the profile.
   *
   * @example
   * await handler.resolveQueryScope({
   *   filters: [{ facet: 'application.keyword', values: ['PDF'] }],
   *   sort: '-modificationDate', searchProfile: 'contracts', user
   * });
   * // { searchProfile: 'contracts', filter: ['(application.keyword:"PDF")'],
   * //   sort: ['modificationDate:desc'] }
   */
  async resolveQueryScope({ filters, sort, searchProfile, user, signal }) {
    const sortParams = compileSort(sort, { path: ['ref', 'sort'] });
    if (!hasFilters(filters)) return { filter: [], sort: sortParams };
    const { profile, listing } = await resolveBrowserProfile({
      user,
      requested: searchProfile || undefined,
      signal
    });
    const config = await getProfileConfig({
      user,
      profile,
      listing,
      signal,
      // Read on every read of the item: a fallback is counted where the
      // browser shows it (E2), not once per read.
      countFallback: false
    });
    // A filter may name a field of the profile's "+ Add filter" list (S14), as in E3.
    const { addedFacets, catalogKnown } = await addedFacetsFor({
      user,
      config,
      listing,
      ids: facetIdsOf(filters),
      signal
    });
    const options = { facets: config.facets, addedFacets, path: STORED_FILTERS_PATH };
    const { issues } = resolveSearchFilters(filters, options);
    if (issues.length > 0) {
      if (config.fallbackReason === 'unavailable' || !catalogKnown) {
        throw new Error('iFinder could not tell the facets of the search profile');
      }
      throw storedFiltersError(issues);
    }
    return {
      searchProfile: profile.id,
      filter: compileSearchFilters(filters, options),
      sort: sortParams
    };
  }

  /**
   * The cached content, with a saved search's profile and filters decided for
   * the reader first ({@link resolveQueryScope}): a cached answer is never
   * served to a reader who may no longer use the profile, and the key holds
   * the compiled filters, so a filter that compiles differently after a
   * profile change is a new entry.
   *
   * @param {Object} sourceConfig - As {@link loadContent}.
   * @returns {Promise<Object>}
   */
  async getCachedContent(sourceConfig) {
    if (!sourceConfig || sourceConfig.documentId || !sourceConfig.query || !sourceConfig.user) {
      return super.getCachedContent(sourceConfig);
    }
    const scope = await this.resolveQueryScope(sourceConfig);
    return super.getCachedContent({ ...sourceConfig, scope });
  }

  /**
   * Load content from iFinder
   *
   * Connection settings come from the central iFinder integration (platform
   * config); the source config only selects documents. Two modes:
   * - documentId: load exactly that document
   * - query: search and load the top `maxResults` matching documents, with a
   *   saved search's stored `filters` and `sort` compiled for the reader
   *   ({@link resolveQueryScope}; `scope` when the caller resolved it already)
   *
   * @param {Object} sourceConfig - { documentId?: string, query?: string, searchProfile?: string,
   *   maxResults?: number, maxLength?: number, filters?: Array<Object>, sort?: string,
   *   scope?: Object, user: Object, chatId: string }
   * @returns {Promise<Object>} - { content: string, metadata: Object }
   */
  async loadContent(sourceConfig) {
    const {
      documentId,
      query,
      searchProfile,
      user,
      chatId,
      maxLength = DEFAULT_MAX_LENGTH,
      maxResults = DEFAULT_MAX_RESULTS,
      filters,
      sort
    } = sourceConfig;

    if (!user) {
      throw new Error('IFinderHandler requires authenticated user in sourceConfig');
    }

    if (!chatId) {
      throw new Error('IFinderHandler requires chatId in sourceConfig');
    }

    if (!documentId && !query) {
      throw new Error('IFinderHandler requires either documentId or query in sourceConfig');
    }

    try {
      if (documentId) {
        return await this.loadSingleDocument({
          documentId,
          searchProfile,
          user,
          chatId,
          maxLength
        });
      }

      const scope =
        sourceConfig.scope ??
        (await this.resolveQueryScope({ filters, sort, searchProfile, user }));
      return await this.loadDocumentsByQuery({
        query,
        searchProfile: scope.searchProfile ?? searchProfile,
        filter: scope.filter,
        sort: scope.sort,
        user,
        chatId,
        maxLength,
        maxResults
      });
    } catch (error) {
      throw wrapIFinderError(`Error loading from iFinder: ${error.message}`, error);
    }
  }

  /**
   * Load one specific document with its metadata
   * @param {Object} params - { documentId, searchProfile, user, chatId, maxLength }
   * @returns {Promise<Object>} - { content: string, metadata: Object }
   */
  async loadSingleDocument({ documentId, searchProfile, user, chatId, maxLength }) {
    const contentResult = await iFinder.getContent({
      documentId,
      chatId,
      user,
      searchProfile,
      maxLength
    });

    const metadataResult = await iFinder.getMetadata({
      documentId,
      chatId,
      user,
      searchProfile
    });

    return {
      content: contentResult.content,
      metadata: {
        type: 'ifinder',
        documentId,
        // The id is one encoded path segment: ids may hold spaces, `#`, `?` or `/`.
        link: metadataResult.url || `ifinder://document/${encodeURIComponent(documentId)}`,
        title: metadataResult.title,
        filename: firstValue(metadataResult.filename),
        author: metadataResult.author,
        documentType: metadataResult.documentType,
        mimeType: metadataResult.mimeType,
        size: metadataResult.size,
        sizeFormatted: metadataResult.sizeFormatted,
        createdDate: metadataResult.createdDate,
        lastModified: metadataResult.lastModified,
        contentLength: contentResult.contentLength,
        contentLengthFormatted: contentResult.contentLengthFormatted,
        searchProfile: contentResult.searchProfile,
        truncated: contentResult.truncated,
        loadedAt: new Date().toISOString()
      }
    };
  }

  /**
   * Search for documents and load the content of the top matches
   * @param {Object} params - { query, searchProfile, filter, sort, user, chatId, maxLength, maxResults }
   *   `filter` and `sort` are compiled (`resolveQueryScope`): the public API's `filters[]`
   *   and `sort` parameters, never a stored string.
   * @returns {Promise<Object>} - { content: string, metadata: Object }
   */
  async loadDocumentsByQuery({
    query,
    searchProfile,
    filter = [],
    sort = [],
    user,
    chatId,
    maxLength,
    maxResults
  }) {
    const searchResults = await iFinder.search({
      query,
      chatId,
      user,
      maxResults,
      searchProfile,
      // Sent only when there are any: a search without them asks iFinder as before.
      ...(filter.length > 0 ? { filter } : {}),
      ...(sort.length > 0 ? { sort } : {})
    });

    const hits = searchResults.results || [];
    // A search that finds nothing now is not an error and not "gone": the
    // item reads as empty, with `totalFound: 0` (plan S1b, finding K6).
    if (hits.length === 0) {
      return {
        content: '',
        metadata: {
          type: 'ifinder',
          searchQuery: query,
          searchProfile: searchResults.searchProfile,
          totalFound: 0,
          loadedDocuments: 0,
          failedDocuments: [],
          documents: [],
          loadedAt: new Date().toISOString()
        }
      };
    }

    // The messages below reach the logs and the model: they name the search,
    // never its terms.
    const loaded = [];
    const failed = [];
    let firstFailure;
    const concurrency = 3;

    // Load document contents in small batches to avoid overwhelming iFinder
    for (let i = 0; i < hits.length; i += concurrency) {
      const batch = hits.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(async hit => {
          try {
            const contentResult = await iFinder.getContent({
              documentId: hit.id,
              chatId,
              user,
              searchProfile,
              maxLength
            });
            return { hit, contentResult };
          } catch (error) {
            failed.push({ documentId: hit.id, error: error.message });
            if (!firstFailure) firstFailure = error;
            return null;
          }
        })
      );
      loaded.push(...batchResults.filter(Boolean));
    }

    if (loaded.length === 0) {
      // The first failure is the cause: a timeout or a refusal of every
      // document reads as that, not as "gone".
      throw wrapIFinderError(
        `Failed to load the documents of this iFinder search: ${failed.map(f => f.error).join('; ')}`,
        firstFailure
      );
    }

    const content = loaded
      .map(({ hit, contentResult }) => {
        const title = hit.title || contentResult.metadata?.title || hit.id;
        const link = hit.url || hit.deepLink || '';
        const linkAttr = link ? ` link="${this.escapeAttribute(link)}"` : '';
        return `<document id="${this.escapeAttribute(hit.id)}" title="${this.escapeAttribute(title)}"${linkAttr}>\n${contentResult.content}\n</document>`;
      })
      .join('\n\n');

    return {
      content,
      metadata: {
        type: 'ifinder',
        searchQuery: query,
        searchProfile: searchResults.searchProfile,
        totalFound: searchResults.totalFound,
        loadedDocuments: loaded.length,
        failedDocuments: failed,
        documents: loaded.map(({ hit, contentResult }) => ({
          documentId: hit.id,
          title: hit.title,
          author: hit.author,
          mimeType: hit.mimeType,
          size: hit.size,
          lastModified: hit.lastModified,
          link: hit.url || hit.deepLink || `ifinder://document/${encodeURIComponent(hit.id)}`,
          contentLength: contentResult.contentLength,
          truncated: contentResult.truncated || false
        })),
        loadedAt: new Date().toISOString()
      }
    };
  }

  /**
   * Escape a value for use inside a double-quoted XML-style attribute
   * @param {*} value - Value to escape
   * @returns {string} - Escaped string
   */
  escapeAttribute(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  /**
   * A search that found nothing is not cached: 0 hits means "no matches now"
   * (K6), and a document indexed a minute later is found by the next read.
   * @param {Object} data - The result of {@link loadContent}
   * @returns {boolean}
   */
  isCacheable(data) {
    return data?.metadata?.totalFound !== 0;
  }

  /**
   * The cache key of a read: everything that changes what is read, and the
   * reader (K8, control C39).
   *
   * - The selection: the document, or the query with its profile, the number
   *   of documents and, for a saved search, its filters and sort. When the
   *   read was resolved for the reader (`scope`), the compiled filters and the
   *   profile they were compiled for; else the stored ones as they are.
   * - The effective length and count: an item without them reads the
   *   defaults, so it shares the entry of one that names the defaults.
   * - The reader's **id**, never the e-mail: two accounts with one e-mail
   *   (a local admin and an OIDC user) have their own rights in iFinder.
   *
   * @param {Object} sourceConfig - Configuration specific to this source
   * @returns {string} - Cache key
   */
  getCacheKey(sourceConfig) {
    const {
      documentId,
      query,
      searchProfile,
      maxResults = DEFAULT_MAX_RESULTS,
      maxLength = DEFAULT_MAX_LENGTH,
      filters,
      sort,
      scope,
      user
    } = sourceConfig;

    const userKey = user ? user.id || user.email || 'anonymous' : 'anonymous';
    if (documentId) {
      return JSON.stringify({ documentId, searchProfile, maxLength, user: userKey });
    }
    return JSON.stringify({
      query,
      searchProfile: scope?.searchProfile ?? searchProfile,
      maxResults,
      maxLength,
      filters: scope ? scope.filter : (filters ?? []),
      sort: scope ? scope.sort : (sort ?? null),
      user: userKey
    });
  }

  /**
   * Get handler type identifier
   */
  getType() {
    return 'ifinder';
  }

  /**
   * Validate iFinder source configuration
   *
   * Only static configuration is validated here — the runtime context
   * (user, chatId) is injected later by the SourceManager and enforced in
   * loadContent, so requiring it here would reject every stored source.
   *
   * @param {Object} sourceConfig - Configuration to validate
   * @returns {boolean} - True if valid
   */
  validateConfig(sourceConfig) {
    if (!sourceConfig || typeof sourceConfig !== 'object') {
      return false;
    }

    const { documentId, query } = sourceConfig;

    const hasDocumentId = typeof documentId === 'string' && documentId.trim() !== '';
    const hasQuery = typeof query === 'string' && query.trim() !== '';

    // Must have either documentId or query
    return hasDocumentId || hasQuery;
  }

  /**
   * Batch load multiple documents
   * @param {Array} documentIds - Array of document IDs
   * @param {Object} options - Batch options with user and chatId
   * @returns {Promise<Array>} - Array of document content results
   */
  async batchLoadDocuments(documentIds, options = {}) {
    const { user, chatId, searchProfile, concurrency = 3, failureMode = 'continue' } = options;
    const results = [];

    if (!user || !chatId) {
      throw new Error('batchLoadDocuments requires user and chatId in options');
    }

    // Process documents in batches to avoid overwhelming iFinder
    for (let i = 0; i < documentIds.length; i += concurrency) {
      const batch = documentIds.slice(i, i + concurrency);
      const promises = batch.map(async documentId => {
        try {
          return await this.getCachedContent({
            documentId,
            user,
            chatId,
            searchProfile
          });
        } catch (error) {
          if (failureMode === 'stop') {
            throw error;
          }
          return {
            content: '',
            metadata: {
              type: 'ifinder',
              documentId,
              link: `ifinder://document/${encodeURIComponent(documentId)}`, // Provide link even on error
              error: error.message,
              loadedAt: new Date().toISOString()
            }
          };
        }
      });

      const batchResults = await Promise.all(promises);
      results.push(...batchResults);
    }

    return results;
  }
}

export default IFinderHandler;
