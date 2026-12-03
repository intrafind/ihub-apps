// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Defects the independent test of S6b PR 2 found in the browser core. Each
 * test states the behaviour the plan asks for and FAILS on the code as it was
 * handed over (commit 262858930). They live in their own file and their own
 * commit so they can be kept as a to-do list or dropped once fixed elsewhere.
 *
 * - D1  "Load more" (PageDown on the last row, or the button) while a filter
 *       change waits for its 300 ms debounce cancels the filtered search and
 *       appends page 2 of the unfiltered list under the new filter chip.
 * - D2  "Load more" while a new first page is loading aborts that first page
 *       and sends the new query with the old list's cursor.
 * - D3  PageDown on the last row while page 2 is already loading aborts it and
 *       sends the same page again (the button is disabled then; the key is not).
 * - D4  A search answer that arrives after the hook unmounted is still
 *       announced (`onSettled`): unmount aborts but does not invalidate.
 * - D5  A restore still running when the user (or the destination) changes
 *       puts the previous user's documents into the new user's selection and
 *       stores them under the new user's key.
 * - D6  A restore answer that names the same document twice counts it twice,
 *       so another stored document that did not come back is counted neither
 *       as restored nor as unavailable.
 * - D7  A key that cannot move (↑ or Home on row 1, ↓ or End on the last row)
 *       leaves a focus request behind (`focusIndex` sets it, the state does not
 *       change, so no render serves it). The next render of the list serves it
 *       and pulls focus back into the list, e.g. away from the query field the
 *       user just submitted from.
 *
 * Remove a test from this file when its defect is fixed and move it next to
 * the suite it belongs to (`ifinder-browser-races.test.jsx` for D1–D4,
 * `ifinder-browser-storage-edges.test.jsx` for D5–D6,
 * `ifinder-browser-listbox-edges.test.jsx` for D7).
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
const IFinderResultList =
  require('../../../client/src/features/ifinder-browser/components/IFinderResultList').default;
const {
  useIFinderSearch
} = require('../../../client/src/features/ifinder-browser/hooks/useIFinderSearch');
const { useSelection } = require('../../../client/src/features/ifinder-browser/hooks/useSelection');
const { normalizeSearchPage } = require('../../../client/src/features/ifinder-browser/contract');
const {
  selectionKey,
  writeSelection
} = require('../../../client/src/features/ifinder-browser/selectionStorage');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const PAGE1 = loadFixture('search-page1');
const PAGE2 = loadFixture('search-page2');
const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
const LISTING = {
  items: [{ id: 'contracts', name: 'Verträge (SharePoint)', isDefault: true }],
  defaultProfile: 'contracts',
  fixed: false,
  hint: null
};

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

/** A promise the test settles; it ignores the request's signal, as a late axios answer can. */
function manualAnswer() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);
const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const resultList = () =>
  screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));

async function renderBrowser() {
  const view = render(<IFinderBrowser destination={PROJECT} userId="user-a" />);
  await flush();
  return view;
}

async function search(query) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: query }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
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

describe('D1: "Load more" during the debounce of a filter change', () => {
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
    await search('rahmenvertrag');
    act(() => options()[19].focus());

    fireEvent.click(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0]);
    act(() => jest.advanceTimersByTime(100));
    fireEvent.keyDown(resultList(), { key: 'PageDown' });
    act(() => jest.advanceTimersByTime(300));
    await flush();

    expect(searchCalls().some(call => call.filters.length === 1 && !call.cursor)).toBe(true);
    expect(searchCalls().some(call => call.cursor && call.filters.length === 0)).toBe(false);
    expect(options()).toHaveLength(20);
  });
});

describe('D2: "Load more" while a new first page loads', () => {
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

describe('D3: PageDown again while page 2 loads', () => {
  test('Given page 2 is loading after PageDown on row 20, when PageDown is pressed again, then no second request for page 2 is sent and the first is not aborted', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[19].focus());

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

describe('D4: an answer after unmount', () => {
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

describe('D5: a restore that outlives its user or destination', () => {
  test("Given user A's restore is still running, when user B takes over the tab, then B's selection stays empty and B's key never holds A's documents", async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' },
      { documentId: PAGE1.items[2].documentId, profile: 'contracts' }
    ]);
    const answer = api.__control.deferNext('searchIFinderDocuments');
    const { result, rerender } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: PROJECT.key }
    });
    let restoring;
    act(() => {
      restoring = result.current.acceptRestore({ listing: LISTING });
    });

    rerender({ userId: 'user-b', destinationKey: PROJECT.key });
    await act(async () => {
      answer.resolve({ ...PAGE1, items: PAGE1.items.slice(1, 3), nextCursor: null, total: 2 });
      await restoring;
    });
    act(() => jest.advanceTimersByTime(600));

    expect(sessionStorage.getItem(selectionKey('user-b', PROJECT.key))).toBeNull();
    expect(result.current.entries).toEqual([]);
  });

  test("Given project X's restore is still running, when the browser moves to project Y, then Y's selection stays empty", async () => {
    writeSelection(sessionStorage, 'user-a', 'project:x', [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    const answer = api.__control.deferNext('searchIFinderDocuments');
    const { result, rerender } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: 'project:x' }
    });
    let restoring;
    act(() => {
      restoring = result.current.acceptRestore({ listing: LISTING });
    });

    rerender({ userId: 'user-a', destinationKey: 'project:y' });
    await act(async () => {
      answer.resolve({ ...PAGE1, items: PAGE1.items.slice(1, 2), nextCursor: null, total: 1 });
      await restoring;
    });

    expect(result.current.entries).toEqual([]);
  });
});

describe('D6: a restore answer with a duplicate', () => {
  test('Given 2 stored documents, when E3 returns the first twice and not the second, then 1 is restored and 1 is counted as no longer available', async () => {
    const [first, second] = [PAGE1.items[1], PAGE1.items[2]];
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: first.documentId, profile: 'contracts' },
      { documentId: second.documentId, profile: 'contracts' }
    ]);
    api.__control.resolveNext('searchIFinderDocuments', {
      ...PAGE1,
      items: [first, first],
      nextCursor: null,
      total: 2
    });
    const { result } = renderHook(props => useSelection(props), {
      initialProps: { userId: 'user-a', destinationKey: PROJECT.key }
    });
    let outcome;
    await act(async () => {
      outcome = await result.current.acceptRestore({ listing: LISTING });
    });
    expect(outcome).toMatchObject({ restored: 1, unavailable: 1 });
  });
});

describe('D7: a key that cannot move leaves a focus request behind', () => {
  function listProps(status) {
    return {
      hits: normalizeSearchPage(loadFixture('search-page1')).items,
      total: 143,
      hasMore: true,
      truncated: false,
      status,
      generation: 1,
      labelledBy: 'heading',
      isSelected: () => false,
      disabledReasonOf: () => null,
      onToggle: jest.fn(),
      onExtend: jest.fn(),
      onSelectPage: jest.fn(),
      onPreview: jest.fn(),
      onLoadMore: jest.fn(() => true),
      previewedIndex: null
    };
  }

  test.each([['ArrowUp'], ['Home']])(
    'Given focus on row 1, when %s is pressed and focus then moves to a field outside the list, then the next render of the list does not take focus back',
    key => {
      const view = render(
        <>
          <input aria-label="outside" />
          <IFinderResultList {...listProps('ready')} />
        </>
      );
      const rows = screen.getAllByRole('option');
      act(() => rows[0].focus());
      fireEvent.keyDown(screen.getByRole('listbox'), { key });
      const outside = screen.getByRole('textbox', { name: 'outside' });
      act(() => outside.focus());

      view.rerender(
        <>
          <input aria-label="outside" />
          <IFinderResultList {...listProps('loading')} />
        </>
      );
      expect(document.activeElement).toBe(outside);
    }
  );

  test('Given the browser with results and focus on row 1, when Home is pressed and the user goes back to the query and submits a new search, then focus stays in the query field', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[0].focus());
    fireEvent.keyDown(resultList(), { key: 'Home' });

    const field = screen.getByRole('searchbox', { name: 'Search documents in iFinder' });
    act(() => field.focus());
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.change(field, { target: { value: 'hosting' } });
    // Enter in the field submits its form; focus never leaves the field.
    fireEvent.submit(field.closest('form'));
    await flush();

    expect(document.activeElement).toBe(field);
  });
});
