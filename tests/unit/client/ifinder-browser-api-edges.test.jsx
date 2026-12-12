// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edges of the iFinder browser's API client (slice S6a) that
 * `ifinder-browser-api.test.jsx` does not cover: what the client sends for
 * the request members of plan 4.2 at their edges (`q`, `facets`, `limit`,
 * `documentIds`, `lang`), ids with characters a path must encode and ids no
 * path may hold, no client cache or deduplication, hits and snippets as the
 * hooks receive them from a live call (including a hit wrongly marked with
 * `access`), the batch adds' errors, `Retry-After` forms and timeouts, and
 * the normalised answers of E1, E2, E3 facets and E4.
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
import { AxiosError, AxiosHeaders, CanceledError } from 'axios';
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
  MAX_BATCH_ITEMS,
  MAX_RESTORE_DOCUMENT_IDS,
  MAX_TREE_DEPTH,
  browserErrorOf,
  childNodeOf,
  errorCodeOf,
  isAbort,
  normalizeFacetBlocks,
  normalizeFacetValuesPage,
  normalizeHit,
  normalizeProfileConfig,
  normalizeSearchPage,
  problemOf
} from '../../../client/src/features/ifinder-browser/contract.js';

import { e3RestoreBodySchema, restoreDocumentIdsSchema } from './helpers/ifinderBrowserSchemas.js';
import { createIFinderBrowserApiMock } from './helpers/ifinderBrowserApiMock.js';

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
  // Plan 4.2 lists q without `?`: a hook that passes its query state before the user typed
  // (undefined) or after the field was cleared (null) still sends q.
  test('Given q is undefined, when searching, then q is still sent as ""', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ profileId: 'contracts', q: undefined });

    expect(requests[0].data).toEqual({ profileId: 'contracts', q: '' });
  });

  test('Given q is null (a cleared search field), when searching, then q is sent as ""', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ profileId: 'contracts', q: null });

    expect(requests[0].data).toEqual({ profileId: 'contracts', q: '' });
  });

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

  test('Given 1 and 200 documentIds (the restore bound of backend.md E3), when restoring, then each body passes the restore schema and is sent', async () => {
    const requests = captureRequests();
    const many = Array.from({ length: MAX_RESTORE_DOCUMENT_IDS }, (_, index) => `doc-${index}`);

    await searchIFinderDocuments({ documentIds: ['d1'], facets: false });
    await searchIFinderDocuments({ documentIds: many, facets: false });

    expect(MAX_RESTORE_DOCUMENT_IDS).toBe(200);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      const result = e3RestoreBodySchema.safeParse(request.data);
      expect(result.success ? [] : result.error.issues).toEqual([]);
    }
    expect(requests[1].data.documentIds).toEqual(many);
  });

  test.each([
    ['no id', []],
    ['201 ids', Array.from({ length: 201 }, (_, index) => `doc-${index}`)]
  ])(
    'Given documentIds with %s, when restoring, then it rejects with a RangeError and sends nothing, as the schema refuses it',
    async (_, documentIds) => {
      const requests = captureRequests();

      const error = await searchIFinderDocuments({ documentIds }).catch(caught => caught);

      expect(error).toBeInstanceOf(RangeError);
      expect(isAbort(error)).toBe(false);
      expect(requests).toHaveLength(0);
      expect(restoreDocumentIdsSchema.safeParse(documentIds).success).toBe(false);
    }
  );

  test('Given documentIds and a cursor, when restoring, then it rejects with a TypeError and sends nothing (they exclude each other)', async () => {
    const requests = captureRequests();
    const request = { documentIds: ['d1'], cursor: readFixture('search-page1').nextCursor };

    const error = await searchIFinderDocuments(request).catch(caught => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(requests).toHaveLength(0);
    expect(e3RestoreBodySchema.safeParse(request).success).toBe(false);
  });

  test('Given documentIds that are no array, when restoring, then it rejects with a TypeError and sends nothing', async () => {
    const requests = captureRequests();

    const error = await searchIFinderDocuments({ documentIds: 'd1' }).catch(caught => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(requests).toHaveLength(0);
  });

  test('Given a restore without q, filters or sort, when restoring, then the client sends { q: "", documentIds, facets: false }, which the server takes; a q with text, filters, a sort or a cursor beside documentIds it would refuse (NOT_WITH_DOCUMENT_IDS)', async () => {
    const requests = captureRequests();

    await searchIFinderDocuments({ documentIds: ['d1'], facets: false });
    await searchIFinderDocuments({ documentIds: ['d1'], q: null, sort: null, cursor: null });

    expect(requests[0].data).toEqual({ q: '', documentIds: ['d1'], facets: false });
    expect(requests[1].data).toEqual({ q: '', documentIds: ['d1'] });
    for (const request of requests) {
      expect(e3RestoreBodySchema.safeParse(request.data).success).toBe(true);
    }
    for (const extra of [
      { q: 'x' },
      { filters: [{ facet: 'application.keyword', values: ['PDF'] }] },
      { sort: 'relevance' },
      { cursor: 'eyJ2IjoxfQ' }
    ]) {
      expect(e3RestoreBodySchema.safeParse({ ...requests[0].data, ...extra }).success).toBe(false);
    }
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

  const UNUSABLE_IDS = [
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an empty string', ''],
    ['"."', '.'],
    ['".."', '..']
  ];

  test.each(UNUSABLE_IDS)(
    'Given a profile id that is %s, when fetching its config (E2), then it rejects with a TypeError and sends nothing',
    async (_, profileId) => {
      const requests = captureRequests(() => ({ status: 200, data: {} }));

      const error = await fetchIFinderProfileConfig({ profileId }).catch(caught => caught);

      expect(error).toBeInstanceOf(TypeError);
      expect(isAbort(error)).toBe(false);
      expect(requests).toHaveLength(0);
    }
  );

  test.each(UNUSABLE_IDS)(
    'Given a facet id that is %s, when asking for its values (E4), then it rejects with a TypeError and sends nothing',
    async (_, facetId) => {
      const requests = captureRequests(() => ({ status: 200, data: {} }));

      const error = await searchIFinderFacetValues({ facetId, profileId: 'contracts' }).catch(
        caught => caught
      );

      expect(error).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  );

  test.each(UNUSABLE_IDS)(
    'Given a project id that is %s, when adding a batch (E5 and E6), then both reject with a TypeError and send nothing',
    async (_, projectId) => {
      const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));
      const items = [{ kind: 'ifinder-document', ref: { documentId: 'd1' } }];

      const errors = await Promise.all([
        addProjectItems(projectId, items).catch(caught => caught),
        addAdminProjectItems(projectId, items).catch(caught => caught)
      ]);

      expect(errors[0]).toBeInstanceOf(TypeError);
      expect(errors[1]).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  );

  test('Given ids that only look like dot segments, then they are sent encoded as one segment', async () => {
    const requests = captureRequests(() => ({ status: 200, data: {} }));

    await fetchIFinderProfileConfig({ profileId: '...' });
    await fetchIFinderProfileConfig({ profileId: '.hidden' });
    await searchIFinderFacetValues({ facetId: '..%2F', profileId: 'p' });

    expect(requests.map(request => request.url)).toEqual([
      '/integrations/ifinder/profiles/...',
      '/integrations/ifinder/profiles/.hidden',
      '/integrations/ifinder/facets/..%252F/_search'
    ]);
  });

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
  test('Given the server (wrongly) marks a hit access: "denied" and still sends its title, path, snippets and link, when the search resolves, then none of them reaches the hook', async () => {
    const page = readFixture('search-page1');
    const denied = page.items[6];
    Object.assign(denied, {
      access: 'denied',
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

    expect(hit).not.toHaveProperty('access');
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

  test('Given a hit marked denied already in the project, when normalised, then it keeps inProject so the row can show "in project"', () => {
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
        'creators',
        'deepLink',
        'documentId',
        'fileName',
        'fileType',
        'inProject',
        'mediaType',
        'modifiedAt',
        'path',
        'selectable',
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

describe('batch add options and size (E5/E6)', () => {
  const item = documentId => ({ kind: 'ifinder-document', ref: { documentId } });

  test('Given a signal, when adding through E5 and E6, then each request carries it', async () => {
    const signals = [];
    apiClient.defaults.adapter = async config => {
      signals.push(config.signal);
      return {
        status: 201,
        statusText: 'Created',
        headers: {},
        data: readFixture('batch-partial'),
        config
      };
    };
    const controller = new AbortController();

    await addProjectItems('p1', [item('d1')], { signal: controller.signal });
    await addAdminProjectItems('p1', [item('d1')], { signal: controller.signal });

    expect(signals).toEqual([controller.signal, controller.signal]);
  });

  test('Given a batch in flight, when its signal aborts, then E5 and E6 reject as an abort', async () => {
    apiClient.defaults.adapter = config =>
      new Promise((resolve, reject) => {
        config.signal?.addEventListener('abort', () => reject(new CanceledError(null, config)), {
          once: true
        });
      });
    const controller = new AbortController();

    const pending = Promise.all([
      addProjectItems('p1', [item('d1')], { signal: controller.signal }).catch(caught => caught),
      addAdminProjectItems('p1', [item('d1')], { signal: controller.signal }).catch(
        caught => caught
      )
    ]);
    controller.abort();
    const [user, admin] = await pending;

    expect(isAbort(user)).toBe(true);
    expect(isAbort(admin)).toBe(true);
    expect(browserErrorOf(user)).toBeNull();
  });

  test('Given no options, when adding, then the call stays valid and sends no signal', async () => {
    const signals = [];
    apiClient.defaults.adapter = async config => {
      signals.push(config.signal);
      return {
        status: 201,
        statusText: 'Created',
        headers: {},
        data: readFixture('batch-partial'),
        config
      };
    };

    await addProjectItems('p1', [item('d1')]);
    await addAdminProjectItems('p1', [item('d1')]);

    expect(signals).toEqual([undefined, undefined]);
  });

  test('Given exactly 1 and 200 items, when adding, then both are sent', async () => {
    const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));
    const many = Array.from({ length: MAX_BATCH_ITEMS }, (_, index) => item(`doc-${index}`));

    await addProjectItems('p1', [item('d1')]);
    await addAdminProjectItems('p1', many);

    expect(MAX_BATCH_ITEMS).toBe(200);
    expect(requests.map(request => request.data.items.length)).toEqual([1, 200]);
  });

  test.each([
    ['no item', []],
    ['201 items', Array.from({ length: 201 }, (_, index) => item(`doc-${index}`))]
  ])(
    'Given a batch with %s, when adding through E5 and E6, then both reject with a RangeError before any request',
    async (_, items) => {
      const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));

      const errors = await Promise.all([
        addProjectItems('p1', items).catch(caught => caught),
        addAdminProjectItems('p1', items).catch(caught => caught)
      ]);

      expect(errors[0]).toBeInstanceOf(RangeError);
      expect(errors[1]).toBeInstanceOf(RangeError);
      expect(requests).toHaveLength(0);
    }
  );

  test('Given items that are no array, when adding through E5 and E6, then both reject with a TypeError before any request', async () => {
    const requests = captureRequests(() => ({ status: 201, data: readFixture('batch-partial') }));

    const errors = await Promise.all([
      addProjectItems('p1', item('d1')).catch(caught => caught),
      addAdminProjectItems('p1', undefined).catch(caught => caught)
    ]);

    expect(errors[0]).toBeInstanceOf(TypeError);
    expect(errors[1]).toBeInstanceOf(TypeError);
    expect(requests).toHaveLength(0);
  });

  test('Given the jest mock, when a batch is out of range or hangs until its signal aborts, then it behaves as the real functions', async () => {
    const api = createIFinderBrowserApiMock();
    const controller = new AbortController();
    api.__control.hangNext('addProjectItems');

    const tooMany = await api
      .addAdminProjectItems(
        'p1',
        Array.from({ length: 201 }, (_, index) => item(`d${index}`))
      )
      .catch(caught => caught);
    const pending = api
      .addProjectItems('p1', [item('d1')], { signal: controller.signal })
      .catch(caught => caught);
    controller.abort();

    expect(tooMany).toBeInstanceOf(RangeError);
    expect(isAbort(await pending)).toBe(true);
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
      timeout: false,
      requestId: null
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

    // Entry 3 holds an id over the 1024 characters of the plan 4.5 id rule; the server reports it.
    const items = ['d0', 'd1', 'd2', 'x'.repeat(1025)].map(documentId => ({
      kind: 'ifinder-document',
      ref: { documentId }
    }));

    const error = await addProjectItems('p1', items).catch(caught => caught);

    expect(browserErrorOf(error).errors).toEqual([
      expect.objectContaining({ pointer: '/items/3/ref/documentId' })
    ]);
  });
});

describe('Retry-After forms', () => {
  test('Given Retry-After as an HTTP date, when the search is rate limited, then retryAfter is the seconds until that date', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-12-02T09:14:00Z') });
    try {
      answerWithProblem('rate-limited', { 'retry-after': 'Wed, 02 Dec 2026 09:15:30 GMT' });

      const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

      expect(browserErrorOf(error)).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 90 });
    } finally {
      jest.useRealTimers();
    }
  });

  test('Given Retry-After as an HTTP date in the past, then retryAfter is 0, never negative', () => {
    const error = {
      response: {
        status: 429,
        data: {},
        headers: { 'retry-after': 'Wed, 01 Jan 2020 00:00:00 GMT' }
      }
    };

    expect(browserErrorOf(error).retryAfter).toBe(0);
  });

  test('Given Retry-After that is neither seconds nor a date, then retryAfter is null', () => {
    for (const value of ['soon', '12abc', '-5', '1.5', '']) {
      const error = { response: { status: 429, data: {}, headers: { 'retry-after': value } } };

      expect(browserErrorOf(error).retryAfter).toBeNull();
    }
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

describe('timeouts', () => {
  test.each(['ECONNABORTED', 'ETIMEDOUT'])(
    'Given a transport error %s without a response, then browserErrorOf reads a timeout',
    code => {
      const error = new AxiosError('timeout', code);

      expect(browserErrorOf(error)).toMatchObject({ code: null, status: null, timeout: true });
      expect(browserErrorOf({ originalError: error, isTimeout: false })).toMatchObject({
        timeout: true
      });
    }
  );

  test('Given a 504 TIMEOUT problem, then it is the server answer, not a client timeout', async () => {
    answerWithProblem('timeout');

    const error = await searchIFinderDocuments({ q: 'x' }).catch(caught => caught);

    expect(browserErrorOf(error)).toMatchObject({ code: 'TIMEOUT', status: 504, timeout: false });
  });
});

describe('problem bodies: only iHub problems, only known members (plan 4.4)', () => {
  const answered = data => ({ response: { status: data?.status ?? 400, data, headers: {} } });

  test('Given a JSON body whose type is not an iHub problem type, then it is no problem', () => {
    const bodies = [
      { code: 'RATE_LIMITED', detail: 'x' },
      { type: 'about:blank', code: 'RATE_LIMITED', detail: 'x' },
      { type: 'https://proxy.example.com/problem', code: 'RATE_LIMITED' },
      { type: 'urn:other:problem:RATE_LIMITED', code: 'RATE_LIMITED' },
      { type: 42, code: 'RATE_LIMITED' },
      { type: 'urn:ihub:problem:RATE_LIMITED', code: 42 },
      { type: 'urn:ihub:problem:RATE_LIMITED' }
    ];
    for (const data of bodies) {
      expect(problemOf(answered(data))).toBeNull();
      expect(errorCodeOf(answered(data))).toBeNull();
      expect(browserErrorOf(answered(data))).toMatchObject({ code: null, detail: null });
    }
  });

  test('Given errors[] with members of the wrong type or extra members, then only { pointer, code, message } strings remain', () => {
    const error = answered({
      type: 'urn:ihub:problem:VALIDATION_FAILED',
      code: 'VALIDATION_FAILED',
      detail: 'x',
      errors: [
        { pointer: '/q', code: 'QUERY_SYNTAX', message: 'm', input: 'Vertrag (2024' },
        { pointer: '/filters/0', code: 'UNKNOWN_FACET' },
        { pointer: 3, code: 'X', message: 'm' },
        { pointer: '/q', code: { nested: true }, message: 'm' },
        { pointer: '/q', code: 'X', message: { html: '<b>x</b>' } },
        'not an entry',
        null
      ]
    });

    expect(browserErrorOf(error).errors).toEqual([
      { pointer: '/q', code: 'QUERY_SYNTAX', message: 'm' },
      { pointer: '/filters/0', code: 'UNKNOWN_FACET', message: '' },
      { pointer: '/q', code: 'X', message: '' }
    ]);
  });

  test('Given details with known and unknown members, then only reason, available, limit and used remain, each typed', () => {
    const detailsOf = details =>
      browserErrorOf(answered({ type: 'urn:ihub:problem:X', code: 'X', detail: 'x', details }))
        .details;

    expect(
      detailsOf({
        reason: 'upstream',
        available: ['contracts', 7, '', 'offers'],
        limit: 50,
        used: 12,
        upstreamBody: '<html>…</html>',
        query: 'rahmenvertrag'
      })
    ).toEqual({ reason: 'upstream', available: ['contracts', 'offers'], limit: 50, used: 12 });
    expect(detailsOf({ limit: Number.NaN, used: Infinity, reason: 42 })).toBeNull();
    expect(detailsOf({ limit: '50', used: -1 })).toBeNull();
    expect(detailsOf(['reason'])).toBeNull();
    expect(detailsOf(undefined)).toBeNull();
  });

  test('Given a detail that is not a string, then detail is null', () => {
    const error = answered({ type: 'urn:ihub:problem:X', code: 'X', detail: { html: 'x' } });

    expect(browserErrorOf(error).detail).toBeNull();
  });
});

describe('normalised answers of E1, E2, E3 facets and E4', () => {
  test('Given each E1 fixture, when fetched, then the hook gets it unchanged', async () => {
    for (const name of [
      'profiles',
      'profiles-fixed',
      'profiles-single',
      'profiles-hint-forbidden',
      'profiles-no-tree'
    ]) {
      captureRequests(() => ({ status: 200, data: readFixture(name) }));

      expect(await fetchIFinderProfiles()).toEqual(readFixture(name));
    }
  });

  test('Given an E1 answer with unknown members and wrong types, then only the contract remains', async () => {
    captureRequests(() => ({
      status: 200,
      data: {
        items: [
          { id: 'contracts', name: 'Verträge', isDefault: true, description: 'x', acl: ['hr'] },
          { id: 'offers', name: 42, isDefault: 'yes' },
          { name: 'no id' },
          null
        ],
        defaultProfile: 7,
        fixed: 'true',
        hint: 'offline',
        capabilities: { tree: 'no', autocomplete: true },
        source: 'cache',
        debug: { baseUrl: 'https://ifinder.example.com' }
      }
    }));

    expect(await fetchIFinderProfiles()).toEqual({
      items: [
        { id: 'contracts', name: 'Verträge', isDefault: true },
        { id: 'offers', name: 'offers', isDefault: false }
      ],
      defaultProfile: null,
      fixed: false,
      hint: null,
      capabilities: { tree: true },
      source: 'configured-default'
    });
  });

  test('Given an E2 answer with unknown members and wrong types, then only the contract remains', async () => {
    captureRequests(() => ({
      status: 200,
      data: {
        id: 'contracts',
        name: 'Verträge',
        source: 'ifinder',
        fallbackReason: 'forbidden',
        facets: [
          {
            id: 'sourceName.keyword',
            label: 'Quelle',
            kind: 'terms',
            expanded: 'yes',
            multi: true
          },
          { id: 'modificationDate', label: 'Geändert', kind: 'date', presets: ['7d', 3, '30d'] },
          { id: 'application.keyword', kind: 'terms', presets: ['7d'] },
          { id: 'x', label: 'X', kind: 'range' },
          { label: 'no id', kind: 'terms' }
        ],
        sortOptions: [
          { id: 'relevance', label: 'Relevanz', default: true },
          { id: 'score', label: 'Score' },
          { id: '-modificationDate' }
        ],
        etag: 'abc'
      }
    }));

    expect(await fetchIFinderProfileConfig({ profileId: 'contracts' })).toEqual({
      id: 'contracts',
      name: 'Verträge',
      source: 'ifinder',
      facets: [
        { id: 'sourceName.keyword', label: 'Quelle', kind: 'terms' },
        { id: 'modificationDate', label: 'Geändert', kind: 'date', presets: ['7d', '30d'] },
        { id: 'application.keyword', label: 'application.keyword', kind: 'terms' }
      ],
      sortOptions: [
        { id: 'relevance', label: 'Relevanz' },
        { id: '-modificationDate', label: '-modificationDate' }
      ]
    });
  });

  test('Given an E2 fallback config, then fallbackReason is kept, and at most 10 facets remain', () => {
    const facets = Array.from({ length: 12 }, (_, index) => ({
      id: `f${index}`,
      label: `F${index}`,
      kind: 'terms'
    }));
    const config = normalizeProfileConfig({
      ...readFixture('profile-config-fallback'),
      facets
    });

    expect(config.fallbackReason).toBe('unavailable');
    expect(config.facets).toHaveLength(10);
    expect(normalizeProfileConfig(readFixture('profile-config-fallback'))).toEqual(
      readFixture('profile-config-fallback')
    );
  });

  test('Given E3 facet blocks with unknown members and wrong types, then only the contract remains', () => {
    expect(
      normalizeFacetBlocks([
        {
          id: 'application.keyword',
          label: 'Dateityp',
          kind: 'terms',
          hasMore: 'yes',
          values: [
            { value: 'PDF', label: 'PDF', count: 64, selected: true, html: '<b>PDF</b>' },
            { value: 'Word', count: '31', selected: 'true' },
            { value: 'Excel', label: 'Excel', count: Number.NaN },
            { value: 42, label: 'x', count: 1 },
            null
          ],
          debug: true
        },
        { id: 'x', label: 'X', kind: 'range', values: [], hasMore: false },
        { label: 'no id', kind: 'terms', values: [] }
      ])
    ).toEqual([
      {
        id: 'application.keyword',
        label: 'Dateityp',
        kind: 'terms',
        hasMore: false,
        values: [
          { value: 'PDF', label: 'PDF', count: 64, selected: true },
          { value: 'Word', label: 'Word', count: 0, selected: false },
          { value: 'Excel', label: 'Excel', count: 0, selected: false }
        ]
      }
    ]);
    expect(normalizeFacetBlocks(null)).toBeNull();
    expect(normalizeFacetBlocks({ 0: {} })).toBeNull();
  });

  test('Given an E3 page, when normalised, then its facets go through normalizeFacetBlocks', () => {
    const page = readFixture('search-page1');
    page.facets[0].values[0].debug = 'x';

    expect(normalizeSearchPage(page).facets).toEqual(normalizeFacetBlocks(page.facets));
    expect(normalizeSearchPage(page).facets[0].values[0]).not.toHaveProperty('debug');
  });

  test('Given an E4 answer with unknown members and wrong types, then only the contract remains', async () => {
    captureRequests(() => ({
      status: 200,
      data: {
        items: [
          { value: 'Verträge', label: 'Verträge', count: 37, hasChildren: true, node: ['x'] },
          { value: 'Planung', count: '8', hasChildren: 'yes' },
          { value: '', label: 'empty', count: 1 },
          null
        ],
        nextCursor: 'c',
        complete: 'true',
        filtered: true,
        sFilter: 'raw'
      }
    }));

    expect(
      await searchIFinderFacetValues({ facetId: 'navigationTree', profileId: 'p', node: [] })
    ).toEqual({
      items: [
        { value: 'Verträge', label: 'Verträge', count: 37, hasChildren: true },
        { value: 'Planung', label: 'Planung', count: 0 }
      ],
      nextCursor: null,
      complete: false,
      filtered: true
    });
    expect(normalizeFacetValuesPage(readFixture('tree-child'))).toEqual(readFixture('tree-child'));
  });
});

describe('tree depth (backend.md E4: no hasChildren at depth 32)', () => {
  const pathOf = depth => Array.from({ length: depth }, (_, index) => `L${index + 1}`);
  const answer = () => ({
    items: [
      { value: 'A', label: 'A', count: 3, hasChildren: true },
      { value: 'B', label: 'B', count: 1, hasChildren: false }
    ],
    nextCursor: null,
    complete: true,
    filtered: true
  });

  test('Given values at depth 31 (node of 30 levels), when the server says hasChildren: true, then they stay expandable', async () => {
    captureRequests(() => ({ status: 200, data: answer() }));

    const page = await searchIFinderFacetValues({
      facetId: 'navigationTree',
      profileId: 'contracts',
      node: pathOf(30)
    });

    expect(page.items.map(item => item.hasChildren)).toEqual([true, false]);
    expect(normalizeFacetValuesPage(answer(), { node: pathOf(30) }).items[0].hasChildren).toBe(
      true
    );
  });

  test('Given values at depth 32 (node of 31 levels), when the server still says hasChildren: true, then the client forces false (fail closed)', async () => {
    captureRequests(() => ({ status: 200, data: answer() }));

    const page = await searchIFinderFacetValues({
      facetId: 'navigationTree',
      profileId: 'contracts',
      node: pathOf(31)
    });

    expect(page.items.map(item => item.hasChildren)).toEqual([false, false]);
    expect(normalizeFacetValuesPage(answer(), { node: pathOf(31) }).items[0].hasChildren).toBe(
      false
    );
  });

  test('Given values at depth 32 without hasChildren, then they carry hasChildren: false', () => {
    const page = normalizeFacetValuesPage(
      { items: [{ value: 'A', label: 'A', count: 1 }], complete: true, filtered: true },
      { node: pathOf(31) }
    );

    expect(page.items[0].hasChildren).toBe(false);
  });

  test('Given no node (the root or a terms facet), then hasChildren is kept as sent', () => {
    expect(normalizeFacetValuesPage(answer()).items[0].hasChildren).toBe(true);
    expect(normalizeFacetValuesPage(answer(), { node: [] }).items[0].hasChildren).toBe(true);
  });

  test('Given the jest mock answers a resolved tree page for a 31-level node, then it applies the same rule as the real function', async () => {
    const api = createIFinderBrowserApiMock();
    api.__control.resolveNext('searchIFinderFacetValues', answer());

    const page = await api.searchIFinderFacetValues({
      facetId: 'navigationTree',
      profileId: 'contracts',
      node: pathOf(31)
    });

    expect(page.items[0].hasChildren).toBe(false);
  });
});

describe('childNodeOf (E4 tree values carry no node)', () => {
  test('Given a request node and a value, then the child path is the node plus the value, as a new array', () => {
    const requestNode = ['SharePoint', 'Einkauf'];

    const child = childNodeOf(requestNode, 'Prüfberichte [alt]');

    expect(child).toEqual(['SharePoint', 'Einkauf', 'Prüfberichte [alt]']);
    expect(requestNode).toEqual(['SharePoint', 'Einkauf']);
    expect(childNodeOf([], 'SharePoint')).toEqual(['SharePoint']);
  });

  test('Given a level holding "/", "|" or the U+001F separator, then it stays one level (never joined)', () => {
    expect(childNodeOf(['a/b'], 'c|d')).toEqual(['a/b', 'c|d']);
    expect(childNodeOf(['a'], 'b/c')).toHaveLength(2);
  });

  /** A folder path of `depth` levels. */
  const pathOf = depth => Array.from({ length: depth }, (_, index) => `L${index + 1}`);

  test('Given a folder at depth 31, then its child path has 32 levels, the most the server accepts', () => {
    expect(MAX_TREE_DEPTH).toBe(32);
    expect(childNodeOf(pathOf(30), 'L31')).toHaveLength(31);
    expect(childNodeOf(pathOf(31), 'L32')).toHaveLength(32);
  });

  test('Given a folder at depth 32, when building a child path, then it throws a RangeError instead of a 33-level node', () => {
    expect(() => childNodeOf(pathOf(32), 'L33')).toThrow(RangeError);
    expect(() => childNodeOf(pathOf(40), 'L41')).toThrow(RangeError);
  });

  test('Given a request node or value that is not a folder path, then it throws a TypeError', () => {
    for (const [node, value] of [
      [undefined, 'x'],
      ['SharePoint', 'x'],
      [['SharePoint', ''], 'x'],
      [['SharePoint', 3], 'x'],
      [[], ''],
      [[], undefined]
    ]) {
      expect(() => childNodeOf(node, value)).toThrow(TypeError);
    }
  });
});
