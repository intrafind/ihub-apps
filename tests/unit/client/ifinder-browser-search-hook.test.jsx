// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `useIFinderSearch` (plan S6b core, frontend.md 1.3): one request at a time,
 * abort plus sequence guard, debounced filter changes, facets on page 1 only,
 * "Load more" with the cursor, a silent restart on `INVALID_CURSOR`, errors
 * kept only as `browserErrorOf(...)`, and the profile switch that keeps the
 * query and drops the filters.
 *
 * The API module is the shared fixture mock (S6a); fake timers drive the
 * 300 ms debounce.
 */
import { act, renderHook } from '@testing-library/react';

jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const {
  useIFinderSearch
} = require('../../../client/src/features/ifinder-browser/hooks/useIFinderSearch');
const { normalizeSearchPage } = require('../../../client/src/features/ifinder-browser/contract');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

/** Let resolved promises (the mock's answers) settle inside act. */
const flush = () => act(async () => {});

/** A promise the test settles; ignores the request's signal, as a slow axios answer can. */
function manualAnswer() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function renderSearch(options = {}) {
  return renderHook(props => useIFinderSearch(props), {
    initialProps: { initialProfileId: 'contracts', projectId: 'prj_1', lang: 'en', ...options }
  });
}

beforeEach(() => {
  api.__control.reset();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useIFinderSearch: a first search', () => {
  test('Given a typed query, when Enter (submit) is pressed, then exactly one _search is sent with limit 20 and facets true', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();

    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(1);
    const [request] = api.searchIFinderDocuments.mock.calls[0];
    expect(request).toMatchObject({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      filters: [],
      limit: 20,
      facets: true,
      projectId: 'prj_1'
    });
    expect(request.cursor).toBeUndefined();
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(result.current.status).toBe('ready');
    expect(result.current.total).toBe(143);
    expect(result.current.hits).toHaveLength(20);
    expect(result.current.facetBlocks.length).toBeGreaterThan(0);
  });

  test('Given the browser just opened, then nothing is searched before the user asks', async () => {
    renderSearch();
    await flush();
    act(() => jest.advanceTimersByTime(1000));
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
  });

  test('Given an empty query, when submitted, then q is "" (browse) and never "*"', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    expect(api.searchIFinderDocuments.mock.calls[0][0].q).toBe('');
  });
});

describe('useIFinderSearch: abort, debounce and the sequence guard', () => {
  test('Given a running search, when another filter is ticked within 300 ms, then the first request is aborted, one request is sent, and a late answer of the first is ignored', async () => {
    const late = manualAnswer();
    api.searchIFinderDocuments.mockImplementationOnce(() => late.promise);
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    const first = api.searchIFinderDocuments.mock.calls[0][0];
    expect(first.signal.aborted).toBe(false);

    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    expect(first.signal.aborted).toBe(true);
    act(() => jest.advanceTimersByTime(150));
    act(() => result.current.toggleFilter('application.keyword', 'Word', 'Word'));
    act(() => jest.advanceTimersByTime(299));
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(1);

    act(() => jest.advanceTimersByTime(1));
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(2);
    expect(api.searchIFinderDocuments.mock.calls[1][0].filters).toEqual([
      { facet: 'application.keyword', values: ['PDF', 'Word'] }
    ]);
    await flush();
    expect(result.current.total).toBe(143);

    // The first request answers late, with something else: it is dropped.
    await act(async () => late.resolve(normalizeSearchPage(loadFixture('search-empty'))));
    expect(result.current.total).toBe(143);
    expect(result.current.hits).toHaveLength(20);
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(2);
  });

  test('Given a running search, when it is aborted, then no error is kept', async () => {
    api.__control.hangNext('searchIFinderDocuments');
    const { result } = renderSearch();
    act(() => result.current.submit());
    act(() => result.current.cancel());
    await flush();
    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  test('Given a search that takes longer than 5 s, then slow is true and cancel stops it, keeping the old hits', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    api.__control.hangNext('searchIFinderDocuments');
    act(() => result.current.setSort('-modificationDate'));
    act(() => jest.advanceTimersByTime(300));
    expect(result.current.status).toBe('loading');
    act(() => jest.advanceTimersByTime(5000));
    expect(result.current.slow).toBe(true);
    act(() => result.current.cancel());
    expect(result.current.slow).toBe(false);
    expect(result.current.status).toBe('ready');
    expect(result.current.hits).toHaveLength(20);
  });

  test('Given the hook unmounts during a search, then the request is aborted', () => {
    api.__control.hangNext('searchIFinderDocuments');
    const { result, unmount } = renderSearch();
    act(() => result.current.submit());
    const { signal } = api.searchIFinderDocuments.mock.calls[0][0];
    unmount();
    expect(signal.aborted).toBe(true);
  });
});

describe('useIFinderSearch: load more', () => {
  test('Given page 1 of 143, when loadMore runs, then page 2 is asked with the cursor and facets false, and the hits are appended', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    const facetsOfPage1 = result.current.facetBlocks;

    let started;
    act(() => {
      started = result.current.loadMore();
    });
    expect(started).toBe(true);
    await flush();
    const request = api.searchIFinderDocuments.mock.calls[1][0];
    expect(request.cursor).toBe(loadFixture('search-page1').nextCursor);
    expect(request.facets).toBe(false);
    expect(request.q).toBe('rahmenvertrag');
    expect(result.current.hits).toHaveLength(40);
    expect(result.current.facetBlocks).toBe(facetsOfPage1);
    expect(result.current.hasMore).toBe(false);
  });

  test('Given a cursor the server no longer accepts, when loadMore runs, then page 1 is searched again without a notice', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    api.__control.rejectNext('searchIFinderDocuments', 'invalid-cursor');
    act(() => {
      result.current.loadMore();
    });
    await flush();
    await flush();
    expect(api.searchIFinderDocuments).toHaveBeenCalledTimes(3);
    expect(api.searchIFinderDocuments.mock.calls[2][0].cursor).toBeUndefined();
    expect(api.searchIFinderDocuments.mock.calls[2][0].facets).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.hits).toHaveLength(20);
  });
});

describe('useIFinderSearch: errors', () => {
  test('Given the server refuses the query, then the hook keeps only the browser error: no message and no request body', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'validation-query-syntax');
    const { result } = renderSearch();
    act(() => result.current.setQuery('Vertrag (2024 geheim'));
    act(() => result.current.submit());
    await flush();
    expect(result.current.status).toBe('error');
    expect(Object.keys(result.current.error).sort()).toEqual(
      ['code', 'details', 'detail', 'errors', 'requestId', 'retryAfter', 'status', 'timeout'].sort()
    );
    expect(result.current.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(result.current.error)).not.toContain('geheim');
  });

  test('Given an error, when retry runs, then the same search is sent again', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'upstream-error');
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    act(() => result.current.retry());
    await flush();
    expect(api.searchIFinderDocuments.mock.calls[1][0].q).toBe('rahmenvertrag');
    expect(result.current.status).toBe('ready');
    expect(result.current.error).toBeNull();
  });
});

describe('useIFinderSearch: the remedies of a refused filter or sort (plan 4.4)', () => {
  const STALE = [
    { facet: 'modificationDate', values: ['2024'], labels: { 2024: '2024' } },
    { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } }
  ];

  async function refusedSearch(initial) {
    const view = renderSearch({ initial });
    act(() => view.result.current.setQuery('rahmenvertrag'));
    act(() => view.result.current.submit());
    await flush();
    return view;
  }

  test('Given FACET_KIND_MISMATCH on filter 0, when removeSentFilter(0) runs, then that filter goes, the other stays, and one search runs at once', async () => {
    const { result } = await refusedSearch({ filters: STALE });
    expect(result.current.error.errors[0].code).toBe('FACET_KIND_MISMATCH');
    const before = api.searchIFinderDocuments.mock.calls.length;

    act(() => result.current.removeSentFilter(0));
    await flush();

    expect(api.searchIFinderDocuments.mock.calls).toHaveLength(before + 1);
    expect(result.current.filters).toEqual([STALE[1]]);
    expect(api.searchIFinderDocuments.mock.calls.at(-1)[0].filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);
    expect(result.current.status).toBe('ready');
    expect(result.current.error).toBeNull();
  });

  test('Given an index that names no filter of the refused search, when removeSentFilter runs, then every filter is cleared, as a profile switch does', async () => {
    const { result } = await refusedSearch({ filters: STALE });

    act(() => result.current.removeSentFilter(null));
    await flush();

    expect(result.current.filters).toEqual([]);
    expect(api.searchIFinderDocuments.mock.calls.at(-1)[0].filters).toEqual([]);
    expect(result.current.status).toBe('ready');
  });

  test('Given INVALID_SORT, when resetSort runs, then no sort is sent and one search runs at once', async () => {
    const { result } = await refusedSearch({ sort: 'size' });
    expect(result.current.error.errors[0].code).toBe('INVALID_SORT');

    act(() => result.current.resetSort());
    await flush();

    expect(result.current.sort).toBeNull();
    expect(api.searchIFinderDocuments.mock.calls.at(-1)[0].sort).toBeUndefined();
    expect(api.searchIFinderDocuments.mock.calls.at(-1)[0].q).toBe('rahmenvertrag');
    expect(result.current.status).toBe('ready');
  });
});

describe('useIFinderSearch: profile switch', () => {
  test('Given 2 active filters, when the profile changes, then the query stays, the filters are cleared and returned, and the new profile is searched', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    act(() => result.current.submit());
    await flush();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() =>
      result.current.toggleFilter('sourceName.keyword', 'Fileshare Recht', 'Fileshare Recht')
    );
    act(() => jest.advanceTimersByTime(300));
    await flush();

    let outcome;
    act(() => {
      outcome = result.current.setProfile('offers');
    });
    await flush();
    expect(outcome.previousProfileId).toBe('contracts');
    expect(outcome.removed).toHaveLength(2);
    expect(result.current.filters).toEqual([]);
    expect(result.current.query).toBe('rahmenvertrag');
    const last = api.searchIFinderDocuments.mock.calls.at(-1)[0];
    expect(last).toMatchObject({ profileId: 'offers', q: 'rahmenvertrag', filters: [] });

    act(() => result.current.restoreProfile({ profileId: 'contracts', filters: outcome.removed }));
    await flush();
    expect(result.current.profileId).toBe('contracts');
    expect(result.current.filters).toHaveLength(2);
    expect(api.searchIFinderDocuments.mock.calls.at(-1)[0].filters).toHaveLength(2);
  });
});

describe('useIFinderSearch: the submitted query (security L3, review B1)', () => {
  const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);

  /** "rahmenvertrag" searched, then "rahm" typed and not submitted. */
  async function submittedThenTyped() {
    const view = renderSearch();
    act(() => view.result.current.setQuery('rahmenvertrag'));
    act(() => view.result.current.submit());
    await flush();
    act(() => view.result.current.setQuery('rahm'));
    return view;
  }

  test('Given "rahmenvertrag" searched and "rahm" typed, when a facet is ticked, then the filtered search sends q "rahmenvertrag"', async () => {
    const { result } = await submittedThenTyped();
    act(() => result.current.toggleFilter('application.keyword', 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();

    expect(searchCalls().at(-1)).toMatchObject({
      q: 'rahmenvertrag',
      filters: [expect.anything()]
    });
    expect(result.current.submittedQuery).toBe('rahmenvertrag');
    expect(result.current.query).toBe('rahm');
  });

  test('Given "rahm" typed after a search, when the sort changes, then q is the submitted "rahmenvertrag"', async () => {
    const { result } = await submittedThenTyped();
    act(() => result.current.setSort('-modificationDate'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({ q: 'rahmenvertrag', sort: '-modificationDate' });
  });

  test('Given "rahm" typed after a search, when the profile changes, then the new profile is searched with "rahmenvertrag"', async () => {
    const { result } = await submittedThenTyped();
    act(() => {
      result.current.setProfile('offers');
    });
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({ profileId: 'offers', q: 'rahmenvertrag' });
  });

  test('Given a failed search and "rahm" typed afterwards, when Try again runs, then the failed request is repeated with "rahmenvertrag"', async () => {
    const { result } = renderSearch();
    act(() => result.current.setQuery('rahmenvertrag'));
    api.__control.rejectNext('searchIFinderDocuments', 'upstream-error');
    act(() => result.current.submit());
    await flush();
    expect(result.current.status).toBe('error');

    act(() => result.current.setQuery('rahm'));
    act(() => result.current.retry());
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({ q: 'rahmenvertrag' });
  });

  test('Given "rahm" typed after a search, when "Load more" meets an expired cursor, then page 1 is searched again with "rahmenvertrag"', async () => {
    const { result } = await submittedThenTyped();
    api.__control.rejectNext('searchIFinderDocuments', 'invalid-cursor');
    act(() => {
      result.current.loadMore();
    });
    await flush();
    await flush();

    const restart = searchCalls().at(-1);
    expect(restart.q).toBe('rahmenvertrag');
    expect(restart.cursor).toBeUndefined();
  });
});

describe('useIFinderSearch: the profile of the shown hits (security L4, review S2)', () => {
  test('Given hits of "contracts", when the profile switches and its search still runs, then hitsProfileId stays "contracts" until the new page arrives', async () => {
    const { result } = renderSearch();
    act(() => result.current.submit());
    await flush();
    expect(result.current.hitsProfileId).toBe('contracts');

    const pending = api.__control.deferNext('searchIFinderDocuments');
    act(() => {
      result.current.setProfile('offers');
    });
    act(() => jest.advanceTimersByTime(300));
    expect(result.current.profileId).toBe('offers');
    expect(result.current.hitsProfileId).toBe('contracts');

    await act(async () => pending.resolve({ ...loadFixture('search-page1'), profileId: 'offers' }));
    await flush();
    expect(result.current.hitsProfileId).toBe('offers');
  });
});

describe('useIFinderSearch: group modes (the exclude toggle, plan S13)', () => {
  const FILE_TYPE = 'application.keyword';

  async function searched() {
    const view = renderSearch();
    act(() => view.result.current.submit());
    await flush();
    return view;
  }

  const lastFilters = () => api.searchIFinderDocuments.mock.calls.at(-1)[0].filters;

  test('Given a group with nothing ticked, when setFilterExclude(true) runs, then nothing is searched, the mode is kept, and the next tick excludes', async () => {
    const { result } = await searched();
    const before = api.searchIFinderDocuments.mock.calls.length;
    let answer;
    act(() => {
      answer = result.current.setFilterExclude(FILE_TYPE, true);
    });
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(answer).toBe(true);
    expect(api.searchIFinderDocuments.mock.calls).toHaveLength(before);
    expect(result.current.excludeModes).toEqual({ [FILE_TYPE]: true });

    act(() => result.current.toggleFilter(FILE_TYPE, 'PDF', 'PDF'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(lastFilters()).toEqual([{ facet: FILE_TYPE, values: ['PDF'], exclude: true }]);
  });

  test('Given an excluding group from the start filters (Edit search), when its last value is unticked, then the next tick still excludes', async () => {
    const { result } = renderSearch({
      initial: {
        filters: [{ facet: FILE_TYPE, values: ['PDF'], labels: { PDF: 'PDF' }, exclude: true }]
      }
    });
    expect(result.current.excludeModes).toEqual({});
    act(() => result.current.toggleFilter(FILE_TYPE, 'PDF', 'PDF'));
    expect(result.current.excludeModes).toEqual({ [FILE_TYPE]: true });
    act(() => result.current.toggleFilter(FILE_TYPE, 'Word', 'Word'));
    expect(result.current.filters).toEqual([
      { facet: FILE_TYPE, values: ['Word'], labels: { Word: 'Word' }, exclude: true }
    ]);
  });

  test('Given group modes, then Clear all, a profile switch and "Switch back" forget them; removeGroup forgets only its own', async () => {
    const { result } = await searched();
    act(() => {
      result.current.setFilterExclude(FILE_TYPE, true);
      result.current.setFilterExclude('creators.keyword', true);
    });
    act(() => result.current.removeGroup('creators.keyword'));
    expect(result.current.excludeModes).toEqual({ [FILE_TYPE]: true });
    act(() => result.current.clearFilters());
    expect(result.current.excludeModes).toEqual({});

    act(() => result.current.setFilterExclude(FILE_TYPE, true));
    act(() => {
      result.current.setProfile('offers');
    });
    await flush();
    expect(result.current.excludeModes).toEqual({});

    act(() => result.current.setFilterExclude(FILE_TYPE, true));
    act(() => result.current.restoreProfile({ profileId: 'contracts', filters: [] }));
    await flush();
    expect(result.current.excludeModes).toEqual({});
  });

  test('Given an added group with a ticked value, when removeGroup runs, then its filter goes and the search runs; without a filter nothing runs', async () => {
    const { result } = await searched();
    act(() => result.current.toggleFilter('creators.keyword', 'Doe', 'Doe'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    act(() => result.current.removeGroup('creators.keyword'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(lastFilters()).toEqual([]);
    const before = api.searchIFinderDocuments.mock.calls.length;
    act(() => result.current.removeGroup('creators.keyword'));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(api.searchIFinderDocuments.mock.calls).toHaveLength(before);
  });

  test('Given a folder group set to exclude, when a folder is chosen, then it is left out', async () => {
    const { result } = await searched();
    act(() => result.current.setFilterExclude('navigationTree', true));
    act(() => result.current.setTreeNode('navigationTree', ['SharePoint']));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(lastFilters()).toEqual([
      { facet: 'navigationTree', node: ['SharePoint'], exclude: true }
    ]);
  });
});
