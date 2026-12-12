// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import SourceHandler from './SourceHandler.js';
import iFinder from '../tools/iFinder.js';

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
   * Load content from iFinder
   *
   * Connection settings come from the central iFinder integration (platform
   * config); the source config only selects documents. Two modes:
   * - documentId: load exactly that document
   * - query: search and load the top `maxResults` matching documents
   *
   * @param {Object} sourceConfig - { documentId?: string, query?: string, searchProfile?: string, maxResults?: number, maxLength?: number, user: Object, chatId: string }
   * @returns {Promise<Object>} - { content: string, metadata: Object }
   */
  async loadContent(sourceConfig) {
    const {
      documentId,
      query,
      searchProfile,
      user,
      chatId,
      maxLength = 10000, // matches the source schema default
      maxResults = 10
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

      return await this.loadDocumentsByQuery({
        query,
        searchProfile,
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
   * @param {Object} params - { query, searchProfile, user, chatId, maxLength, maxResults }
   * @returns {Promise<Object>} - { content: string, metadata: Object }
   */
  async loadDocumentsByQuery({ query, searchProfile, user, chatId, maxLength, maxResults }) {
    const searchResults = await iFinder.search({
      query,
      chatId,
      user,
      maxResults,
      searchProfile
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
   * Enhanced cache key that includes user context
   * @param {Object} sourceConfig - Configuration specific to this source
   * @returns {string} - Cache key
   */
  getCacheKey(sourceConfig) {
    const { documentId, query, searchProfile, maxResults, maxLength, user } = sourceConfig;

    // Create user-specific cache key to avoid permission issues
    const userKey = user ? user.email || user.id : 'anonymous';

    return JSON.stringify({
      documentId,
      query,
      searchProfile,
      maxResults,
      maxLength,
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
   * Search for documents in iFinder
   * @param {Object} searchConfig - { query: string, user: Object, chatId: string, maxResults?: number, searchProfile?: string, signal?: AbortSignal, progress?: boolean }
   *   `signal` aborts the search (the client went away, a deadline); `progress: false` emits no
   *   progress event (an interactive call has no run to report to).
   * @throws {Error} with the `status`, `kind` and `code` of the iFinder failure copied ({@link wrapIFinderError})
   * @returns {Promise<Array>} - Array of document metadata
   */
  async searchDocuments(searchConfig) {
    const {
      query,
      user,
      chatId,
      maxResults = 10,
      searchProfile,
      returnFields,
      signal,
      progress
    } = searchConfig;

    if (!this.validateSearchConfig(searchConfig)) {
      throw new Error('Invalid search configuration for iFinder');
    }

    try {
      const searchResults = await iFinder.search({
        query,
        chatId,
        user,
        maxResults,
        searchProfile,
        returnFields,
        ...(signal ? { signal } : {}),
        ...(progress === false ? { progress: false } : {})
      });

      // The fields the project item picker shows and names an item after are
      // one value each: iFinder keeps a field with several values as a list.
      return searchResults.results.map(result => ({
        documentId: result.id,
        title: firstValue(result.title),
        author: result.author,
        documentType: firstValue(result.documentType),
        mimeType: firstValue(result.mimeType),
        createdDate: result.createdDate,
        lastModified: result.lastModified,
        score: result.score,
        teasers: result.teasers,
        filename: firstValue(result.filename),
        url: firstValue(result.url),
        size: result.size
      }));
    } catch (error) {
      throw wrapIFinderError(`Error searching iFinder: ${error.message}`, error);
    }
  }

  /**
   * Validate search configuration
   * @param {Object} searchConfig - Search configuration to validate
   * @returns {boolean} - True if valid
   */
  validateSearchConfig(searchConfig) {
    if (!searchConfig || typeof searchConfig !== 'object') {
      return false;
    }

    const { query, user, chatId } = searchConfig;

    if (!query || typeof query !== 'string' || query.trim() === '') {
      return false;
    }

    if (!user || typeof user !== 'object' || (user.id && user.id === 'anonymous')) {
      return false;
    }

    if (!chatId || typeof chatId !== 'string') {
      return false;
    }

    return true;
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
