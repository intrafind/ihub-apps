// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where focus goes in the browser (frontend.md 1.9; accessibility review B2,
 * SF2, SF7, SF12; code review S6, S8, N11). When the control the user pressed
 * goes away, focus moves to a named place instead of falling to the page:
 *
 * | Pressed                 | Focus goes to                                    |
 * | ----------------------- | ------------------------------------------------ |
 * | Show more               | the value filter field of that facet             |
 * | Show less               | Show more of that facet                          |
 * | Reset                   | the Filters heading                              |
 * | Switch back             | the profile button                               |
 * | Cancel (slow search)    | the query field                                  |
 * | Clear (footer)          | Undo                                             |
 * | Undo, Restore, Discard  | the selection count                              |
 * | Remove in View          | the next remove button, else the View heading;   |
 * |                         | the last one closes View and focuses the count   |
 *
 * Also: the query field has focus when the browser opens, ↓ in it enters the
 * list at row 1, the list names its keys in a hint, and View does not open
 * again by itself.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';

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
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { writeSelection } = require('../../../client/src/features/ifinder-browser/selectionStorage');

const PAGE1 = loadFixture('search-page1');
const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};

/** Let the mock's answers settle. */
const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

async function renderBrowser(props = {}) {
  const view = render(<IFinderBrowser destination={PROJECT} userId="user-a" {...props} />);
  await flush();
  return view;
}

const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const resultList = () =>
  screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));
const queryField = () => screen.getByRole('searchbox', { name: 'Search documents in iFinder' });

async function search(query) {
  fireEvent.change(queryField(), { target: { value: query } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

/** Tick the facet value named `name` and let the debounce run. */
async function tickFacet(name) {
  fireEvent.click(screen.getByRole('checkbox', { name }));
  act(() => jest.advanceTimersByTime(300));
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

const selectionCount = () => screen.getByText(/^\d+ selected$/).parentElement;

describe('focus when the browser opens and ↓ from the query (N11, S8, SF12)', () => {
  test('Given the browser opens, when the profiles have loaded, then the query field has focus', async () => {
    await renderBrowser();
    expect(document.activeElement).toBe(queryField());
  });

  test('Given results, when ↓ is pressed in the query field, then row 1 of the list gets focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => queryField().focus());
    fireEvent.keyDown(queryField(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(options()[0]);
  });

  test('Given no results yet, when ↓ is pressed in the query field, then focus stays in the field', async () => {
    await renderBrowser();
    fireEvent.keyDown(queryField(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(queryField());
  });

  test('Given results, then the list is described by a hint that names its keys, outside the list', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const hintId = resultList().getAttribute('aria-describedby');
    const hint = document.getElementById(hintId);
    expect(hint.textContent).toBe('Arrow keys move, Space selects, Enter opens the preview.');
    expect(resultList().contains(hint)).toBe(false);
  });
});

describe('focus in the facet panel (B2)', () => {
  test('Given a facet with more values, when "Show more" is pressed, then its value filter field has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    await flush();
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Filter Dateityp' }));
  });

  test('Given the values are open, when "Show less" is pressed, then "Show more" of that facet has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const showMore = screen.getAllByRole('button', { name: 'Show more' })[0];
    const group = showMore.closest('[data-facet]') ?? showMore.parentElement.parentElement;
    fireEvent.click(showMore);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(document.activeElement.textContent).toBe('Show more');
    expect(group.contains(document.activeElement)).toBe(true);
  });

  test('Given 2 filters, when Reset is pressed, then the Filters heading has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Filters' }));
  });
});

describe('focus after a profile switch and a slow search (B2)', () => {
  test('Given filters removed by a profile switch, when "Switch back" is pressed, then the profile button has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await flush();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Search in/ }));
  });

  test('Given a search that takes longer than 5 s, when Cancel is pressed, then the query field has focus', async () => {
    await renderBrowser();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.change(queryField(), { target: { value: 'vertrag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    act(() => jest.advanceTimersByTime(5000));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    act(() => cancel.focus());

    fireEvent.click(cancel);
    await flush();
    expect(document.activeElement).toBe(queryField());
  });
});

describe('focus in the selection bar (B2, S6, SF2)', () => {
  async function withTwoSelected() {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
  }

  test('Given 2 selected, when Clear in the bar is pressed, then Undo has focus', async () => {
    await withTwoSelected();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' }));
  });

  test('Given a cleared selection, when Undo is pressed, then the selection count has focus', async () => {
    await withTwoSelected();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(document.activeElement).toBe(selectionCount());
    expect(document.activeElement.textContent).toContain('2 selected');
  });

  test('Given a restore offer, when Restore is pressed and the documents come back, then the selection count has focus', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    expect(document.activeElement).toBe(selectionCount());
  });

  test('Given a restore offer, when Discard is pressed, then the selection count has focus', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(document.activeElement).toBe(selectionCount());
  });

  test('Given View open with 2 entries, when the first is removed, then the remove button now first has focus', async () => {
    await withTwoSelected();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    const removes = () =>
      within(screen.getByRole('dialog')).getAllByRole('button', {
        name: /^Remove .* from the selection$/
      });
    fireEvent.click(removes()[0]);
    expect(removes()).toHaveLength(1);
    expect(document.activeElement).toBe(removes()[0]);
  });

  test('Given View open with 2 entries, when the last row is removed, then the remove button above it has focus', async () => {
    await withTwoSelected();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    const removes = () =>
      within(screen.getByRole('dialog')).getAllByRole('button', {
        name: /^Remove .* from the selection$/
      });
    fireEvent.click(removes()[1]);
    expect(document.activeElement).toBe(removes()[0]);
  });

  test('Given View open with 1 entry, when it is removed, then View closes and the selection count has focus', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /^Remove .* from the selection$/
      })
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(selectionCount());
  });

  test('Given View was emptied, when a hit is ticked again, then View stays closed and focus stays on the row', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /^Remove .* from the selection$/
      })
    );
    act(() => options()[3].focus());
    fireEvent.click(options()[3]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'View' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(document.activeElement).toBe(options()[3]);
  });
});

describe('the profile list keeps its active option in view (SF7)', () => {
  test('Given the profile list is open, when ↓ moves the active option, then that option is scrolled into view', async () => {
    const scrolled = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this);
    };
    try {
      await renderBrowser();
      fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
      const field = screen.getByRole('combobox', { name: 'Filter profiles' });
      fireEvent.keyDown(field, { key: 'ArrowDown' });
      const active = document.getElementById(field.getAttribute('aria-activedescendant'));
      expect(scrolled.at(-1)).toBe(active);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test('Given a filter that matches no profile, then "No profiles match" is shown', async () => {
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter profiles' }), {
      target: { value: 'zzz' }
    });
    expect(screen.getByText('No profiles match')).toBeTruthy();
  });
});
