// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder browser's client contract (slice S6a): the API functions send
 * the routes, bodies and signals of plan 4.1/4.2; a search resolves with its
 * hits through `normalizeHit`; an aborted call is recognised (also wrapped by
 * `enhanceApiError`) and shows nothing; every problem fixture yields its
 * `code`; every shared fixture matches a schema of plan 4.3/4.4 written here
 * by hand; and the jest mock helper answers like the real functions.
 *
 * Drives the real functions against a real axios instance and records what
 * the adapter gets, as projects-api.test.jsx does.
 */

jest.mock('../../../client/src/api/client.js', () => {
  const realAxios = jest.requireActual('axios');
  return {
    apiClient: realAxios.create({
      baseURL: '/api',
      headers: { 'Content-Type': 'application/json' },
      withCredentials: true
    }),
    API_REQUEST_TIMEOUT: 30000
  };
});

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: p => `/api/${p}`,
  buildPath: p => p,
  buildAssetUrl: p => p
}));

import fs from 'fs';
import path from 'path';
import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { z } from 'zod';
import { apiClient } from '../../../client/src/api/client.js';
import {
  fetchIFinderProfileConfig,
  fetchIFinderProfiles,
  searchIFinderDocuments,
  searchIFinderFacetValues
} from '../../../client/src/api/endpoints/ifinderBrowser.js';
import * as apiIndex from '../../../client/src/api/index.js';
import { addProjectItem, addProjectItems } from '../../../client/src/api/endpoints/projects.js';
import { addAdminProjectItem, addAdminProjectItems } from '../../../client/src/api/adminApi.js';
import { enhanceApiError } from '../../../client/src/api/utils/apiErrors.js';
import {
  FILE_TYPES,
  browserErrorOf,
  errorCodeOf,
  isAbort,
  normalizeHit,
  normalizeSearchPage,
  problemOf
} from '../../../client/src/features/ifinder-browser/contract.js';
import { API_ERROR_CODES } from '../../../shared/apiErrors.js';
import { NO_HITS_QUERY, createIFinderBrowserApiMock } from './helpers/ifinderBrowserApiMock.js';

const FIXTURE_DIR = path.resolve(__dirname, '../../fixtures/ifinder-browser');
const readFixture = name =>
  JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));
const ERROR_FIXTURES = fs
  .readdirSync(path.join(FIXTURE_DIR, 'errors'))
  .filter(file => file.endsWith('.json'))
  .map(file => file.replace(/\.json$/, ''))
  .sort();

/**
 * Answer every request of `apiClient` with `respond(config)` and record each
 * request (`url`, `method`, `params`, parsed `data`, `signal`).
 */
function captureRequests(respond = () => ({ status: 200, data: {} })) {
  const requests = [];
  apiClient.defaults.adapter = async config => {
    requests.push({
      url: config.url,
      method: config.method,
      params: config.params,
      data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      signal: config.signal
    });
    const answer = await respond(config);
    return { headers: {}, statusText: 'OK', ...answer, config };
  };
  return requests;
}

/** Make the server answer with a problem fixture, as an axios adapter rejects for a 4xx/5xx. */
function answerWithProblem(name, headers = {}) {
  const problem = readFixture(`errors/${name}`);
  apiClient.defaults.adapter = async config => {
    const response = {
      status: problem.status,
      statusText: problem.title,
      data: problem,
      headers: new AxiosHeaders({ 'content-type': 'application/problem+json', ...headers }),
      config
    };
    throw new AxiosError(
      `Request failed with status code ${problem.status}`,
      problem.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      {},
      response
    );
  };
  return problem;
}

/** An adapter that stays pending until the request's signal aborts, as the XHR adapter does. */
function answerOnlyWhenAborted() {
  apiClient.defaults.adapter = config =>
    new Promise((resolve, reject) => {
      config.signal.addEventListener('abort', () => reject(new CanceledError(null, null, config)), {
        once: true
      });
    });
}

beforeEach(() => {
  // handleApiResponse logs every failed call; the failures here are on purpose.
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('iFinder browser API: routes, bodies and signals (plan 4.1/4.2)', () => {
  test('E1 fetchIFinderProfiles: GET /integrations/ifinder/profiles with lang and the signal', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('profiles') }));
    const controller = new AbortController();

    const listing = await fetchIFinderProfiles({ lang: 'de', signal: controller.signal });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'get',
      url: '/integrations/ifinder/profiles',
      params: { lang: 'de' }
    });
    expect(requests[0].signal).toBe(controller.signal);
    expect(listing).toEqual(readFixture('profiles'));
  });

  test('E1 without a language sends no lang parameter', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('profiles') }));

    await fetchIFinderProfiles();

    expect(requests[0].params).toBeUndefined();
  });

  test('E2 fetchIFinderProfileConfig: GET …/profiles/{profileId} with the id encoded', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('profile-config') }));
    const controller = new AbortController();

    const config = await fetchIFinderProfileConfig({
      profileId: 'Verträge & Angebote/2025',
      lang: 'en',
      signal: controller.signal
    });

    expect(requests[0]).toMatchObject({
      method: 'get',
      url: '/integrations/ifinder/profiles/Vertr%C3%A4ge%20%26%20Angebote%2F2025',
      params: { lang: 'en' }
    });
    expect(requests[0].signal).toBe(controller.signal);
    expect(config).toEqual(readFixture('profile-config'));
  });

  test('E3 searchIFinderDocuments: POST …/documents/_search with the plan 4.2 body only', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('search-page1') }));
    const controller = new AbortController();
    const filters = [
      { facet: 'application.keyword', values: ['PDF'] },
      { facet: 'navigationTree', node: ['SharePoint', 'Einkauf', 'Verträge'] },
      { facet: 'modificationDate', range: { from: '2025-01-01' } }
    ];

    await searchIFinderDocuments({
      profileId: 'contracts',
      q: 'rahmenvertrag hosting',
      filters,
      sort: 'relevance',
      limit: 20,
      cursor: null,
      facets: true,
      projectId: 'prj_abc',
      lang: 'de',
      documentIds: undefined,
      signal: controller.signal,
      somethingElse: 'never sent'
    });

    expect(requests[0].method).toBe('post');
    expect(requests[0].url).toBe('/integrations/ifinder/documents/_search');
    expect(requests[0].data).toEqual({
      profileId: 'contracts',
      q: 'rahmenvertrag hosting',
      filters,
      sort: 'relevance',
      limit: 20,
      facets: true,
      projectId: 'prj_abc',
      lang: 'de'
    });
    expect(requests[0].signal).toBe(controller.signal);
  });

  test('E3 load more sends the cursor and facets: false', async () => {
    const page1 = readFixture('search-page1');
    const requests = captureRequests(() => ({ status: 200, data: readFixture('search-page2') }));

    await searchIFinderDocuments({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      cursor: page1.nextCursor,
      facets: false
    });

    expect(requests[0].data).toEqual({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      cursor: page1.nextCursor,
      facets: false
    });
  });

  test('E3 browses with an empty q, never "*", and restores a selection with documentIds', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('search-empty') }));

    await searchIFinderDocuments();
    await searchIFinderDocuments({ documentIds: ['d1', 'd2'], facets: false });

    expect(requests[0].data).toEqual({ q: '' });
    expect(requests[1].data).toEqual({ q: '', documentIds: ['d1', 'd2'], facets: false });
  });

  test('E4 searchIFinderFacetValues: POST …/facets/{facetId}/_search with the id encoded', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('tree-child') }));
    const controller = new AbortController();

    const values = await searchIFinderFacetValues({
      facetId: 'navigationTree',
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      node: ['SharePoint', 'Einkauf'],
      limit: 100,
      lang: 'de',
      signal: controller.signal
    });
    await searchIFinderFacetValues({
      facetId: 'a/b c',
      profileId: 'contracts',
      prefix: 'Mus'
    });

    expect(requests[0]).toMatchObject({
      method: 'post',
      url: '/integrations/ifinder/facets/navigationTree/_search',
      data: {
        profileId: 'contracts',
        q: 'rahmenvertrag',
        filters: [{ facet: 'application.keyword', values: ['PDF'] }],
        node: ['SharePoint', 'Einkauf'],
        limit: 100,
        lang: 'de'
      }
    });
    expect(Object.keys(requests[0].data)).not.toContain('facetId');
    expect(requests[0].signal).toBe(controller.signal);
    expect(requests[1].url).toBe('/integrations/ifinder/facets/a%2Fb%20c/_search');
    expect(requests[1].data).toEqual({ profileId: 'contracts', prefix: 'Mus' });
    expect(values).toEqual(readFixture('tree-child'));
  });

  test('E5 addProjectItems: POST /projects/{projectId}/items with { items }', async () => {
    const batch = readFixture('batch-partial');
    const requests = captureRequests(() => ({ status: 201, data: batch }));
    const items = [
      { kind: 'ifinder-document', ref: { documentId: 'd1', searchProfile: 'contracts' } },
      { kind: 'ifinder-document', ref: { documentId: 'd2' } }
    ];

    const result = await addProjectItems('prj_ä/1', items);

    expect(requests[0]).toMatchObject({
      method: 'post',
      url: '/projects/prj_%C3%A4%2F1/items',
      data: { items }
    });
    expect(result).toEqual(batch);
  });

  test('E6 addAdminProjectItems: POST /admin/projects/{projectId}/items with { items }', async () => {
    const batch = readFixture('batch-partial');
    const requests = captureRequests(() => ({ status: 201, data: batch }));
    const items = [{ kind: 'ifinder-document', ref: { documentId: 'd1' } }];

    const result = await addAdminProjectItems('Hand buch', items);

    expect(requests[0]).toMatchObject({
      method: 'post',
      url: '/admin/projects/Hand%20buch/items',
      data: { items }
    });
    expect(result).toEqual(batch);
  });

  test('the single-item adds keep posting the item itself', async () => {
    const requests = captureRequests(() => ({ status: 201, data: { id: 'itm_1' } }));
    const item = { kind: 'url', ref: { url: 'https://example.com' } };

    await addProjectItem('p1', item);
    await addAdminProjectItem('p1', item);

    expect(requests.map(request => [request.url, request.data])).toEqual([
      ['/projects/p1/items', item],
      ['/admin/projects/p1/items', item]
    ]);
  });

  test('the four browser functions are re-exported from api/index.js', () => {
    expect(apiIndex.fetchIFinderProfiles).toBe(fetchIFinderProfiles);
    expect(apiIndex.fetchIFinderProfileConfig).toBe(fetchIFinderProfileConfig);
    expect(apiIndex.searchIFinderDocuments).toBe(searchIFinderDocuments);
    expect(apiIndex.searchIFinderFacetValues).toBe(searchIFinderFacetValues);
    expect(apiIndex.addProjectItems).toBe(addProjectItems);
  });
});

describe('the hook-facing search page', () => {
  test('given a fixture, searchIFinderDocuments resolves with its hits through normalizeHit', async () => {
    const fixture = readFixture('search-page1');
    captureRequests(() => ({ status: 200, data: fixture }));

    const page = await searchIFinderDocuments({ q: 'rahmenvertrag' });

    expect(page.items).toEqual(fixture.items.map(normalizeHit));
    expect(page).toEqual(normalizeSearchPage(fixture));
    expect(page).toMatchObject({
      nextCursor: fixture.nextCursor,
      total: 143,
      truncated: false,
      facets: fixture.facets,
      profileId: 'contracts'
    });
  });

  test('page 2 keeps facets null; an empty search is an empty page', async () => {
    captureRequests(config =>
      JSON.parse(config.data).cursor
        ? { status: 200, data: readFixture('search-page2') }
        : { status: 200, data: readFixture('search-empty') }
    );

    const empty = await searchIFinderDocuments({ q: NO_HITS_QUERY });
    const page2 = await searchIFinderDocuments({ q: 'x', cursor: 'c' });

    expect(empty).toEqual({
      items: [],
      nextCursor: null,
      total: 0,
      truncated: false,
      facets: [],
      profileId: 'contracts'
    });
    expect(page2.facets).toBeNull();
    expect(page2.items).toHaveLength(20);
  });

  test('a hit already in the project keeps its item id', () => {
    const hit = readFixture('search-page1').items.find(entry => entry.inProject);

    expect(normalizeHit(hit).inProject).toEqual({ itemId: hit.inProject.itemId });
  });

  test('a denied hit keeps only its id, whatever else the server sent', () => {
    const denied = readFixture('search-page1').items.find(entry => entry.access === 'denied');

    expect(normalizeHit(denied)).toEqual({
      documentId: denied.documentId,
      access: 'denied',
      title: '',
      fileName: null,
      mediaType: null,
      fileType: 'other',
      sizeBytes: null,
      modifiedAt: null,
      creators: [],
      source: null,
      path: [],
      deepLink: null,
      snippets: [],
      inProject: null
    });
    expect(
      normalizeHit({ ...denied, title: 'Leaked', path: ['Secret'], snippets: [[{ text: 'x' }]] })
    ).toEqual(normalizeHit(denied));
  });

  test('missing optional fields get defaults and an unknown fileType reads as other', () => {
    expect(normalizeHit({ documentId: 'd1', fileType: 'cad' })).toEqual({
      documentId: 'd1',
      access: 'granted',
      title: '',
      fileName: null,
      mediaType: null,
      fileType: 'other',
      sizeBytes: null,
      modifiedAt: null,
      creators: [],
      source: null,
      path: [],
      deepLink: null,
      snippets: [],
      inProject: null
    });
  });

  test('snippets stay segments of text: markup is text, malformed segments are dropped', () => {
    const hit = normalizeHit({
      documentId: 'd1',
      title: 'T',
      snippets: [
        [
          { text: '<img src=x onerror=alert(1)>', match: false },
          { text: 'Rahmenvertrag', match: true },
          { text: 42, match: true },
          null,
          { text: '', match: false },
          { text: 'Ende', match: 'yes' }
        ],
        [],
        'not a snippet'
      ]
    });

    expect(hit.snippets).toEqual([
      [
        { text: '<img src=x onerror=alert(1)>', match: false },
        { text: 'Rahmenvertrag', match: true },
        { text: 'Ende', match: false }
      ]
    ]);
  });

  test('an entry without a document id is dropped from the page', () => {
    const page = normalizeSearchPage({
      items: [{ title: 'no id' }, null, { documentId: 'd1', title: 'ok' }],
      total: 3
    });

    expect(page.items.map(hit => hit.documentId)).toEqual(['d1']);
    expect(page).toMatchObject({ nextCursor: null, total: 3, truncated: false, facets: null });
  });
});

describe('aborted calls', () => {
  test('a call aborted while waiting rejects with an error isAbort recognises, and shows nothing', async () => {
    answerOnlyWhenAborted();
    const controller = new AbortController();

    const pending = searchIFinderDocuments({ q: 'rahmenvertrag', signal: controller.signal });
    controller.abort();
    const error = await pending.catch(caught => caught);

    // handleApiResponse wraps the cancellation with enhanceApiError (status 500, "canceled").
    expect(error.originalError).toBeInstanceOf(CanceledError);
    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
    expect(errorCodeOf(error)).toBeNull();
  });

  test('a call whose signal is already aborted never reaches the server', async () => {
    const requests = captureRequests();
    const controller = new AbortController();
    controller.abort();

    const errors = await Promise.all([
      fetchIFinderProfiles({ signal: controller.signal }).catch(caught => caught),
      fetchIFinderProfileConfig({ profileId: 'contracts', signal: controller.signal }).catch(
        caught => caught
      ),
      searchIFinderFacetValues({
        facetId: 'navigationTree',
        profileId: 'contracts',
        signal: controller.signal
      }).catch(caught => caught)
    ]);

    expect(requests).toHaveLength(0);
    expect(errors.map(isAbort)).toEqual([true, true, true]);
    expect(errors.map(browserErrorOf)).toEqual([null, null, null]);
  });

  test('isAbort knows the cancellation itself, wrapped or not, and nothing else', () => {
    const canceled = new CanceledError();
    const domAbort = new DOMException('The operation was aborted.', 'AbortError');
    const timeout = new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED);

    expect(isAbort(canceled)).toBe(true);
    expect(isAbort(enhanceApiError(canceled))).toBe(true);
    expect(isAbort(domAbort)).toBe(true);
    expect(isAbort(enhanceApiError(domAbort))).toBe(true);

    expect(isAbort(timeout)).toBe(false);
    expect(isAbort(enhanceApiError(timeout))).toBe(false);
    expect(isAbort(new Error('Network Error'))).toBe(false);
    expect(isAbort(null)).toBe(false);
    expect(isAbort(undefined)).toBe(false);
    expect(isAbort('canceled')).toBe(false);
  });
});

describe('problem+json errors (plan 4.4)', () => {
  test.each(ERROR_FIXTURES)('errors/%s.json: errorCodeOf returns its code', async name => {
    const problem = answerWithProblem(name);

    const error = await searchIFinderDocuments({ q: 'rahmenvertrag' }).catch(caught => caught);

    expect(isAbort(error)).toBe(false);
    expect(errorCodeOf(error)).toBe(problem.code);
    expect(errorCodeOf(error.originalError)).toBe(problem.code);
    expect(problemOf(error)).toEqual(problem);
    expect(browserErrorOf(error)).toEqual({
      code: problem.code,
      status: problem.status,
      detail: problem.detail,
      details: problem.details ?? null,
      errors: problem.errors ?? [],
      retryAfter: null,
      timeout: false
    });
  });

  test('a 429 carries Retry-After in seconds', async () => {
    answerWithProblem('rate-limited', { 'retry-after': '30' });

    const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(browserErrorOf(error)).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 30 });
  });

  test('the query syntax error points at /q', async () => {
    answerWithProblem('validation-query-syntax');

    const error = await searchIFinderDocuments({ q: 'Vertrag (2024' }).catch(caught => caught);

    expect(browserErrorOf(error).errors).toEqual([
      expect.objectContaining({ pointer: '/q', code: 'QUERY_SYNTAX' })
    ]);
  });

  test('errorCodeOf never returns axios codes, and null without a problem body', () => {
    const htmlPage = new AxiosError(
      'Request failed',
      AxiosError.ERR_BAD_RESPONSE,
      {},
      {},
      {
        status: 502,
        data: '<html><body>Bad Gateway</body></html>',
        headers: {}
      }
    );
    const network = new AxiosError('Network Error', AxiosError.ERR_NETWORK);
    const timeout = new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED);

    expect(errorCodeOf(htmlPage)).toBeNull();
    expect(errorCodeOf(enhanceApiError(htmlPage))).toBeNull();
    expect(errorCodeOf(network)).toBeNull();
    expect(errorCodeOf(new CanceledError())).toBeNull();
    expect(errorCodeOf(null)).toBeNull();
    expect(browserErrorOf(enhanceApiError(htmlPage))).toMatchObject({ code: null, status: 502 });
    expect(browserErrorOf(enhanceApiError(network))).toMatchObject({
      code: null,
      status: null,
      timeout: false
    });
    expect(browserErrorOf(enhanceApiError(timeout))).toMatchObject({
      code: null,
      status: null,
      timeout: true
    });
  });

  test('every row of plan 4.4 has a fixture', () => {
    const codes = ERROR_FIXTURES.map(name => readFixture(`errors/${name}`).code);

    expect(new Set(codes)).toEqual(
      new Set([
        'VALIDATION_FAILED',
        'INVALID_CURSOR',
        'AUTH_REQUIRED',
        'INTEGRATION_NOT_CONFIGURED',
        'INTEGRATION_NOT_GRANTED',
        'INTEGRATION_SCOPE_NOT_ALLOWED',
        'NOT_FOUND',
        'INTEGRATION_AUTH_REQUIRED',
        'FORBIDDEN',
        'RATE_LIMITED',
        'SERVICE_UNAVAILABLE',
        'UPSTREAM_ERROR',
        'IFINDER_FACET_UNAVAILABLE',
        'TIMEOUT',
        'QUOTA_FILES'
      ])
    );
    const validationItemCodes = ERROR_FIXTURES.flatMap(
      name => readFixture(`errors/${name}`).errors?.map(item => item.code) ?? []
    );
    expect(new Set(validationItemCodes)).toEqual(
      new Set(['UNKNOWN_FACET', 'QUERY_SYNTAX', 'UNSUPPORTED_CHARACTERS'])
    );
  });
});

// ─────────────────────────── fixture shapes (plan 4.3/4.4, written by hand) ───────────────────────────

const id = z.string().min(1).max(200);
const label = z.string().min(1);
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;
const facetId = z.string().regex(FIELD);
const count = z.number().int().nonnegative();
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
// The documentId rule of plan 4.5: ≤ 1024, no whitespace, ", \, (, ), | or control characters.
const documentId = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\s"\\()|\u0000-\u001f\u007f]+$/);
const sortId = z.enum(['relevance', '-modificationDate', 'modificationDate']);
const segment = z.strictObject({ text: z.string().min(1), match: z.boolean() });
const snippet = z
  .array(segment)
  .min(1)
  .refine(parts => parts.map(part => part.text).join('').length <= 300, 'snippet over 300 chars')
  .refine(
    parts => parts.every(part => !/<\/?em\b/i.test(part.text)),
    'iFinder markup left in a snippet'
  );

const e1Schema = z.strictObject({
  items: z.array(z.strictObject({ id, name: label, isDefault: z.boolean() })),
  defaultProfile: id.nullable(),
  fixed: z.boolean(),
  hint: z.enum(['forbidden', 'unavailable', 'no-profiles']).nullable(),
  capabilities: z.strictObject({ tree: z.boolean() }),
  source: z.enum(['ifinder', 'configured-default'])
});

const facetConfig = z.strictObject({
  id: facetId,
  label,
  kind: z.enum(['terms', 'tree', 'date']),
  expanded: z.boolean().optional(),
  presets: z.array(z.string().regex(/^\d+[dm]$/)).optional()
});
const e2Base = {
  id,
  name: label,
  facets: z.array(facetConfig).max(10),
  sortOptions: z.array(z.strictObject({ id: sortId, label })).min(1)
};
const e2Schema = z.union([
  z.strictObject({ ...e2Base, source: z.literal('ifinder') }),
  z.strictObject({
    ...e2Base,
    source: z.literal('fallback'),
    fallbackReason: z.enum(['forbidden', 'unavailable', 'unreadable', 'legacy_facets'])
  })
]);

const inProject = z.strictObject({ itemId: z.string().regex(/^itm_[A-Za-z0-9_-]+$/) }).optional();
const grantedHit = z.strictObject({
  documentId,
  access: z.literal('granted').optional(),
  title: label,
  fileName: z.string().min(1),
  mediaType: z.string().regex(/^[a-z]+\/[\w.+-]+$/),
  fileType: z.enum(FILE_TYPES),
  sizeBytes: count,
  modifiedAt: isoDateTime,
  creators: z.array(label),
  source: label,
  path: z.array(label),
  deepLink: z.url(),
  snippets: z.array(snippet).max(3),
  inProject
});
const deniedHit = z.strictObject({
  documentId,
  access: z.literal('denied'),
  title: z.null(),
  fileName: z.null(),
  mediaType: z.null(),
  fileType: z.null(),
  sizeBytes: z.null(),
  modifiedAt: z.null(),
  creators: z.array(z.never()),
  source: z.null(),
  path: z.array(z.never()),
  deepLink: z.null(),
  snippets: z.array(z.never()),
  inProject
});
const facetBlock = z.strictObject({
  id: facetId,
  label,
  kind: z.enum(['terms', 'tree', 'date']),
  values: z.array(z.strictObject({ value: label, label, count, selected: z.boolean() })),
  hasMore: z.boolean()
});
const e3Schema = z.strictObject({
  items: z.array(z.union([grantedHit, deniedHit])).max(50),
  nextCursor: z.string().max(200).nullable(),
  total: count,
  truncated: z.boolean(),
  facets: z.array(facetBlock).max(10).nullable(),
  profileId: id
});

const termsValue = z.strictObject({ value: label, label, count });
const treeValue = z.strictObject({
  value: label,
  label,
  count,
  hasChildren: z.boolean(),
  node: z.array(z.string().min(1).max(500)).min(1).max(32)
});
const e4Schema = items =>
  z.strictObject({
    items: z.array(items).max(1000),
    nextCursor: z.null(),
    complete: z.boolean(),
    filtered: z.boolean()
  });

const projectItem = z.object({
  id: z.string().regex(/^itm_[A-Za-z0-9_-]+$/),
  kind: z.literal('ifinder-document'),
  name: label,
  ref: z.strictObject({ documentId, searchProfile: id.optional() }),
  status: z.string()
});
const e5Schema = z.strictObject({
  items: z.array(projectItem),
  added: z.array(documentId),
  alreadyMember: z.array(documentId),
  skipped: z.array(z.strictObject({ documentId, code: z.string().regex(/^[A-Z][A-Z0-9_]+$/) }))
});

const problemSchema = z.strictObject({
  type: z.string().regex(/^urn:ihub:problem:[A-Z][A-Z0-9_]+$/),
  title: label,
  status: z.number().int().min(400).max(599),
  detail: label,
  code: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
  details: z.record(z.string(), z.unknown()).optional(),
  errors: z
    .array(
      z.strictObject({ pointer: z.string().regex(/^(\/[^/]+)+$/), code: label, message: label })
    )
    .min(1)
    .optional()
});

describe('fixture shapes', () => {
  const RESPONSE_SCHEMAS = {
    profiles: e1Schema,
    'profile-config': e2Schema,
    'profile-config-fallback': e2Schema,
    'search-page1': e3Schema,
    'search-page2': e3Schema,
    'search-empty': e3Schema,
    'facet-values': e4Schema(termsValue),
    'tree-root': e4Schema(treeValue),
    'tree-child': e4Schema(treeValue),
    'batch-partial': e5Schema
  };

  test('the folder holds exactly the files the README lists', () => {
    const readme = fs.readFileSync(path.join(FIXTURE_DIR, 'README.md'), 'utf8');
    const files = [
      ...Object.keys(RESPONSE_SCHEMAS).map(name => `${name}.json`),
      ...ERROR_FIXTURES.map(name => `${name}.json`)
    ];
    const onDisk = fs.readdirSync(FIXTURE_DIR).filter(file => file.endsWith('.json'));

    expect(onDisk.sort()).toEqual(
      Object.keys(RESPONSE_SCHEMAS)
        .map(n => `${n}.json`)
        .sort()
    );
    for (const file of files) expect(readme).toContain(`\`${file}\``);
  });

  test.each(Object.keys(RESPONSE_SCHEMAS))('%s.json matches plan 4.3', name => {
    const result = RESPONSE_SCHEMAS[name].safeParse(readFixture(name));

    expect(result.success ? [] : result.error.issues).toEqual([]);
  });

  test.each(ERROR_FIXTURES)('errors/%s.json is a problem of the registry', name => {
    const problem = readFixture(`errors/${name}`);
    const result = problemSchema.safeParse(problem);

    expect(result.success ? [] : result.error.issues).toEqual([]);
    expect(problem.type).toBe(`urn:ihub:problem:${problem.code}`);
    // IFINDER_FACET_UNAVAILABLE is the one new code (plan 2.4.6); S4b registers it.
    const registered =
      API_ERROR_CODES[problem.code] ?? { IFINDER_FACET_UNAVAILABLE: 502 }[problem.code];
    expect(registered).toBe(problem.status);
    expect(problem.errors === undefined || problem.code === 'VALIDATION_FAILED').toBe(true);
  });

  test('page 1 is a full first page with one hit in the project and one denied hit', () => {
    const page1 = readFixture('search-page1');
    const page2 = readFixture('search-page2');
    const ids = [...page1.items, ...page2.items].map(hit => hit.documentId);

    expect(page1.items).toHaveLength(20);
    expect(page1.items.filter(hit => hit.inProject)).toHaveLength(1);
    expect(page1.items.filter(hit => hit.access === 'denied')).toHaveLength(1);
    expect(new Set(page1.items.map(hit => hit.fileType).filter(Boolean))).toEqual(
      new Set(FILE_TYPES)
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(page1.facets).not.toBeNull();
    expect(page2.facets).toBeNull();
    expect(page2.total).toBe(page1.total);
  });

  test('the cursors have the real format: base64url({ v: 1, o, h })', () => {
    const decode = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const first = decode(readFixture('search-page1').nextCursor);
    const second = decode(readFixture('search-page2').nextCursor);

    expect(first).toEqual({ v: 1, o: 20, h: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(second).toEqual({ v: 1, o: 40, h: first.h });
  });

  test('facet blocks and filters only name facets of the profile config', () => {
    const facetIds = readFixture('profile-config').facets.map(facet => facet.id);

    for (const block of readFixture('search-page1').facets) {
      expect(facetIds).toContain(block.id);
    }
  });

  test('tree values carry the path the server built from the request node plus the term', () => {
    for (const item of readFixture('tree-root').items) expect(item.node).toEqual([item.value]);
    for (const item of readFixture('tree-child').items) {
      expect(item.node).toEqual(['SharePoint', 'Einkauf', item.value]);
    }
  });

  test('the batch answers the hits of page 1: items for added and alreadyMember', () => {
    const batch = readFixture('batch-partial');
    const page1 = readFixture('search-page1');
    const inProjectHit = page1.items.find(hit => hit.inProject);

    expect(batch.items.map(item => item.ref.documentId)).toEqual([
      ...batch.added,
      ...batch.alreadyMember
    ]);
    expect(batch.alreadyMember).toEqual([inProjectHit.documentId]);
    expect(batch.items.find(item => item.ref.documentId === inProjectHit.documentId).id).toBe(
      inProjectHit.inProject.itemId
    );
    for (const item of batch.items) {
      const hit = page1.items.find(entry => entry.documentId === item.ref.documentId);
      expect(item.name).toBe(hit.title);
    }
  });
});

describe('the jest mock helper answers like the real functions', () => {
  const api = createIFinderBrowserApiMock();

  beforeEach(() => api.__control.reset());

  test('search resolves with the normalised fixture pages', async () => {
    const page1 = await api.searchIFinderDocuments({ q: 'rahmenvertrag' });
    const page2 = await api.searchIFinderDocuments({
      q: 'rahmenvertrag',
      cursor: page1.nextCursor
    });
    const empty = await api.searchIFinderDocuments({ q: NO_HITS_QUERY });

    expect(page1).toEqual(normalizeSearchPage(readFixture('search-page1')));
    expect(page1.items).toEqual(readFixture('search-page1').items.map(normalizeHit));
    expect(page2).toEqual(normalizeSearchPage(readFixture('search-page2')));
    expect(empty.items).toEqual([]);
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(3);
  });

  test('an unknown cursor and an unknown profile reject with their problem codes', async () => {
    const cursorError = await api
      .searchIFinderDocuments({ q: 'x', cursor: 'stale' })
      .catch(caught => caught);
    const profileError = await api
      .fetchIFinderProfileConfig({ profileId: 'hr' })
      .catch(caught => caught);

    expect(errorCodeOf(cursorError)).toBe('INVALID_CURSOR');
    expect(errorCodeOf(profileError)).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(await api.fetchIFinderProfileConfig({ profileId: 'offers' })).toEqual(
      readFixture('profile-config-fallback')
    );
  });

  test('facet values answer terms, tree root and tree children; restore returns known ids', async () => {
    const page1 = readFixture('search-page1');

    expect(await api.searchIFinderFacetValues({ facetId: 'sourceName.keyword' })).toEqual(
      readFixture('facet-values')
    );
    expect(await api.searchIFinderFacetValues({ facetId: 'navigationTree', node: [] })).toEqual(
      readFixture('tree-root')
    );
    expect(
      await api.searchIFinderFacetValues({
        facetId: 'navigationTree',
        node: ['SharePoint', 'Einkauf']
      })
    ).toEqual(readFixture('tree-child'));
    const restored = await api.searchIFinderDocuments({
      documentIds: [page1.items[2].documentId, 'gone']
    });
    expect(restored.items.map(hit => hit.documentId)).toEqual([page1.items[2].documentId]);
  });

  test('rejectNext rejects once with a problem fixture, as the real function would', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'rate-limited', { retryAfter: 30 });

    const error = await api.searchIFinderDocuments({ q: 'x' }).catch(caught => caught);
    const next = await api.searchIFinderDocuments({ q: 'x' });

    expect(browserErrorOf(error)).toMatchObject({
      code: 'RATE_LIMITED',
      status: 429,
      retryAfter: 30
    });
    expect(next.items).toHaveLength(20);
  });

  test('hangNext stays pending until the signal aborts, then rejects as aborted', async () => {
    api.__control.hangNext('searchIFinderDocuments');
    const controller = new AbortController();
    let settled = false;

    const pending = api
      .searchIFinderDocuments({ q: 'x', signal: controller.signal })
      .catch(caught => caught)
      .finally(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(settled).toBe(false);
    controller.abort();
    const error = await pending;

    expect(isAbort(error)).toBe(true);
    expect(browserErrorOf(error)).toBeNull();
  });

  test('deferNext hands the answer to the test', async () => {
    const deferred = api.__control.deferNext('addProjectItems');

    const pending = api.addProjectItems('p1', [
      { kind: 'ifinder-document', ref: { documentId: 'd' } }
    ]);
    deferred.resolve({ items: [], added: [], alreadyMember: ['d'], skipped: [] });

    expect(await pending).toEqual({ items: [], added: [], alreadyMember: ['d'], skipped: [] });
    expect(deferred.args[0]).toBe('p1');
  });
});
