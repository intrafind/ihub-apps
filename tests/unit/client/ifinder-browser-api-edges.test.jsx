// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edges of the iFinder browser's API client (slice S6a) that
 * `ifinder-browser-api.test.jsx` does not cover: what the client sends for
 * the request members of plan 4.2 at their edges (`q`, `facets`, `limit`,
 * `documentIds`, `lang`), ids with characters a path must encode, no client
 * cache or deduplication, denied hits and snippets as the hooks receive them
 * from a live call, the batch adds' errors, and `Retry-After` forms.
 *
 * Client decisions pinned here (plan 4.2 leaves them to the server):
 * - `limit` is passed as given; the server caps it at 50 (backend.md E3:
 *   "cap, not reject"). The client never clamps or drops it.
 * - `facets` is passed as given, `false` included, with or without a cursor;
 *   the server ignores it with a cursor.
 *
 * Drives the real functions against a real axios instance, as
 * `ifinder-browser-api.test.jsx` does.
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
import { AxiosError, AxiosHeaders } from 'axios';
import { apiClient } from '../../../client/src/api/client.js';
import {
  fetchIFinderProfileConfig,
  fetchIFinderProfiles,
  searchIFinderDocuments,
  searchIFinderFacetValues
} from '../../../client/src/api/endpoints/ifinderBrowser.js';
import { addProjectItems } from '../../../client/src/api/endpoints/projects.js';
import { addAdminProjectItems } from '../../../client/src/api/adminApi.js';
import {
  browserErrorOf,
  errorCodeOf,
  isAbort,
  normalizeHit
} from '../../../client/src/features/ifinder-browser/contract.js';

const FIXTURE_DIR = path.resolve(__dirname, '../../fixtures/ifinder-browser');
const readFixture = name =>
  JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));

/** Answer every request with `respond(config)` and record what the adapter got. */
function captureRequests(respond = () => ({ status: 200, data: readFixture('search-empty') })) {
  const requests = [];
  apiClient.defaults.adapter = async config => {
    requests.push({
      url: config.url,
      fullUrl: apiClient.getUri(config),
      method: config.method,
      params: config.params,
      rawData: config.data,
      data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data
    });
    const answer = await respond(config);
    return { headers: {}, statusText: 'OK', ...answer, config };
  };
  return requests;
}

/** Make the server answer with a problem fixture and optional headers. */
function answerWithProblem(name, headers = {}) {
  const problem = readFixture(`errors/${name}`);
  apiClient.defaults.adapter = async config => {
    throw new AxiosError(
      `Request failed with status code ${problem.status}`,
      problem.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      {},
      {
        status: problem.status,
        statusText: problem.title,
        data: problem,
        headers: new AxiosHeaders({ 'content-type': 'application/problem+json', ...headers }),
        config
      }
    );
  };
  return problem;
}

const AWKWARD_IDS = {
  slash: 'Verträge/2025',
  percent: '100%-Ziel',
  percentEncodedLooking: 'a%2Fb',
  umlauts: 'Größenänderung',
  queryAndFragment: 'x?y=1#z',
  space: 'Hand buch'
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('E3 body members at their edges (plan 4.2)', () => {
  // DEFECT (reported): `searchIFinderDocuments` spreads the request over `{ q: '' }`, so an
  // explicit `q: undefined` or `q: null` overrides the default and `bodyOf` then drops q. Plan
  // 4.2 lists q without `?` and the S6a handover (decision 7) says "q is always sent"; a hook
  // that passes its query state before the user typed sends a body without q.
  // client/src/api/endpoints/ifinderBrowser.js:131
  test.failing(
    'DEFECT: Given q is undefined, when searching, then q is still sent as ""',
    async () => {
      const requests = captureRequests();

      await searchIFinderDocuments({ profileId: 'contracts', q: undefined });

      expect(requests[0].data).toEqual({ profileId: 'contracts', q: '' });
    }
  );

  test.failing(
    'DEFECT: Given q is null (a cleared search field), when searching, then q is sent as ""',
    async () => {
      const requests = captureRequests();

      await searchIFinderDocuments({ profileId: 'contracts', q: null });

      expect(requests[0].data).toEqual({ profileId: 'contracts', q: '' });
    }
  );

  test('Given no q at all, when searching, then q is sent as "" (browse)', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ profileId: 'contracts' });

    expect(requests[0].data).toEqual({ profileId: 'contracts', q: '' });
  });

  test('Given the review step (plan 4.1 E7), when it asks for a count and the top 5, then limit 5 and facets false are sent without a cursor', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [],
      sort: 'relevance',
      limit: 5,
      facets: false
    });

    expect(requests[0].data).toEqual({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [],
      sort: 'relevance',
      limit: 5,
      facets: false
    });
    expect(requests[0].rawData).toContain('"facets":false');
  });

  test('Given facets true with a cursor, when loading more, then the client passes it as given (the server ignores it on page 2+)', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ q: 'x', cursor: 'abc', facets: true });

    expect(requests[0].data).toEqual({ q: 'x', cursor: 'abc', facets: true });
  });

  test('Given no facets member, when searching, then none is sent and the server default (true) applies', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ q: 'x' });

    expect(requests[0].data).not.toHaveProperty('facets');
  });

  test('Given a limit above the cap of 50, when searching, then the client sends it unchanged (the server caps, it does not reject)', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ q: 'x', limit: 80 });

    expect(requests[0].data.limit).toBe(80);
  });

  test('Given documentIds with "/", "%", umlauts and a colon, when restoring a selection, then they reach the body verbatim, not URL-encoded', async () => {
    const requests = captureRequests();
    const documentIds = [
      'sharepoint-einkauf:8798f082-5bac-dd3c-d061-14840e95b866',
      'share/point:Verträge/2025',
      '100%-Ziel',
      'a%2Fb'
    ];

    await searchIFinderDocuments({ documentIds, facets: false });

    expect(requests[0].data).toEqual({ q: '', documentIds, facets: false });
  });

  test('Given a filter list, when searching, then it is sent deep-equal and the caller objects are not changed', async () => {
    const requests = captureRequests();
    const filters = [
      { facet: 'application.keyword', values: ['PDF', 'Word'], exclude: true },
      { facet: 'navigationTree', node: ['SharePoint', 'Prüfberichte [alt]'] },
      { facet: 'modificationDate', range: { to: '2025-12-31' } }
    ];
    const request = { q: 'x', filters, signal: new AbortController().signal };
    const before = JSON.stringify({ q: request.q, filters });

    await searchIFinderDocuments(request);

    expect(requests[0].data.filters).toEqual(filters);
    expect(JSON.stringify({ q: request.q, filters: request.filters })).toBe(before);
    expect(request.signal).toBeDefined();
  });

  test('Given only members outside plan 4.2 besides q, when searching, then only q is sent (the server schema is strict)', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ q: 'x', page: 2, offset: 20, pageSize: 50, userId: 'u1' });

    expect(requests[0].data).toEqual({ q: 'x' });
  });

  test('Given a q with characters that look like markup or query syntax, when searching, then it goes in the body only, never in the URL', async () => {
    const requests = captureRequests();
    const q = 'Vertrag (2024 & <b>"Müller"</b>';

    await searchIFinderDocuments({ q });

    expect(requests[0].data.q).toBe(q);
    expect(requests[0].fullUrl).toBe('/api/integrations/ifinder/documents/_search');
    expect(requests[0].params).toBeUndefined();
  });
});

describe('E4 body members', () => {
  test('Given node [] (the tree root), when asking for folder values, then node: [] is sent, not dropped', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('tree-root') }));

    await searchIFinderFacetValues({ facetId: 'navigationTree', profileId: 'contracts', node: [] });

    expect(requests[0].data).toEqual({ profileId: 'contracts', node: [] });
  });

  test('Given members outside plan 4.2 E4 (cursor, sort, facets), when asking for values, then they are not sent', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('facet-values') }));

    await searchIFinderFacetValues({
      facetId: 'sourceName.keyword',
      profileId: 'contracts',
      cursor: 'c',
      sort: 'relevance',
      facets: true,
      documentIds: ['d1']
    });

    expect(requests[0].data).toEqual({ profileId: 'contracts' });
  });

  test('Given a limit above the cap of 1000, when asking for values, then the client sends it unchanged', async () => {
    const requests = captureRequests(() => ({ status: 200, data: readFixture('facet-values') }));

    await searchIFinderFacetValues({ facetId: 'sourceName.keyword', profileId: 'p', limit: 5000 });

    expect(requests[0].data.limit).toBe(5000);
  });
});

describe('lang (plan 4.1/4.2)', () => {
  test('Given lang, when calling E1 and E2, then it is a query parameter, and E3/E4 carry it in the body', async () => {
    const requests = captureRequests(() => ({ status: 200, data: {} }));

    await fetchIFinderProfiles({ lang: 'de' });
    await fetchIFinderProfileConfig({ profileId: 'contracts', lang: 'de' });
    await searchIFinderDocuments({ q: 'x', lang: 'de' });
    await searchIFinderFacetValues({ facetId: 'f', profileId: 'p', lang: 'de' });

    expect(requests.map(request => request.fullUrl)).toEqual([
      '/api/integrations/ifinder/profiles?lang=de',
      '/api/integrations/ifinder/profiles/contracts?lang=de',
      '/api/integrations/ifinder/documents/_search',
      '/api/integrations/ifinder/facets/f/_search'
    ]);
    expect(requests[2].data.lang).toBe('de');
    expect(requests[3].data.lang).toBe('de');
  });

  test('Given an empty or missing lang, when calling E1 or E2, then no lang parameter is sent', async () => {
    const requests = captureRequests(() => ({ status: 200, data: {} }));

    await fetchIFinderProfiles({ lang: '' });
    await fetchIFinderProfileConfig({ profileId: 'contracts', lang: undefined });

    expect(requests.map(request => request.fullUrl)).toEqual([
      '/api/integrations/ifinder/profiles',
      '/api/integrations/ifinder/profiles/contracts'
    ]);
  });

  test('Given a region-tagged lang, when calling E1, then it is URL-encoded as one parameter', async () => {
    const requests = captureRequests(() => ({ status: 200, data: {} }));

    await fetchIFinderProfiles({ lang: 'de-DE' });

    expect(requests[0].fullUrl).toBe('/api/integrations/ifinder/profiles?lang=de-DE');
  });
});

describe('ids in a path are encoded as one segment', () => {
  test.each(Object.entries(AWKWARD_IDS))(
    'Given a profile id with %s, when fetching its config, then the path holds it as one encoded segment',
    async (_, profileId) => {
      const requests = captureRequests(() => ({ status: 200, data: {} }));

      await fetchIFinderProfileConfig({ profileId });

      expect(requests[0].url).toBe(
        `/integrations/ifinder/profiles/${encodeURIComponent(profileId)}`
      );
      expect(requests[0].fullUrl.split('?')[0].split('/')).toHaveLength(6);
      expect(requests[0].fullUrl).not.toContain('#');
      expect(decodeURIComponent(requests[0].url.split('/').pop())).toBe(profileId);
    }
  );

  test.each(Object.entries(AWKWARD_IDS))(
    'Given a facet id with %s, when asking for its values, then the path holds it as one encoded segment',
    async (_, facetId) => {
      const requests = captureRequests(() => ({ status: 200, data: {} }));

      await searchIFinderFacetValues({ facetId, profileId: 'contracts' });

      expect(requests[0].url).toBe(
        `/integrations/ifinder/facets/${encodeURIComponent(facetId)}/_search`
      );
      expect(requests[0].data).not.toHaveProperty('facetId');
    }
  );

  test.each(Object.entries(AWKWARD_IDS))(
    'Given a project id with %s, when adding a batch (E5 and E6), then the path holds it as one encoded segment',
    async (_, projectId) => {
      const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));
      const items = [{ kind: 'ifinder-document', ref: { documentId: 'd1' } }];

      await addProjectItems(projectId, items);
      await addAdminProjectItems(projectId, items);

      expect(requests.map(request => request.url)).toEqual([
        `/projects/${encodeURIComponent(projectId)}/items`,
        `/admin/projects/${encodeURIComponent(projectId)}/items`
      ]);
    }
  );

  test('Given batch items whose document ids hold "/", "%" and umlauts, when adding, then the ids reach the body verbatim', async () => {
    const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));
    const items = Object.values(AWKWARD_IDS)
      .filter(documentId => !/\s/.test(documentId))
      .map(documentId => ({
        kind: 'ifinder-document',
        ref: { documentId, searchProfile: 'contracts' }
      }));

    await addProjectItems('p1', items);
    await addAdminProjectItems('p1', items);

    expect(requests[0].data).toEqual({ items });
    expect(requests[1].data).toEqual({ items });
  });
});

describe('no client cache, no deduplication (S6a decision 11)', () => {
  test('Given two identical searches at once, when both run, then both reach the server and each gets its own answer', async () => {
    let answered = 0;
    const requests = captureRequests(() => {
      answered += 1;
      return { status: 200, data: { ...readFixture('search-empty'), total: answered } };
    });

    const [first, second] = await Promise.all([
      searchIFinderDocuments({ q: 'x' }),
      searchIFinderDocuments({ q: 'x' })
    ]);

    expect(requests).toHaveLength(2);
    expect(new Set([first.total, second.total])).toEqual(new Set([1, 2]));
  });

  test('Given the profile list fetched twice, when the server changed in between, then the second call shows the change', async () => {
    let call = 0;
    captureRequests(() => {
      call += 1;
      const profiles = readFixture('profiles');
      return { status: 200, data: call === 1 ? profiles : { ...profiles, items: [] } };
    });

    const first = await fetchIFinderProfiles();
    const second = await fetchIFinderProfiles();

    expect(first.items).toHaveLength(3);
    expect(second.items).toEqual([]);
  });
});

describe('what the hooks receive from a live search', () => {
  test('Given the server sends a denied hit with a title, path, snippets and link, when the search resolves, then none of them reaches the hook', async () => {
    const page = readFixture('search-page1');
    const denied = page.items.find(hit => hit.access === 'denied');
    Object.assign(denied, {
      title: 'Gehaltsliste Vorstand 2026',
      fileName: 'gehalt-vorstand.xlsx',
      path: ['HR', 'Vorstand'],
      creators: ['Mustermann, Erika'],
      source: 'SharePoint HR',
      deepLink: 'https://sharepoint.example.com/hr/gehalt-vorstand.xlsx',
      snippets: [[{ text: 'Gehalt', match: true }]],
      sizeBytes: 1234,
      modifiedAt: '2026-01-01T00:00:00Z',
      fileType: 'excel',
      mediaType: 'application/vnd.ms-excel'
    });
    captureRequests(() => ({ status: 200, data: page }));

    const result = await searchIFinderDocuments({ q: 'x' });
    const hit = result.items.find(entry => entry.documentId === denied.documentId);

    expect(hit.access).toBe('denied');
    expect(hit.title).toBe('');
    const serialized = JSON.stringify(hit);
    for (const leak of [
      'Gehalt',
      'gehalt',
      'Vorstand',
      'Mustermann',
      'HR',
      'example.com',
      'excel'
    ]) {
      expect(serialized).not.toContain(leak);
    }
  });

  test('Given a denied hit already in the project, when normalised, then it keeps inProject so the row can show "in project"', () => {
    expect(
      normalizeHit({ documentId: 'd1', access: 'denied', inProject: { itemId: 'itm_1' } }).inProject
    ).toEqual({ itemId: 'itm_1' });
  });

  test('Given a snippet the server sent as an HTML string, when normalised, then it is dropped, never kept as markup', () => {
    const hit = normalizeHit({
      documentId: 'd1',
      title: 'T',
      snippets: ['der <em>Rahmenvertrag</em>', [{ text: 'ok', match: false }]]
    });

    expect(hit.snippets).toEqual([[{ text: 'ok', match: false }]]);
  });

  test('Given a snippet segment with extra members (html, offset), when normalised, then only text and match remain', () => {
    const hit = normalizeHit({
      documentId: 'd1',
      title: 'T',
      snippets: [
        [{ text: 'Rahmenvertrag', match: true, html: '<em>Rahmenvertrag</em>', offset: 3 }]
      ]
    });

    expect(hit.snippets).toEqual([[{ text: 'Rahmenvertrag', match: true }]]);
    expect(Object.keys(hit.snippets[0][0])).toEqual(['text', 'match']);
  });

  test('Given a snippet that is not an array at all, when normalised, then the hit has no snippets', () => {
    for (const snippets of ['<em>x</em>', { 0: [{ text: 'x' }] }, null, 42]) {
      expect(normalizeHit({ documentId: 'd1', title: 'T', snippets }).snippets).toEqual([]);
    }
  });

  test('Given a readable hit with unknown members, when normalised, then only the members of plan 4.3 remain', () => {
    const hit = normalizeHit({
      documentId: 'd1',
      title: 'T',
      score: 3.2,
      teasers: ['<em>x</em>'],
      raw: { secret: true }
    });

    expect(Object.keys(hit).sort()).toEqual(
      [
        'access',
        'creators',
        'deepLink',
        'documentId',
        'fileName',
        'fileType',
        'inProject',
        'mediaType',
        'modifiedAt',
        'path',
        'sizeBytes',
        'snippets',
        'source',
        'title'
      ].sort()
    );
  });

  test('Given a negative or non-numeric size, when normalised, then sizeBytes is null; 0 is kept', () => {
    expect(normalizeHit({ documentId: 'd', sizeBytes: -1 }).sizeBytes).toBeNull();
    expect(normalizeHit({ documentId: 'd', sizeBytes: '12' }).sizeBytes).toBeNull();
    expect(normalizeHit({ documentId: 'd', sizeBytes: Number.NaN }).sizeBytes).toBeNull();
    expect(normalizeHit({ documentId: 'd', sizeBytes: 0 }).sizeBytes).toBe(0);
  });

  test('Given a page with a total that is not a non-negative integer, when normalised through the search, then total falls back to the hits it holds', async () => {
    captureRequests(() => ({
      status: 200,
      data: { items: [{ documentId: 'd1', title: 'T' }], total: '143' }
    }));

    const page = await searchIFinderDocuments({ q: 'x' });

    expect(page.total).toBe(1);
  });
});

describe('batch add errors (E5/E6)', () => {
  test('Given the project is full, when adding through E5, then the hook reads QUOTA_FILES with limit and used, and the message is the server detail', async () => {
    const problem = answerWithProblem('quota-files');

    const error = await addProjectItems('p1', [
      { kind: 'ifinder-document', ref: { documentId: 'd1' } }
    ]).catch(caught => caught);

    expect(browserErrorOf(error)).toEqual({
      code: 'QUOTA_FILES',
      status: 413,
      detail: problem.detail,
      details: { limit: 50, used: 50 },
      errors: [],
      retryAfter: null,
      timeout: false
    });
    // A 413 with an iHub code must not read as "a proxy refused the request".
    expect(error.message).toBe(problem.detail);
  });

  test('Given the project is full, when adding through E6, then the raw axios error makeAdminApiCall rethrows reads the same', async () => {
    answerWithProblem('quota-files');

    const error = await addAdminProjectItems('p1', [
      { kind: 'ifinder-document', ref: { documentId: 'd1' } }
    ]).catch(caught => caught);

    expect(isAbort(error)).toBe(false);
    expect(errorCodeOf(error)).toBe('QUOTA_FILES');
    expect(browserErrorOf(error)).toMatchObject({ status: 413, details: { limit: 50, used: 50 } });
  });

  test('Given an invalid entry, when adding through E5, then VALIDATION_FAILED with its errors reaches the hook', async () => {
    apiClient.defaults.adapter = async config => {
      throw new AxiosError(
        'Request failed with status code 400',
        AxiosError.ERR_BAD_REQUEST,
        config,
        {},
        {
          status: 400,
          data: {
            type: 'urn:ihub:problem:VALIDATION_FAILED',
            title: 'Some of the entered data is not valid.',
            status: 400,
            detail: 'Some of the entered data is not valid.',
            code: 'VALIDATION_FAILED',
            errors: [{ pointer: '/items/3/ref/documentId', code: 'too_big', message: 'Too long' }]
          },
          headers: {},
          config
        }
      );
    };

    const error = await addProjectItems('p1', []).catch(caught => caught);

    expect(browserErrorOf(error).errors).toEqual([
      expect.objectContaining({ pointer: '/items/3/ref/documentId' })
    ]);
  });
});

describe('Retry-After forms', () => {
  test('Given Retry-After as an HTTP date, when the search is rate limited, then retryAfter is null (only seconds are read)', async () => {
    answerWithProblem('rate-limited', { 'retry-after': 'Wed, 02 Dec 2026 09:15:00 GMT' });

    const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(browserErrorOf(error)).toMatchObject({ code: 'RATE_LIMITED', retryAfter: null });
  });

  test('Given Retry-After 0, when rate limited, then retryAfter is 0 (retry at once), not null', async () => {
    answerWithProblem('rate-limited', { 'retry-after': '0' });

    const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(browserErrorOf(error).retryAfter).toBe(0);
  });

  test('Given Retry-After on a plain header object (not AxiosHeaders), then it is read in either case', () => {
    const errorWith = headers => ({ response: { status: 429, data: {}, headers } });

    expect(browserErrorOf(errorWith({ 'retry-after': '12' })).retryAfter).toBe(12);
    expect(browserErrorOf(errorWith({ 'Retry-After': '7' })).retryAfter).toBe(7);
  });
});
