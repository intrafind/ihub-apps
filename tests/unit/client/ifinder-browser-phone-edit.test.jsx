// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two follow-ups of the search screen polish (traceability 17, "Phone scroll
 * and browse-only edit"):
 *
 * - **Phone:** below 640 px the select step scrolls as one box: the search,
 *   the results header, the chips and the cards with the paging block; the
 *   footer (meter, "3 selected", "Review and add") stays outside it, pinned.
 *   PageUp/PageDown measure that box. From 640 px up nothing changes: the box
 *   is `display: contents` and the list scrolls by itself.
 * - **Edit search** (`destination.editing`, S7): the browser is browse only.
 *   No checkbox, no "Select all shown", no selection footer, no "The project
 *   takes no more documents", no restore offer; the meter and "Keep this
 *   search" stay, and so do the preview and the keyboard model of the list.
 *   The listbox is single-select without `aria-selected` on its options.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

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
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrl: jest.fn(() => true)
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const IFinderItemTab =
  require('../../../client/src/features/projects/components/item-dialog/IFinderItemTab').default;
const {
  getSelectionStorage,
  writeSelection
} = require('../../../client/src/features/ifinder-browser/selectionStorage');

const PAGE1 = loadFixture('search-page1');

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

/** Make the given widths match: `phone` also matches the narrow query, as a real phone does. */
function screenOf({ phone }) {
  window.matchMedia = query => ({
    matches: phone && (query === '(max-width: 639px)' || query === '(max-width: 1023px)'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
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
  delete window.matchMedia;
});

const listbox = () => screen.getByRole('listbox');
/** The result rows (the Sort select has options of its own). */
const options = () => within(listbox()).getAllByRole('option');
const selectScroll = () => screen.getByTestId('ifinder-select-scroll');
const footer = () => screen.getByTestId('ifinder-footer');

// --- phone: one scroll box -------------------------------------------------------

describe('on a phone the select step scrolls as one box', () => {
  /** The browser with a query, a filter chip and three documents selected. */
  async function renderSearched() {
    render(
      <IFinderBrowser
        destination={{
          key: 'project:prj_1',
          projectId: 'prj_1',
          room: { used: 0, limit: 50, remaining: 50 }
        }}
        userId="user-a"
        renderUsage={pending => <div data-testid="usage-slot">{pending}</div>}
        onReview={() => {}}
        start={{
          profile: 'contracts',
          query: 'rahmenvertrag',
          filters: [{ facet: 'application.keyword', values: ['PDF'] }],
          autoRun: true
        }}
      />
    );
    await flush();
    for (const row of [1, 2, 3]) fireEvent.click(options()[row]);
    act(() => jest.advanceTimersByTime(400));
  }

  test('Given a phone, then the search, the results header, the chips, the cards and the paging block are in one scroll box, and the footer is outside it', async () => {
    screenOf({ phone: true });
    await renderSearched();
    const box = selectScroll();
    expect(box).toHaveClass('overflow-y-auto', 'flex', 'flex-1', 'flex-col');
    expect(box).not.toHaveClass('contents');
    // Everything of the select step is inside the box …
    expect(
      box.contains(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }))
    ).toBe(true);
    expect(box.contains(screen.getByRole('heading', { level: 3, name: /results for/ }))).toBe(true);
    expect(box.contains(screen.getByRole('button', { name: /^Filters/ }))).toBe(true);
    expect(box.contains(screen.getByRole('button', { name: 'Select all shown' }))).toBe(true);
    expect(box.contains(screen.getByRole('button', { name: /^Remove filter/ }))).toBe(true);
    expect(box.contains(listbox())).toBe(true);
    expect(box.contains(screen.getByTestId('ifinder-result-paging'))).toBe(true);
    // … the footer is not: it stays pinned below the box.
    expect(box.contains(footer())).toBe(false);
    expect(box.compareDocumentPosition(footer()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(footer()).getByText('3 selected')).toBeInTheDocument();
    expect(within(footer()).getByRole('button', { name: 'Review and add (3)' })).toBeVisible();
    // The list's own box no longer scrolls (one scroll container, not two).
    const listBox = screen.getByTestId('ifinder-result-scroll');
    expect(listBox).not.toHaveClass('overflow-y-auto');
    expect(listBox).not.toHaveClass('min-h-48');
    expect(listBox).toHaveClass('bg-sunken', 'flex-1');
    expect(
      [...box.querySelectorAll('*')].filter(el => /overflow-y-auto/.test(el.className))
    ).toEqual([]);
  });

  test('Given a phone, when PageDown is pressed on the first card, then it steps by the cards that fit the outer box (not the list box)', async () => {
    screenOf({ phone: true });
    await renderSearched();
    Object.defineProperty(selectScroll(), 'clientHeight', { configurable: true, value: 400 });
    // Neither the list box nor the listbox scrolls: both are as tall as their cards.
    Object.defineProperty(screen.getByTestId('ifinder-result-scroll'), 'clientHeight', {
      configurable: true,
      value: 2000
    });
    Object.defineProperty(listbox(), 'clientHeight', { configurable: true, value: 2000 });
    for (const option of options()) {
      Object.defineProperty(option, 'offsetHeight', { configurable: true, value: 100 });
    }
    act(() => options()[0].focus());
    fireEvent.keyDown(listbox(), { key: 'PageDown' });
    expect(options()[4]).toHaveFocus();
    fireEvent.keyDown(listbox(), { key: 'PageUp' });
    expect(options()[0]).toHaveFocus();
  });

  test('Given a phone, then the box keeps the floor of 12rem and leaves room for focus at its end; the search block and the results row do not shrink', async () => {
    screenOf({ phone: true });
    await renderSearched();
    expect(selectScroll()).toHaveClass('min-h-48', 'scroll-pb-24');
    const searchBlock = selectScroll().firstElementChild;
    expect(searchBlock).toHaveClass('shrink-0');
    expect(
      searchBlock.contains(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }))
    ).toBe(true);
    const resultsRow = searchBlock.nextElementSibling;
    expect(resultsRow).toHaveClass('flex', 'shrink-0', 'grow');
    expect(resultsRow).not.toHaveClass('min-h-48');
  });

  test('Given a desktop width, then nothing changes: the box is display: contents and the list scrolls by itself', async () => {
    screenOf({ phone: false });
    await renderSearched();
    expect(selectScroll()).toHaveClass('contents');
    expect(selectScroll()).not.toHaveClass('overflow-y-auto');
    const listBox = screen.getByTestId('ifinder-result-scroll');
    expect(listBox).toHaveClass('overflow-y-auto', 'min-h-48', 'flex-1', 'scroll-pb-24');
    expect(selectScroll().firstElementChild).toHaveClass('border-b', 'border-line', 'p-3');
    expect(selectScroll().firstElementChild).not.toHaveClass('shrink-0');
    expect(selectScroll().firstElementChild.nextElementSibling).toHaveClass(
      'flex',
      'min-h-48',
      'flex-1'
    );
    // PageDown measures the list's own box there.
    Object.defineProperty(listBox, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(selectScroll(), 'clientHeight', { configurable: true, value: 900 });
    for (const option of options()) {
      Object.defineProperty(option, 'offsetHeight', { configurable: true, value: 100 });
    }
    act(() => options()[0].focus());
    fireEvent.keyDown(listbox(), { key: 'PageDown' });
    expect(options()[3]).toHaveFocus();
  });
});

// --- Edit search: browse only ------------------------------------------------------

describe('"Edit search" is browse only (S7 edit mode)', () => {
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
  // At its item limit: without browse only every row would say "The project takes no more documents".
  const PROJECT = {
    id: 'prj_1',
    name: 'Contracts',
    usage: { items: 3, weight: 22, bytes: 0 },
    items: [ITEM]
  };
  const CONFIG = { limits: { maxFiles: 22 } };

  function renderTab({ editSearch, onDirtyChange = jest.fn() } = {}) {
    const itemApi = {
      addIFinderDocuments: api.addProjectItems,
      addItem: jest.fn(),
      errorMessage: error => error.message
    };
    const view = render(
      <IFinderItemTab
        projectId="prj_1"
        project={PROJECT}
        config={CONFIG}
        api={itemApi}
        onAdded={() => {}}
        onClose={() => {}}
        onCompactChange={() => {}}
        onDirtyChange={onDirtyChange}
        onBusyChange={() => {}}
        keepSearches
        editSearch={editSearch}
      />
    );
    return { ...view, onDirtyChange };
  }

  const renderEditing = options =>
    renderTab({ editSearch: { item: ITEM, save: jest.fn(async () => ITEM) }, ...options });

  test('Given Edit search, then the rows have no checkbox, no aria-selected or aria-disabled, and none says "The project takes no more documents"', async () => {
    renderEditing();
    await flush();
    expect(options()).toHaveLength(PAGE1.items.length);
    expect(screen.queryAllByTestId('ifinder-result-checkbox')).toHaveLength(0);
    expect(listbox()).not.toHaveAttribute('aria-multiselectable');
    for (const option of options()) {
      expect(option).not.toHaveAttribute('aria-selected');
      expect(option).not.toHaveAttribute('aria-disabled');
      expect(option).toHaveClass('grid-cols-[auto_minmax(0,1fr)_auto]', 'cursor-default');
      expect(option).not.toHaveAttribute('data-state');
    }
    expect(screen.queryByText('The project takes no more documents')).toBeNull();
    expect(screen.queryByText('This document cannot be added to a project.')).toBeNull();
    // A document already in the project still says so, as information.
    expect(within(options()[0]).getByText('In project')).toBeInTheDocument();
    // The hint names the keys that work; "Selection is kept" is left out.
    expect(document.getElementById(listbox().getAttribute('aria-describedby'))).toHaveTextContent(
      'Arrow keys move, Enter opens the preview.'
    );
    expect(screen.queryByText('Selection is kept across pages and profiles')).toBeNull();
    expect(screen.getByText(/^Showing 1–20 of/)).toBeInTheDocument();
  });

  test('Given Edit search, then there is no "Select all shown", no "Keep this search" and no selection footer; the footer holds the meter and "Save search"', async () => {
    renderEditing();
    await flush();
    expect(screen.queryByRole('button', { name: 'Select all shown' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep this search' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Review and add/ })).toBeNull();
    expect(screen.queryByText(/selected$/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'View' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions for the selection' })).toBeNull();
    // The footer: the meter, counting the edited search as replaced, and the edit's one action.
    const meter = within(footer()).getByTestId('project-usage');
    expect(within(meter).getByText('2 + 20 of 22 items')).toBeInTheDocument();
    const buttons = within(footer()).getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['Save search']);
    // Nothing changed yet: "Save search" waits, and says why.
    expect(buttons[0]).toBeDisabled();
    expect(buttons[0]).toHaveAccessibleDescription('No changes yet');
    // A filter changed: "Save search" opens the search review.
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Word, 31 documents' })[0]);
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(within(footer()).getByRole('button', { name: 'Save search' })).toBeEnabled();
    expect(within(footer()).queryByText('No changes yet')).toBeNull();
    fireEvent.click(within(footer()).getByRole('button', { name: 'Save search' }));
    await flush();
    expect(screen.getByRole('heading', { name: 'Edit this search' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save search' })).toBeInTheDocument();
  });

  test('Given Edit search, then the arrows, PageDown and Enter work; Space, Shift+↓, Ctrl+A and a click select nothing', async () => {
    const { onDirtyChange } = renderEditing();
    await flush();
    act(() => options()[0].focus());
    fireEvent.keyDown(listbox(), { key: 'ArrowDown' });
    expect(options()[1]).toHaveFocus();
    fireEvent.keyDown(listbox(), { key: 'End' });
    expect(options().at(-1)).toHaveFocus();
    fireEvent.keyDown(listbox(), { key: 'Home' });
    expect(options()[0]).toHaveFocus();

    mockAnnounce.mockReset();
    act(() => options()[1].focus());
    const space = fireEvent.keyDown(listbox(), { key: ' ' });
    // Space is taken (the list does not scroll away) but does nothing.
    expect(space).toBe(false);
    fireEvent.keyDown(listbox(), { key: 'ArrowDown', shiftKey: true });
    expect(options()[2]).toHaveFocus();
    const selectAll = fireEvent.keyDown(listbox(), { key: 'a', ctrlKey: true });
    expect(selectAll).toBe(true);
    fireEvent.click(options()[3]);
    expect(options()[3]).toHaveFocus();
    fireEvent.keyDown(listbox(), { key: 'Enter', ctrlKey: true });
    act(() => jest.advanceTimersByTime(500));
    expect(mockAnnounce).not.toHaveBeenCalled();
    expect(api.addProjectItems).not.toHaveBeenCalled();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true, expect.anything());
    for (const option of options()) expect(option).not.toHaveAttribute('aria-selected');

    // Enter opens the preview, without a Select button.
    fireEvent.keyDown(listbox(), { key: 'Enter' });
    await flush();
    const preview = screen
      .getByRole('heading', { level: 3, name: PAGE1.items[3].title })
      .closest('section');
    expect(within(preview).getByRole('button', { name: 'Show document' })).toBeInTheDocument();
    expect(within(preview).queryByRole('button', { name: /^Select/ })).toBeNull();
    expect(within(preview).queryByText('The project takes no more documents')).toBeNull();
  });

  test('Given Edit search, when the eye of a row is clicked, then its preview opens', async () => {
    renderEditing();
    await flush();
    const eye = options()[2].querySelector('[data-icon="eye"]').parentElement;
    fireEvent.click(eye);
    await flush();
    expect(
      screen.getByRole('heading', { level: 3, name: PAGE1.items[2].title })
    ).toBeInTheDocument();
  });

  test('Given a stored selection, then adding documents offers to restore it, and Edit search does not', async () => {
    writeSelection(getSelectionStorage(), 'anonymous', 'project:prj_1', [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    const adding = renderTab();
    await flush();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    adding.unmount();

    renderEditing();
    await flush();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
    expect(screen.queryByText(/Restore your/)).toBeNull();
  });

  test('Given adding documents (no edit), then the same project keeps the checkboxes, "Select all shown" and the selection footer', async () => {
    renderTab();
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    expect(listbox()).toHaveAttribute('aria-multiselectable', 'true');
    expect(screen.getAllByTestId('ifinder-result-checkbox')).toHaveLength(PAGE1.items.length);
    expect(screen.getByRole('button', { name: 'Select all shown' })).toBeInTheDocument();
    expect(within(footer()).getByRole('button', { name: 'Review and add (0)' })).toBeDisabled();
    // At its limit, the rows say why they cannot be chosen.
    expect(screen.getAllByText('The project takes no more documents').length).toBeGreaterThan(0);
  });
});

// --- closing View: focus goes where a control is rendered (CodeRabbit, PR #4256) ---

describe('closing View on a phone', () => {
  const IFinderSelectionBar =
    require('../../../client/src/features/ifinder-browser/components/IFinderSelectionBar').default;
  const ENTRIES = PAGE1.items.slice(1, 3).map(hit => ({
    documentId: hit.documentId,
    profile: 'contracts',
    title: hit.title,
    fileName: null,
    fileType: hit.fileType,
    sizeBytes: hit.sizeBytes,
    path: []
  }));

  function renderBar() {
    render(
      <IFinderSelectionBar
        entries={ENTRIES}
        profileCount={1}
        onRemove={jest.fn()}
        onClear={jest.fn()}
        cleared={false}
        onUndoClear={jest.fn()}
        restoreOffer={null}
        onRestore={jest.fn()}
        onDiscardRestore={jest.fn()}
        restoring={false}
        restoreMessages={[]}
        onReview={jest.fn()}
      />
    );
  }

  const more = () => screen.getByRole('button', { name: 'More actions for the selection' });
  const view = () => screen.getByRole('button', { name: 'View' });
  /** Give a control a box (rendered) or none (inside a hidden ancestor), as the layout would. */
  const rendered = (node, shown) => {
    node.getClientRects = () => (shown ? [{ width: 10, height: 10 }] : []);
  };

  /** More → View → close More while the list is open → close the list. */
  function openViewThenCloseMore() {
    fireEvent.click(more());
    fireEvent.click(view());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(more());
    expect(more()).toHaveAttribute('aria-expanded', 'false');
  }

  test('Given View was hidden behind a closed "More" row, when the list closes, then focus goes to "More"', () => {
    renderBar();
    openViewThenCloseMore();
    rendered(view(), false);
    rendered(more(), true);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(more()).toHaveFocus();
  });

  test('Given View is shown (640 px and up, or "More" still open), when the list closes, then focus goes back to View', () => {
    renderBar();
    fireEvent.click(view());
    rendered(view(), true);
    rendered(more(), false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(view()).toHaveFocus();
  });

  test('Given neither control reports a box (no layout), then focus goes back to View as before', () => {
    renderBar();
    fireEvent.click(view());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(view()).toHaveFocus();
  });
});
