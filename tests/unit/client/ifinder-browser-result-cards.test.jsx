// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The structured result list of UI brief 16 ("Search screen polish"):
 *
 * - the hits are cards on a sunken list (the listbox's options stay its
 *   direct children), and the skeleton takes the same card shell;
 * - a card shows title, folder (last level stronger), passage and metadata
 *   in that order, with a small file type tile on a phone;
 * - a chosen card is tinted with a primary edge; a document already in the
 *   project is *not* tinted and its ticked box is neutral, so the user's own
 *   picks stand out;
 * - when a change takes the project's last free place, the debounced
 *   selection message ends with "No room left in the project." (one message).
 *
 * Follow-up (screens of the real-server walkthrough):
 *
 * - the paging block ("Showing…", "Load 20 more", "Selection is kept…") sits
 *   at the end of the scrolling list, after the last card and outside the
 *   listbox, and PageUp/PageDown measure that scrolling box;
 * - on a phone the footer is two short rows: View, Clear and Add now sit
 *   behind "More" (a disclosure), "from 2 profiles" is left out.
 *
 * The listbox semantics (name from content, one sr-only element per row) are
 * in ifinder-browser-listbox.test.jsx and stay as they are.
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
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderResultList =
  require('../../../client/src/features/ifinder-browser/components/IFinderResultList').default;
const IFinderSelectionBar =
  require('../../../client/src/features/ifinder-browser/components/IFinderSelectionBar').default;
const IFinderBrowserModule = require('../../../client/src/features/ifinder-browser/components/IFinderBrowser');
const IFinderBrowser = IFinderBrowserModule.default;
const { projectRoomUsedUp } = IFinderBrowserModule;
const { normalizeSearchPage } = require('../../../client/src/features/ifinder-browser/contract');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const PAGE1 = normalizeSearchPage(loadFixture('search-page1'));

/** The list with fixed props; `selectedIds` are ticked, row 1 of the fixture is in the project. */
function renderList({
  selectedIds = [],
  compact,
  status = 'ready',
  hits = PAGE1.items,
  hasMore = true,
  truncated = false
} = {}) {
  const selected = new Set(selectedIds);
  return render(
    <>
      <h3 id="heading">Results</h3>
      <IFinderResultList
        hits={hits}
        total={143}
        hasMore={hasMore}
        truncated={truncated}
        status={status}
        generation={1}
        labelledBy="heading"
        isSelected={hit => selected.has(hit.documentId)}
        disabledReasonOf={hit => (hit.inProject ? 'inProject' : null)}
        onToggle={jest.fn()}
        onExtend={jest.fn()}
        onSelectPage={jest.fn()}
        onPreview={jest.fn()}
        onLoadMore={() => false}
        previewedIndex={null}
        compact={compact}
      />
    </>
  );
}

const options = () => screen.getAllByRole('option');
const checkboxOf = option => within(option).getByTestId('ifinder-result-checkbox');
const tileOf = option => checkboxOf(option).nextElementSibling;

describe('cards on a sunken list', () => {
  test('Given hits, then the listbox sits on the sunken scroll box and the options are its direct children, as cards', () => {
    renderList();
    const listbox = screen.getByRole('listbox');
    expect(listbox).toHaveClass('flex', 'flex-col', 'gap-1.5', 'p-2');
    const scroll = screen.getByTestId('ifinder-result-scroll');
    expect(listbox.parentElement).toBe(scroll);
    expect(scroll).toHaveClass('bg-sunken', 'overflow-y-auto', 'min-h-48', 'flex-1');
    for (const option of options()) {
      expect(option.parentElement).toBe(listbox);
      expect(option).toHaveClass(
        'rounded-card',
        'border',
        'shadow-xs',
        'p-3',
        'grid',
        'grid-cols-[auto_auto_minmax(0,1fr)_auto]',
        'gap-x-3',
        'hover:shadow-md',
        'focus-visible:ring-2',
        'focus-visible:ring-focus',
        'focus-visible:ring-inset'
      );
      // The old row divider is gone, and the card keeps p-3 at every width.
      expect(option).not.toHaveClass('border-b');
      expect(option).not.toHaveClass('sm:p-4');
    }
  });

  test('Given the first page loads, then the skeleton takes the same card shell on the same sunken list', () => {
    renderList({ hits: [], status: 'loading' });
    const skeleton = screen.getByTestId('ifinder-result-skeleton');
    expect(skeleton).toHaveAttribute('aria-hidden', 'true');
    expect(skeleton).toHaveClass('bg-sunken', 'gap-1.5', 'p-2');
    expect(skeleton.children.length).toBeGreaterThan(0);
    for (const card of skeleton.children) {
      expect(card).toHaveClass('rounded-card', 'border', 'border-line', 'bg-surface', 'h-24');
    }
  });

  test('Given a card, then title, folder, passage and metadata come in that order with their hierarchy', () => {
    renderList();
    const option = options()[1];
    const hit = PAGE1.items[1];
    const title = within(option).getByText(hit.title);
    expect(title).toHaveClass(
      'text-sm',
      'sm:text-base',
      'font-semibold',
      'leading-snug',
      'text-fg-strong',
      'line-clamp-2'
    );
    const path = within(option).getByTestId('ifinder-result-path');
    const passage = option.querySelector('.border-l-2');
    expect(passage).toHaveClass('mt-1.5', 'border-line', 'pl-2.5');
    expect(passage.querySelector('p.line-clamp-2')).not.toBeNull();
    const meta = option.querySelector('.tabular-nums');
    expect(meta).toHaveClass('mt-1.5', 'text-xs', 'leading-tight', 'text-fg-muted');
    // Document order: title → path → passage → metadata.
    const order = [title, path, passage, meta];
    for (let index = 1; index < order.length; index += 1) {
      expect(
        order[index - 1].compareDocumentPosition(order[index]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  test('Given a folder path, then the levels are joined by " › ", the last one stronger, after a hidden folder icon', () => {
    renderList();
    const option = options()[2];
    const path = within(option).getByTestId('ifinder-result-path');
    // The last three levels of SharePoint › Vertrieb › Angebote › Öffentliche Ausschreibungen.
    expect(path).toHaveTextContent(/^Vertrieb › Angebote › Öffentliche Ausschreibungen$/);
    expect(path).toHaveClass('truncate');
    const last = within(path).getByText('Öffentliche Ausschreibungen');
    expect(last.tagName).toBe('SPAN');
    expect(last).toHaveClass('font-medium', 'text-fg-secondary');
    // Only the last level is emphasised.
    expect(path.querySelectorAll('span')).toHaveLength(1);
    const line = path.parentElement;
    expect(line).toHaveClass(
      'mt-0.5',
      'flex',
      'min-w-0',
      'items-center',
      'gap-1',
      'text-xs',
      'leading-tight'
    );
    expect(line.querySelector('svg[data-icon="folder"]')).toHaveAttribute('aria-hidden', 'true');
    // The separators are text: the option's name says the path as shown.
    expect(option.textContent).toContain('Vertrieb › Angebote › Öffentliche Ausschreibungen');
  });

  test('Given a hit without a path or passage, then neither line nor rule is drawn', () => {
    const bare = { ...PAGE1.items[1], documentId: 'bare', path: [], snippets: [] };
    renderList({ hits: [bare] });
    const option = options()[0];
    expect(within(option).queryByTestId('ifinder-result-path')).toBeNull();
    expect(option.querySelector('.border-l-2')).toBeNull();
  });

  test('Given a phone, then the file type tile is the small one; otherwise the medium one', () => {
    const { unmount } = renderList({ compact: true });
    expect(tileOf(options()[1])).toHaveClass('h-6');
    unmount();
    renderList();
    expect(tileOf(options()[1])).toHaveClass('h-9');
  });

  test('Given a touch screen, then the eye keeps its 44 px target', () => {
    renderList();
    const eye = options()[1].lastElementChild;
    expect(eye).toHaveClass('pointer-coarse:min-h-11', 'pointer-coarse:min-w-11');
  });
});

describe('selected and in-project cards', () => {
  test('Given a chosen card, then it is tinted with a primary edge and its box is filled', () => {
    renderList({ selectedIds: [PAGE1.items[1].documentId] });
    const option = options()[1];
    expect(option).toHaveAttribute('aria-selected', 'true');
    expect(option).toHaveAttribute('data-state', 'selected');
    expect(option).toHaveClass(
      'bg-indigo-50/60',
      'dark:bg-indigo-950/40',
      'border-indigo-300',
      'dark:border-indigo-700'
    );
    expect(option).not.toHaveClass('bg-surface', 'border-line');
    const box = checkboxOf(option);
    expect(box).toHaveClass('h-5', 'w-5', 'mt-0.5', 'bg-indigo-600', 'dark:bg-indigo-500');
    expect(box.querySelector('svg[data-icon="check"]')).not.toBeNull();
  });

  test('Given a card that is not chosen, then it is a plain surface card with a hover edge', () => {
    renderList();
    const option = options()[1];
    expect(option).toHaveAttribute('aria-selected', 'false');
    expect(option).not.toHaveAttribute('data-state');
    expect(option).toHaveClass(
      'bg-surface',
      'border-line',
      'hover:border-gray-300',
      'dark:hover:border-gray-600'
    );
    expect(option.className).not.toMatch(/bg-indigo/);
    const box = checkboxOf(option);
    expect(box).toHaveClass('h-5', 'w-5', 'border-line-control', 'bg-surface');
    expect(box.querySelector('svg')).toBeNull();
  });

  test('Given a document already in the project, then it is checked and disabled but not tinted, with a neutral ticked box', () => {
    renderList();
    const option = options()[0];
    expect(PAGE1.items[0].inProject).toBeTruthy();
    expect(option).toHaveAttribute('aria-selected', 'true');
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveAttribute('data-state', 'in-project');
    // No selection tint: the user's own picks stand out (screen 05).
    expect(option.className).not.toMatch(/bg-indigo|border-indigo/);
    expect(option).toHaveClass('bg-surface', 'border-line');
    const box = checkboxOf(option);
    expect(box).toHaveClass('bg-subtle-strong', 'border-line-control', 'text-fg-secondary');
    expect(box.className).not.toMatch(/bg-indigo/);
    expect(box.querySelector('svg[data-icon="check"]')).not.toBeNull();
    // The badge is unchanged.
    expect(within(option).getByText('In project')).toBeInTheDocument();
  });

  test('Given a chosen card next to one in the project, then the two look different', () => {
    renderList({ selectedIds: [PAGE1.items[1].documentId] });
    const [inProject, chosen] = options();
    expect(chosen.className).not.toBe(inProject.className);
    expect(checkboxOf(chosen).className).not.toBe(checkboxOf(inProject).className);
  });
});

describe('projectRoomUsedUp', () => {
  test('is true only when nothing more can be chosen because the project has no room', () => {
    expect(projectRoomUsedUp({ remaining: 0, count: 3 }, { remaining: 3 })).toBe(true);
    expect(projectRoomUsedUp({ remaining: 0, count: 0 }, { remaining: 0 })).toBe(true);
    expect(projectRoomUsedUp({ remaining: 1, count: 2 }, { remaining: 3 })).toBe(false);
    // The selection's own cap, not the project: the project still has room.
    expect(projectRoomUsedUp({ remaining: 0, count: 500 }, { remaining: 900 })).toBe(false);
    // No limit, or no destination room at all.
    expect(projectRoomUsedUp({ remaining: 0, count: 500 }, { remaining: Infinity })).toBe(false);
    expect(projectRoomUsedUp({ remaining: 0, count: 500 }, null)).toBe(false);
  });
});

describe('the selection message when the last place is used', () => {
  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };
  const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);
  const resultOptions = () =>
    screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));

  async function renderBrowserWithRoom(remaining) {
    render(
      <IFinderBrowser
        destination={{
          key: 'project:prj_1',
          projectId: 'prj_1',
          room: { used: 6 - remaining, limit: 6, remaining }
        }}
        userId="user-a"
      />
    );
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    mockAnnounce.mockReset();
  }

  /** Click result rows (0-based) and let the debounced message go out. */
  function tick(...rows) {
    for (const row of rows) fireEvent.click(resultOptions()[row]);
    act(() => jest.advanceTimersByTime(400));
  }

  beforeEach(() => {
    api.__control.reset();
    mockAnnounce.mockReset();
    sessionStorage.clear();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  test('Given room for 3, when the third document is chosen, then one message says the count and that no room is left', async () => {
    await renderBrowserWithRoom(3);
    tick(1, 2);
    expect(spoken()).toEqual(['Selected. 2 documents selected.']);
    tick(3);
    expect(spoken()).toEqual([
      'Selected. 2 documents selected.',
      'Selected. 3 documents selected. No room left in the project.'
    ]);
  });

  test('Given room for 3, when three are chosen in a row, then the one message after the pause ends with the note', async () => {
    await renderBrowserWithRoom(3);
    tick(1, 2, 3);
    expect(spoken()).toEqual(['Selected. 3 documents selected. No room left in the project.']);
  });

  test('Given a full selection, when one is removed and chosen again, then only the change that used the last place says it', async () => {
    await renderBrowserWithRoom(3);
    tick(1, 2, 3);
    mockAnnounce.mockReset();
    tick(3);
    expect(spoken()).toEqual(['Removed from selection. 2 documents selected.']);
    tick(3);
    expect(spoken()).toEqual([
      'Removed from selection. 2 documents selected.',
      'Selected. 3 documents selected. No room left in the project.'
    ]);
  });

  test('Given a full selection, when one is removed and chosen again before the pause, then the note is not repeated', async () => {
    await renderBrowserWithRoom(3);
    tick(1, 2, 3);
    mockAnnounce.mockReset();
    // Full before the burst and after it: nothing new to say about the room.
    tick(3, 3);
    expect(spoken()).toEqual(['Selected. 3 documents selected.']);
  });

  test('Given no room left, when another row is clicked, then the refusal is said once, without the note', async () => {
    await renderBrowserWithRoom(1);
    tick(1);
    expect(spoken()).toEqual(['Selected. 1 document selected. No room left in the project.']);
    mockAnnounce.mockReset();
    tick(2);
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]).not.toMatch(/No room left in the project/);
  });

  test('Given "Select all shown" fills the project, then its own message says so and no note is added', async () => {
    await renderBrowserWithRoom(2);
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]).toMatch(/the project is full\.$/);
    expect(spoken()[0]).not.toMatch(/No room left in the project/);
  });

  test('Given plenty of room, then no message carries the note', async () => {
    await renderBrowserWithRoom(6);
    tick(1, 2, 3);
    expect(spoken()).toEqual(['Selected. 3 documents selected.']);
  });
});

describe('the paging block at the end of the list', () => {
  test('Given hits, then "Showing", "Load 20 more" and "Selection is kept" follow the last card inside the scroll box, outside the listbox', () => {
    renderList();
    const scroll = screen.getByTestId('ifinder-result-scroll');
    const listbox = screen.getByRole('listbox');
    const paging = screen.getByTestId('ifinder-result-paging');
    expect(paging.parentElement).toBe(scroll);
    expect(listbox.contains(paging)).toBe(false);
    expect(listbox.nextElementSibling).toBe(paging);
    const last = options().at(-1);
    expect(last.compareDocumentPosition(paging) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(paging).getByText('Showing 1–20 of 143')).toBeInTheDocument();
    expect(within(paging).getByRole('button', { name: 'Load 20 more' })).toBeInTheDocument();
    expect(
      within(paging).getByText('Selection is kept across pages and profiles')
    ).toBeInTheDocument();
    // The listbox holds options only.
    expect([...listbox.children].every(child => child.getAttribute('role') === 'option')).toBe(
      true
    );
  });

  test('Given the last page of a truncated set, then the truncation note is in the paging block too', () => {
    renderList({ hasMore: false, truncated: true });
    const paging = screen.getByTestId('ifinder-result-paging');
    expect(within(paging).queryByRole('button', { name: /Load/ })).toBeNull();
    const note = within(paging).getByText(/^Only the first .* results are shown\./);
    expect(paging.lastElementChild).toBe(note);
  });

  test('Given the scroll box fits three cards, when PageDown is pressed on the first card, then focus moves three cards on (the box is measured, not the listbox)', () => {
    renderList();
    const scroll = screen.getByTestId('ifinder-result-scroll');
    const listbox = screen.getByRole('listbox');
    Object.defineProperty(scroll, 'clientHeight', { configurable: true, value: 300 });
    // The listbox no longer scrolls: it is as tall as all its cards.
    Object.defineProperty(listbox, 'clientHeight', { configurable: true, value: 2000 });
    for (const option of options()) {
      Object.defineProperty(option, 'offsetHeight', { configurable: true, value: 100 });
    }
    act(() => options()[0].focus());
    fireEvent.keyDown(listbox, { key: 'PageDown' });
    expect(options()[3]).toHaveFocus();
  });
});

describe('the footer on a phone', () => {
  const ENTRIES = PAGE1.items.slice(1, 4).map(hit => ({
    documentId: hit.documentId,
    profile: 'contracts',
    title: hit.title,
    fileName: null,
    fileType: hit.fileType,
    sizeBytes: hit.sizeBytes,
    path: []
  }));

  function renderBar({ entries = ENTRIES, onAddNow = jest.fn() } = {}) {
    const props = {
      profileCount: 2,
      onRemove: jest.fn(),
      onClear: jest.fn(),
      cleared: false,
      onUndoClear: jest.fn(),
      restoreOffer: null,
      onRestore: jest.fn(),
      onDiscardRestore: jest.fn(),
      restoring: false,
      restoreMessages: [],
      usage: <div data-testid="usage-slot" />,
      onReview: jest.fn(),
      onAddNow
    };
    const view = render(<IFinderSelectionBar entries={entries} {...props} />);
    return {
      ...view,
      rerenderWith: next => view.rerender(<IFinderSelectionBar entries={next} {...props} />)
    };
  }

  const more = () => screen.getByRole('button', { name: 'More actions for the selection' });
  const group = () => document.getElementById(more().getAttribute('aria-controls'));

  test('Given a selection, then "More" is a phone-only disclosure, closed, that controls View, Clear and Add now', () => {
    renderBar();
    expect(more()).toHaveClass('sm:hidden');
    expect(more()).toHaveAttribute('aria-expanded', 'false');
    // Closed: hidden on a phone, inline (display: contents) from 640 px up.
    expect(group()).toHaveClass('hidden', 'sm:contents');
    expect(group()).not.toHaveClass('flex');
    for (const name of ['View', 'Clear', 'Add now']) {
      expect(group().contains(screen.getByRole('button', { name }))).toBe(true);
    }
    // Count and "Review and add" stay outside it, on one row.
    expect(group().contains(screen.getByRole('button', { name: /Review and add/ }))).toBe(false);
    expect(group().contains(screen.getByText('3 selected'))).toBe(false);
    expect(screen.getByText(/from 2 profiles/)).toHaveClass('max-sm:hidden');
  });

  test('Given "More" is pressed, then the actions open as a row of their own; pressed again, they close', () => {
    renderBar();
    fireEvent.click(more());
    expect(more()).toHaveAttribute('aria-expanded', 'true');
    expect(group()).toHaveClass('flex', 'max-sm:basis-full', 'max-sm:order-last', 'sm:contents');
    expect(group()).not.toHaveClass('hidden');
    fireEvent.click(more());
    expect(more()).toHaveAttribute('aria-expanded', 'false');
    expect(group()).toHaveClass('hidden');
  });

  test('Given "More" is open, when the selection empties, then it closes and is disabled', () => {
    const { rerenderWith } = renderBar();
    fireEvent.click(more());
    rerenderWith([]);
    expect(more()).toHaveAttribute('aria-expanded', 'false');
    expect(more()).toBeDisabled();
    expect(group()).toHaveClass('hidden');
  });
});
