// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A jest module mock of `client/src/api/endpoints/ifinderBrowser.js` (plus the
 * two batch adds), answered from the shared fixtures in
 * `tests/fixtures/ifinder-browser/`. Every function is a `jest.fn`, resolves
 * with what the real one resolves with (each answer through the contract's
 * normaliser), and rejects the way the real one does: the browser calls and
 * `addProjectItems` with the error `enhanceApiError` makes of an axios error,
 * `addAdminProjectItems` with the raw axios error, as `makeAdminApiCall`
 * rethrows it. So `isAbort`, `errorCodeOf` and `browserErrorOf` work on either
 * unchanged.
 *
 * The default answers come from `tests/utils/ifinderBrowserAnswers.js`, the
 * table the Playwright helper (`tests/e2e/helpers/ifinderBrowserRoutes.js`)
 * reads too, so both answer the same request the same way. In short:
 * - `fetchIFinderProfiles` → `profiles.json`
 * - `fetchIFinderAddableFields` → `fields.json` for any listed profile (plan S14),
 *   `errors/integration-scope-not-allowed.json` otherwise
 * - `fetchIFinderProfileConfig` → `profile-config.json` for `contracts`,
 *   `profile-config-fallback.json` for `offers`, the `contracts` config renamed for
 *   any other listed profile, `errors/integration-scope-not-allowed.json` otherwise
 * - `searchIFinderDocuments` → `search-page1.json` (the requested profile echoed,
 *   `selected` from `filters`, `facets: null` for `facets: false`, sliced to `limit`,
 *   `inProject` only with a `projectId`); `search-page2.json` with `nextCursor: null`
 *   (the last page) for page 1's `nextCursor`; `errors/invalid-cursor.json` for any other cursor;
 *   `search-empty.json` for {@link NO_HITS_QUERY}; page 1 led by a `selectable: false`
 *   hit for {@link UNSELECTABLE_QUERY}; with `documentIds`, the hits of both pages with
 *   those ids (`limit` ignored), or 400 `validation-not-with-document-ids` when the
 *   restore also carries a `q` with text, filters, a sort or a cursor; 403 scope for a
 *   profile `profiles.json` does not list; 400 `validation-failed` for a filter on a
 *   facet the profile config does not list, 400 `validation-facet-kind-mismatch` for
 *   `values` or a `range` on a facet of the wrong kind, 400 `validation-invalid-sort`
 *   for a sort the profile config does not offer (not for a restore)
 * - `searchIFinderFacetValues` → per facet of the profile config: `facet-values.json`
 *   for `application.keyword`, page 1's block for the other terms facets,
 *   `tree-root.json` / `tree-child.json` for the tree; 404 `not-found` for an unknown
 *   facet, 400 `validation-node-not-tree` for a `node` on a facet that is no tree
 * - `addProjectItems` / `addAdminProjectItems` → every sent document added except the
 *   `alreadyMember` and `skipped` ones of `batch-partial.json`; 413 `quota-files` when
 *   none is added and one is skipped for `QUOTA_FILES`
 *
 * A path id the real function refuses (`pathSegment`: a non-string, `''`, `.`, `..`)
 * rejects with the same `TypeError` here, and so does a restore the real function
 * refuses (`assertSearchRequest`: `documentIds` outside 1–200 or with a `cursor`)
 * and a batch outside 1–200 items (`assertBatchItems`, a `RangeError`). The batch
 * adds take `{ signal }` as their third argument, as the real ones do.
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
 *   api.__control.rejectNext('searchIFinderDocuments', 'rate-limited'); // Retry-After: 30
 *   …
 * });
 * test('a newer search aborts the first', async () => {
 *   api.__control.hangNext('searchIFinderDocuments'); // pending until its signal aborts
 *   …
 * });
 */

import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { enhanceApiError } from '../../../../client/src/api/utils/apiErrors';
import { pathSegment } from '../../../../client/src/api/utils/pathSegment';
import {
  assertBatchItems,
  assertSearchRequest,
  normalizeAddableFields,
  normalizeFacetValuesPage,
  normalizeProfileConfig,
  normalizeProfileListing,
  normalizeSearchPage
} from '../../../../client/src/features/ifinder-browser/contract';
import {
  RETRY_AFTER_SECONDS,
  createIFinderBrowserAnswers
} from '../../../utils/ifinderBrowserAnswers';

export {
  NO_HITS_QUERY,
  UNSELECTABLE_HIT,
  UNSELECTABLE_QUERY
} from '../../../utils/ifinderBrowserAnswers';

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

/** The names of the mocked functions, for `__control`. */
export const MOCKED_FUNCTIONS = Object.freeze([
  'fetchIFinderProfiles',
  'fetchIFinderProfileConfig',
  'fetchIFinderAddableFields',
  'searchIFinderDocuments',
  'searchIFinderFacetValues',
  'addProjectItems',
  'addAdminProjectItems'
]);

/** The function that rejects with raw axios errors, as `makeAdminApiCall` rethrows them. */
const RAW_ERRORS = new Set(['addAdminProjectItems']);

/** A deep copy, so a test that changes an answer cannot change the next one. */
const copy = value => structuredClone(value);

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
 * What each function resolves with: the wire answer through the contract's
 * normaliser, called as `(wireAnswer, args)`. The facet values need the
 * request's `node`, as the real function passes it (the depth rule).
 */
const NORMALIZERS = {
  fetchIFinderProfiles: normalizeProfileListing,
  fetchIFinderProfileConfig: normalizeProfileConfig,
  fetchIFinderAddableFields: normalizeAddableFields,
  searchIFinderDocuments: normalizeSearchPage,
  searchIFinderFacetValues: (page, [request] = []) =>
    normalizeFacetValuesPage(page, { node: request?.node }),
  addProjectItems: copy,
  addAdminProjectItems: copy
};

/**
 * The error a real API function rejects with when the server answers with a
 * problem fixture: an axios error with that response, through `enhanceApiError`
 * unless `raw`. A 429 carries `Retry-After: 30` unless told otherwise, as the
 * Playwright helper sends it.
 *
 * @param {string} problemName - File name under `errors/` without `.json`, e.g. `rate-limited`.
 * @param {Object} [options]
 * @param {number} [options.retryAfter] - Seconds for a `Retry-After` header.
 * @param {string} [options.url] - The request path, for the error's config.
 * @param {boolean} [options.raw=false] - The axios error itself (`addAdminProjectItems`).
 * @returns {Error}
 */
export function problemError(
  problemName,
  { retryAfter, url = '/integrations/ifinder', raw = false } = {}
) {
  const data = loadFixture(`errors/${problemName}`);
  const headers = new AxiosHeaders({ 'content-type': 'application/problem+json' });
  const seconds = retryAfter ?? (data.status === 429 ? RETRY_AFTER_SECONDS : undefined);
  if (seconds !== undefined) headers.set('retry-after', String(seconds));
  const config = { url, method: 'post', headers: new AxiosHeaders() };
  const response = { status: data.status, statusText: data.title, data, headers, config };
  const axiosError = new AxiosError(
    `Request failed with status code ${data.status}`,
    data.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
    config,
    {},
    response
  );
  return raw ? axiosError : enhanceApiError(axiosError);
}

/**
 * The error a real API function rejects with when its signal is aborted:
 * axios' `CanceledError`, through `enhanceApiError` as `handleApiResponse`
 * throws it unless `raw`.
 *
 * @param {boolean} [raw=false]
 * @returns {Error}
 */
export function abortError(raw = false) {
  const canceled = new CanceledError();
  return raw ? canceled : enhanceApiError(canceled);
}

const answers = createIFinderBrowserAnswers(loadFixture);

/** The wire answer of each function for its arguments: `{ json }` or `{ problem }`. */
const WIRE_ANSWERS = {
  fetchIFinderProfiles: () => answers.profiles(),
  fetchIFinderProfileConfig: ({ profileId } = {}) => {
    pathSegment(profileId);
    return answers.profileConfig(profileId);
  },
  fetchIFinderAddableFields: ({ profileId } = {}) => {
    pathSegment(profileId);
    return answers.fields(profileId);
  },
  searchIFinderDocuments: ({ signal: _signal, ...body } = {}) => {
    assertSearchRequest(body);
    return answers.search({ ...body, q: body.q ?? '' });
  },
  searchIFinderFacetValues: ({ facetId, signal: _signal, ...body } = {}) => {
    pathSegment(facetId);
    return answers.facetValues(facetId, body);
  },
  addProjectItems: (projectId, items) => {
    pathSegment(projectId);
    assertBatchItems(items);
    return answers.batch({ items });
  },
  addAdminProjectItems: (projectId, items) => {
    pathSegment(projectId);
    assertBatchItems(items);
    return answers.batch({ items });
  }
};

/** Functions whose options (with `signal`) come third: `(projectId, items, { signal })`. */
const BATCH_ADDS = new Set(['addProjectItems', 'addAdminProjectItems']);

/** The `signal` of a call: the first argument's for the browser calls, the third's for the batch adds. */
const signalOf = (name, args) => {
  const options = BATCH_ADDS.has(name) ? args[2] : args[0];
  return options && typeof options === 'object' ? options.signal : undefined;
};

/**
 * A promise that stays pending until `signal` aborts, then rejects as an
 * aborted call does. Without a signal it stays pending for good.
 */
function pendingUntilAborted(signal, raw) {
  return new Promise((resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(abortError(raw));
      return;
    }
    signal.addEventListener('abort', () => reject(abortError(raw)), { once: true });
  });
}

/**
 * The module mock: the seven API functions as `jest.fn`s, plus `__control` to
 * steer their next answers and `__fixtures` to read what they answer with.
 *
 * `__control` (each `*Next` applies to the next call of that function only, in
 * the order queued; after the queue the defaults answer again):
 * - `rejectNext(name, problemName, { retryAfter })` – reject with a problem fixture
 * - `resolveNext(name, value)` – resolve with `value`, through the function's normaliser
 *   as the real function does (a wire search page comes back as `normalizeSearchPage`)
 * - `hangNext(name)` – stay pending until the call's signal aborts, then reject as aborted
 * - `deferNext(name)` – returns `{ resolve(value), reject(error), args }`; the call waits for
 *   it, and a resolved value goes through the normaliser too
 * - `reset()` – forget queued answers and recorded calls
 *
 * `__fixtures` returns a fresh deep copy of the fixtures on every read.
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
    const raw = RAW_ERRORS.has(name);
    mock[name] = jest.fn(async (...args) => {
      const signal = signalOf(name, args);
      if (signal?.aborted) throw abortError(raw);
      const queued = queues.get(name).shift();
      if (queued) return queued(args, signal);
      const answer = WIRE_ANSWERS[name](...args);
      if (answer.problem) throw problemError(answer.problem, { raw });
      return NORMALIZERS[name](answer.json, args);
    });
  }

  mock.__control = {
    rejectNext(name, problemName, options) {
      enqueue(name, () =>
        Promise.reject(problemError(problemName, { ...options, raw: RAW_ERRORS.has(name) }))
      );
    },
    resolveNext(name, value) {
      enqueue(name, args => Promise.resolve(NORMALIZERS[name](copy(value), args)));
    },
    hangNext(name) {
      enqueue(name, (args, signal) => pendingUntilAborted(signal, RAW_ERRORS.has(name)));
    },
    deferNext(name) {
      const handle = {};
      const settled = new Promise((resolve, reject) => {
        handle.resolve = resolve;
        handle.reject = reject;
      });
      enqueue(name, (args, signal) => {
        handle.args = args;
        return Promise.race([
          settled.then(value => NORMALIZERS[name](copy(value), args)),
          pendingUntilAborted(signal, RAW_ERRORS.has(name))
        ]);
      });
      return handle;
    },
    reset() {
      for (const queue of queues.values()) queue.length = 0;
      for (const name of MOCKED_FUNCTIONS) mock[name].mockClear();
    }
  };

  Object.defineProperty(mock, '__fixtures', { get: () => copy(FIXTURES), enumerable: true });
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
