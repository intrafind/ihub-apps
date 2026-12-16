// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { emitToolProgress } from '../loop/RunStream.js';
import config from '../../config.js';
import { throttledFetch } from '../../requestThrottler.js';
import iFinderTokenProvider from './iFinderTokenProvider.js';
import iFinderSearchProfiles from './iFinderSearchProfiles.js';
import { isValidId } from '../../utils/pathSecurity.js';
import configCache from '../../configCache.js';
import { getIFinderConfig, hasConfigOverride } from './ifinderConfig.js';
import authDebugService from '../../utils/authDebugService.js';
import logger from '../../utils/logger.js';
import { withRetrievalSpan } from '../../telemetry/traces.js';
import { networkErrorClass } from '../../telemetry/networkErrors.js';
import { ifinderDocumentIdQuery, isIFinderDocumentId } from '../../utils/ifinderDocumentId.js';
import {
  IFinderError,
  fromFailure,
  fromResponse,
  isTransientFailure
} from './ifinder/IFinderError.js';
import { defaultProfileFor, fixedDefaultProfile, isAllowed } from './ifinder/defaultCandidates.js';

/**
 * What a caller that passed something other than a document id needs to hear.
 *
 * `documentId` reaches `getContent` / `getMetadata` from model tool calls, and
 * a model that no longer has the id of a document it listed earlier tends to
 * pass the title, the file name or the deep link instead. A bare "not found"
 * reads as a missing document; this says what to pass and how to get it.
 */
export const DOCUMENT_ID_HINT =
  '`documentId` must be the `id` field of an iFinder_search hit — never a title, file name or link. ' +
  'When only the title is known, search for the document first (e.g. query `title:"…"`) and pass the `id` of the hit whose deepLink matches.';

/** Shorten a caller-supplied value for an error message. */
function quoteForError(value) {
  const text = String(value);
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/**
 * Whether a value can be a document id at all. Ids follow the one iFinder id
 * rule (`utils/ifinderDocumentId.js`: 1 to 1024 characters, not spaces only,
 * no control, line-separator or format characters or lone surrogates, not `.`
 * or `..`); a URL scheme means the
 * caller passed a link, and the request would only produce a 404 after a
 * round trip. A title passes (ids may hold spaces): iFinder answers it with a
 * 404, which carries the same hint.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function looksLikeDocumentId(value) {
  return isIFinderDocumentId(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

/**
 * One request to iFinder through the throttler (and so through `httpFetch`,
 * the proxy and the SSL whitelist). A request that gets no answer is thrown as
 * an {@link IFinderError} (`timeout`, `aborted`, `network`, `tls`).
 *
 * @param {string} operation - The operation, for the error.
 * @param {string} bucket - The throttle bucket.
 * @param {string} url
 * @param {Object} options - fetch options; `signal` is the caller's.
 * @returns {Promise<Object>} the response
 */
async function fetchIFinder(operation, bucket, url, options) {
  try {
    return await throttledFetch(bucket, url, options);
  } catch (error) {
    throw fromFailure(operation, error, options?.signal);
  }
}

/**
 * The JSON body of a 2xx answer. A body that cannot be read is an
 * {@link IFinderError} of kind `shape`; a body cut off by the deadline or the
 * caller is `timeout` or `aborted`.
 *
 * @param {string} operation
 * @param {Object} response
 * @param {AbortSignal} [signal] - The caller's signal.
 * @returns {Promise<unknown>}
 */
async function readJson(operation, response, signal) {
  try {
    return await response.json();
  } catch (error) {
    throw fromFailure(operation, error, signal);
  }
}

/**
 * Read and drop the body of a failed response, so the connection can be
 * reused. The body is never logged or returned: iFinder's response body can
 * echo the search terms (a query syntax error quotes the query).
 *
 * @param {Object} response - A fetch response.
 */
async function discardBody(response) {
  try {
    await response.text();
  } catch {
    // Nothing to free.
  }
}

/**
 * An error about the document a caller asked for, with the HTTP status and the
 * registry code (`shared/apiErrors.js`) it stands for set where it is thrown.
 * Callers branch on `status` (`connectors/ifinder/files.js`, `fileSources.js`),
 * never on the message: the message names the document, and an id such as
 * `report not found` or `q3 timeout memo` must not change what it stands for.
 *
 * @param {string} message - For the caller who asked; may name the id.
 * @param {number} status - 400, 403, 404 or 413.
 * @returns {Error} with `status` and `code` set
 */
function documentError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.code =
    { 400: 'BAD_REQUEST', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 413: 'PAYLOAD_TOO_LARGE' }[status] ||
    'INTERNAL_ERROR';
  return error;
}

/**
 * The `Authorization` header for a user's iFinder call. A failure of the token
 * step is marked `authenticationFailed`, so `_handleError` tells it from a
 * failure of the call by where it came from, not by its text. A failure with a
 * code of its own (`IFINDER_AUTH_ERROR_CODES`: sign in again, sign in through
 * another provider, a configuration gap) keeps its message, which says what
 * to do.
 *
 * @param {Object} user
 * @returns {Promise<string>}
 */
async function authorizationHeaderFor(user) {
  try {
    return await iFinderTokenProvider.getAuthorizationHeader(user);
  } catch (error) {
    if (error && typeof error === 'object' && typeof error.code !== 'string') {
      try {
        error.authenticationFailed = true;
      } catch {
        // A frozen error is reported as an ordinary failure.
      }
    }
    throw error;
  }
}

/**
 * What a log line may say about a failed iFinder call: its HTTP status, its
 * code and its kind (`IFinderError`). Never the message, which can name the
 * document ("Document not found: <id>") or, from older paths, the request URL.
 *
 * @param {unknown} error
 * @returns {{status?: number, code?: string, kind?: string, errorType: string}}
 */
function errorFacts(error) {
  return {
    ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    ...(typeof error?.kind === 'string' ? { kind: error.kind } : {}),
    errorType: typeof error?.name === 'string' ? error.name : 'Error'
  };
}

/**
 * Whether a failed call ran out of time: a deadline that aborted it
 * (`TimeoutError`) or a socket timeout, as the outbound metrics class it
 * (`telemetry/networkErrors.js`). Never read from the message.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isTimeout(error) {
  return networkErrorClass(error).type === 'timeout';
}

/**
 * Log a failed iFinder call by its facts ({@link errorFacts}). A caller that
 * went away is not a failure: it is logged at debug, never as an error
 * (plan 4.4, "Client went away").
 *
 * @param {string} message
 * @param {string} operation
 * @param {unknown} error
 */
function logFailure(message, operation, error) {
  const level = error instanceof IFinderError && error.kind === 'aborted' ? 'debug' : 'error';
  logger[level](message, { component: 'IFinderService', operation, ...errorFacts(error) });
}

/**
 * Whether a facet entry's `value` is one a strict reading keeps: a string or a
 * finite number, as the project browser's E3 accepts in a search's facet
 * block (`hitView.js` `toFacetValueView`, which then judges the text).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isFacetValue(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

/**
 * Fields `getMetadata` asks for when the caller does not project its own.
 * Enough to answer "who wrote it, when, where is it, how do I open it"
 * without a content fetch; `id` is what follow-up calls pass.
 */
export const DEFAULT_METADATA_FIELDS = Object.freeze([
  'id',
  'title',
  'creators',
  'owners',
  'language',
  'accessInfo.*',
  'mediaType',
  'sourceType',
  'file.*',
  'sourceLocations.*',
  'navigationTree',
  'creationDate',
  'modificationDate',
  'indexingDate',
  'application',
  'contentLength',
  'sourceName',
  'url'
]);

/**
 * Whether the answer of iFinder's document API (`GET …/docs/{docId}`) is the
 * document asked for: it names exactly that id, as a value or as a list of one.
 * iFinder names the id in every answer (the OpenAPI `Document` schema requires
 * it; `DocumentController.convertDocumentToNewApi` sets it on 6.7, 6.8, 6.9 and
 * main). An answer that names no id, or another one, is not taken: up to 6.9
 * the API splices the id into its query unescaped, so it can answer with
 * another document (see `getContent`).
 *
 * @param {Object} document - `data.document` of the answer.
 * @param {string} documentId - The id asked for.
 * @returns {boolean}
 */
export function answerIsDocument(document, documentId) {
  const named = document?.id;
  const value = Array.isArray(named) && named.length === 1 ? named[0] : named;
  return (typeof value === 'string' || typeof value === 'number') && String(value) === documentId;
}

/**
 * Whether a hit of the document link search is the document asked for. A hit
 * that names its id (`id`, or `document.id`; a value or a list of values) must
 * name the requested one. A hit that names no id is taken as the answer to the
 * `_id:"…"` query (older iFinder answers carry none).
 *
 * @param {Object} hit - One result of `internal-api/v2/search`.
 * @param {string} documentId - The id asked for.
 * @returns {boolean}
 */
export function hitIsDocument(hit, documentId) {
  const named = hit?.id ?? hit?.document?.id;
  if (named === undefined || named === null) return true;
  const ids = (Array.isArray(named) ? named : [named]).filter(
    value => typeof value === 'string' || typeof value === 'number'
  );
  if (ids.length === 0) return true;
  return ids.some(value => String(value) === documentId);
}

/**
 * Unified iFinder Service Class
 * Provides search, content retrieval, metadata fetching and the download link lookup
 * for the iFinder document management system.
 */

class IFinderService {
  constructor() {
    this.platform = null;
    this.config = null;
  }

  /**
   * Reset cached config so it will be reloaded on next access
   */
  resetConfig() {
    this.config = null;
    this.platform = null;
  }

  /**
   * Get iFinder API configuration
   * @returns {Object} iFinder API configuration
   */
  getConfig() {
    // A draft under test (the wizard) is never cached.
    if (hasConfigOverride()) return getIFinderConfig();
    if (!this.config) this.config = getIFinderConfig();
    return this.config;
  }

  /**
   * The search profile a call that names none searches: the user's default in
   * iHub's order (`ifinder/defaultCandidates.js`).
   *
   * The user's profile list is read through the same cached loader the picker
   * uses (`iFinderSearchProfiles.getUserSearchProfiles`): a cold cache costs one
   * read, which concurrent callers share and which stays cached for its TTL; a
   * warm cache costs none. So a call without a profile (a project's title
   * lookup, a workflow node or scheduled task without one, a download without a
   * scope) picks the same profile on every run, whether or not the user opened
   * the picker before.
   *
   * When the list cannot be read (iFinder down, no `fi_ifinder_allow`, no
   * iFinder token), and for an anonymous caller, the order runs without it
   * (the installation's `defaultSearchProfile`, or the app's default when
   * offered). A 5xx, timeout or network failure is remembered for
   * `TRANSIENT_FAILURE_TTL_MS` (30 s; a 403 for the loader's own 60 s), during
   * which no read is made. It waits at most the list read's own deadline
   * (`timeout`) and throws only when the caller's signal fired (the caller
   * left; no search should follow). A fixed default (the app's pin, users may
   * not change the profile, or a hidden picker) needs no list and reads none.
   *
   * @param {Object} [user]
   * @param {Object} [options]
   * @param {Object|null} [options.app] - the app whose pin and default apply
   * @param {AbortSignal} [options.signal] - the caller's signal; when it fires
   *   the wait ends and the order runs without the list
   * @returns {Promise<string>}
   */
  async defaultSearchProfileFor(user, { app = null, signal } = {}) {
    const cfg = this.getConfig();
    const withoutList = () => defaultProfileFor({ cfg, app, profiles: null });
    if (!user?.id || user.id === 'anonymous' || !cfg.baseUrl || fixedDefaultProfile(cfg, app)) {
      return withoutList();
    }
    const listOf = {
      user,
      baseUrl: cfg.baseUrl,
      application: cfg.searchProfileApplication || undefined
    };
    if (iFinderSearchProfiles.hasTransientFailure(listOf)) return withoutList();
    try {
      const profiles = await iFinderSearchProfiles.getUserSearchProfiles({
        ...listOf,
        timeout: cfg.timeout,
        signal
      });
      return defaultProfileFor({ cfg, app, profiles });
    } catch (error) {
      // The caller went away: nobody waits for a search any more.
      if (signal?.aborted) throw error;
      if (isTransientFailure(error)) iFinderSearchProfiles.rememberTransientFailure(listOf);
      // No profile id and no user on the line (plan 4.8, C21).
      logger.debug('Could not read the search profiles of the user; using the configured default', {
        component: 'IFinderService',
        status: error?.status,
        kind: error?.kind
      });
      return withoutList();
    }
  }

  /**
   * Validate common parameters
   * @param {Object} user - User object
   * @param {string} chatId - Chat ID for tracking
   */
  validateCommon(user, chatId) {
    if (!user || user.id === 'anonymous') {
      throw new Error('iFinder access requires authenticated user');
    }
    if (!chatId) {
      throw new Error('Chat ID is required for tracking');
    }
  }

  /**
   * Search iFinder inside a retrieval span (`retrieval ifinder`); the HTTP call
   * is its child. See {@link IFinderService#_searchTraced}.
   *
   * @param {Object} params - Search parameters
   * @returns {Promise<Object>} Search results
   */
  async search(params) {
    return withRetrievalSpan(
      'ifinder',
      () => this._searchTraced(params),
      result => result?.results?.length
    );
  }

  /**
   * Search for documents in iFinder
   * @param {Object} params - Search parameters
   * @param {boolean} [params.logDocumentKeys=false] - Log the field names of
   *   the first hit at info (`Metadata raw doc keys`, `Metadata empty keys`):
   *   the diagnostic of `getMetadata`, which sets it. No other caller does.
   * @param {boolean} [params.queryLogging=true] - Whether iFinder writes the search
   *   to its query log. `false` sends `query_logging=disable`; leaving the parameter
   *   out would not do, since iFinder then logs the search.
   * @returns {Object} Search results
   */
  async _searchTraced({
    query,
    chatId,
    user,
    maxResults = 10,
    from = 0,
    searchProfile,
    returnFields = [
      'id',
      'accessInfo.deepLink',
      'accessInfo.download.itemId',
      'accessInfo.download.itemType',
      'accessInfo.download.subItemExtractionPath',
      'accessInfo.lastModifiedDate',
      'accessInfo.source',
      'agentTags',
      'agentType',
      'agentVersion',
      'application',
      'attachment.parent.id',
      'attachment.parent.mediaType',
      'attachment.parent.title',
      'contentHash',
      'contentLength',
      'context',
      'creationDate',
      'creators',
      'file.extension',
      'file.name',
      'file.size',
      'idHash',
      'indexingDate',
      'language',
      'languages',
      'links',
      'mediaType',
      'modificationDate',
      'navigationTree',
      'navigationTreeDepth',
      'owners',
      'significantTerms_hint',
      'sourceLocations.label',
      'sourceLocations.url',
      'sourceName',
      'sourceType',
      'title',
      'url'
    ],
    returnFacets = [
      'sourceType.keyword',
      'application.keyword',
      'navigationTree',
      'creators.keyword',
      'language.keyword',
      'modificationDate'
    ],
    sort,
    filter,
    queryLogging = true,
    logDocumentKeys = false,
    signal,
    progress = true
  }) {
    if (!query) {
      throw new Error('Query parameter is required');
    }
    this.validateCommon(user, chatId);

    const config = this.getConfig();
    const profileId = searchProfile || (await this.defaultSearchProfileFor(user, { signal }));

    // The search terms are content: neither the log nor the progress event
    // carries them, only their length. Nor does the line name the user (an
    // id can be a login or an e-mail address) or the search profile (no
    // profile id on any log line, plan 4.8, control C21).
    logger.debug('Searching in profile', {
      component: 'IFinderService',
      queryLength: String(query).length
    });

    // Track the action. An interactive call (the project picker) has no run
    // to report to: `progress: false` emits nothing (control C9).
    if (progress) {
      emitToolProgress(chatId, {
        phase: 'ifinder_search',
        data: { searchProfile: profileId }
      });
    }

    try {
      // Generate JWT token for the user
      const authHeader = await authorizationHeaderFor(user);

      // Log authentication header with proper masking
      authDebugService.log('iFinder', 'info', 'JWT token generated for search request', {
        userId: user.id,
        userName: user.name,
        userGroups: user.groups,
        authHeader: authHeader
      });

      // Construct search URL with profile ID
      const searchEndpoint = config.endpoints.search.replace(
        '{profileId}',
        encodeURIComponent(profileId)
      );
      const baseUrl = `${config.baseUrl.replace(/\/+$/, '')}${searchEndpoint}`;

      // Build URL query parameters — paging, projection, sorting, logging.
      // The query string itself and filters move to the JSON body below
      // (the GET endpoint doesn't support filters, only POST does).
      // iFinder caps `size` at 100; pagination through larger result sets
      // is the caller's responsibility (vary `from` across calls).
      const params = new URLSearchParams();
      const pageSize = Math.min(Math.max(maxResults, 0), 100);
      params.append('size', pageSize.toString());
      if (from > 0) params.append('from', String(from));

      if (returnFields && returnFields.length > 0) {
        returnFields.forEach(field => params.append('return_fields', field));
      }

      if (returnFacets && returnFacets.length > 0) {
        returnFacets.forEach(facet => params.append('return_facets', facet));
      }

      if (sort && sort.length > 0) {
        sort.forEach(sortCriteria => params.append('sort', sortCriteria));
      }

      // iFinder logs a search whose request leaves `query_logging` out, so a
      // lookup that must stay out of its query log says `disable` explicitly.
      params.append('query_logging', queryLogging ? 'enable' : 'disable');

      // Build request body. iFinder POST search expects:
      //   { "query":   { "query": "<q>",       "query_type": "QueryStringQuery" },
      //     "filters": [{ "query": "field:val", "query_type": "QueryStringQuery" }, …] }
      const requestBody = {
        query: {
          query,
          query_type: 'QueryStringQuery'
        }
      };
      const filterQueries = this._buildFilterQueries(filter);
      if (filterQueries) {
        requestBody.filters = filterQueries;
      }

      const searchUrl = `${baseUrl}?${params.toString()}`;
      logger.debug('Sending search request to profile', {
        component: 'IFinderService',
        filterCount: requestBody.filters?.length || 0
      });
      // Make API request — POST with JSON body so we can apply filters.
      const response = await fetchIFinder('search', 'iFinderSearch', searchUrl, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody),
        timeout: config.timeout,
        signal
      });

      if (!response.ok) {
        await discardBody(response);
        logger.error('Error fetching search results', {
          component: 'IFinderService',
          status: response.status
        });
        throw fromResponse('search', response, 'iFinder search');
      }

      const data = await readJson('search', response, signal);
      // A 2xx body that is no JSON object (`null`, a number) cannot be read
      // as an answer: kind `shape`, not a TypeError further down.
      if (!data || typeof data !== 'object') {
        throw new IFinderError('iFinder search answered with an unreadable body', {
          kind: 'shape',
          operation: 'search'
        });
      }

      // Diagnostic logging for metadata lookups: only when the caller asks
      // (`getMetadata`), not for every `_id:` query (a restore of the
      // project browser, the title and existence checks of project items).
      if (logDocumentKeys && data.results?.length > 0) {
        const rawDoc = data.results[0].document || {};
        const rawKeys = Object.keys(rawDoc);
        const emptyKeys = rawKeys.filter(k => {
          const v = rawDoc[k];
          return v == null || (Array.isArray(v) && v.length === 0);
        });
        logger.info('Metadata raw doc keys', {
          component: 'IFinderService',
          keyCount: rawKeys.length,
          keys: rawKeys
        });
        if (emptyKeys.length > 0) {
          logger.info('Metadata empty keys', {
            component: 'IFinderService',
            emptyKeyCount: emptyKeys.length,
            emptyKeys
          });
        }
      }

      // Process and normalize the results
      const results = {
        query: query,
        searchProfile: profileId,
        metadata: data.metadata || {},
        totalFound: data.metadata?.total_hits || (data.results ? data.results.length : 0),
        took: data.metadata?.took,
        results: [],
        facets: data.facets || null
      };

      // Helper function to get array field values (iFinder returns most fields as arrays)
      const getFieldValue = (doc, fieldName, defaultValue = null) => {
        const value = doc[fieldName];
        if (Array.isArray(value)) {
          return value.length === 1 ? value[0] : value;
        }
        return value || defaultValue;
      };

      // Helper function to get nested dot-notation fields and group them
      const getNestedFields = (doc, prefix) => {
        const nested = {};
        Object.keys(doc).forEach(key => {
          if (key.startsWith(prefix + '.')) {
            const subKey = key.substring(prefix.length + 1);
            nested[subKey] = getFieldValue(doc, key);
          }
        });
        return Object.keys(nested).length > 0 ? nested : null;
      };

      // iFinder returns a different field subset per source, so a fixed hit shape
      // ships mostly nulls. Drop what the deployment has nothing for — an absent
      // key and a null one mean the same to every caller.
      const isEmpty = value =>
        value === null ||
        value === undefined ||
        (Array.isArray(value) && value.length === 0) ||
        (typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(isEmpty));
      const compact = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => !isEmpty(v)));

      // Normalize result format with enhanced field processing
      if (data.results && Array.isArray(data.results)) {
        results.results = data.results.map(hit => {
          const doc = hit.document || {};
          const hitMetadata = hit.metadata || {};

          return compact({
            // Document identification
            id: getFieldValue(doc, 'id'),
            score: hitMetadata.score,

            // Basic document fields (iFinder returns these as arrays)
            title: getFieldValue(doc, 'title'),
            sourceName: getFieldValue(doc, 'sourceName'),
            language: getFieldValue(doc, 'language'),
            mediaType: getFieldValue(doc, 'mediaType'),
            sourceType: getFieldValue(doc, 'sourceType'),
            application: getFieldValue(doc, 'application'),
            contentLength: getFieldValue(doc, 'contentLength'),

            // People, in the field names the index uses ("DOE, John"). These
            // are requested by default and are what a caller filters on next.
            creators: getFieldValue(doc, 'creators'),
            owners: getFieldValue(doc, 'owners'),

            // Timestamps (iFinder format)
            creationDate: getFieldValue(doc, 'creationDate'),
            modificationDate: getFieldValue(doc, 'modificationDate'),
            indexingDate: getFieldValue(doc, 'indexingDate'),

            // Navigation (iFinder returns as array)
            navigationTree: getFieldValue(doc, 'navigationTree', []),

            // Nested objects from dot-notation fields
            accessInfo: getNestedFields(doc, 'accessInfo'),
            file: getNestedFields(doc, 'file'),
            sourceLocations: {
              url: getFieldValue(doc, 'sourceLocations.url', []),
              label: getFieldValue(doc, 'sourceLocations.label', [])
            },

            // Flattened copies of nested fields; callers read these directly
            filename: getFieldValue(doc, 'file.name'),
            size: getFieldValue(doc, 'file.size'),
            sizeFormatted: (() => {
              const bytes = getFieldValue(doc, 'file.size') || getFieldValue(doc, 'contentLength');
              return bytes ? this._formatFileSize(bytes) : null;
            })(),

            url: getFieldValue(doc, 'url'),
            deepLink: getFieldValue(doc, 'accessInfo.deepLink'),
            documentType: getFieldValue(doc, 'documentType'),
            // Read by IFinderHandler (the source loader)
            mimeType: getFieldValue(doc, 'mediaType'),
            content: getFieldValue(doc, 'content'),
            createdDate: getFieldValue(doc, 'createdDate'),
            lastModified:
              getFieldValue(doc, 'lastModified') || getFieldValue(doc, 'modificationDate'),
            author: getFieldValue(doc, 'author'),
            owner: getFieldValue(doc, 'owner'),

            // Document text fields (if available)
            description_texts: getFieldValue(doc, 'description_texts', []),
            summary_texts: getFieldValue(doc, 'summary_texts', []),

            // Search-specific metadata. `score` and `teasers` above are the whole
            // of hit.metadata, and every document field is mapped here, so the
            // response carries no verbatim echo of either.
            teasers: hitMetadata.teasers || []
          });
        });
      }

      logger.info('Search results found', {
        component: 'IFinderService',
        totalFound: results.totalFound,
        took: results.took
      });
      return results;
    } catch (error) {
      logFailure('Search error', 'search', error);
      this._handleError(error);
    }
  }

  /**
   * Fetch document content for LLM processing
   * @param {Object} params - Content fetch parameters
   * @returns {Object} Document content and metadata
   */
  async getContent({
    documentId,
    chatId,
    user,
    searchProfile,
    maxLength = 50000,
    signal,
    progress = true
  }) {
    if (!documentId) {
      throw documentError('Document ID parameter is required', 400);
    }
    if (!looksLikeDocumentId(documentId)) {
      throw documentError(
        `Invalid document ID "${quoteForError(documentId)}". ${DOCUMENT_ID_HINT}`,
        400
      );
    }
    this.validateCommon(user, chatId);

    const config = this.getConfig();
    const profileId = searchProfile || (await this.defaultSearchProfileFor(user, { signal }));

    // Track the action. Not the document id: a progress event goes to every
    // listener of the run's bus, and the id names a document of this user's.
    if (progress) {
      emitToolProgress(chatId, {
        phase: 'ifinder_content',
        data: { searchProfile: profileId }
      });
    }

    try {
      // Generate JWT token for the user
      const authHeader = await authorizationHeaderFor(user);

      // Construct document URL
      const documentEndpoint = config.endpoints.document
        .replace('{profileId}', encodeURIComponent(profileId))
        .replace('{docId}', encodeURIComponent(documentId));
      const documentUrl = `${config.baseUrl.replace(/\/+$/, '')}${documentEndpoint}`;

      // Never the document id, the profile or the user on a log line (plan
      // 4.8): the operation only.
      logger.info('Fetching content for document', {
        component: 'IFinderService',
        operation: 'content'
      });

      // Make API request
      const response = await fetchIFinder('content', 'iFinderContent', documentUrl, {
        method: 'GET',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json'
        },
        timeout: config.timeout + 30000, // Longer timeout for content fetch
        signal
      });

      if (!response.ok) {
        await discardBody(response);
        // The messages below go to the model of the user who asked for this
        // document (the tool result); the status, kind and Retry-After travel
        // with them so nobody has to read the text.
        const typed = fromResponse('content', response, 'iFinder content fetch');
        if (response.status === 404) {
          typed.message = `Document not found: ${documentId}. ${DOCUMENT_ID_HINT}`;
        } else if (response.status === 403) {
          typed.message = `Access denied to document content: ${documentId}`;
        } else if (response.status === 413) {
          typed.message = 'Document content too large. Try reducing maxLength.';
        }
        throw typed;
      }

      const data = await readJson('content', response, signal);
      const doc = data.document || {};
      // The answer must name the document asked for. iFinder's document API up
      // to release 6.9 puts the id into its `_id` query without escaping it
      // (`DocumentController.getRetrievalQuery`), so an id with spaces or query
      // syntax can find another document; its text is never served as this one,
      // and an answer that names no id cannot be told apart from such a one.
      if (!answerIsDocument(doc, documentId)) {
        throw new IFinderError(`Document not found: ${documentId}. ${DOCUMENT_ID_HINT}`, {
          kind: 'http',
          status: 404,
          operation: 'content'
        });
      }
      const apiMetadata = data.metadata || {};
      const content = doc.content || '';

      const result = {
        // API response metadata
        searchProfile: profileId,
        took: apiMetadata.took,

        // Document identification: the id asked for, which the answer names
        documentId,

        // Content information
        content: content,
        contentLength: content.length,
        contentLengthFormatted: this._formatContentLength(content.length),

        // Document metadata
        metadata: {
          title: doc.title,
          documentType: doc.documentType || doc.type,
          mimeType: doc.mimeType,
          language: doc.language,
          size: doc.size,
          author: doc.author || doc.creator,
          createdDate: doc.createdDate || doc.created,
          lastModified: doc.lastModified || doc.modified,
          filename: doc.filename,
          url: doc.url
        }
      };

      // Apply the caller's length cap and report the outcome explicitly.
      // `truncated` is always a boolean and `maxLength` is echoed back, so a
      // caller can branch on the result alone without re-deriving the limit
      // or comparing lengths itself.
      result.maxLength = maxLength;
      result.originalContentLength = content.length;
      result.truncated = false;

      if (result.content.length === 0) {
        logger.warn('No content extracted for document', {
          component: 'IFinderService',
          operation: 'content'
        });
      } else if (result.content.length > maxLength) {
        logger.warn('Content truncated', {
          component: 'IFinderService',
          operation: 'content',
          maxLength
        });
        result.content = result.content.substring(0, maxLength) + '... [Content truncated]';
        result.truncated = true;
      }
      result.returnedContentLength = result.content.length;

      logger.info('Successfully fetched document content', {
        component: 'IFinderService',
        operation: 'content',
        contentLength: result.contentLength
      });
      return result;
    } catch (error) {
      // Not the error itself: a "not found" or "access denied" message names
      // the document. Its status, code and kind are enough to tell what failed.
      // The status iFinder refused the document with travels on the typed
      // error (`IFinderError.status`), so the line names it (403, 404, 413).
      logFailure('Content fetch error', 'content', error);
      this._handleError(error);
    }
  }

  /**
   * Fetch metadata for a specific document using search endpoint
   * @param {Object} params - Metadata fetch parameters
   * @returns {Object} Document metadata
   */
  async getMetadata({
    documentId,
    chatId,
    user,
    searchProfile,
    returnFields = DEFAULT_METADATA_FIELDS,
    signal,
    progress = true
  }) {
    if (!documentId) {
      throw documentError('Document ID parameter is required', 400);
    }

    // Document IDs can arrive from model/tool parameters. The one iFinder id
    // rule refuses control characters, lone surrogates, dot segments and
    // over-long ids before any iFinder call; every other id goes into the
    // query quoted and escaped as iFinder does (`ifinderDocumentIdQuery`), so
    // it cannot leave its phrase.
    if (!isIFinderDocumentId(documentId)) {
      throw documentError(
        `Invalid document ID format "${quoteForError(documentId)}". ${DOCUMENT_ID_HINT}`,
        400
      );
    }

    // The hit's own `id` is always fetched, whatever the caller projected: it
    // is what proves the hit is the requested document rather than a text
    // match on the id string, and it is the value later calls have to pass.
    const fields = Array.isArray(returnFields) ? returnFields : DEFAULT_METADATA_FIELDS;
    const projectedFields =
      fields.includes('id') || fields.includes('*') ? fields : ['id', ...fields];

    // Look the document up by id: `_id:"<escaped id>"`. Loading a document by
    // its id is not a search anyone typed, so it stays out of iFinder's query log.
    const searchResult = await this.search({
      query: ifinderDocumentIdQuery(documentId),
      chatId,
      user,
      maxResults: 1,
      searchProfile,
      returnFields: projectedFields,
      logDocumentKeys: true,
      queryLogging: false,
      signal,
      progress
    });

    // The single hit, if it is the requested document. A hit whose id differs
    // is a different document — the id string matched somewhere else — and is
    // reported as not found rather than returned as if it were the right one.
    const result = searchResult.results?.[0];
    const hitId = result?.id;
    const isOtherDocument =
      (typeof hitId === 'string' || typeof hitId === 'number') && String(hitId) !== documentId;
    if (!result || isOtherDocument) {
      // A 404 by its facts, so a reader classifies it as "gone" without
      // reading the message (which goes to the model of the user who asked).
      throw new IFinderError(`Document not found: ${documentId}. ${DOCUMENT_ID_HINT}`, {
        kind: 'http',
        status: 404,
        operation: 'metadata'
      });
    }

    // Diagnostic logging: which metadata fields survived normalization
    const metaFields = [
      'title',
      'author',
      'sourceName',
      'sourceType',
      'application',
      'mediaType',
      'modificationDate',
      'indexingDate',
      'language',
      'size',
      'filename',
      'deepLink'
    ];
    const present = metaFields.filter(f => result[f] != null && result[f] !== '');
    const missing = metaFields.filter(f => result[f] == null || result[f] === '');
    logger.info('Metadata fields status', {
      component: 'IFinderService',
      operation: 'metadata',
      present,
      missing
    });

    // Add metadata-specific fields and logging
    const metadata = {
      ...result,
      // Ensure we have the document ID
      documentId: result.id || documentId,

      // Add search metadata
      searchProfile: searchResult.searchProfile,
      took: searchResult.took,
      totalFound: searchResult.totalFound,

      // Keep raw data from search result
      rawSearchResult: searchResult
    };

    logger.info('Successfully fetched document metadata', {
      component: 'IFinderService',
      operation: 'metadata',
      took: metadata.took,
      score: metadata.score
    });

    return metadata;
  }

  /**
   * Issue an authenticated request against an iFinder public-API endpoint and
   * return the parsed JSON body.
   *
   * Every discovery call needs the same four things — a user-scoped JWT, an
   * absolute URL built from the configured base, a timeout, and iFinder's
   * RFC-9457 `application/problem+json` error body turned into a readable
   * Error — so they share this instead of each repeating it.
   *
   * @param {Object} params
   * @param {string} params.path     Endpoint path, already interpolated.
   * @param {Object} params.user     Authenticated user (JWT subject).
   * @param {string} [params.label]  Throttle bucket / log label.
   * @param {string} [params.method] HTTP method, default GET.
   * @param {Object} [params.body]   JSON body for POST.
   * @param {AbortSignal} [params.signal]
   * @param {boolean} [params.logFailures=true] - Log a refused request; false
   *   when the caller logs the failure itself, once.
   * @returns {Promise<Object>} Parsed JSON response
   */
  async _apiRequest({
    path,
    user,
    label = 'iFinderApi',
    method = 'GET',
    body,
    signal,
    logFailures = true
  }) {
    const cfg = this.getConfig();
    const url = `${cfg.baseUrl.replace(/\/+$/, '')}${path}`;
    const authHeader = await authorizationHeaderFor(user);

    const headers = { Authorization: authHeader, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetchIFinder(label, label, url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      timeout: cfg.timeout,
      signal
    });

    if (!response.ok) {
      await discardBody(response);
      if (logFailures) {
        logger.error('iFinder API request failed', {
          component: 'IFinderService',
          label,
          status: response.status
        });
      }
      throw fromResponse(label, response, label);
    }

    return readJson(label, response, signal);
  }

  /**
   * Fetch the index field catalog from iFinder.
   *
   * Calls `GET /public-api/retrieval/api/v1/schema-types/{schemaType}/fields`,
   * which reads the live OpenSearch mapping and reports, per field, which name
   * to use for each purpose:
   *
   *   `full_text_search` — the analyzed name to put in a query (`creators`)
   *   `filter`           — the exact-match name (`creators.keyword`)
   *   `aggregation`      — the name valid as a facet id (`creators.keyword`)
   *   `sort`             — the name valid in a `sort` criterion
   *
   * A `null` means the field does not serve that purpose at all — the catalog
   * is therefore the authoritative answer to "does this field need `.keyword`?"
   * for a given deployment, including custom (`cust.*`) fields that no static
   * documentation can list.
   *
   * @param {Object} params
   * @param {Object} params.user
   * @param {string} params.chatId
   * @param {string} [params.schemaType] Schema type to describe. Only `document` exists today.
   * @param {string} [params.filterPrefix] Return only fields whose name starts with this prefix.
   * @param {AbortSignal} [params.signal]
   * @param {boolean} [params.progress=true] - Emit the `ifinder_fields` progress event. An
   *   interactive call (the project browser) has no run to report to: `false` emits nothing.
   * @param {boolean} [params.logFailures=true] - Log a failure here; false when
   *   the caller logs it itself, once (the project browser's field catalog).
   * @returns {Promise<Object>} { schemaType, totalFields, fields, filterable, aggregatable, sortable, fullTextSearchable }
   */
  async getFields({
    user,
    chatId,
    schemaType = 'document',
    filterPrefix,
    signal,
    progress = true,
    logFailures = true
  }) {
    this.validateCommon(user, chatId);

    if (!isValidId(schemaType)) {
      throw new Error('Invalid schema type');
    }

    if (progress) {
      emitToolProgress(chatId, {
        phase: 'ifinder_fields',
        data: { schemaType }
      });
    }

    try {
      const cfg = this.getConfig();
      const path = cfg.endpoints.fields.replace('{schemaType}', encodeURIComponent(schemaType));
      const data = await this._apiRequest({
        path,
        user,
        label: 'iFinderFields',
        signal,
        logFailures
      });

      const raw = data && typeof data === 'object' ? data : {};
      const prefix = typeof filterPrefix === 'string' && filterPrefix ? filterPrefix : null;

      const fields = {};
      for (const [name, descriptor] of Object.entries(raw)) {
        if (prefix && !name.startsWith(prefix)) continue;
        const d = descriptor || {};
        fields[name] = {
          type: d.type ?? null,
          // Name to use in a query string for relevance-ranked matching.
          fullTextSearch: d.full_text_search ?? null,
          // Name to use in a filter / exact match — this is where `.keyword` shows up.
          filter: d.filter ?? null,
          // Name valid as a `returnFacets` entry.
          aggregation: d.aggregation ?? null,
          // Name valid in a `sort` criterion.
          sort: d.sort ?? null
        };
      }

      const pick = key =>
        Object.values(fields)
          .map(f => f[key])
          .filter(Boolean)
          .sort();

      const result = {
        schemaType,
        totalFields: Object.keys(fields).length,
        fields,
        fullTextSearchable: pick('fullTextSearch'),
        filterable: pick('filter'),
        aggregatable: pick('aggregation'),
        sortable: pick('sort')
      };

      logger.info('Fetched iFinder field catalog', {
        component: 'IFinderService',
        schemaType,
        totalFields: result.totalFields
      });

      return result;
    } catch (error) {
      // By its facts only, and a caller that went away is not an error (plan 4.4).
      if (logFailures) logFailure('Field catalog error', 'fields', error);
      this._handleError(error);
    }
  }

  /**
   * Enumerate the values of a single facet.
   *
   * Calls `POST /public-api/retrieval/api/v1/search-profiles/{profileId}/facets/{facetId}/_search`,
   * which returns far more values than the capped facet block riding along with
   * a search response — the way to answer "which sources / authors / languages
   * exist here?" without paging through documents.
   *
   * `facet` must name an *aggregatable* field, which for text fields means the
   * `.keyword` variant (`creators.keyword`, not `creators`). `getFields()`
   * reports the correct name per field in its `aggregation` entry.
   *
   * @param {Object} params
   * @param {string} params.facet          Facet id — an aggregatable field name.
   * @param {Object} params.user
   * @param {string} params.chatId
   * @param {string} [params.query]        Scope query. Defaults to `*` (everything).
   * @param {Array<string>} [params.filter] Filter query strings, ANDed with the query.
   * @param {number} [params.maxValues]    Max values to return (default 50).
   * @param {string} [params.sort]         `count:desc` (default), `value:asc` or `value:desc`.
   * @param {string} [params.searchProfile]
   * @param {AbortSignal} [params.signal]
   * @param {boolean} [params.progress=true] - Emit the `ifinder_facet_values` progress event. An
   *   interactive call (the project browser's E4) has no run to report to: `false` emits nothing.
   * @param {boolean} [params.logFailures=true] - Log a failure here; false when the
   *   caller logs it itself, once (the project browser's E4, through its error middleware).
   * @param {boolean} [params.strict=false] - Read iFinder's answer strictly, as the project
   *   browser's E3 reads the facet block of a search ({@link IFinderService#_strictFacetBlock}):
   *   only the block whose `id` is `facet` (no other block in its place), only entries whose
   *   `value` is a string or a finite number (no `key`, `label`, `'(unknown)'` or bare string in
   *   its place), and `hasMore` only when `has_more` is `true`. The project browser's E4 passes
   *   it, so it never offers a value the user could not pick; the AI tool and the native
   *   connector keep the lenient reading ({@link IFinderService#_normaliseFacets}).
   * @returns {Promise<Object>} { facet, searchProfile, query, totalValues, hasMore, values }.
   *   `hasMore` is iFinder's `has_more`: the endpoint asks the engine for `size + 1`
   *   values and says whether more than `size` came back (iFinder
   *   `publicapi/FacetsController.java:68, 105`), so it is true exactly when the facet has
   *   values beyond those answered.
   */
  async getFacetValues({
    facet,
    user,
    chatId,
    query = '*',
    filter,
    maxValues = 50,
    sort = 'count:desc',
    searchProfile,
    signal,
    progress = true,
    logFailures = true,
    strict = false
  }) {
    if (!facet || typeof facet !== 'string') {
      throw new Error('facet parameter is required');
    }
    this.validateCommon(user, chatId);

    const cfg = this.getConfig();
    const profileId = searchProfile || (await this.defaultSearchProfileFor(user, { signal }));

    if (progress) {
      emitToolProgress(chatId, {
        phase: 'ifinder_facet_values',
        message: facet,
        data: { facet, searchProfile: profileId }
      });
    }

    try {
      const endpoint = cfg.endpoints.facets
        .replace('{profileId}', encodeURIComponent(profileId))
        .replace('{facetId}', encodeURIComponent(facet));

      const params = new URLSearchParams();
      params.append('size', String(Math.min(Math.max(maxValues, 1), 1000)));
      if (sort) params.append('sort', sort);

      // POST so filters can be applied; the GET variant takes a query string only.
      const body = { query: { query, query_type: 'QueryStringQuery' } };
      const filters = this._buildFilterQueries(filter);
      if (filters) body.filters = filters;

      const data = await this._apiRequest({
        path: `${endpoint}?${params.toString()}`,
        user,
        label: 'iFinderFacetValues',
        method: 'POST',
        body,
        signal,
        logFailures
      });

      const block = strict
        ? this._strictFacetBlock(data, facet)
        : this._lenientFacetBlock(data, facet);

      // Neither the facet nor the profile: the browser's facet id comes from its request path.
      logger.info('Fetched iFinder facet values', {
        component: 'IFinderService',
        operation: 'facet_values',
        valueCount: block.values.length
      });

      return {
        facet,
        searchProfile: profileId,
        query,
        totalValues: block.values.length,
        hasMore: Boolean(block.hasMore),
        values: block.values
      };
    } catch (error) {
      // By its facts only, and a caller that went away is not an error (plan 4.4).
      if (logFailures) logFailure('Facet values error', 'facet_values', error);
      this._handleError(error);
    }
  }

  /**
   * List the search profiles the calling user may search with.
   *
   * Read from the configuration action of iFinder's internal search API, the
   * same list the searchbar offers the user (see `iFinderSearchProfiles.js`):
   * the public API has no endpoint for it, and the iAssistants list only names
   * the profiles some iAssistant is composed with. The configured default is
   * always listed, flagged when the user does not have it, so a model that
   * searched it in vain can tell why.
   *
   * When iFinder cannot be asked (an older or restricted installation, a user
   * without `fi_ifinder_allow`), only the configured default is reported.
   *
   * `defaultSearchProfile` is the profile a call that names none searches, in
   * iHub's order (`ifinder/defaultCandidates.js`): the app's pin, the user's
   * own iFinder choice, the app's default, the installation's default,
   * iFinder's administrator default, the first offered. `isUserDefault` keeps
   * iFinder's own mark.
   *
   * @param {Object} params
   * @param {Object} params.user
   * @param {string} params.chatId
   * @param {Object} [params.appConfig] - the chat's app: its pin comes first, its default after the user's choice
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<Object>} { defaultSearchProfile, profiles, source }
   */
  async listProfiles({ user, chatId, appConfig = null, signal }) {
    this.validateCommon(user, chatId);

    const cfg = this.getConfig();
    const configuredDefault = cfg.defaultSearchProfile;

    emitToolProgress(chatId, { phase: 'ifinder_profiles', data: {} });

    let userProfiles = null;
    try {
      userProfiles = await iFinderSearchProfiles.getUserSearchProfiles({
        user,
        baseUrl: cfg.baseUrl,
        application: cfg.searchProfileApplication,
        timeout: cfg.timeout,
        signal
      });
    } catch (error) {
      logger.warn(
        'Could not read the search profiles of the user; reporting the configured default',
        {
          component: 'IFinderService',
          error: error.message
        }
      );
    }

    const defaultProfile = defaultProfileFor({ cfg, app: appConfig, profiles: userProfiles });
    // The admin allow-list narrows what is offered; the configured default always stays.
    const profiles = (userProfiles || [])
      .filter(profile => isAllowed(cfg, profile.id))
      .map(profile => ({
        id: profile.id,
        name: profile.name,
        isDefault: profile.id === defaultProfile,
        isUserDefault: profile.isDefault
      }));
    // Unshifted in turn, so the default ends up first.
    for (const id of new Set([configuredDefault, defaultProfile])) {
      if (profiles.some(profile => profile.id === id)) continue;
      // Not in the user's list (or the list is unknown): flagged, so a model
      // that searched it in vain can tell why.
      profiles.unshift({
        id,
        name: id,
        isDefault: id === defaultProfile,
        isUserDefault: false,
        ...(userProfiles ? { available: false } : {})
      });
    }

    const source = userProfiles ? 'ifinder' : 'configured-default';
    logger.info('Listed iFinder search profiles', {
      component: 'IFinderService',
      profileCount: profiles.length,
      source
    });

    return { defaultSearchProfile: defaultProfile, profiles, source };
  }

  /**
   * Probe a search profile to surface what is queryable.
   *
   * Runs one search() call with `return_facets` and a small sample size and
   * normalises the result into both a structured payload AND a ready-to-paste
   * markdown body — designed to be appended into an agent's long-term memory
   * under a heading like `## iFinder corpus map`. The intent is operator-driven
   * discovery: an admin triggers this once per search profile, the output
   * lands in memory, and agent runs auto-include it via the existing memory
   * plumbing.
   *
   * @param {Object} params
   * @param {string} params.searchProfile  Required iFinder search profile id.
   * @param {string} [params.query]        Optional scope query. Defaults to `*:*`.
   * @param {Array<string>} [params.filter] Filter queries the probe runs inside (a chat's
   *   attached search, `ifinder/chatSearch.js`).
   * @param {Array<string>} [params.facets] Facet fields to probe.
   * @param {number} [params.sampleSize]   Max sample documents to list.
   * @param {boolean} [params.includeFields] Also fetch the field catalog (default true).
   * @returns {Object} { searchProfile, query, totalFound, facets, fields, sampleDocs, markdown }
   */
  async discover({
    searchProfile,
    query = '*:*',
    filter,
    chatId,
    user,
    facets = [
      'sourceName.keyword',
      'application.keyword',
      'language.keyword',
      'creators.keyword',
      'navigationTree'
    ],
    sampleSize = 10,
    includeFields = true
  }) {
    if (!searchProfile || typeof searchProfile !== 'string') {
      throw new Error('searchProfile is required for discovery');
    }
    this.validateCommon(user, chatId);

    logger.info('Running iFinder discovery', {
      component: 'IFinderService',
      queryLength: String(query ?? '').length,
      facets,
      sampleSize
    });

    const searchResult = await this.search({
      query,
      chatId,
      user,
      searchProfile,
      ...(Array.isArray(filter) && filter.length > 0 ? { filter } : {}),
      maxResults: Math.max(0, sampleSize),
      returnFacets: facets,
      returnFields: ['id', 'title', 'sourceName', 'mediaType', 'language', 'navigationTree'],
      // A probe maps what the profile holds; nobody searched for anything, so it
      // stays out of iFinder's query log, with or without a scope query.
      queryLogging: false
    });

    const sampleDocs = (searchResult.results || []).map(hit => ({
      docId: hit.id,
      title: hit.title,
      sourceName: hit.sourceName,
      mediaType: hit.mediaType,
      language: hit.language
    }));

    const facetBlocks = this._normaliseFacets(searchResult.facets);

    // The field catalog is profile-independent and a separate call, so a
    // deployment that cannot serve it (older iFinder, endpoint disabled) must
    // not take the rest of the probe down with it.
    let fieldCatalog = null;
    if (includeFields) {
      try {
        fieldCatalog = await this.getFields({ user, chatId });
      } catch (error) {
        logger.warn('Discovery could not fetch the field catalog', {
          component: 'IFinderService',
          error: error.message
        });
      }
    }

    const markdown = this._buildDiscoveryMarkdown({
      searchProfile,
      query,
      totalFound: searchResult.totalFound,
      facetBlocks,
      sampleDocs,
      fieldCatalog
    });

    return {
      searchProfile,
      query,
      totalFound: searchResult.totalFound,
      facets: facetBlocks,
      fields: fieldCatalog,
      sampleDocs,
      probedAt: new Date().toISOString(),
      markdown
    };
  }

  /**
   * Render a discovery probe as markdown.
   *
   * Written to be pasted straight into an agent's long-term memory, so it
   * carries the field names a follow-up query needs (`.keyword` variants
   * included) rather than prose about them.
   *
   * @param {Object} params
   * @returns {string} Markdown body
   */
  _buildDiscoveryMarkdown({
    searchProfile,
    query,
    totalFound,
    facetBlocks = [],
    sampleDocs = [],
    fieldCatalog = null
  }) {
    const lines = [];
    lines.push(`_Profile_: \`${searchProfile}\`  •  _Probed_: ${new Date().toISOString()}`);
    lines.push(`_Query_: \`${query}\`  •  _Hits_: ${totalFound ?? 0}`);
    lines.push('');

    for (const block of facetBlocks) {
      if (block.values.length === 0) continue;
      lines.push(`**${block.field}**`);
      for (const entry of block.values.slice(0, 8)) {
        lines.push(`- ${entry.value} — ${entry.count} docs`);
      }
      if (block.hasMore) {
        lines.push(`- … more values — enumerate with \`getFacetValues\` on \`${block.field}\``);
      }
      lines.push('');
    }

    if (sampleDocs.length > 0) {
      lines.push('**Sample titles**');
      for (const doc of sampleDocs) {
        const id = doc.docId ? ` (\`${doc.docId}\`)` : '';
        lines.push(`- ${doc.title || '(untitled)'}${id}`);
      }
      lines.push('');
    }

    if (fieldCatalog) {
      lines.push(`**Fields** — ${fieldCatalog.totalFields} in the index schema`);
      lines.push(`- Filterable: \`${fieldCatalog.filterable.slice(0, 25).join('`, `')}\``);
      lines.push(`- Facetable: \`${fieldCatalog.aggregatable.slice(0, 25).join('`, `')}\``);
      lines.push(`- Sortable: \`${fieldCatalog.sortable.slice(0, 25).join('`, `')}\``);
      lines.push(
        '',
        'Call `getFields` for the full catalog with the exact name to use per purpose.',
        ''
      );
    }

    return lines.join('\n');
  }

  /**
   * Turn a list of filter query strings into the `filters` array iFinder's
   * search and facet endpoints expect: each entry is ANDed with the main query
   * but, unlike the query itself, contributes nothing to relevance ranking.
   *
   * @param {Array<string>} filter
   * @returns {Array<Object>|null} `filters` payload, or null when there is nothing to send
   */
  _buildFilterQueries(filter) {
    if (!Array.isArray(filter) || filter.length === 0) return null;
    const queries = filter
      .filter(f => typeof f === 'string' && f.trim())
      .map(f => ({ query: f.trim(), query_type: 'QueryStringQuery' }));
    return queries.length > 0 ? queries : null;
  }

  /**
   * The block of `facet` in a facet payload, read leniently: the block of that
   * field, else the first block, else none; values as
   * {@link IFinderService#_normaliseFacets} reads them (`'(unknown)'` for an
   * entry without a value). What the AI tool and the native connector get.
   *
   * @param {unknown} data - The answer of the facet endpoint.
   * @param {string} facet - The facet asked for.
   * @returns {{values: Array<{value: unknown, count: unknown}>, hasMore: boolean}}
   */
  _lenientFacetBlock(data, facet) {
    const blocks = this._normaliseFacets(data);
    return blocks.find(b => b.field === facet) || blocks[0] || { values: [], hasMore: false };
  }

  /**
   * The block of `facet` in the public API's `FacetsResult`
   * (`{ results: [{ id, type, has_more, values: [{ value, count }] }] }`),
   * read as the project browser's E3 reads the facet block of a search
   * (`browserSearch.js` `facetBlocks`):
   *
   * - only the block whose `id` is `facet`; none is no values, never another
   *   facet's block in its place;
   * - only entries whose `value` is a string or a finite number, kept with
   *   their `count` as iFinder sent it; an entry without one is left out,
   *   never read from `key` or `label` or offered as `'(unknown)'`;
   * - `hasMore` only when `has_more` is `true`.
   *
   * @param {unknown} data - The answer of the facet endpoint.
   * @param {string} facet - The facet asked for.
   * @returns {{values: Array<{value: string|number, count: unknown}>, hasMore: boolean}}
   *
   * @example
   * iFinderService._strictFacetBlock(
   *   { results: [{ id: 'a', has_more: 'yes', values: [{ count: 3 }, { value: 'x', count: 1 }] }] },
   *   'a'
   * ); // { values: [{ value: 'x', count: 1 }], hasMore: false }
   */
  _strictFacetBlock(data, facet) {
    const results = Array.isArray(data?.results) ? data.results : [];
    const found = results.find(result => result?.id === facet);
    if (!found) return { values: [], hasMore: false };
    const values = (Array.isArray(found.values) ? found.values : [])
      .filter(entry => isFacetValue(entry?.value))
      .map(entry => ({ value: entry.value, count: entry.count }));
    return { values, hasMore: found.has_more === true };
  }

  /**
   * Normalise a facet payload into `[{ field, values: [{value, count}], hasMore }]`.
   *
   * The public API answers with `FacetsResult` — `{ metadata, results: [{ id,
   * type, has_more, values: [{ value, count }] }] }` — on both the search
   * response's `facets` block and the dedicated facet endpoint. That envelope
   * is unwrapped first; without it `Object.entries` reads `metadata` and
   * `results` as if they were facet names and every value comes back as
   * `(unknown)`.
   *
   * Bare arrays and plain `{ field: values }` maps are still accepted so a
   * caller holding an already-unwrapped block keeps working.
   *
   * @param {Object|Array} facets
   * @returns {Array<{field: string, values: Array<{value: string, count: number}>, hasMore: boolean}>}
   */
  _normaliseFacets(facets) {
    if (!facets) return [];

    // `FacetsResult` envelope — unwrap to the facet list it carries.
    if (
      !Array.isArray(facets) &&
      typeof facets === 'object' &&
      ('results' in facets || 'metadata' in facets)
    ) {
      return Array.isArray(facets.results) ? this._normaliseFacets(facets.results) : [];
    }

    if (Array.isArray(facets)) {
      return facets
        .filter(f => f && typeof f === 'object')
        .map(f => ({
          field: f.id || f.field || f.name || 'facet',
          values: this._normaliseFacetValues(f.values || f.buckets || []),
          hasMore: Boolean(f.has_more ?? f.hasMore ?? false)
        }));
    }

    if (typeof facets === 'object') {
      return Object.entries(facets).map(([field, values]) => ({
        field,
        values: this._normaliseFacetValues(values),
        hasMore: false
      }));
    }

    return [];
  }

  _normaliseFacetValues(values) {
    if (!Array.isArray(values)) return [];
    return values
      .map(v => {
        if (typeof v === 'string') return { value: v, count: 0 };
        if (v && typeof v === 'object') {
          return {
            value: v.value ?? v.key ?? v.label ?? '(unknown)',
            count: v.count ?? v.doc_count ?? 0
          };
        }
        return null;
      })
      .filter(Boolean);
  }

  /**
   * Format content length in human readable format
   * @param {number} length - Content length in characters
   * @returns {string} Formatted content length
   */
  _formatContentLength(length) {
    if (length < 1000) {
      return `${length} characters`;
    } else if (length < 1000000) {
      return `${Math.round((length / 1000) * 10) / 10}K characters`;
    } else {
      return `${Math.round((length / 1000000) * 10) / 10}M characters`;
    }
  }

  /**
   * Format file size in human readable format
   * @param {number} bytes - File size in bytes
   * @returns {string} Formatted file size
   */
  _formatFileSize(bytes) {
    bytes = Number(bytes); // iFinder sends contentLength as a string ("0")
    if (!bytes) return '0 B';

    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  }

  /**
   * Resolve the download link for a document by searching iFinder's internal API.
   * The returned URL contains an opaque access token and is NOT the document ID.
   *
   * The search runs in the search profile the caller checked (security review
   * #8): the profile, else the installation's default, is sent as `profileId`
   * (the Base64 of the id, as `getconfiguration` names profiles), so the link
   * is only found for a document the user can find in that profile. The id is
   * never taken from the client in Base64: the server encodes the checked id.
   * The hit must be the document asked for: when iFinder names the hit's id
   * and it is another one, the lookup answers "not found" rather than a link
   * to a different document.
   *
   * @param {Object} params
   * @param {string} params.documentId - The document ID to look up
   * @param {Object} params.user - User object for authentication
   * @param {string} [params.searchProfile] - The search profile, already checked
   *   for this user (`connectors/ifinder/files.js` `checkedRef`)
   * @param {AbortSignal} [params.signal] - The caller's signal: it ends the
   *   read of the user's profile list (for the default) and the link search
   * @returns {Promise<string>} Relative URL like "internal-api/v2/docs?action=fetchdocument&id=<token>"
   * @throws {Error} with `noOriginal: true` when the document is found but iFinder offers no
   *   download link for it (a document of which iFinder keeps only the text)
   */
  async resolveDocumentLink({ documentId, user, searchProfile, signal }) {
    if (!documentId) {
      throw documentError('Document ID is required', 400);
    }

    // The one iFinder id rule refuses an id before any call; the sSearchTerm
    // below quotes and escapes it as iFinder does (`ifinderDocumentIdQuery`).
    if (!isIFinderDocumentId(documentId)) {
      throw documentError('Invalid document ID format', 400);
    }

    const config = this.getConfig();
    const baseUrl = config.baseUrl.replace(/\/+$/, '');
    const authHeader = await authorizationHeaderFor(user);

    const profile = searchProfile || (await this.defaultSearchProfileFor(user, { signal }));
    const searchUrl =
      `${baseUrl}/internal-api/v2/search?` +
      new URLSearchParams({
        action: 'search',
        sSearchTerm: ifinderDocumentIdQuery(documentId),
        limit: '1',
        ...(profile ? { profileId: Buffer.from(String(profile), 'utf8').toString('base64') } : {}),
        // A lookup by id stays out of iFinder's query log. The internal API's
        // search already leaves it off; this says so explicitly
        // (DataHandler.checkQueryLogging, ifinder/webapp/service/.../data/DataHandler.java:206-219).
        disableQueryLog: 'true'
      });

    logger.info('Searching for document link', {
      component: 'IFinderService',
      operation: 'document_link'
    });

    const response = await fetchIFinder('document_link', 'iFinderDocLink', searchUrl, {
      method: 'GET',
      headers: { Authorization: authHeader, Accept: 'application/json' },
      timeout: config.timeout,
      ...(signal ? { signal } : {})
    });

    if (!response.ok) {
      await discardBody(response);
      throw fromResponse('document_link', response, 'iFinder document link search');
    }

    const data = await readJson('document_link', response, signal);

    // The internal search API may return results under various keys — log for debugging
    logger.debug('Document link search response keys', {
      component: 'IFinderService',
      keys: Object.keys(data)
    });

    const result = data.documents?.[0] || data.results?.[0] || data[0];
    if (!result || !hitIsDocument(result, documentId)) {
      throw new IFinderError(`Document not found: ${documentId}`, {
        kind: 'http',
        status: 404,
        operation: 'document_link'
      });
    }

    const links = result.links || result.document?.links || [];
    const accessLink = links.find(l => l.type === 'ACCESS');
    if (!accessLink?.url) {
      const linkTypes = links.map(l => l.type).join(', ');
      logger.warn('No ACCESS link found for document', {
        component: 'IFinderService',
        operation: 'document_link',
        availableLinkTypes: linkTypes
      });
      // The document is there, but iFinder offers no original of it: a reader can take its text.
      // Its status is 500, set here: the browser's attach falls back to the text on it.
      const error = new Error(`No download link found for document: ${documentId}`);
      error.noOriginal = true;
      error.status = 500;
      throw error;
    }

    logger.info('Resolved download link for document', {
      component: 'IFinderService',
      operation: 'document_link'
    });
    return accessLink.url;
  }

  /**
   * Throw an error of an iFinder operation as the error its caller gets.
   *
   * An {@link IFinderError} (thrown at the HTTP edge) is rethrown unchanged:
   * its `status`, `kind` and `Retry-After` are what every caller classifies
   * by (plan 4.4). Anything else is read from where it was thrown, never from
   * its message, which can name the document (`Document not found: q3 timeout
   * memo`):
   *  - a failure of the token step (`authenticationFailed`, set by
   *    {@link authorizationHeaderFor}) reads "authentication failed";
   *  - a call that ran out of time ({@link isTimeout}) reads "timed out";
   *  - anything else keeps its message, after "iFinder operation failed:".
   * The status and the code set where the error was thrown stay on it, so a
   * caller tells a refusal (4xx) from an iFinder failure (5xx) by status; the
   * original stays as the `cause` for the log.
   *
   * @param {Error} error - The error to handle
   * @throws {Error} always
   */
  _handleError(error) {
    if (error instanceof IFinderError) throw error;
    let rethrown;
    if (error?.authenticationFailed === true) {
      rethrown = new Error('iFinder authentication failed. Please check JWT configuration.');
    } else if (isTimeout(error)) {
      rethrown = new Error('iFinder request timed out. Please try again.');
    } else {
      rethrown = new Error(`iFinder operation failed: ${String(error?.message || '')}`);
    }
    if (Number.isInteger(error?.status)) rethrown.status = error.status;
    if (typeof error?.code === 'string') rethrown.code = error.code;
    if (error?.noOriginal === true) rethrown.noOriginal = true;
    if (error instanceof Error) rethrown.cause = error;
    throw rethrown;
  }
}

// Export singleton instance
export default new IFinderService();
