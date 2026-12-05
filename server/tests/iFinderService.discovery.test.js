// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tests for the iFinder discovery surface: `getFields`, `getFacetValues`,
 * `listProfiles`, and the facet normalisation they share with `discover`.
 *
 * The transport is stubbed at `_apiRequest`, so these assert the shapes this
 * service promises its callers — including the `FacetsResult` envelope the
 * public API actually returns, which the earlier normaliser read as if
 * `metadata` and `results` were facet names.
 */
import iFinderService from '../services/integrations/iFinderService.js';
import iFinderSearchProfiles from '../services/integrations/iFinderSearchProfiles.js';

const USER = { id: 'u1', email: 'u@example.com', name: 'Tester' };
const CHAT = 'c1';

/** The `FieldsResult` payload the public API answers with. */
const FIELDS_RESPONSE = {
  content: {
    type: 'text',
    full_text_search: 'content',
    filter: null,
    aggregation: null,
    sort: null
  },
  creators: {
    type: 'text',
    full_text_search: 'creators',
    filter: 'creators.keyword',
    aggregation: 'creators.keyword',
    sort: 'creators.keyword'
  },
  modificationDate: {
    type: 'date',
    full_text_search: null,
    filter: 'modificationDate',
    aggregation: 'modificationDate',
    sort: 'modificationDate'
  },
  'cust.classification': {
    type: 'text',
    full_text_search: 'cust.classification',
    filter: 'cust.classification.keyword',
    aggregation: 'cust.classification.keyword',
    sort: 'cust.classification.keyword'
  }
};

/** The `FacetsResult` envelope both the search and facet endpoints return. */
const FACETS_RESPONSE = {
  metadata: { took: '12ms' },
  results: [
    {
      id: 'creators.keyword',
      type: 'TERMS',
      has_more: true,
      values: [
        { value: 'DOE, John', count: 42 },
        { value: 'ROE, Jane', count: 17 }
      ]
    }
  ]
};

describe('iFinderService discovery surface', () => {
  let originalApiRequest;
  let originalGetUserSearchProfiles;

  beforeEach(() => {
    originalApiRequest = iFinderService._apiRequest.bind(iFinderService);
    originalGetUserSearchProfiles = iFinderSearchProfiles.getUserSearchProfiles;
    iFinderService.resetConfig();
  });

  afterEach(() => {
    iFinderService._apiRequest = originalApiRequest;
    iFinderSearchProfiles.getUserSearchProfiles = originalGetUserSearchProfiles;
    iFinderService.resetConfig();
  });

  /** Stub the transport and record the requests the service makes. */
  function stubApi(responder) {
    const calls = [];
    iFinderService._apiRequest = async args => {
      calls.push(args);
      return responder(args);
    };
    return calls;
  }

  describe('getFields', () => {
    test('maps the field catalog onto per-purpose names', async () => {
      const calls = stubApi(() => FIELDS_RESPONSE);

      const result = await iFinderService.getFields({ user: USER, chatId: CHAT });

      expect(calls).toHaveLength(1);
      expect(calls[0].path).toBe('/public-api/retrieval/api/v1/schema-types/document/fields');
      expect(calls[0].method ?? 'GET').toBe('GET');

      expect(result.schemaType).toBe('document');
      expect(result.totalFields).toBe(4);

      // `creators` is the case the whole `.keyword` question turns on: searched
      // under its plain name, filtered/faceted/sorted under `.keyword`.
      expect(result.fields.creators).toEqual({
        type: 'text',
        fullTextSearch: 'creators',
        filter: 'creators.keyword',
        aggregation: 'creators.keyword',
        sort: 'creators.keyword'
      });
      // `content` serves full-text search only — a filter on it would match nothing.
      expect(result.fields.content.filter).toBeNull();
      // A date field takes no suffix at all.
      expect(result.fields.modificationDate.filter).toBe('modificationDate');

      expect(result.filterable).toContain('creators.keyword');
      expect(result.filterable).not.toContain('content');
      expect(result.sortable).toContain('modificationDate');
      expect(result.fullTextSearchable).toContain('content');
    });

    test('custom fields are reported like any other', async () => {
      stubApi(() => FIELDS_RESPONSE);
      const result = await iFinderService.getFields({
        user: USER,
        chatId: CHAT,
        filterPrefix: 'cust.'
      });

      expect(Object.keys(result.fields)).toEqual(['cust.classification']);
      expect(result.totalFields).toBe(1);
      expect(result.aggregatable).toEqual(['cust.classification.keyword']);
    });

    test('rejects an anonymous caller', async () => {
      stubApi(() => FIELDS_RESPONSE);
      await expect(
        iFinderService.getFields({ user: { id: 'anonymous' }, chatId: CHAT })
      ).rejects.toThrow(/authenticated user/);
    });
  });

  describe('getFacetValues', () => {
    test('POSTs the scope query with filters and unwraps the facet envelope', async () => {
      const calls = stubApi(() => FACETS_RESPONSE);

      const result = await iFinderService.getFacetValues({
        facet: 'creators.keyword',
        user: USER,
        chatId: CHAT,
        query: 'Krankengeld',
        filter: ['language.keyword:de'],
        maxValues: 25,
        searchProfile: 'searchprofile-legal'
      });

      const [call] = calls;
      expect(call.method).toBe('POST');
      expect(call.path).toContain(
        '/search-profiles/searchprofile-legal/facets/creators.keyword/_search'
      );
      expect(call.path).toContain('size=25');
      expect(call.path).toContain('sort=count%3Adesc');
      expect(call.body).toEqual({
        query: { query: 'Krankengeld', query_type: 'QueryStringQuery' },
        filters: [{ query: 'language.keyword:de', query_type: 'QueryStringQuery' }]
      });

      expect(result.facet).toBe('creators.keyword');
      expect(result.hasMore).toBe(true);
      expect(result.totalValues).toBe(2);
      expect(result.values).toEqual([
        { value: 'DOE, John', count: 42 },
        { value: 'ROE, Jane', count: 17 }
      ]);
    });

    test('omits filters entirely when there are none', async () => {
      const calls = stubApi(() => FACETS_RESPONSE);
      await iFinderService.getFacetValues({
        facet: 'creators.keyword',
        user: USER,
        chatId: CHAT
      });
      expect(calls[0].body.filters).toBeUndefined();
      expect(calls[0].body.query.query).toBe('*');
    });

    test('requires a facet', async () => {
      stubApi(() => FACETS_RESPONSE);
      await expect(iFinderService.getFacetValues({ user: USER, chatId: CHAT })).rejects.toThrow(
        /facet parameter is required/
      );
    });

    /** A `FacetsResult` whose only block is `block`. */
    const answerWith = block => ({ metadata: { took: '1ms' }, results: [block] });
    const LOOSE_VALUES = [
      { count: 3 },
      { key: 'by key', count: 2 },
      { label: 'by label', count: 2 },
      'bare string',
      { value: Number.NaN, count: 1 },
      { value: { nested: true }, count: 1 },
      { value: 'Grace Hopper', count: '1' },
      { value: 2025, count: 1 }
    ];

    // The AI tool and the native connector: the lenient reading stays as it was.
    describe('by default (the AI tool and the native connector)', () => {
      test('Given entries without a value, then they come as "(unknown)", from key or label, or as the bare string, as before', async () => {
        stubApi(() =>
          answerWith({ id: 'creators.keyword', has_more: false, values: LOOSE_VALUES })
        );
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT
        });
        expect(result.values.map(entry => entry.value)).toEqual([
          '(unknown)',
          'by key',
          'by label',
          'bare string',
          Number.NaN,
          { nested: true },
          'Grace Hopper',
          2025
        ]);
      });

      test('Given only the block of another facet, then its values are answered in its place, and a has_more that is no boolean counts as true', async () => {
        stubApi(() =>
          answerWith({
            id: 'application.keyword',
            has_more: 'yes',
            values: [{ value: 'PDF', count: 3 }]
          })
        );
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT
        });
        expect(result.values).toEqual([{ value: 'PDF', count: 3 }]);
        expect(result.hasMore).toBe(true);
      });
    });

    // The project browser's E4 (security L3): what E3 would not offer is not answered.
    describe('with strict: true (the project browser)', () => {
      test('Given entries without a string or finite numeric value, then only those with one are answered, as iFinder sent them', async () => {
        stubApi(() =>
          answerWith({ id: 'creators.keyword', has_more: false, values: LOOSE_VALUES })
        );
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT,
          strict: true
        });
        expect(result.values).toEqual([
          { value: 'Grace Hopper', count: '1' },
          { value: 2025, count: 1 }
        ]);
        expect(result.totalValues).toBe(2);
      });

      test('Given only the block of another facet, then no values', async () => {
        stubApi(() =>
          answerWith({
            id: 'application.keyword',
            has_more: true,
            values: [{ value: 'PDF', count: 3 }]
          })
        );
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT,
          strict: true
        });
        expect(result.values).toEqual([]);
        expect(result.hasMore).toBe(false);
      });

      test.each([
        [true, true],
        ['yes', false],
        [1, false],
        [undefined, false]
      ])('Given has_more %p, then hasMore is %p', async (hasMore, expected) => {
        stubApi(() =>
          answerWith({
            id: 'creators.keyword',
            has_more: hasMore,
            values: [{ value: 'A', count: 1 }]
          })
        );
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT,
          strict: true
        });
        expect(result.hasMore).toBe(expected);
      });

      test.each([
        ['no results', { metadata: {} }],
        ['a bare array', [{ id: 'creators.keyword', values: [{ value: 'A', count: 1 }] }]],
        ['a plain map', { 'creators.keyword': [{ value: 'A', count: 1 }] }],
        ['nothing', null]
      ])('Given %s instead of a FacetsResult, then no values', async (_label, answer) => {
        stubApi(() => answer);
        const result = await iFinderService.getFacetValues({
          facet: 'creators.keyword',
          user: USER,
          chatId: CHAT,
          strict: true
        });
        expect(result.values).toEqual([]);
      });
    });
  });

  describe('listProfiles', () => {
    function stubProfiles(responder) {
      const calls = [];
      iFinderSearchProfiles.getUserSearchProfiles = async args => {
        calls.push(args);
        return responder(args);
      };
      return calls;
    }

    test('lists the search profiles iFinder offers the user', async () => {
      const calls = stubProfiles(() => [
        { id: 'searchprofile-standard', name: 'Standard', isDefault: true },
        { id: 'searchprofile-legal', name: 'Legal', isDefault: false }
      ]);

      const result = await iFinderService.listProfiles({ user: USER, chatId: CHAT });

      expect(calls[0].user).toBe(USER);
      expect(calls[0].application).toBe('ifinder');
      expect(result.source).toBe('ifinder');
      expect(result.defaultSearchProfile).toBe('searchprofile-standard');
      expect(result.profiles).toEqual([
        { id: 'searchprofile-standard', name: 'Standard', isDefault: true, isUserDefault: true },
        { id: 'searchprofile-legal', name: 'Legal', isDefault: false, isUserDefault: false }
      ]);
    });

    test('Given a configured default the user does not have, when the profiles are listed, then it is flagged unavailable and the default is a profile the user has (2026-12-05 order)', async () => {
      stubProfiles(() => [{ id: 'searchprofile-legal', name: 'Legal', isDefault: true }]);

      const result = await iFinderService.listProfiles({ user: USER, chatId: CHAT });

      expect(result.profiles[0]).toEqual({
        id: 'searchprofile-standard',
        name: 'searchprofile-standard',
        isDefault: false,
        isUserDefault: false,
        available: false
      });
      expect(result.profiles[1]).toEqual({
        id: 'searchprofile-legal',
        name: 'Legal',
        isDefault: true,
        isUserDefault: true
      });
      expect(result.defaultSearchProfile).toBe('searchprofile-legal');
    });

    test('degrades to the configured default when iFinder cannot be asked', async () => {
      stubProfiles(() => {
        throw new Error('Reading the iFinder search profiles failed (403)');
      });

      const result = await iFinderService.listProfiles({ user: USER, chatId: CHAT });

      expect(result.source).toBe('configured-default');
      expect(result.profiles).toEqual([
        {
          id: 'searchprofile-standard',
          name: 'searchprofile-standard',
          isDefault: true,
          isUserDefault: false
        }
      ]);
    });
  });

  describe('_normaliseFacets', () => {
    test('unwraps the FacetsResult envelope the API actually returns', () => {
      // Read as a plain map, `metadata` and `results` would become facet names
      // and every value would come back as `(unknown)`.
      expect(iFinderService._normaliseFacets(FACETS_RESPONSE)).toEqual([
        {
          field: 'creators.keyword',
          hasMore: true,
          values: [
            { value: 'DOE, John', count: 42 },
            { value: 'ROE, Jane', count: 17 }
          ]
        }
      ]);
    });

    test('still accepts a bare facet list and a plain map', () => {
      expect(
        iFinderService._normaliseFacets([
          { field: 'language', values: [{ value: 'de', count: 3 }] }
        ])
      ).toEqual([{ field: 'language', hasMore: false, values: [{ value: 'de', count: 3 }] }]);

      expect(
        iFinderService._normaliseFacets({ mediaType: [{ key: 'pdf', doc_count: 2 }] })
      ).toEqual([{ field: 'mediaType', hasMore: false, values: [{ value: 'pdf', count: 2 }] }]);
    });

    test('an absent facet block is not an error', () => {
      expect(iFinderService._normaliseFacets(null)).toEqual([]);
      expect(iFinderService._normaliseFacets({ metadata: { took: '1ms' }, results: [] })).toEqual(
        []
      );
      // A response carrying only `metadata` is still the envelope, not a facet
      // called `metadata`.
      expect(iFinderService._normaliseFacets({ metadata: { took: '1ms' } })).toEqual([]);
    });
  });

  describe('_buildFilterQueries', () => {
    test('wraps each filter as its own query-string clause', () => {
      expect(iFinderService._buildFilterQueries(['a:1', ' b:2 '])).toEqual([
        { query: 'a:1', query_type: 'QueryStringQuery' },
        { query: 'b:2', query_type: 'QueryStringQuery' }
      ]);
    });

    test('nothing to send is null, not an empty array', () => {
      expect(iFinderService._buildFilterQueries([])).toBeNull();
      expect(iFinderService._buildFilterQueries(['   ', ''])).toBeNull();
      expect(iFinderService._buildFilterQueries(undefined)).toBeNull();
    });
  });
});
