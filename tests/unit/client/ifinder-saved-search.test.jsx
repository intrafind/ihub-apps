// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Saved search with filters, the client part (plan 5.2 S7; frontend.md F5,
 * 1.14; UX 4.9, 4.12; D-4; K4, K16):
 *
 * - `review/savedSearch.js`: what the browser shows becomes the `ref` of an
 *   `ifinder-query` item, and an item's `ref` becomes what the browser opens
 *   with; an unchanged edit gives back the stored `ref`;
 * - `filters.js`: a stored filter (values, excluded values, a date range
 *   without a preset, a folder) comes back as a browser filter and goes out
 *   unchanged;
 * - `destinations/projectDestination.js`: the search mode, the room of a
 *   search (its best N, D-4), the add and the edit;
 * - the browser: "Keep this search" opens the search review with the
 *   definition, the count and top 5 now (E7), the best-N select, "Counts as
 *   20 items" and the name made from the filters, never from the query;
 * - "Edit search" through the add dialog's iFinder tab: the browser opens with
 *   profile, query, filters and order and searches; "Save search" changes the
 *   same item; an unchanged edit sends nothing.
 *
 * The browser talks to the shared API mock (tests/unit/client/helpers), which
 * answers from the S6a fixtures.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrl: jest.fn(() => true)
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const {
  buildWorkflowInputDestination
} = require('../../../client/src/features/ifinder-browser/destinations/workflowInputDestination');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const IFinderItemTab =
  require('../../../client/src/features/projects/components/item-dialog/IFinderItemTab').default;
const ProjectUsageBar =
  require('../../../client/src/features/projects/components/ProjectUsageBar').default;
const {
  buildProjectDestination
} = require('../../../client/src/features/ifinder-browser/destinations/projectDestination');
const {
  BROWSE_QUERY,
  DEFAULT_MAX_RESULTS,
  clampMaxResults,
  defaultSearchNameOf,
  effectiveSortOf,
  isOpenQueryRef,
  maxResultsChoicesOf,
  sampleRequestOf,
  savedSearchRefOf,
  searchLimitStateOf,
  startOfSavedSearch,
  storedMaxResultsOf
} = require('../../../client/src/features/ifinder-browser/review/savedSearch');
const {
  browserFiltersOf,
  chipsOf,
  removeChip,
  toWireFilters,
  toggleTermFilter
} = require('../../../client/src/features/ifinder-browser/filters');
const {
  chipLabelOf,
  chipValueOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderFilterChips');
const { enT } = require('./helpers/i18nMock');
const {
  IFINDER_PROJECT_ID_PREFIX
} = require('../../../client/src/features/projects/utils/projectView');

const PAGE1 = loadFixture('search-page1');
const t = enT;
const valueOf = chip => chipValueOf(t, chip);

/** A saved search as the server stores it (S7: with filters and an order). */
const STORED_FILTERS = [
  { facet: 'application.keyword', values: ['PDF', 'Word'] },
  { facet: 'sourceName.keyword', values: ['Fileshare Recht'], exclude: true },
  { facet: 'modificationDate', range: { from: '2025-01-01', to: '2025-12-31' } },
  { facet: 'navigationTree', node: ['Verträge', '2025'] }
];

// --- savedSearch.js and filters.js ---------------------------------------------------

describe('review/savedSearch: the ref of a kept search and the start of an edit', () => {
  const definition = {
    profileId: 'contracts',
    query: '',
    filters: [
      { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } },
      { facet: 'modificationDate', range: { from: '2025-11-10' }, preset: '30d' }
    ],
    sort: null
  };

  test('Given a browse with two filters, then the ref stores "*", the profile, the count, the wire filters and the newest-first order (no preset, no labels)', () => {
    expect(savedSearchRefOf(definition, { maxResults: 20 })).toEqual({
      query: BROWSE_QUERY,
      searchProfile: 'contracts',
      maxResults: 20,
      filters: [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'modificationDate', range: { from: '2025-11-10' } }
      ],
      sort: '-modificationDate'
    });
  });

  test('Given a query and no picked order, then the ref stores the query (trimmed) and relevance; no filters, no member', () => {
    const ref = savedSearchRefOf(
      { profileId: null, query: '  rahmenvertrag ', filters: [], sort: null },
      { maxResults: 5 }
    );
    expect(ref).toEqual({ query: 'rahmenvertrag', maxResults: 5, sort: 'relevance' });
    expect(effectiveSortOf({ query: 'x', sort: 'modificationDate' })).toBe('modificationDate');
  });

  test('Given a count outside 1–100 or not a whole number, then it is clamped or the default; the select offers the stored count too', () => {
    expect(clampMaxResults(0)).toBe(1);
    expect(clampMaxResults(500)).toBe(100);
    expect(clampMaxResults('x')).toBe(DEFAULT_MAX_RESULTS);
    expect(clampMaxResults(2.5)).toBe(DEFAULT_MAX_RESULTS);
    expect(maxResultsChoicesOf(20)).toEqual([1, 3, 5, 10, 20, 30, 50, 100]);
    expect(maxResultsChoicesOf(7)).toEqual([1, 3, 5, 7, 10, 20, 30, 50, 100]);
    expect(storedMaxResultsOf({})).toBe(10);
    expect(storedMaxResultsOf({ maxResults: 40 })).toBe(40);
  });

  test('Given a stored ref with every filter shape, then the edit starts with them, and saving it unchanged gives back the stored ref', () => {
    const stored = {
      query: '*',
      searchProfile: 'contracts',
      maxResults: 30,
      maxLength: 4000,
      filters: STORED_FILTERS,
      sort: '-modificationDate'
    };
    const start = startOfSavedSearch(stored);
    expect(start).toEqual({
      profile: 'contracts',
      query: '',
      filters: [
        {
          facet: 'application.keyword',
          values: ['PDF', 'Word'],
          labels: { PDF: 'PDF', Word: 'Word' }
        },
        {
          facet: 'sourceName.keyword',
          values: ['Fileshare Recht'],
          labels: { 'Fileshare Recht': 'Fileshare Recht' },
          exclude: true
        },
        { facet: 'modificationDate', range: { from: '2025-01-01', to: '2025-12-31' } },
        { facet: 'navigationTree', node: ['Verträge', '2025'] }
      ],
      sort: '-modificationDate',
      autoRun: true
    });
    const again = savedSearchRefOf(
      { profileId: start.profile, query: start.query, filters: start.filters, sort: start.sort },
      { maxResults: storedMaxResultsOf(stored), keep: stored }
    );
    expect(again).toEqual(stored);
  });

  test('Given an older ref without a profile, a count or an order, then an unchanged edit adds none of them', () => {
    const stored = { query: 'lease' };
    const start = startOfSavedSearch(stored);
    expect(start.profile).toBeUndefined();
    const again = savedSearchRefOf(
      // The browser chose the user's default profile, showed 10 and the query's own order.
      { profileId: 'contracts', query: start.query, filters: start.filters, sort: start.sort },
      { maxResults: storedMaxResultsOf(stored), keep: stored, defaultProfileId: 'contracts' }
    );
    expect(again).toEqual(stored);
    // Picking another profile, count or order is a change.
    expect(
      savedSearchRefOf(
        { profileId: 'offers', query: 'lease', filters: [], sort: 'modificationDate' },
        { maxResults: 20, keep: stored, defaultProfileId: 'contracts' }
      )
    ).toEqual({
      query: 'lease',
      searchProfile: 'offers',
      maxResults: 20,
      sort: 'modificationDate'
    });
  });

  test('Given a migrated search whose query is the chat question, then it stays one while no query is typed; a typed query makes it a fixed search (C40)', () => {
    const stored = { query: '', searchProfile: 'contracts', maxResults: 5 };
    expect(isOpenQueryRef(stored)).toBe(true);
    expect(isOpenQueryRef({ query: '*' })).toBe(false);
    const start = startOfSavedSearch(stored);
    expect(start.query).toBe('');
    const definitionOf = query => ({ profileId: 'contracts', query, filters: [], sort: null });
    expect(savedSearchRefOf(definitionOf(''), { maxResults: 5, keep: stored })).toEqual(stored);
    // No order was stored or picked: the query is read by relevance, the read's default.
    expect(savedSearchRefOf(definitionOf('lease'), { maxResults: 5, keep: stored })).toEqual({
      query: 'lease',
      searchProfile: 'contracts',
      maxResults: 5
    });
    // A new search without a query never stores an empty query: it browses.
    expect(savedSearchRefOf(definitionOf(''), { maxResults: 5 }).query).toBe('*');
  });

  test('Given filters, then the offered name is made of the filter labels and the profile, never of the query (K4)', () => {
    const withQuery = { ...definition, query: 'secret merger plan' };
    const name = defaultSearchNameOf(t, withQuery, {
      profileName: 'Verträge (SharePoint)',
      valueOf
    });
    expect(name).toBe('PDF · Last 30 days in Verträge (SharePoint)');
    expect(name).not.toMatch(/merger/);
    expect(
      defaultSearchNameOf(t, { ...withQuery, filters: [] }, { profileName: 'Intranet', valueOf })
    ).toBe('iFinder search in Intranet');
    expect(defaultSearchNameOf(t, { ...withQuery, filters: [] }, { valueOf })).toBe(
      'iFinder search'
    );
  });

  test('Given a group switched to Exclude, then the offered name says "without" its values, as one part (S13)', () => {
    const excluding = {
      ...definition,
      filters: [
        {
          facet: 'application.keyword',
          values: ['PDF', 'Word'],
          labels: { PDF: 'PDF', Word: 'Word' },
          exclude: true
        },
        definition.filters[1]
      ]
    };
    expect(defaultSearchNameOf(t, excluding, { profileName: 'Intranet', valueOf })).toBe(
      'without PDF, Word · Last 30 days in Intranet'
    );
    expect(
      defaultSearchNameOf(
        t,
        { ...excluding, filters: [{ ...excluding.filters[0], values: ['PDF'] }] },
        { valueOf }
      )
    ).toBe('without PDF');
  });

  test('Given an excluded folder, then the offered name says "without" its path, and the ref keeps exclude (S13)', () => {
    const folder = {
      ...definition,
      filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Einkauf'], exclude: true }]
    };
    expect(defaultSearchNameOf(t, folder, { profileName: 'Intranet', valueOf })).toBe(
      'without SharePoint › Einkauf in Intranet'
    );
    expect(savedSearchRefOf(folder, { maxResults: 20 }).filters).toEqual([
      { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'], exclude: true }
    ]);
    expect(
      startOfSavedSearch({
        query: '*',
        filters: [{ facet: 'navigationTree', node: ['A'], exclude: true }]
      }).filters
    ).toEqual([{ facet: 'navigationTree', node: ['A'], exclude: true }]);
  });

  test('Given a definition, then the count and sample request is E3 with limit 5, no facets, the same filters and the order the item reads in (E7)', () => {
    expect(sampleRequestOf(definition, { projectId: 'prj_1', lang: 'en' })).toEqual({
      profileId: 'contracts',
      q: '',
      filters: [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'modificationDate', range: { from: '2025-11-10' } }
      ],
      sort: '-modificationDate',
      limit: 5,
      facets: false,
      projectId: 'prj_1',
      lang: 'en'
    });
  });
});

describe('filters: stored filters in the browser', () => {
  test('Given every stored shape, then browserFiltersOf and toWireFilters round-trip it; anything else is left out', () => {
    expect(toWireFilters(browserFiltersOf(STORED_FILTERS))).toEqual(STORED_FILTERS);
    expect(
      browserFiltersOf([null, { facet: 1 }, { facet: 'a', values: [] }, { facet: 'b' }, 'x'])
    ).toEqual([]);
    expect(browserFiltersOf('nope')).toEqual([]);
  });

  test('Given stored filters, then each has a chip text: values, "not" values, a range, a folder', () => {
    const chips = chipsOf(browserFiltersOf(STORED_FILTERS));
    const labels = chips.map(chip => chipLabelOf(t, chip, facet => facet));
    expect(labels).toEqual([
      'application.keyword: PDF',
      'application.keyword: Word',
      'sourceName.keyword: not Fileshare Recht',
      'modificationDate: 2025-01-01 – 2025-12-31',
      'navigationTree: In: Verträge › 2025'
    ]);
    expect(valueOf({ facet: 'd', range: { from: '2025-01-01' } })).toBe('since 2025-01-01');
    expect(valueOf({ facet: 'd', range: { to: '2025-12-31' } })).toBe('until 2025-12-31');
  });

  test('Given an excluding filter, then removing its chip removes the value from it, and ticking the same value in the panel includes it apart', () => {
    const filters = browserFiltersOf(STORED_FILTERS);
    const excluded = chipsOf(filters).find(chip => chip.exclude);
    const without = removeChip(filters, excluded);
    expect(without.some(filter => filter.exclude)).toBe(false);
    expect(without).toHaveLength(3);
    const ticked = toggleTermFilter(filters, 'sourceName.keyword', 'Fileshare Recht');
    expect(toWireFilters(ticked)).toEqual([
      ...STORED_FILTERS,
      { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
    ]);
  });
});

// --- the destination ---------------------------------------------------------------------

describe('projectDestination: the search mode (S7)', () => {
  const PROJECT = {
    id: 'prj_1',
    name: 'Contracts',
    usage: { items: 14, weight: 34 },
    items: [
      {
        id: 's1',
        kind: 'ifinder-query',
        name: 'PDF in Verträge',
        ref: { query: '*', maxResults: 20 }
      }
    ]
  };
  const CONFIG = { limits: { maxFiles: 50 } };

  test('Given a project that takes saved searches, then "search" is a mode and a kept search is added through the single add', async () => {
    const addItem = jest.fn().mockResolvedValue({ id: 'new', kind: 'ifinder-query' });
    const destination = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems: jest.fn(),
      addItem,
      keepSearches: true
    });
    expect(destination.modes).toEqual(['documents', 'search']);
    expect(destination.editing).toBeNull();
    // 50 - 34 weighed: a search may read 16.
    expect(destination.searchRoom).toBe(16);
    const ref = { query: '*', maxResults: 5, sort: '-modificationDate' };
    await expect(destination.saveSearch({ ref, name: 'All' })).resolves.toEqual({
      kind: 'added',
      item: { id: 'new', kind: 'ifinder-query' }
    });
    expect(addItem).toHaveBeenCalledWith('prj_1', { kind: 'ifinder-query', ref, name: 'All' });
  });

  test('Given no saved searches, or a smart collection, then there is no search mode', () => {
    const plain = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems: jest.fn()
    });
    expect(plain.modes).toEqual(['documents']);
    expect(plain.saveSearch).toBeUndefined();
    const collection = buildProjectDestination({
      project: { ...PROJECT, id: `${IFINDER_PROJECT_ID_PREFIX}c1`, tier: 'ifinder' },
      config: CONFIG,
      addItems: jest.fn(),
      addItem: jest.fn(),
      keepSearches: true
    });
    expect(collection.kind).toBe('collection');
    expect(collection.modes).toEqual(['collection']);
    expect(collection.saveSearch).toBeUndefined();
  });

  test('Given an edit, then the search frees its own weight, an unchanged save sends nothing and a change goes through the PATCH of that item', async () => {
    const edited = PROJECT.items[0];
    const save = jest.fn().mockResolvedValue({ ...edited, ref: { query: '*', maxResults: 30 } });
    const destination = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems: jest.fn(),
      editSearch: { item: edited, save }
    });
    expect(destination.modes).toEqual(['documents', 'search']);
    expect(destination.editing).toEqual({
      itemId: 's1',
      name: 'PDF in Verträge',
      ref: edited.ref,
      weight: 20
    });
    expect(destination.searchRoom).toBe(16 + 20);
    await expect(
      destination.saveSearch({ ref: { maxResults: 20, query: '*' }, name: edited.name })
    ).resolves.toEqual({ kind: 'unchanged', item: edited });
    expect(save).not.toHaveBeenCalled();
    const result = await destination.saveSearch({
      ref: { query: '*', maxResults: 30 },
      name: edited.name
    });
    expect(save).toHaveBeenCalledWith({ ref: { query: '*', maxResults: 30 } });
    expect(result.kind).toBe('updated');
  });
});

describe('searchLimitStateOf: where a search leaves the item limit', () => {
  test('Given the best N against the room, then it fits below, is full at, and over above it', () => {
    expect(searchLimitStateOf(10, 20)).toEqual({ state: 'fits', excess: 0 });
    expect(searchLimitStateOf(20, 20)).toEqual({ state: 'full', excess: 0 });
    expect(searchLimitStateOf(30, 20)).toEqual({ state: 'over', excess: 10 });
    // No limit: always fits. No room at all: every document is over.
    expect(searchLimitStateOf(100, Infinity)).toEqual({ state: 'fits', excess: 0 });
    expect(searchLimitStateOf(3, 0)).toEqual({ state: 'over', excess: 3 });
    expect(searchLimitStateOf(3, -2)).toEqual({ state: 'over', excess: 3 });
  });
});

describe('projectDestination: the edited search weighs what the project snapshot says', () => {
  const CAPTURED = {
    id: 's1',
    kind: 'ifinder-query',
    name: 'PDF in Verträge',
    ref: { query: '*', maxResults: 20 }
  };
  const CONFIG = { limits: { maxFiles: 22 } };

  test('Given another editor lowered the search to 10 and the project reloaded, then the edit replaces 10, not the 20 captured when it started', () => {
    const reloaded = {
      id: 'prj_1',
      name: 'Contracts',
      usage: { items: 3, weight: 12 },
      items: [{ ...CAPTURED, ref: { query: '*', maxResults: 10 } }]
    };
    const destination = buildProjectDestination({
      project: reloaded,
      config: CONFIG,
      addItems: jest.fn(),
      editSearch: { item: CAPTURED, save: jest.fn() }
    });
    expect(destination.editing.weight).toBe(10);
    // 22 - 12 weighed, plus the 10 the save frees.
    expect(destination.searchRoom).toBe(20);
    // The edit itself still starts from the captured definition.
    expect(destination.editing.ref).toEqual(CAPTURED.ref);
  });

  test('Given a snapshot that does not list the item, then the captured weight is used', () => {
    const destination = buildProjectDestination({
      project: { id: 'prj_1', name: 'Contracts', usage: { items: 3, weight: 22 }, items: [] },
      config: CONFIG,
      addItems: jest.fn(),
      editSearch: { item: CAPTURED, save: jest.fn() }
    });
    expect(destination.editing.weight).toBe(20);
  });
});

// --- the browser --------------------------------------------------------------------------

describe('the iFinder browser keeps a search (S7)', () => {
  const PROJECT = {
    id: 'prj_1',
    name: 'Contracts',
    usage: { items: 14, weight: 14, bytes: 0 },
    members: [{ id: 'u1' }, { id: 'u2' }],
    items: []
  };
  const CONFIG = { limits: { maxFiles: 100 } };

  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };
  const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);
  const searchbox = () => screen.getByRole('searchbox', { name: 'Search documents in iFinder' });
  const lastSearch = () => api.searchIFinderDocuments.mock.calls.at(-1)[0];
  const options = () =>
    screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));

  /** Tick a facet value in the rail; the search runs after its quiet time. */
  async function tick(name) {
    fireEvent.click(screen.getAllByRole('checkbox', { name })[0]);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await flush();
  }

  async function renderKeeping({ project = PROJECT, config = CONFIG } = {}) {
    const addItem = jest.fn(async (projectId, body) => ({ id: 'itm_s', ...body }));
    const onSearchKept = jest.fn();
    const destination = buildProjectDestination({
      project,
      config,
      addItems: api.addProjectItems,
      addItem,
      keepSearches: true,
      errorMessage: error => `failed: ${error.message}`
    });
    render(
      <IFinderBrowser
        destination={destination}
        userId="user-a"
        onSearchKept={onSearchKept}
        renderUsage={pending => (
          <ProjectUsageBar project={project} config={config} pending={pending} />
        )}
      />
    );
    await flush();
    fireEvent.change(searchbox(), { target: { value: 'rahmenvertrag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    return { addItem, onSearchKept };
  }

  beforeEach(() => {
    api.__control.reset();
    mockAnnounce.mockReset();
    sessionStorage.clear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('Given "Keep this search" with two filters, then the review shows query, profile, both chips, the count now and the top 5, the select at 20 and "Counts as 20 items"; 50 updates the meter; the search is kept with those filters', async () => {
    const { addItem, onSearchKept } = await renderKeeping();
    await tick('PDF, 64 documents');
    await tick('Fileshare Recht, 33 documents');
    const searches = api.searchIFinderDocuments.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();

    const review = screen.getByTestId('ifinder-search-review');
    expect(screen.getByRole('heading', { name: 'This search, kept up to date' })).toHaveFocus();
    const definition = within(screen.getByTestId('ifinder-search-definition'));
    expect(definition.getByText('Verträge (SharePoint)')).toBeInTheDocument();
    expect(definition.getByText('rahmenvertrag')).toBeInTheDocument();
    expect(definition.getByText('Dateityp: PDF')).toBeInTheDocument();
    expect(definition.getByText('Quelle: Fileshare Recht')).toBeInTheDocument();
    expect(definition.getByText('Relevanz')).toBeInTheDocument();

    // E7: one more E3 request, limit 5 and no facets, with the same filters.
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(searches + 1);
    expect(lastSearch()).toMatchObject({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
      ],
      limit: 5,
      facets: false,
      projectId: 'prj_1'
    });
    const now = within(screen.getByTestId('ifinder-search-now'));
    expect(now.getByText(`${PAGE1.total} documents match now.`)).toBeInTheDocument();
    expect(now.getByText('Updated just now')).toBeInTheDocument();
    expect(now.getByRole('heading', { name: 'Top 5 right now' })).toBeInTheDocument();
    expect(now.getAllByRole('listitem')).toHaveLength(5);
    expect(spoken()).toContain(`${PAGE1.total} documents match now.`);

    const count = screen.getByLabelText('Documents the project uses each time');
    expect(count).toHaveValue('20');
    expect(review).toHaveTextContent(
      'The project uses the best 20 each time it is asked. Counts as 20 items of the project.'
    );
    expect(screen.getByTestId('ifinder-review-usage')).toHaveTextContent('14 + 20 of 100');
    fireEvent.change(count, { target: { value: '50' } });
    expect(review).toHaveTextContent('Counts as 50 items of the project.');
    expect(screen.getByTestId('ifinder-review-usage')).toHaveTextContent('14 + 50 of 100');

    // The name is made of the filters and the profile, never of the query (K4).
    const name = screen.getByLabelText('Name in the project');
    expect(name).toHaveValue('PDF · Fileshare Recht in Verträge (SharePoint)');
    // Shared project: the sharing notice is shown here too.
    expect(screen.getByTestId('ifinder-review-sharing')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    expect(addItem).toHaveBeenCalledWith('prj_1', {
      kind: 'ifinder-query',
      name: 'PDF · Fileshare Recht in Verträge (SharePoint)',
      ref: {
        query: 'rahmenvertrag',
        searchProfile: 'contracts',
        maxResults: 50,
        filters: [
          { facet: 'application.keyword', values: ['PDF'] },
          { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
        ],
        sort: 'relevance'
      }
    });
    expect(onSearchKept).toHaveBeenCalledWith(expect.objectContaining({ kind: 'added' }));
    expect(spoken()).toContain('Search kept in the project.');
    expect(screen.queryByTestId('ifinder-search-review')).toBeNull();
  });

  test('Given "Refresh count", then the count is asked again; Escape and "Back to search" return focus to "Keep this search"', async () => {
    await renderKeeping();
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    const before = api.searchIFinderDocuments.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh count' }));
    await flush();
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(before + 1);
    expect(lastSearch()).toMatchObject({ limit: 5, facets: false });

    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    expect(screen.queryByTestId('ifinder-search-review')).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep this search' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Change search' }));
    expect(searchbox()).toHaveFocus();
  });

  test('Given the count cannot be read, then the review says so and the search can still be kept', async () => {
    const { addItem } = await renderKeeping();
    api.__control.rejectNext('searchIFinderDocuments', 'rate-limited');
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    expect(
      screen.getByText(
        'The documents could not be counted right now. You can still keep the search.'
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    expect(addItem).toHaveBeenCalledTimes(1);
  });

  test('Given a search heavier than the room left, then the review says how many fit and the button waits; fewer documents fit', async () => {
    await renderKeeping({ config: { limits: { maxFiles: 30 } } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    expect(screen.getByTestId('ifinder-search-over')).toHaveTextContent(
      'Only 16 more fit in this project. Let the project use fewer documents.'
    );
    expect(screen.getByRole('button', { name: 'Keep this search' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Documents the project uses each time'), {
      target: { value: '10' }
    });
    expect(screen.queryByTestId('ifinder-search-over')).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep this search' })).toBeEnabled();
  });

  test('Given a failed add, then the reason is shown and said, and the review stays', async () => {
    const { addItem, onSearchKept } = await renderKeeping();
    addItem.mockRejectedValueOnce(new Error('quota'));
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }));
    await flush();
    expect(screen.getByTestId('ifinder-search-save-error')).toHaveTextContent('failed: quota');
    expect(spoken()).toContain('failed: quota');
    expect(onSearchKept).not.toHaveBeenCalled();
    expect(screen.getByTestId('ifinder-search-review')).toBeInTheDocument();
  });

  test('Given 2 documents in the review, when "Keep this search instead" is pressed, then the search review offers "Back to these 2 documents"', async () => {
    await renderKeeping();
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search instead' }));
    await flush();
    expect(screen.getByRole('heading', { name: 'This search, kept up to date' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Back to these 2 documents' }));
    expect(screen.getByRole('heading', { name: '2 documents selected' })).toHaveFocus();
  });

  test('Given a destination without saved searches, then the browser offers neither "Keep this search" nor the link', async () => {
    const destination = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems: api.addProjectItems
    });
    render(<IFinderBrowser destination={destination} userId="user-a" />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    expect(screen.queryByRole('button', { name: 'Keep this search' })).toBeNull();
    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (1)' }));
    expect(screen.queryByRole('button', { name: 'Keep this search instead' })).toBeNull();
  });

  test('Given a destination that takes a search only, then the results have no checkboxes and the footer keeps the search', async () => {
    const onEntries = jest.fn();
    const destination = {
      ...buildWorkflowInputDestination({ inputName: 'scope', onEntries }),
      modes: ['search'],
      add: undefined
    };
    render(<IFinderBrowser destination={destination} userId="user-a" />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    expect(screen.queryByRole('button', { name: /^Review and add/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Select all shown' })).toBeNull();
    // The mock i18n has no wordings: the footer's button reads "Save search" here
    const name = /^(Use this search|Save search)$/;
    const keep = within(screen.getByTestId('ifinder-footer')).getByRole('button', { name });
    // Offered once, in the footer, not in the results header too
    expect(screen.getAllByRole('button', { name })).toHaveLength(1);
    fireEvent.click(keep);
    await flush();
    expect(screen.getByTestId('ifinder-search-review')).toBeInTheDocument();
  });
});

// --- "Edit search" -------------------------------------------------------------------------

describe('"Edit search" opens the browser with the saved search (S7)', () => {
  const ITEM = {
    id: 's1',
    kind: 'ifinder-query',
    name: 'Contracts in PDF',
    ref: {
      query: 'rahmenvertrag',
      searchProfile: 'contracts',
      maxResults: 20,
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      sort: '-modificationDate'
    }
  };
  const PROJECT = {
    id: 'prj_1',
    name: 'Contracts',
    usage: { items: 3, weight: 22, bytes: 0 },
    items: [ITEM]
  };
  const CONFIG = { limits: { maxFiles: 100 } };

  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };

  /** The edit's "Save search" in the footer: it opens the search review. */
  const footerSave = () =>
    within(screen.getByTestId('ifinder-footer')).getByRole('button', { name: 'Save search' });

  function renderEditing({ config = CONFIG, item = ITEM } = {}) {
    const save = jest.fn(async changes => ({ ...item, ...changes }));
    const onAdded = jest.fn();
    const onClose = jest.fn();
    const itemApi = {
      addIFinderDocuments: api.addProjectItems,
      addItem: jest.fn(),
      errorMessage: error => error.message
    };
    render(
      <IFinderItemTab
        projectId="prj_1"
        project={{ ...PROJECT, items: [item] }}
        config={config}
        api={itemApi}
        onAdded={onAdded}
        onClose={onClose}
        onCompactChange={() => {}}
        onDirtyChange={() => {}}
        onBusyChange={() => {}}
        editSearch={{ item, save }}
      />
    );
    return { save, onAdded, onClose, itemApi };
  }

  beforeEach(() => {
    api.__control.reset();
    mockAnnounce.mockReset();
    sessionStorage.clear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('Given an existing saved search, when Edit search opens, then profile, query, filters and order are restored and searched at once', async () => {
    renderEditing();
    await flush();
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(1);
    expect(api.searchIFinderDocuments.mock.calls[0][0]).toMatchObject({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      sort: '-modificationDate',
      facets: true
    });
    expect(screen.getByRole('searchbox', { name: 'Search documents in iFinder' })).toHaveValue(
      'rahmenvertrag'
    );
    expect(screen.getByRole('button', { name: 'Remove filter Dateityp: PDF' })).toBeInTheDocument();
  });

  test('Given an unchanged edit, when Save search is pressed, then no PATCH is sent and the dialog closes without a reload', async () => {
    const { save, onAdded, onClose } = renderEditing();
    await flush();
    fireEvent.click(footerSave());
    await flush();
    expect(screen.getByRole('heading', { name: 'Edit this search' })).toHaveFocus();
    expect(screen.getByLabelText('Name in the project')).toHaveValue('Contracts in PDF');
    expect(screen.getByLabelText('Documents the project uses each time')).toHaveValue('20');
    // The meter shows the project after the save: the search's own 20 are replaced, not added.
    // An exact match: "22 + 20 of 100 items" would contain the text as well.
    expect(
      within(screen.getByTestId('ifinder-review-usage')).getByText('2 + 20 of 100 items')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('Nothing changed.');
  });

  test('Given a saved search with an excluding filter, when Edit search opens, then the group shows the values ticked and its exclude toggle pressed, and saving it unchanged sends no PATCH (S13)', async () => {
    const item = {
      ...ITEM,
      ref: {
        ...ITEM.ref,
        filters: [{ facet: 'application.keyword', values: ['PDF'], exclude: true }]
      }
    };
    const { save, onClose } = renderEditing({ item });
    await flush();
    expect(api.searchIFinderDocuments.mock.calls[0][0].filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'], exclude: true }
    ]);
    expect(screen.getAllByRole('checkbox', { name: 'not PDF, 64 documents' })[0]).toBeChecked();
    const toggle = screen.getAllByRole('button', {
      name: 'Exclude ticked values',
      description: 'Dateityp'
    })[0];
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('button', { name: 'Dateityp (excluded)' })).not.toHaveLength(0);
    expect(
      screen.getByRole('button', { name: 'Remove filter Dateityp: not PDF' })
    ).toBeInTheDocument();
    fireEvent.click(footerSave());
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // UI brief 16 follow-up: a project at its limit, of which the edited search
  // is 20. Saving replaces those 20; the meter must not read "Item limit reached".
  const TIGHT = { limits: { maxFiles: 22 } };

  test('Given a project at its item limit, when Edit search opens, then the footer meter counts the search as replaced ("2 + 20 of 22 items"), with no error', async () => {
    renderEditing({ config: TIGHT });
    await flush();
    const meter = screen.getByTestId('project-usage');
    expect(within(meter).getByText('2 + 20 of 22 items')).toBeInTheDocument();
    expect(meter).toHaveTextContent('No room left after these');
    expect(meter).not.toHaveTextContent('Item limit reached');
    expect(meter).toHaveAttribute('data-state', 'full');
  });

  test('Given a project at its item limit, when the edited search is kept at 20, then the review meter fits; at 30 it is over by 8 and Save search is refused', async () => {
    renderEditing({ config: TIGHT });
    await flush();
    fireEvent.click(footerSave());
    await flush();
    const usage = () => screen.getByTestId('ifinder-review-usage');
    expect(within(usage()).getByText('2 + 20 of 22 items')).toBeInTheDocument();
    expect(usage()).not.toHaveTextContent('Item limit reached');
    expect(within(usage()).getByTestId('project-usage')).not.toHaveAttribute('data-state', 'over');
    expect(screen.queryByTestId('ifinder-search-over')).toBeNull();

    fireEvent.change(screen.getByLabelText('Documents the project uses each time'), {
      target: { value: '30' }
    });
    expect(within(usage()).getByText('2 + 30 of 22 items')).toBeInTheDocument();
    expect(usage()).toHaveTextContent('10 items over the limit');
    expect(within(usage()).getByTestId('project-usage')).toHaveAttribute('data-state', 'over');
    expect(screen.getByTestId('ifinder-search-over')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save search' })).toBeDisabled();
  });

  test('Given the best N moves the project across a limit state, then the new state is said once; changes within a state say nothing', async () => {
    renderEditing({ config: TIGHT });
    await flush();
    fireEvent.click(footerSave());
    await flush();
    const LIMIT_TEXTS = /fits in the project|No room left in the project|over the project's limit/;
    const said = () =>
      mockAnnounce.mock.calls.map(([text]) => text).filter(text => LIMIT_TEXTS.test(text));
    // Opening at 20 (the last free place) says nothing about the limit.
    expect(said()).toEqual([]);
    const count = () => screen.getByLabelText('Documents the project uses each time');
    const choose = value => fireEvent.change(count(), { target: { value } });
    choose('10');
    expect(said()).toEqual(['The search fits in the project.']);
    choose('5');
    expect(said()).toHaveLength(1);
    choose('30');
    expect(said().at(-1)).toBe("10 items over the project's limit.");
    choose('50');
    expect(said()).toHaveLength(2);
    choose('20');
    expect(said()).toEqual([
      'The search fits in the project.',
      "10 items over the project's limit.",
      'No room left in the project after this search.'
    ]);
    // The visible status stays the meter's own.
    expect(screen.getByTestId('ifinder-review-usage')).toHaveTextContent(
      'No room left after these'
    );
  });

  test('Given another editor lowered the search from 20 to 10 (usage 22 → 12), when the project reloads, then the meters use the 10 from the snapshot, not the 20 captured at the start', async () => {
    const save = jest.fn();
    const props = {
      projectId: 'prj_1',
      config: TIGHT,
      api: {
        addIFinderDocuments: api.addProjectItems,
        addItem: jest.fn(),
        errorMessage: error => error.message
      },
      onAdded: () => {},
      onClose: () => {},
      onCompactChange: () => {},
      onDirtyChange: () => {},
      onBusyChange: () => {},
      editSearch: { item: ITEM, save }
    };
    const { rerender } = render(<IFinderItemTab {...props} project={PROJECT} />);
    await flush();
    const footerMeter = () =>
      within(screen.getByTestId('ifinder-footer')).getByTestId('project-usage');
    expect(within(footerMeter()).getByText('2 + 20 of 22 items')).toBeInTheDocument();
    const lowered = {
      ...PROJECT,
      usage: { items: 3, weight: 12, bytes: 0 },
      items: [{ ...ITEM, ref: { ...ITEM.ref, maxResults: 10 } }]
    };
    rerender(<IFinderItemTab {...props} project={lowered} />);
    await flush();
    // 12 used, of which the search is 10: "2 + 10", not "0 + 20" (the captured 20 clamped to full).
    expect(within(footerMeter()).getByText('2 + 10 of 22 items')).toBeInTheDocument();
    expect(footerMeter()).not.toHaveAttribute('data-state', 'full');
    // The review keeps the edit's own best N (20) and counts it on the 2 left: 22 of 22.
    fireEvent.click(footerSave());
    await flush();
    const usage = () => screen.getByTestId('ifinder-review-usage');
    expect(within(usage()).getByText('2 + 20 of 22 items')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Documents the project uses each time'), {
      target: { value: '10' }
    });
    expect(within(usage()).getByText('2 + 10 of 22 items')).toBeInTheDocument();
  });

  test('Given another filter and 30 documents, when Save search is pressed, then the same item is changed with the whole new reference', async () => {
    const { save, onAdded, onClose, itemApi } = renderEditing();
    await flush();
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Word, 31 documents' })[0]);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await flush();
    fireEvent.click(footerSave());
    await flush();
    fireEvent.change(screen.getByLabelText('Documents the project uses each time'), {
      target: { value: '30' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await flush();
    expect(save).toHaveBeenCalledWith({
      ref: {
        query: 'rahmenvertrag',
        searchProfile: 'contracts',
        maxResults: 30,
        filters: [{ facet: 'application.keyword', values: ['PDF', 'Word'] }],
        sort: '-modificationDate'
      }
    });
    expect(itemApi.addItem).not.toHaveBeenCalled();
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('Search saved.');
  });

  test('Given a migrated search that uses the chat question, then the review says so and counts nothing', async () => {
    const open = { ...ITEM, ref: { query: '', searchProfile: 'contracts', maxResults: 5 } };
    const save = jest.fn();
    render(
      <IFinderItemTab
        projectId="prj_1"
        project={{ ...PROJECT, items: [open] }}
        config={CONFIG}
        api={{ addIFinderDocuments: api.addProjectItems, errorMessage: e => e.message }}
        onAdded={() => {}}
        onClose={() => {}}
        onCompactChange={() => {}}
        onDirtyChange={() => {}}
        onBusyChange={() => {}}
        editSearch={{ item: open, save }}
      />
    );
    await flush();
    fireEvent.click(footerSave());
    await flush();
    const before = api.searchIFinderDocuments.mock.calls.length;
    expect(screen.getByTestId('ifinder-search-open-query')).toBeInTheDocument();
    expect(screen.getByText('The question asked in the chat')).toBeInTheDocument();
    expect(screen.queryByTestId('ifinder-search-now')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await flush();
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(before);
    expect(save).not.toHaveBeenCalled();
  });
});
