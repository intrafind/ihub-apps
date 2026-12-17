// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cancel puts the controls back to the results on screen (product owner
 * decision on PR 4122, 2026-12-04: "Cancel should reset").
 *
 * Cancel stops the running search, and the query field, the filters (facet
 * checkboxes and chips), the sort and the profile go back to the inputs of
 * the last search that completed, the one whose results are on screen. When
 * no search has completed yet (the first search was cancelled), they go back
 * to what the browser opened with (`start`, and the profile the listing
 * chose). The result list stays as it is, the selection is not touched, and
 * focus goes to the query field, never to the page, once it holds the
 * restored query.
 *
 * Review of the first version (2026-12-04):
 * - A reset is announced once, politely: "Search cancelled. The search
 *   settings match the results on screen again." (or "… are back to how they
 *   were." after a cancelled first search). A cancel that changed no control
 *   announces nothing.
 * - A cancelled "Load more" resets nothing (it never used the controls).
 * - A profile the listing no longer offers is not restored: after the
 *   fallback from a profile taken away, the fallback stays.
 * - A cancelled "Switch back" brings back the switch note and its filters.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/features/documentPreview/components/DocumentPreviewModal', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const {
  useIFinderSearch
} = require('../../../client/src/features/ifinder-browser/hooks/useIFinderSearch');
const { normalizeSearchPage } = require('../../../client/src/features/ifinder-browser/contract');
const {
  mismatchedFilterIndexOf
} = require('../../../client/src/features/ifinder-browser/errorStates');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
const PDF = { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } };
const CANCELLED_SHOWN = 'Search cancelled. The search settings match the results on screen again.';
const CANCELLED_OPENED = 'Search cancelled. The search settings are back to how they were.';

/** A promise the test settles; it ignores the request's signal, as a late axios answer can. */
function manualAnswer() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Page 1 of the fixture as the real API function resolves it, for `profileId` with `total`. */
function pageOf(profileId, total) {
  return normalizeSearchPage({ ...loadFixture('search-page1'), profileId, total });
}

/** The profile listing as E1 answers it, with only the profiles `ids`; the first is the default. */
function listingOf(ids) {
  const wire = loadFixture('profiles');
  const items = wire.items
    .filter(item => ids.includes(item.id))
    .map(item => ({ ...item, isDefault: item.id === ids[0] }));
  return { ...wire, items, defaultProfile: ids[0] };
}

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);

beforeEach(() => {
  api.__control.reset();
  mockAnnounce.mockReset();
  sessionStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

// ── the hook ──────────────────────────────────────────────────────────────

function renderSearch(options = {}) {
  return renderHook(props => useIFinderSearch(props), {
    initialProps: { initialProfileId: 'contracts', projectId: 'prj_1', lang: 'en', ...options }
  });
}

/** "rahmenvertrag" searched and shown: 20 of 143 in `contracts`, no filters, no sort chosen. */
async function shownList(options) {
  const view = renderSearch(options);
  act(() => view.result.current.setQuery('rahmenvertrag'));
  act(() => view.result.current.submit());
  await flush();
  expect(view.result.current.status).toBe('ready');
  return view;
}

/** Let the next search hang until it is slow (debounce included), then press Cancel. */
function cancelWhenSlow(result) {
  act(() => jest.advanceTimersByTime(5300));
  expect(result.current.slow).toBe(true);
  act(() => result.current.cancel());
}

describe('the hook: Cancel restores the inputs of the shown list', () => {
  test('Given an unfiltered list on screen, when a facet tick is cancelled while slow, then the filters are empty again and the list stays', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    expect(result.current.filters).toHaveLength(1);

    cancelWhenSlow(result);

    expect(result.current.filters).toEqual([]);
    expect(result.current.query).toBe('rahmenvertrag');
    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.total).toBe(143);
  });

  test('Given a list in the default sort, when a sort change is cancelled while slow, then no sort is chosen again', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.setSort('-modificationDate'));

    cancelWhenSlow(result);

    expect(result.current.sort).toBeNull();
    expect(result.current.hits).toHaveLength(20);
  });

  test('Given a list for "rahmenvertrag", when "hosting" is submitted and cancelled, then the typed and the submitted query are "rahmenvertrag" again and the next filter searches it', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());
    expect(result.current.submittedQuery).toBe('hosting');

    cancelWhenSlow(result);

    expect(result.current.query).toBe('rahmenvertrag');
    expect(result.current.submittedQuery).toBe('rahmenvertrag');
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({ q: 'rahmenvertrag' });
  });

  test('Given a filtered and sorted list on screen, when another filter is cancelled, then the filter and sort of that list come back, not the initial ones', async () => {
    const { result } = await shownList();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => result.current.setSort('-modificationDate'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(result.current.status).toBe('ready');
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.toggleFilter('application.keyword', 'Word', 'Word'));
    act(() => result.current.setSort('relevance'));

    cancelWhenSlow(result);

    expect(result.current.filters).toEqual([PDF]);
    expect(result.current.sort).toBe('-modificationDate');
  });

  test('Given a list in `contracts`, when a switch to `offers` is cancelled while slow, then the profile and its filters come back', async () => {
    const { result } = await shownList();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.setProfile('offers');
    });
    expect(result.current.filters).toEqual([]);

    act(() => jest.advanceTimersByTime(5000));
    let restored;
    act(() => {
      restored = result.current.cancel();
    });

    expect(result.current.profileId).toBe('contracts');
    expect(result.current.filters).toEqual([PDF]);
    expect(restored).toEqual({
      from: 'shown',
      inputs: { query: 'rahmenvertrag', filters: [PDF], sort: null, profileId: 'contracts' }
    });
  });

  test('Given a switch to `offers` and an Exclude mode set there, when the switch is cancelled, then no mode of an `offers` group stays in `contracts` (review of PR #4270)', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.setProfile('offers');
    });
    // An empty group of `offers` is set to exclude (the next tick would be left out).
    act(() => result.current.setFilterExclude('cust.region.keyword', true));
    expect(result.current.excludeModes).toEqual({ 'cust.region.keyword': true });

    act(() => jest.advanceTimersByTime(5000));
    act(() => result.current.cancel());

    expect(result.current.profileId).toBe('contracts');
    expect(result.current.excludeModes).toEqual({});
  });

  test('Given an Exclude mode set in the same profile, when a filter change is cancelled, then the mode stays', async () => {
    const { result } = await shownList();
    act(() => result.current.setFilterExclude('cust.region.keyword', true));
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    cancelWhenSlow(result);
    expect(result.current.excludeModes).toEqual({ 'cust.region.keyword': true });
  });

  test('Given a sort change still waiting for its debounce, when Cancel is pressed, then the sort is back and nothing is sent', async () => {
    const { result } = await shownList();
    act(() => result.current.setSort('-modificationDate'));
    act(() => result.current.cancel());
    act(() => jest.advanceTimersByTime(1000));
    await flush();

    expect(result.current.sort).toBeNull();
    expect(searchCalls()).toHaveLength(1);
  });

  test('Given "Load more" running and a query typed meanwhile, when it is cancelled, then nothing is reset: the typed text stays and nothing counts as restored', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.loadMore();
    });
    expect(result.current.status).toBe('loadingMore');
    act(() => result.current.setQuery('hosting'));

    let restored;
    act(() => {
      restored = result.current.cancel();
    });

    expect(restored).toBeNull();
    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.query).toBe('hosting');
    expect(result.current.submittedQuery).toBe('rahmenvertrag');
    expect(result.current.filters).toEqual([]);
    expect(result.current.sort).toBeNull();
  });
});

describe('the hook: Cancel of the first search restores the opening state', () => {
  const START = { query: 'vertrag', filters: [PDF], sort: 'relevance' };

  test('Given the browser opened with a start search, when the very first search is cancelled after changes, then the query, filters, sort and profile are those it opened with', async () => {
    const { result } = renderSearch({ initial: START });
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.clearFilters());
    act(() => result.current.setSort('-modificationDate'));
    act(() => {
      result.current.setProfile('offers');
    });
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.submit());

    cancelWhenSlow(result);

    expect(result.current.query).toBe('vertrag');
    expect(result.current.submittedQuery).toBe('vertrag');
    expect(result.current.filters).toEqual([PDF]);
    expect(result.current.sort).toBe('relevance');
    expect(result.current.profileId).toBe('contracts');
    expect(result.current.status).toBe('idle');
    expect(result.current.hits).toEqual([]);
    expect(result.current.ran).toBeNull();
  });

  test('Given no start profile, when the first search is cancelled, then the profile is the one the listing chose', async () => {
    const { result } = renderSearch({ initialProfileId: null });
    act(() => result.current.initProfile('contracts'));
    act(() => {
      result.current.setProfile('offers');
    });
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.submit());

    cancelWhenSlow(result);

    expect(result.current.profileId).toBe('contracts');
  });

  test('Given the first search was cancelled, when the profile changes, then nothing is searched, as before any search', async () => {
    const { result } = renderSearch();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.submit());
    cancelWhenSlow(result);

    act(() => {
      result.current.setProfile('offers');
    });
    await flush();

    expect(searchCalls()).toHaveLength(1);
    expect(result.current.status).toBe('idle');
  });
});

describe('the hook: after Cancel the next requests use the restored inputs', () => {
  /** "rahmenvertrag" in `contracts`, filtered by PDF and sorted newest first, on screen. */
  async function filteredSortedList() {
    const view = await shownList();
    act(() => view.result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => view.result.current.setSort('-modificationDate'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    return view;
  }

  test('Given a cancelled switch to `offers`, when the user searches again, then the request carries the restored profile, filter and sort', async () => {
    const { result } = await filteredSortedList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.setProfile('offers');
    });
    cancelWhenSlow(result);

    act(() => result.current.submit());
    await flush();

    expect(searchCalls().at(-1)).toMatchObject({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      sort: '-modificationDate'
    });
  });

  test('Given a cancelled sort change, when "Load more" runs, then page 2 of the shown list comes with its own sort and filter, and the controls keep them', async () => {
    const { result } = await filteredSortedList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.setSort('relevance'));
    cancelWhenSlow(result);

    act(() => {
      result.current.loadMore();
    });
    await flush();

    const more = searchCalls().at(-1);
    expect(more).toMatchObject({
      profileId: 'contracts',
      sort: '-modificationDate',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }],
      facets: false
    });
    expect(more.cursor).toBeTruthy();
    expect(result.current.hits).toHaveLength(40);
    expect(result.current.sort).toBe('-modificationDate');
    expect(result.current.filters).toEqual([PDF]);
  });

  test('Given a cancelled facet tick and then a filter of the wrong kind refused, when "Remove the filter" runs, then only that filter goes and the restored one is searched', async () => {
    const { result } = await filteredSortedList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.toggleFilter('application.keyword', 'Word', 'Word'));
    cancelWhenSlow(result);
    act(() => result.current.toggleFilter('modificationDate', '2024', '2024'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(mismatchedFilterIndexOf(result.current.error)).not.toBeNull();

    // The fixture always names filter 0; the date filter is filter 1 of the request sent.
    act(() => result.current.removeSentFilter(1));
    await flush();

    expect(result.current.filters).toEqual([PDF]);
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);
    expect(result.current.error).toBeNull();
  });

  test('Given a cancelled facet tick, when its answer arrives late although aborted, then it is dropped: the list, its generation and the filters stay', async () => {
    const { result } = await shownList();
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    cancelWhenSlow(result);
    const generation = result.current.generation;

    await act(async () => late.resolve(pageOf('contracts', 3)));
    await flush();

    expect(result.current.generation).toBe(generation);
    expect(result.current.total).toBe(143);
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.filters).toEqual([]);
    expect(result.current.status).toBe('ready');
  });
});

describe('the hook: a profile that may no longer be used is not restored', () => {
  test('Given the shown list came from a profile that is gone, when the fallback search is cancelled, then the fallback profile stays, with no filters and no sort, and the query comes back', async () => {
    const { result } = renderSearch({ initialProfileId: 'offers' });
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => result.current.setSort('-modificationDate'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.setQuery('hosting'));
    act(() => {
      result.current.setProfile('contracts');
    });

    act(() => jest.advanceTimersByTime(5000));
    let restored;
    act(() => {
      restored = result.current.cancel({ isUsableProfile: id => id !== 'offers' });
    });

    expect(result.current.profileId).toBe('contracts');
    expect(result.current.filters).toEqual([]);
    expect(result.current.sort).toBeNull();
    expect(result.current.query).toBe('rahmenvertrag');
    expect(restored.inputs.profileId).toBe('contracts');
  });

  test('Given the fallback is the profile the browser opened with, when its search is cancelled, then its opening filters and sort come back', async () => {
    const { result } = renderSearch({ initial: { filters: [PDF], sort: 'relevance' } });
    act(() => {
      result.current.setProfile('offers');
    });
    act(() => result.current.submit());
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.setProfile('contracts');
    });
    expect(result.current.filters).toEqual([]);

    act(() => jest.advanceTimersByTime(5000));
    act(() => {
      result.current.cancel({ isUsableProfile: id => id !== 'offers' });
    });

    expect(result.current.profileId).toBe('contracts');
    expect(result.current.filters).toEqual([PDF]);
    expect(result.current.sort).toBe('relevance');
  });
});

// ── the browser ───────────────────────────────────────────────────────────

async function renderBrowser(props = {}) {
  const view = render(<IFinderBrowser destination={PROJECT} userId="user-a" {...props} />);
  await flush();
  return view;
}

const queryField = () => screen.getByRole('searchbox', { name: 'Search documents in iFinder' });
const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const removeFilterButtons = () => screen.queryAllByRole('button', { name: /^Remove filter/ });
const pdfCheckbox = () => screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0];

async function searchFor(query) {
  fireEvent.change(queryField(), { target: { value: query } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

/** Wait until the hanging search is slow, focus Cancel as a keyboard user would and press it. */
async function pressCancelWhenSlow() {
  act(() => jest.advanceTimersByTime(5300));
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  act(() => cancel.focus());
  mockAnnounce.mockClear();
  fireEvent.click(cancel);
  await flush();
}

describe('the browser: the controls show the results on screen after Cancel', () => {
  test('Given results without filters, when a facet tick is cancelled, then the facet is unticked, no chip is left, the list stays and the query field has focus', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    const shownTitles = options().map(option => option.textContent);
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(pdfCheckbox());
    expect(pdfCheckbox().checked).toBe(true);
    expect(removeFilterButtons()).toHaveLength(1);

    await pressCancelWhenSlow();

    expect(pdfCheckbox().checked).toBe(false);
    expect(removeFilterButtons()).toHaveLength(0);
    expect(options().map(option => option.textContent)).toEqual(shownTitles);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(document.activeElement).toBe(queryField());
  });

  test('Given results in the default sort, when a sort change is cancelled, then the sort shows relevance again', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), {
      target: { value: '-modificationDate' }
    });
    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('-modificationDate');

    await pressCancelWhenSlow();

    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('relevance');
    expect(document.activeElement).toBe(queryField());
  });

  test('Given results for "rahmenvertrag", when a search for "hosting" is cancelled, then the query field reads "rahmenvertrag" again', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('hosting');

    await pressCancelWhenSlow();

    expect(queryField().value).toBe('rahmenvertrag');
    expect(document.activeElement).toBe(queryField());
    expect(options()).toHaveLength(20);
  });

  test('Given the browser opened with a start query, when the very first search is cancelled, then the query field reads the start query and no list appears', async () => {
    await renderBrowser({ start: { query: 'vertrag' } });
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('hosting');

    await pressCancelWhenSlow();

    expect(queryField().value).toBe('vertrag');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(document.activeElement).toBe(queryField());
  });

  test('Given 2 selected documents, when a facet tick is cancelled, then both stay selected', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
    expect(screen.getByText('2 selected')).toBeTruthy();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(pdfCheckbox());

    await pressCancelWhenSlow();

    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    expect(options()[2].getAttribute('aria-selected')).toBe('true');
  });

  test('Given a filter and a profile switch that removed it, when the switch is cancelled, then the old profile and its filter come back and the switch note goes', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    fireEvent.click(pdfCheckbox());
    act(() => jest.advanceTimersByTime(300));
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    expect(screen.getByRole('button', { name: 'Switch back' })).toBeTruthy();

    await pressCancelWhenSlow();

    expect(screen.getByRole('button', { name: /Search in/ }).textContent).toContain(
      'Verträge (SharePoint)'
    );
    expect(removeFilterButtons()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Switch back' })).toBeNull();
    expect(document.activeElement).toBe(queryField());
  });

  test('Given a cancelled facet tick, then Cancel says once, politely, that the controls show the results on screen again', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(pdfCheckbox());

    await pressCancelWhenSlow();
    act(() => jest.advanceTimersByTime(1000));
    await flush();

    expect(mockAnnounce.mock.calls).toEqual([[CANCELLED_SHOWN]]);
  });

  test('Given a cancelled first search, then Cancel says the controls are back to how they were', async () => {
    await renderBrowser({ start: { query: 'vertrag' } });
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('hosting');

    await pressCancelWhenSlow();

    expect(mockAnnounce.mock.calls).toEqual([[CANCELLED_OPENED]]);
  });

  test('Given the same query searched again, when that search is cancelled, then nothing was reset and nothing is announced', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('rahmenvertrag');

    await pressCancelWhenSlow();

    expect(mockAnnounce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(queryField());
  });
});

describe('the browser: focus, the debounce, the profile notes and "Load more"', () => {
  test('Given a cancelled search for "hosting", when the query field receives focus, then it already holds the restored "rahmenvertrag"', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('hosting');
    act(() => jest.advanceTimersByTime(5300));
    let valueAtFocus = null;
    queryField().addEventListener('focus', event => {
      valueAtFocus = event.target.value;
    });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    act(() => cancel.focus());

    fireEvent.click(cancel);
    await flush();

    expect(valueAtFocus).toBe('rahmenvertrag');
  });

  test('Given a slow facet search and a second tick waiting for its debounce, when Cancel is pressed, then nothing more is sent and both checkboxes are unticked', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(pdfCheckbox());
    act(() => jest.advanceTimersByTime(5300));
    const fileshare = () =>
      screen.getAllByRole('checkbox', { name: 'Fileshare Recht, 33 documents' })[0];
    fireEvent.click(fileshare());
    const sent = searchCalls().length;

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    act(() => jest.advanceTimersByTime(1000));
    await flush();

    expect(searchCalls()).toHaveLength(sent);
    expect(pdfCheckbox().checked).toBe(false);
    expect(fileshare().checked).toBe(false);
    expect(removeFilterButtons()).toHaveLength(0);
    expect(document.activeElement).toBe(queryField());
  });

  test('Given results in a profile that was then taken away, when the fallback search is cancelled, then the fallback stays chosen and named, its notice stays true, and the next search runs in it', async () => {
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    await searchFor('vertrag');
    expect(searchCalls().at(-1).profileId).toBe('offers');
    api.__control.rejectNext('searchIFinderDocuments', 'integration-scope-not-allowed');
    api.__control.resolveNext('fetchIFinderProfiles', listingOf(['contracts', 'intranet']));
    api.__control.hangNext('searchIFinderDocuments');
    await searchFor('hosting');
    await flush();
    expect(searchCalls().at(-1).profileId).toBe('contracts');
    const gone =
      'Angebote & Ausschreibungen is no longer available to you. Searching in Verträge (SharePoint) instead.';
    expect(screen.getByText(gone)).toBeTruthy();

    await pressCancelWhenSlow();

    expect(screen.getByRole('button', { name: /Search in/ }).textContent).toContain(
      'Verträge (SharePoint)'
    );
    expect(screen.getByText(gone)).toBeTruthy();
    expect(queryField().value).toBe('vertrag');
    await searchFor('vertrag');
    expect(searchCalls().at(-1)).toMatchObject({
      profileId: 'contracts',
      q: 'vertrag',
      filters: []
    });
  });

  test('Given filters removed by a switch, when the "Switch back" search is cancelled, then the switched-to profile and its note with "Switch back" come back, and Switch back still restores the filter', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    fireEvent.click(pdfCheckbox());
    act(() => jest.advanceTimersByTime(300));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await flush();
    expect(screen.queryByRole('button', { name: 'Switch back' })).toBeNull();

    await pressCancelWhenSlow();

    expect(screen.getByRole('button', { name: /Search in/ }).textContent).toContain(
      'Angebote & Ausschreibungen'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({
      profileId: 'contracts',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }]
    });
    expect(screen.queryByRole('button', { name: 'Switch back' })).toBeNull();
  });

  test('Given a completed "Switch back", when a later search is cancelled, then the old note does not come back', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    fireEvent.click(pdfCheckbox());
    act(() => jest.advanceTimersByTime(300));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Intranet (English)' }));
    await flush();

    await pressCancelWhenSlow();

    expect(screen.getByRole('button', { name: /Search in/ }).textContent).toContain(
      'Verträge (SharePoint)'
    );
    expect(screen.queryByRole('button', { name: 'Switch back' })).toBeNull();
  });

  test('Given "Load more" is slow and a query is typed meanwhile, when Cancel is pressed, then the typed text stays, the list stays and nothing is announced', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: /^Load \d+ more$/ }));
    fireEvent.change(queryField(), { target: { value: 'hosting' } });

    await pressCancelWhenSlow();

    expect(queryField().value).toBe('hosting');
    expect(options()).toHaveLength(20);
    expect(mockAnnounce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(queryField());
  });
});
