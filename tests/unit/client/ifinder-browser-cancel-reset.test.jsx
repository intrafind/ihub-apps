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
 * focus goes to the query field, never to the page.
 *
 * Cancel itself announces nothing: the slow notice goes away, the result
 * list did not change, and the query field that takes focus reads out its
 * (restored) value.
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

const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
const PDF = { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } };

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
      query: 'rahmenvertrag',
      filters: [PDF],
      sort: null,
      profileId: 'contracts'
    });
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

  test('Given "Load more" running, when it is cancelled, then the list and the inputs stay as they were', async () => {
    const { result } = await shownList();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => {
      result.current.loadMore();
    });
    expect(result.current.status).toBe('loadingMore');

    act(() => result.current.cancel());

    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.query).toBe('rahmenvertrag');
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

  test('Given a cancelled search, then Cancel announces nothing of its own and the late answer announces nothing either', async () => {
    await renderBrowser();
    await searchFor('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(pdfCheckbox());

    await pressCancelWhenSlow();
    act(() => jest.advanceTimersByTime(1000));
    await flush();

    expect(mockAnnounce).not.toHaveBeenCalled();
  });
});
