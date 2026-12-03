// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A jest module mock of `client/src/api/endpoints/ifinderBrowser.js` (plus the
 * two batch adds), answered from the shared fixtures in
 * `tests/fixtures/ifinder-browser/`. Every function is a `jest.fn`, resolves
 * with what the real one resolves with (a search page through
 * `normalizeSearchPage`), and rejects the way the real one does: with the
 * error `enhanceApiError` makes of an axios error, so `isAbort`,
 * `errorCodeOf` and `browserErrorOf` work on it unchanged.
 *
 * Default answers:
 * - `fetchIFinderProfiles` → `profiles.json`
 * - `fetchIFinderProfileConfig` → `profile-config.json` for `contracts`,
 *   `profile-config-fallback.json` for `offers`, the `contracts` config renamed for
 *   any other listed profile, `errors/integration-scope-not-allowed.json` otherwise
 * - `searchIFinderDocuments` → `search-page1.json`; `search-page2.json` for page 1's
 *   `nextCursor`; `errors/invalid-cursor.json` for any other cursor;
 *   `search-empty.json` for {@link NO_HITS_QUERY}; with `documentIds`, the hits of
 *   both pages with those ids
 * - `searchIFinderFacetValues` → `tree-root.json` for `node: []`, `tree-child.json`
 *   for any other `node`, `facet-values.json` otherwise
 * - `addProjectItems` / `addAdminProjectItems` → `batch-partial.json`
 *
 * The batch adds live in `endpoints/projects.js` and `adminApi.js`, not in
 * `ifinderBrowser.js`; see {@link sharedIFinderBrowserApiMock} to mock them with
 * the same controls.
 *
 * @example
 * jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
 *   require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
 * );
 * import * as api from '../../../client/src/api/endpoints/ifinderBrowser';
 *
 * beforeEach(() => api.__control.reset());
 * test('rate limited', async () => {
 *   api.__control.rejectNext('searchIFinderDocuments', 'rate-limited', { retryAfter: 30 });
 *   …
 * });
 * test('a newer search aborts the first', async () => {
 *   api.__control.hangNext('searchIFinderDocuments'); // pending until its signal aborts
 *   …
 * });
 */

import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { enhanceApiError } from '../../../../client/src/api/utils/apiErrors';
import { normalizeSearchPage } from '../../../../client/src/features/ifinder-browser/contract';

const FIXTURES = {
  profiles: require('../../../fixtures/ifinder-browser/profiles.json'),
  profileConfig: require('../../../fixtures/ifinder-browser/profile-config.json'),
  profileConfigFallback: require('../../../fixtures/ifinder-browser/profile-config-fallback.json'),
  searchPage1: require('../../../fixtures/ifinder-browser/search-page1.json'),
  searchPage2: require('../../../fixtures/ifinder-browser/search-page2.json'),
  searchEmpty: require('../../../fixtures/ifinder-browser/search-empty.json'),
  facetValues: require('../../../fixtures/ifinder-browser/facet-values.json'),
  treeRoot: require('../../../fixtures/ifinder-browser/tree-root.json'),
  treeChild: require('../../../fixtures/ifinder-browser/tree-child.json'),
  batchPartial: require('../../../fixtures/ifinder-browser/batch-partial.json')
};

/** A query the default search answers with `search-empty.json`. */
export const NO_HITS_QUERY = 'keine-treffer';

/** The names of the mocked functions, for `__control`. */
export const MOCKED_FUNCTIONS = Object.freeze([
  'fetchIFinderProfiles',
  'fetchIFinderProfileConfig',
  'searchIFinderDocuments',
  'searchIFinderFacetValues',
  'addProjectItems',
  'addAdminProjectItems'
]);

/** A deep copy, so a test that changes an answer cannot change the next one. */
const copy = value => JSON.parse(JSON.stringify(value));

/**
 * A fixture by its file name without `.json` (`search-page1`,
 * `errors/rate-limited`), as a fresh copy.
 *
 * @param {string} name
 * @returns {Object}
 */
export function loadFixture(name) {
  return copy(require(`../../../fixtures/ifinder-browser/${name}.json`));
}

/**
 * The error a real API function rejects with when the server answers with a
 * problem fixture: an axios error with that response, through `enhanceApiError`.
 *
 * @param {string} problemName - File name under `errors/` without `.json`, e.g. `rate-limited`.
 * @param {Object} [options]
 * @param {number} [options.retryAfter] - Seconds for a `Retry-After` header.
 * @param {string} [options.url] - The request path, for the error's config.
 * @returns {Error}
 */
export function problemError(problemName, { retryAfter, url = '/integrations/ifinder' } = {}) {
  const data = loadFixture(`errors/${problemName}`);
  const headers = new AxiosHeaders({ 'content-type': 'application/problem+json' });
  if (retryAfter !== undefined) headers.set('retry-after', String(retryAfter));
  const config = { url, method: 'post', headers: new AxiosHeaders() };
  const response = { status: data.status, statusText: data.title, data, headers, config };
  const axiosError = new AxiosError(
    `Request failed with status code ${data.status}`,
    data.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
    config,
    {},
    response
  );
  return enhanceApiError(axiosError);
}

/**
 * The error a real API function rejects with when its signal is aborted:
 * axios' `CanceledError` through `enhanceApiError`, as `handleApiResponse` throws it.
 *
 * @returns {Error}
 */
export function abortError() {
  return enhanceApiError(new CanceledError());
}

/** The hits of both search pages with the given ids, in the order asked. */
function restoredPage(documentIds) {
  const known = [...FIXTURES.searchPage1.items, ...FIXTURES.searchPage2.items];
  const items = documentIds
    .map(id => known.find(hit => hit.documentId === id))
    .filter(Boolean)
    .map(copy);
  return {
    items,
    nextCursor: null,
    total: items.length,
    truncated: false,
    facets: null,
    profileId: FIXTURES.searchPage1.profileId
  };
}

/** The default answers, by function name. Each returns a value or throws an error. */
const DEFAULTS = {
  fetchIFinderProfiles: () => copy(FIXTURES.profiles),

  fetchIFinderProfileConfig: ({ profileId } = {}) => {
    if (profileId === FIXTURES.profileConfig.id) return copy(FIXTURES.profileConfig);
    if (profileId === FIXTURES.profileConfigFallback.id)
      return copy(FIXTURES.profileConfigFallback);
    const listed = FIXTURES.profiles.items.find(profile => profile.id === profileId);
    if (!listed) throw problemError('integration-scope-not-allowed');
    return { ...copy(FIXTURES.profileConfig), id: listed.id, name: listed.name };
  },

  searchIFinderDocuments: ({ q, cursor, documentIds } = {}) => {
    if (Array.isArray(documentIds)) return normalizeSearchPage(restoredPage(documentIds));
    if (cursor) {
      if (cursor === FIXTURES.searchPage1.nextCursor) {
        return normalizeSearchPage(copy(FIXTURES.searchPage2));
      }
      throw problemError('invalid-cursor');
    }
    if (q === NO_HITS_QUERY) return normalizeSearchPage(copy(FIXTURES.searchEmpty));
    return normalizeSearchPage(copy(FIXTURES.searchPage1));
  },

  searchIFinderFacetValues: ({ node } = {}) => {
    if (Array.isArray(node)) {
      return copy(node.length === 0 ? FIXTURES.treeRoot : FIXTURES.treeChild);
    }
    return copy(FIXTURES.facetValues);
  },

  addProjectItems: () => copy(FIXTURES.batchPartial),
  addAdminProjectItems: () => copy(FIXTURES.batchPartial)
};

/** The `signal` of a call: the first argument's for the browser calls, none for the batch adds. */
const signalOf = args => (args[0] && typeof args[0] === 'object' ? args[0].signal : undefined);

/**
 * A promise that stays pending until `signal` aborts, then rejects as an
 * aborted call does. Without a signal it stays pending for good.
 */
function pendingUntilAborted(signal) {
  return new Promise((resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

/**
 * The module mock: the six API functions as `jest.fn`s, plus `__control` to
 * steer their next answers and `__fixtures` to read what they answer with.
 *
 * `__control` (each `*Next` applies to the next call of that function only, in
 * the order queued; after the queue the defaults answer again):
 * - `rejectNext(name, problemName, { retryAfter })` – reject with a problem fixture
 * - `resolveNext(name, value)` – resolve with `value` (a search page is not normalised)
 * - `hangNext(name)` – stay pending until the call's signal aborts, then reject as aborted
 * - `deferNext(name)` – returns `{ resolve(value), reject(error), args }`; the call waits for it
 * - `reset()` – forget queued answers and recorded calls
 *
 * @returns {Object} The module namespace for `jest.mock`.
 */
export function createIFinderBrowserApiMock() {
  const queues = new Map(MOCKED_FUNCTIONS.map(name => [name, []]));

  const enqueue = (name, answer) => {
    if (!queues.has(name)) throw new Error(`ifinderBrowserApiMock: no function ${name}`);
    queues.get(name).push(answer);
  };

  const mock = {};
  for (const name of MOCKED_FUNCTIONS) {
    mock[name] = jest.fn(async (...args) => {
      const signal = signalOf(args);
      if (signal?.aborted) throw abortError();
      const queued = queues.get(name).shift();
      if (queued) return queued(args, signal);
      return DEFAULTS[name](...args);
    });
  }

  mock.__control = {
    rejectNext(name, problemName, options) {
      enqueue(name, () => Promise.reject(problemError(problemName, options)));
    },
    resolveNext(name, value) {
      enqueue(name, () => Promise.resolve(copy(value)));
    },
    hangNext(name) {
      enqueue(name, (args, signal) => pendingUntilAborted(signal));
    },
    deferNext(name) {
      const handle = {};
      const settled = new Promise((resolve, reject) => {
        handle.resolve = resolve;
        handle.reject = reject;
      });
      enqueue(name, (args, signal) => {
        handle.args = args;
        return Promise.race([settled, pendingUntilAborted(signal)]);
      });
      return handle;
    },
    reset() {
      for (const queue of queues.values()) queue.length = 0;
      for (const name of MOCKED_FUNCTIONS) mock[name].mockClear();
    }
  };

  mock.__fixtures = FIXTURES;
  return mock;
}

let shared = null;

/**
 * One mock per test file, for when the batch adds are mocked in their own
 * modules too (`endpoints/projects.js`, `adminApi.js`): every `jest.mock`
 * factory that asks for it gets the same functions and the same `__control`.
 *
 * @example
 * jest.mock('../../../client/src/api/endpoints/projects', () => ({
 *   ...jest.requireActual('../../../client/src/api/endpoints/projects'),
 *   addProjectItems: require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
 *     .addProjectItems
 * }));
 *
 * @returns {Object} The same object as {@link createIFinderBrowserApiMock} returns.
 */
export function sharedIFinderBrowserApiMock() {
  if (!shared) shared = createIFinderBrowserApiMock();
  return shared;
}
