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
 * Known gaps of the code under test are not here but in
 * `ifinder-browser-defects.test.jsx` (D1–D4).
 */
import { act, fireEvent, render, renderHook } from '@testing-library/react';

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
