// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Abort and race handling of the search (frontend.md 1.3; plan S6b
 * acceptance 1), beyond the one case `ifinder-browser-search-hook.test.jsx`
 * covers: late errors, rapid profile switches, a late "Load more" answer after
 * a new search, a profile switch or Cancel during the 300 ms debounce, and
 * the browser unmounting while a search runs.
 *
 * "Late" answers ignore the request's signal on purpose (`manualAnswer`): axios
 * can settle a request after it was aborted, and only the sequence guard then
 * keeps the answer off the screen.
 *
 * "Load more" is refused while a filter change waits for its debounce, while
 * a new first page loads and while a page is already loading, and an answer
 * that arrives after the hook unmounted is not announced.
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
const { loadFixture, problemError } = require('./helpers/ifinderBrowserApiMock');

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

/** A promise the test settles; it ignores the request's signal, as a late axios answer can. */
function manualAnswer() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Page 1 of the fixture as the real API function resolves it, for `profileId` with `total`. */
function pageOf(profileId, total) {
  return normalizeSearchPage({ ...loadFixture('search-page1'), profileId, total });
}

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);

function renderSearch(options = {}) {
  return renderHook(props => useIFinderSearch(props), {
    initialProps: { initialProfileId: 'contracts', projectId: 'prj_1', lang: 'en', ...options }
  });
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

describe('late answers are dropped', () => {
  test('Given a first search whose error arrives after a newer search succeeded, then the error is not kept and the newer result stays', async () => {
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());
    await flush();
    expect(result.current.status).toBe('ready');
    expect(result.current.ran.q).toBe('hosting');

    await act(async () => late.reject(problemError('upstream-error')));

    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
  });

  test('Given a first search whose late answer arrives while the newer one still runs, then the list does not show the old answer and the status stays loading', async () => {
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    const newer = api.__control.deferNext('searchIFinderDocuments');
    const onSettled = jest.fn();
    const { result } = renderSearch({ onSettled });
    act(() => result.current.submit());
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());

    await act(async () => late.resolve(pageOf('contracts', 143)));
    expect(result.current.hits).toEqual([]);
    expect(result.current.status).toBe('loading');
    expect(onSettled).not.toHaveBeenCalled();

    await act(async () => newer.resolve({ ...loadFixture('search-page1'), total: 5 }));
    expect(result.current.total).toBe(5);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toMatchObject({ kind: 'page', q: 'hosting', total: 5 });
  });

  test('Given "Load more" is running, when a new search is submitted and the old page 2 answers late, then page 2 is not appended to the new list', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    const latePage2 = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => latePage2.promise);
    act(() => {
      result.current.loadMore();
    });
    expect(result.current.status).toBe('loadingMore');

    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());
    expect(searchCalls()[1].signal.aborted).toBe(true);
    await flush();
    const generation = result.current.generation;

    await act(async () => latePage2.resolve(normalizeSearchPage(loadFixture('search-page2'))));
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.generation).toBe(generation);
    expect(result.current.ran.q).toBe('hosting');
  });
});

describe('rapid profile switches', () => {
  test('Given a search ran, when the profile is switched twice in quick succession, then the first switch is aborted and only the last profile is shown, even when its answer comes first', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('vertrag'));
    act(() => result.current.submit());
    await flush();

    const offers = manualAnswer();
    const intranet = manualAnswer();
    api.searchIFinderDocuments
      .mockImplementationOnce(() => offers.promise)
      .mockImplementationOnce(() => intranet.promise);
    act(() => {
      result.current.setProfile('offers');
    });
    act(() => {
      result.current.setProfile('intranet');
    });

    const [, toOffers, toIntranet] = searchCalls();
    expect(toOffers).toMatchObject({ profileId: 'offers', q: 'vertrag', filters: [] });
    expect(toIntranet).toMatchObject({ profileId: 'intranet', q: 'vertrag', filters: [] });
    expect(toOffers.signal.aborted).toBe(true);
    expect(toIntranet.signal.aborted).toBe(false);

    await act(async () => intranet.resolve(pageOf('intranet', 7)));
    await act(async () => offers.resolve(pageOf('offers', 99)));

    expect(result.current.profileId).toBe('intranet');
    expect(result.current.ran).toEqual({ q: 'vertrag', profileId: 'intranet' });
    expect(result.current.total).toBe(7);
  });

  test('Given a filter tick waiting for its debounce, when the profile is switched, then one search runs in the new profile without filters and nothing more follows', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();

    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(100));
    let switched;
    act(() => {
      switched = result.current.setProfile('offers');
    });
    expect(switched.removed).toEqual([
      { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } }
    ]);
    act(() => jest.advanceTimersByTime(1000));
    await flush();

    expect(searchCalls()).toHaveLength(2);
    expect(searchCalls()[1]).toMatchObject({ profileId: 'offers', filters: [], facets: true });
    expect(result.current.filters).toEqual([]);
  });

  test('Given no search has run yet, when the profile is switched, then nothing is searched', async () => {
    const { result } = renderSearch();
    act(() => {
      result.current.setProfile('offers');
    });
    act(() => jest.advanceTimersByTime(1000));
    await flush();
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
    expect(result.current.profileId).toBe('offers');
  });

  test('Given the same profile is chosen again, then nothing is searched and no filter is removed', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    let switched;
    act(() => {
      switched = result.current.setProfile('contracts');
    });
    expect(switched.removed).toEqual([]);
    expect(result.current.filters).toHaveLength(1);
    expect(searchCalls()).toHaveLength(2);
  });
});

describe('Cancel and the debounce', () => {
  test('Given a sort change waiting for its debounce, when Cancel is pressed, then nothing is sent and the old list stays ready', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    act(() => result.current.setSort('-modificationDate'));
    expect(result.current.status).toBe('loading');
    act(() => result.current.cancel());
    act(() => jest.advanceTimersByTime(1000));
    await flush();
    expect(searchCalls()).toHaveLength(1);
    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
  });

  test('Given no search has run, when a filter is ticked, then status stays idle during the debounce and the search runs after 300 ms', async () => {
    const { result } = renderSearch();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    expect(result.current.status).toBe('idle');
    act(() => jest.advanceTimersByTime(299));
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    await flush();
    expect(searchCalls()).toHaveLength(1);
    expect(result.current.status).toBe('ready');
  });

  test('Given a slow search that is cancelled, when its answer arrives late, then the list does not change', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());
    act(() => jest.advanceTimersByTime(5000));
    expect(result.current.slow).toBe(true);
    act(() => result.current.cancel());

    await act(async () => late.resolve(pageOf('contracts', 3)));
    expect(result.current.total).toBe(143);
    expect(result.current.slow).toBe(false);
    expect(result.current.status).toBe('ready');
  });
});

describe('"Load more" after a cancelled search (review of PR 4122)', () => {
  /**
   * 20 of 143 for "rahmenvertrag" in `contracts` without filters, then a facet
   * tick whose filtered search is slow and cancelled: the list on screen is
   * still the unfiltered one, with its cursor.
   */
  async function cancelledFilteredSearch() {
    const view = renderSearch();
    act(() => view.result.current.setQuery('rahmenvertrag'));
    act(() => view.result.current.submit());
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => view.result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    expect(searchCalls()[1].filters).toHaveLength(1);
    act(() => jest.advanceTimersByTime(5000));
    expect(view.result.current.slow).toBe(true);
    act(() => view.result.current.cancel());
    await flush();
    expect(view.result.current.status).toBe('ready');
    expect(view.result.current.hits).toHaveLength(20);
    return view;
  }

  test('Given a filtered search cancelled while the unfiltered list is shown, when loadMore runs, then page 2 of the shown list is asked with its own filters and appended', async () => {
    const { result } = await cancelledFilteredSearch();
    let asked;
    act(() => {
      asked = result.current.loadMore();
    });
    await flush();

    expect(asked).toBe(true);
    const more = searchCalls()[2];
    expect(more).toMatchObject({ q: 'rahmenvertrag', profileId: 'contracts', filters: [] });
    expect(more.cursor).toBeTruthy();
    expect(more.facets).toBe(false);
    expect(result.current.hits).toHaveLength(40);
    expect(result.current.error).toBeNull();
  });

  test('Given a filtered search cancelled while the unfiltered list is shown, when loadMore meets an expired cursor, then the shown list is searched again, not the cancelled one', async () => {
    const { result } = await cancelledFilteredSearch();
    api.__control.rejectNext('searchIFinderDocuments', 'invalid-cursor');
    act(() => {
      result.current.loadMore();
    });
    await flush();
    await flush();

    const restart = searchCalls()[3];
    expect(restart.cursor).toBeUndefined();
    expect(restart).toMatchObject({ q: 'rahmenvertrag', profileId: 'contracts', filters: [] });
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.error).toBeNull();
  });

  test('Given a filtered search that failed while the unfiltered list is shown, when Try again runs, then the failed filtered search is sent again', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    api.__control.rejectNext('searchIFinderDocuments', 'upstream-error');
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(result.current.error).not.toBeNull();

    act(() => result.current.retry());
    await flush();
    expect(searchCalls()[2]).toMatchObject({
      q: 'rahmenvertrag',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }]
    });
    expect(searchCalls()[2].cursor).toBeUndefined();
  });
});

describe('the browser unmounts mid-request', () => {
  test('Given the browser searches, when it unmounts before the answer, then the request is aborted and nothing is announced afterwards', async () => {
    const view = render(
      <IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="user-a" />
    );
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    const field = view.getByRole('searchbox', { name: 'Search documents in iFinder' });
    fireEvent.change(field, { target: { value: 'vertrag' } });
    fireEvent.click(view.getByRole('button', { name: 'Search' }));
    const request = searchCalls()[0];
    expect(request.signal.aborted).toBe(false);

    view.unmount();
    expect(request.signal.aborted).toBe(true);
    const spokenBefore = mockAnnounce.mock.calls.length;
    act(() => jest.advanceTimersByTime(10_000));
    await flush();
    expect(mockAnnounce.mock.calls.length).toBe(spokenBefore);
  });

  test('Given the browser unmounts while the profiles are still loading, then that request is aborted too', async () => {
    api.__control.hangNext('fetchIFinderProfiles');
    const view = render(
      <IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="user-a" />
    );
    const request = api.fetchIFinderProfiles.mock.calls[0][0];
    expect(request.signal.aborted).toBe(false);
    view.unmount();
    expect(request.signal.aborted).toBe(true);
  });
});

const PAGE2 = loadFixture('search-page2');
const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
const resultOptions = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const resultList = () =>
  screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));

async function renderBrowser() {
  const view = render(<IFinderBrowser destination={PROJECT} userId="user-a" />);
  await flush();
  return view;
}

async function searchInBrowser(query) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: query }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

describe('"Load more" while a filter change waits for its debounce', () => {
  test('Given 20 of 143 and a filter ticked less than 300 ms ago, when loadMore runs, then the filtered first page is still searched and no page of the unfiltered list is appended', async () => {
    const { result } = renderHook(() =>
      useIFinderSearch({ initialProfileId: 'contracts', projectId: 'prj_1', lang: 'en' })
    );
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    expect(result.current.hits).toHaveLength(20);

    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(100));
    act(() => {
      result.current.loadMore();
    });
    act(() => jest.advanceTimersByTime(300));
    await flush();

    const last = searchCalls().at(-1);
    expect(last.filters).toEqual([{ facet: 'application.keyword', values: ['PDF'] }]);
    expect(last.cursor).toBeUndefined();
    expect(result.current.filters).toHaveLength(1);
    expect(result.current.hits).toHaveLength(20);
  });

  test('Given the browser with 20 of 143 and focus on row 20, when a facet is ticked and PageDown is pressed within 300 ms, then the filtered search runs and the list is not extended with unfiltered hits', async () => {
    await renderBrowser();
    await searchInBrowser('rahmenvertrag');
    act(() => resultOptions()[19].focus());

    fireEvent.click(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0]);
    act(() => jest.advanceTimersByTime(100));
    fireEvent.keyDown(resultList(), { key: 'PageDown' });
    act(() => jest.advanceTimersByTime(300));
    await flush();

    expect(searchCalls().some(call => call.filters.length === 1 && !call.cursor)).toBe(true);
    expect(searchCalls().some(call => call.cursor && call.filters.length === 0)).toBe(false);
    expect(resultOptions()).toHaveLength(20);
  });
});

describe('"Load more" while a new first page loads', () => {
  test('Given 20 of 143 and a new query submitted, when loadMore runs before it answers, then the new first page is not aborted and no request mixes the new query with the old cursor', async () => {
    const { result } = renderHook(() =>
      useIFinderSearch({ initialProfileId: 'contracts', projectId: 'prj_1', lang: 'en' })
    );
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();

    const pending = api.__control.deferNext('searchIFinderDocuments');
    act(() => result.current.setQuery('hosting'));
    act(() => result.current.submit());
    const newFirstPage = searchCalls()[1];
    act(() => {
      result.current.loadMore();
    });

    expect(newFirstPage.signal.aborted).toBe(false);
    expect(searchCalls().filter(call => call.q === 'hosting' && call.cursor)).toHaveLength(0);
    await act(async () => pending.resolve(loadFixture('search-page1')));
    await flush();
  });
});

describe('PageDown again while page 2 loads', () => {
  test('Given page 2 is loading after PageDown on row 20, when PageDown is pressed again, then no second request for page 2 is sent and the first is not aborted', async () => {
    await renderBrowser();
    await searchInBrowser('rahmenvertrag');
    act(() => resultOptions()[19].focus());

    const page2 = api.__control.deferNext('searchIFinderDocuments');
    fireEvent.keyDown(resultList(), { key: 'PageDown' });
    const firstMore = searchCalls()[1];
    fireEvent.keyDown(resultList(), { key: 'PageDown' });

    expect(firstMore.signal.aborted).toBe(false);
    expect(searchCalls()).toHaveLength(2);
    await act(async () => page2.resolve(PAGE2));
    await flush();
  });
});

describe('an answer after the hook unmounted', () => {
  test('Given a running search, when the hook unmounts and the answer still arrives, then onSettled is not called (nothing is announced for a closed browser)', async () => {
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    const onSettled = jest.fn();
    const { result, unmount } = renderHook(() =>
      useIFinderSearch({ initialProfileId: 'contracts', lang: 'en', onSettled })
    );
    act(() => result.current.submit());
    unmount();

    await act(async () => late.resolve(normalizeSearchPage(loadFixture('search-page1'))));
    expect(onSettled).not.toHaveBeenCalled();
  });
});
