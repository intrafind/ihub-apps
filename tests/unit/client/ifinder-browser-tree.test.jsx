// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The folder facet as a tree (plan S8; frontend.md F4, 1.6, 1.8):
 * `IFinderBrowser` with its real hooks and components over the S6a API mock,
 * which answers the folder calls (E4 with `node`) from the synthetic
 * fixtures `tree-root.json` (any `node: []`) and `tree-child.json` (any other
 * `node`).
 *
 * - The keyboard script of the tree: ↓ ↑ Home End → ← Enter Space and
 *   type-ahead, roving `tabIndex`, `aria-level` / `aria-setsize` /
 *   `aria-posinset` / `aria-expanded` / `aria-selected`.
 * - Lazy load once per folder (per search, for the browser's session).
 * - Choosing a folder filters, with or without a query; the chip "In: A › … ›
 *   C" with the full path in its accessible name; "37 documents in Hosting".
 * - Failure, no tree facet and `capabilities.tree: false` hide the group; the
 *   other facets keep working.
 * - A folder at `MAX_TREE_DEPTH` never expands.
 * - The phone's filter sheet holds the tree and keeps its folders.
 *
 * The i18n keys the tree uses (`ifinderBrowser.tree.*`, `chips.inFolder`,
 * `results.inFolder`) are checked in English and German by
 * `ifinder-browser-i18n.test.jsx` (literal scan and the frontend.md 1.15 table).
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
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { enT } = require('./helpers/i18nMock');
const { MAX_TREE_DEPTH } = require('../../../client/src/features/ifinder-browser/contract');
const {
  chipsOf,
  folderNodeOf,
  setTreeFilter,
  toWireFilters
} = require('../../../client/src/features/ifinder-browser/filters');
const { middleTruncatedPath } = require('../../../client/src/features/ifinder-browser/format');
const {
  chipLabelOf,
  chipShortTextOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderFilterChips');
const {
  countTextOf
} = require('../../../client/src/features/ifinder-browser/components/IFinderResultsHeader');

const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};

const ROOT = ['SharePoint, 99 documents', 'Fileshare, 33 documents', 'Exchange, 11 documents'];
const CHILDREN = [
  'Verträge, 37 documents',
  'Lieferantenbewertung, 12 documents',
  'Planung, 8 documents',
  'Prüfberichte [alt], 3 documents',
  'Organisation, 1 document'
];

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

async function search(query) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: query }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

/** The E4 requests for the folder facet, in order. */
const treeCalls = () =>
  api.searchIFinderFacetValues.mock.calls
    .map(([request]) => request)
    .filter(request => request.facetId === 'navigationTree');
const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);

/** Open the "Ordner" group (closed by the fixture's `expanded: false`) and let the top level load. */
async function openFolders() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
  await flush();
  return screen.getByRole('tree', { name: 'Ordner' });
}

const item = name => screen.getByRole('treeitem', { name });
const focused = () => document.activeElement;

/** A key on the focused folder, then the answers it asked for. */
async function press(key) {
  fireEvent.keyDown(document.activeElement, { key });
  await flush();
}

/** Let a filter change's debounce run and the search answer. */
async function settleSearch() {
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
  delete window.matchMedia;
});

describe('the folder tree: keyboard (APG tree view, frontend.md 1.8)', () => {
  test('Given the Folder group is opened, then the top level loads once with node [] and counts, the caption says "Counts include subfolders", and the first folder is the one Tab stop', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    expect(treeCalls()).toEqual([]);
    const tree = await openFolders();

    expect(treeCalls()).toEqual([
      {
        facetId: 'navigationTree',
        profileId: 'contracts',
        q: 'rahmenvertrag',
        filters: [],
        node: [],
        lang: 'en',
        signal: expect.any(AbortSignal)
      }
    ]);
    const top = within(tree).getAllByRole('treeitem');
    expect(top.map(node => node.getAttribute('aria-label'))).toEqual(ROOT);
    expect(top.map(node => node.tabIndex)).toEqual([0, -1, -1]);
    expect(top.map(node => node.getAttribute('aria-level'))).toEqual(['1', '1', '1']);
    expect(top.map(node => node.getAttribute('aria-posinset'))).toEqual(['1', '2', '3']);
    expect(top.every(node => node.getAttribute('aria-setsize') === '3')).toBe(true);
    expect(top.every(node => node.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(top.some(node => node.hasAttribute('aria-selected'))).toBe(false);
    const caption = document.getElementById(tree.getAttribute('aria-describedby'));
    expect(caption.textContent).toBe('Counts include subfolders');
    // The Folder group comes first in the rail.
    const rail = screen.getAllByRole('region', { name: 'Filters' })[0];
    expect(
      within(rail)
        .getAllByRole('button')
        .find(button => button.hasAttribute('aria-expanded')).textContent
    ).toBe('Ordner');
  });

  test('Given the tree, then ↓ ↑ Home End move through the folders on screen and stop at the ends', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());

    await press('ArrowDown');
    expect(focused()).toBe(item(ROOT[1]));
    await press('ArrowDown');
    expect(focused()).toBe(item(ROOT[2]));
    await press('ArrowDown');
    expect(focused()).toBe(item(ROOT[2]));
    await press('ArrowUp');
    expect(focused()).toBe(item(ROOT[1]));
    await press('Home');
    expect(focused()).toBe(item(ROOT[0]));
    await press('ArrowUp');
    expect(focused()).toBe(item(ROOT[0]));
    await press('End');
    expect(focused()).toBe(item(ROOT[2]));
    // The Tab stop follows focus (roving tabIndex).
    expect(item(ROOT[2]).tabIndex).toBe(0);
    expect(item(ROOT[0]).tabIndex).toBe(-1);
  });

  test('Given a closed folder, when → is pressed, then its children load once with counts and focus moves to the first child', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());

    await press('ArrowRight');
    expect(treeCalls()).toHaveLength(2);
    expect(treeCalls()[1]).toMatchObject({ node: ['SharePoint'], q: 'rahmenvertrag' });
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('true');
    expect(focused()).toBe(item(CHILDREN[0]));
    const group = document.getElementById(item(ROOT[0]).getAttribute('aria-owns'));
    expect(group.getAttribute('role')).toBe('group');
    const children = within(group).getAllByRole('treeitem');
    expect(children.map(node => node.getAttribute('aria-label'))).toEqual(CHILDREN);
    expect(children.map(node => node.getAttribute('aria-level'))).toEqual(Array(5).fill('2'));
    expect(children[2].getAttribute('aria-posinset')).toBe('3');
    expect(children[2].getAttribute('aria-setsize')).toBe('5');
    // A folder without subfolders has no expand state.
    expect(item(CHILDREN[4]).hasAttribute('aria-expanded')).toBe(false);
  });

  test('Given an open folder, then ↓ and End walk into it, → from the folder goes to its first child, ← goes back to the parent and closes it, and → again asks nothing', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');

    await press('ArrowDown');
    expect(focused()).toBe(item(CHILDREN[1]));
    await press('End');
    expect(focused()).toBe(item(ROOT[2]));
    await press('Home');
    expect(focused()).toBe(item(ROOT[0]));
    await press('ArrowDown');
    expect(focused()).toBe(item(CHILDREN[0]));
    await press('Home');
    await press('ArrowRight');
    expect(focused()).toBe(item(CHILDREN[0]));
    expect(treeCalls()).toHaveLength(2);

    await press('ArrowLeft');
    expect(focused()).toBe(item(ROOT[0]));
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('true');
    await press('ArrowLeft');
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('treeitem', { name: CHILDREN[0] })).toBeNull();
    expect(focused()).toBe(item(ROOT[0]));
    // ← on a closed folder of the top level does nothing.
    await press('ArrowLeft');
    expect(focused()).toBe(item(ROOT[0]));

    await press('ArrowRight');
    expect(treeCalls()).toHaveLength(2);
    expect(focused()).toBe(item(CHILDREN[0]));
  });

  test('Given a folder without subfolders, then → does nothing and asks nothing', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('End');
    expect(focused()).toBe(item(ROOT[2]));
    act(() => item(CHILDREN[4]).focus());
    await press('ArrowRight');
    expect(focused()).toBe(item(CHILDREN[4]));
    expect(treeCalls()).toHaveLength(2);
  });

  test('Given a character, then focus moves to the next folder on screen that starts with it, wrapping around', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');

    await press('p');
    expect(focused()).toBe(item(CHILDREN[2]));
    await press('P');
    expect(focused()).toBe(item(CHILDREN[3]));
    await press('p');
    expect(focused()).toBe(item(CHILDREN[2]));
    await press('e');
    expect(focused()).toBe(item(ROOT[2]));
    await press('s');
    expect(focused()).toBe(item(ROOT[0]));
    // No folder starts with "x": focus stays.
    await press('x');
    expect(focused()).toBe(item(ROOT[0]));
    // Ctrl+P is not type-ahead.
    fireEvent.keyDown(document.activeElement, { key: 'p', ctrlKey: true });
    expect(focused()).toBe(item(ROOT[0]));
  });

  test('Given a query, when Enter is pressed on a folder, then it becomes the filter (a list of levels), it is selected, the results reload, and the tree asks nothing', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('p');
    const before = searchCalls().length;

    await press('Enter');
    await settleSearch();
    expect(searchCalls()).toHaveLength(before + 1);
    expect(searchCalls().at(-1)).toMatchObject({
      q: 'rahmenvertrag',
      filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Planung'] }]
    });
    expect(item(CHILDREN[2]).getAttribute('aria-selected')).toBe('true');
    expect(
      screen.getAllByRole('treeitem').filter(node => node.hasAttribute('aria-selected'))
    ).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Remove filter Ordner: In: SharePoint › Planung' })
    ).toBeTruthy();
    // The tree's own filter is not part of its requests: nothing is asked again.
    expect(treeCalls()).toHaveLength(2);
    expect(spokenText()).toContain('Filtered by Ordner: In: SharePoint › Planung');
  });

  test('Given a chosen folder, when Space chooses another, then it replaces the first; Enter on the chosen folder again searches nothing', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('Enter');
    await settleSearch();

    await press('ArrowDown');
    await press(' ');
    await settleSearch();
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'navigationTree', node: ['SharePoint', 'Lieferantenbewertung'] }
    ]);
    expect(item(CHILDREN[1]).getAttribute('aria-selected')).toBe('true');
    expect(item(CHILDREN[0]).hasAttribute('aria-selected')).toBe(false);

    const count = searchCalls().length;
    await press('Enter');
    await settleSearch();
    expect(searchCalls()).toHaveLength(count);
  });

  test('Given a click, then the row chooses the folder and the chevron opens and closes it', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    fireEvent.click(item(ROOT[0]).querySelector('[data-tree-toggle]'));
    await flush();
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('true');
    expect(searchCalls()).toHaveLength(1);

    fireEvent.click(within(item(CHILDREN[0])).getByText('Verträge'));
    await settleSearch();
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'navigationTree', node: ['SharePoint', 'Verträge'] }
    ]);
    // A click on a subfolder does not choose its parent too.
    expect(item(ROOT[0]).hasAttribute('aria-selected')).toBe(false);
    expect(focused()).toBe(item(CHILDREN[0]));

    fireEvent.click(item(ROOT[0]).querySelector('[data-tree-toggle]'));
    await flush();
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('false');
  });

  test('Given Escape on a folder, then the tree leaves it to the dialog (not handled, not stopped)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.activeElement.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(false);
  });
});

/** Everything said through the one announcer. */
const spokenText = () => mockAnnounce.mock.calls.map(([text]) => text).join('\n');

describe('the folder tree: without a query (browse)', () => {
  test('Given no query, when Enter chooses a folder, then the results reload newest first, the header says "143 documents in Verträge" and the chip "In: SharePoint › Verträge"', async () => {
    await renderBrowser();
    await search('');
    expect(searchCalls().at(-1).q).toBe('');
    await openFolders();
    expect(treeCalls()[0]).toMatchObject({ q: '', node: [] });
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('Enter');
    await settleSearch();

    const request = searchCalls().at(-1);
    expect(request).toMatchObject({
      q: '',
      filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Verträge'] }]
    });
    // No sort sent: the server sorts a browse newest first, and the control says so.
    expect(request.sort).toBeUndefined();
    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('-modificationDate');
    expect(screen.getByRole('heading', { name: '143 documents in Verträge' })).toBeTruthy();
    expect(spokenText()).toContain('143 documents in Verträge.');
    expect(screen.getByText('In: SharePoint › Verträge')).toBeTruthy();
  });
});

describe('the folder tree: loaded once per folder', () => {
  test('Given a folder opened, closed and opened again, the group folded and unfolded, and a folder chosen, then each folder was asked once', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('ArrowLeft');
    await press('ArrowLeft');
    await press('ArrowRight');
    fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
    await flush();
    await press('Enter');
    await settleSearch();

    expect(treeCalls().map(request => request.node)).toEqual([[], ['SharePoint']]);
  });

  test('Given another query, then the open folders are asked again for its counts; back to the first query, nothing is asked (the session keeps them)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');

    await search('vertrag');
    expect(
      treeCalls()
        .slice(2)
        .map(request => [request.q, request.node])
    ).toEqual([
      ['vertrag', []],
      ['vertrag', ['SharePoint']]
    ]);
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('true');

    await search('rahmenvertrag');
    expect(treeCalls()).toHaveLength(4);
  });

  test('Given another facet filtered, then the tree is asked with that filter, never with its own', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    await press('Enter');
    await settleSearch();
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0]);
    await settleSearch();

    const filtered = treeCalls().slice(2);
    expect(filtered.map(request => request.node)).toEqual([[], ['SharePoint']]);
    for (const request of filtered) {
      expect(request.filters).toEqual([{ facet: 'application.keyword', values: ['PDF'] }]);
    }
  });

  test('Given a folder call still running, when another search starts, then it is aborted', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    api.__control.hangNext('searchIFinderFacetValues');
    fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
    await flush();
    expect(screen.getByText('Loading folders…')).toBeTruthy();
    const { signal } = treeCalls()[0];
    expect(signal.aborted).toBe(false);

    await search('vertrag');
    expect(signal.aborted).toBe(true);
    expect(treeCalls().at(-1)).toMatchObject({ q: 'vertrag', node: [] });
    expect(screen.getAllByRole('treeitem')).toHaveLength(3);
  });

  test('Given a narrow phone screen, then the tree sits in the filter sheet, and closing and reopening the sheet keeps its folders without asking again', async () => {
    window.matchMedia = query => ({
      matches: query === '(max-width: 1023px)' || query === '(max-width: 639px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    await flush();
    const sheet = screen.getByTestId('ifinder-filter-sheet');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Ordner' }));
    await flush();
    expect(within(sheet).getByRole('tree', { name: 'Ordner' })).toBeTruthy();
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    expect(focused()).toBe(item(CHILDREN[0]));

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close filters' }));
    await flush();
    expect(screen.queryByRole('tree')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    await flush();
    // The group is still open, with the folder opened before.
    expect(
      within(screen.getByTestId('ifinder-filter-sheet'))
        .getByRole('button', { name: 'Ordner' })
        .getAttribute('aria-expanded')
    ).toBe('true');
    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('true');
    expect(item(CHILDREN[0])).toBeTruthy();
    expect(treeCalls()).toHaveLength(2);
  });
});

describe('the folder tree: hidden', () => {
  test.each([
    ['iFinder cannot list folders (IFINDER_FACET_UNAVAILABLE)', 'ifinder-facet-unavailable'],
    ['the top level fails otherwise', 'upstream-error']
  ])(
    'Given %s, then no Folder group renders and the other facets keep working',
    async (_, problem) => {
      await renderBrowser();
      await search('rahmenvertrag');
      api.__control.rejectNext('searchIFinderFacetValues', problem);
      fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
      await flush();

      expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
      expect(screen.queryByRole('tree')).toBeNull();
      fireEvent.click(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0]);
      await settleSearch();
      expect(searchCalls().at(-1).filters).toEqual([
        { facet: 'application.keyword', values: ['PDF'] }
      ]);
    }
  );

  test('Given IFINDER_FACET_UNAVAILABLE, then the folders stay hidden for the profile: a new search asks nothing', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    api.__control.rejectNext('searchIFinderFacetValues', 'ifinder-facet-unavailable');
    fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
    await flush();
    await search('vertrag');
    expect(treeCalls()).toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
  });

  test('Given the top level failed for one search, then the next search tries again and shows the group', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    api.__control.rejectNext('searchIFinderFacetValues', 'timeout');
    fireEvent.click(screen.getAllByRole('button', { name: 'Ordner' })[0]);
    await flush();
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);

    await search('vertrag');
    expect(treeCalls()).toHaveLength(2);
    expect(screen.getByRole('tree', { name: 'Ordner' })).toBeTruthy();
  });

  test('Given the profile config opens the folder facet (expanded: true) and its call fails, then no Folder group renders at all', async () => {
    const config = loadFixture('profile-config');
    config.facets.find(facet => facet.kind === 'tree').expanded = true;
    api.__control.resolveNext('fetchIFinderProfileConfig', config);
    api.__control.rejectNext('searchIFinderFacetValues', 'ifinder-facet-unavailable');
    await renderBrowser();
    await search('rahmenvertrag');
    await flush();
    expect(treeCalls()).toHaveLength(1);
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Quelle' }).length).toBeGreaterThan(0);
  });

  test('Given a subfolder fails to load, then the folder closes again with "The folders could not be loaded.", and → asks once more', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    api.__control.rejectNext('searchIFinderFacetValues', 'timeout');
    await press('ArrowRight');

    expect(item(ROOT[0]).getAttribute('aria-expanded')).toBe('false');
    const note = document.getElementById(item(ROOT[0]).getAttribute('aria-describedby'));
    expect(note.textContent).toBe('The folders could not be loaded.');
    expect(focused()).toBe(item(ROOT[0]));
    await press('ArrowRight');
    expect(treeCalls().map(request => request.node)).toEqual([[], ['SharePoint'], ['SharePoint']]);
    expect(focused()).toBe(item(CHILDREN[0]));
    expect(screen.queryByText('The folders could not be loaded.')).toBeNull();
  });

  test('Given a subfolder answers IFINDER_FACET_UNAVAILABLE, then the whole Folder group goes', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    api.__control.rejectNext('searchIFinderFacetValues', 'ifinder-facet-unavailable');
    await press('ArrowRight');
    expect(screen.queryByRole('tree')).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
  });

  test('Given a profile without a tree facet, then no Folder group renders and no folder is asked', async () => {
    const config = loadFixture('profile-config');
    config.facets = config.facets.filter(facet => facet.kind !== 'tree');
    api.__control.resolveNext('fetchIFinderProfileConfig', config);
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Quelle' }).length).toBeGreaterThan(0);
    expect(treeCalls()).toEqual([]);
  });

  test('Given capabilities.tree is false (E1), then no Folder group renders and no folder is asked', async () => {
    api.__control.resolveNext('fetchIFinderProfiles', loadFixture('profiles-no-tree'));
    const config = loadFixture('profile-config');
    config.facets.find(facet => facet.kind === 'tree').expanded = true;
    api.__control.resolveNext('fetchIFinderProfileConfig', config);
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.queryAllByRole('button', { name: 'Ordner' })).toHaveLength(0);
    expect(treeCalls()).toEqual([]);
  });
});

describe('the folder tree: depth limit', () => {
  test(`Given folders ${MAX_TREE_DEPTH} levels deep, then the folder at level ${MAX_TREE_DEPTH} has no expand state and → asks nothing`, async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await openFolders();
    act(() => item(ROOT[0]).focus());
    // Each → opens the focused folder and moves to its first child ("Verträge", which the
    // fixture says has subfolders) one level down.
    for (let level = 1; level < MAX_TREE_DEPTH; level += 1) await press('ArrowRight');

    const deepest = focused();
    expect(deepest.getAttribute('aria-level')).toBe(String(MAX_TREE_DEPTH));
    expect(deepest.getAttribute('aria-label')).toBe(CHILDREN[0]);
    expect(deepest.hasAttribute('aria-expanded')).toBe(false);
    const calls = treeCalls().length;
    expect(treeCalls().at(-1).node).toHaveLength(MAX_TREE_DEPTH - 1);

    await press('ArrowRight');
    expect(treeCalls()).toHaveLength(calls);
    expect(focused()).toBe(deepest);

    await press('Enter');
    await settleSearch();
    expect(searchCalls().at(-1).filters[0].node).toHaveLength(MAX_TREE_DEPTH);
  });
});

describe('the folder chip', () => {
  test('Given a folder 4 levels deep, then the chip shows "In: SharePoint › … › 2025" and its accessible name and tooltip hold the whole path', async () => {
    const node = ['SharePoint', 'Einkauf', 'Verträge', '2025'];
    await renderBrowser({ start: { filters: [{ facet: 'navigationTree', node }] } });

    const visible = screen.getByText('In: SharePoint › … › 2025');
    expect(visible.getAttribute('aria-hidden')).toBe('true');
    const chip = visible.parentElement;
    expect(chip.getAttribute('title')).toBe('Ordner: In: SharePoint › Einkauf › Verträge › 2025');
    expect(
      within(chip).getByText('Ordner: In: SharePoint › Einkauf › Verträge › 2025').className
    ).toBe('sr-only');
    expect(
      screen.getByRole('button', {
        name: 'Remove filter Ordner: In: SharePoint › Einkauf › Verträge › 2025'
      })
    ).toBeTruthy();
  });

  test('Given a folder 3 levels deep, then the chip shows it whole; removing it searches without the folder', async () => {
    const node = ['SharePoint', 'Einkauf', 'Verträge'];
    await renderBrowser({ start: { filters: [{ facet: 'navigationTree', node }] } });
    expect(screen.getByText('In: SharePoint › Einkauf › Verträge')).toBeTruthy();
    await search('rahmenvertrag');
    expect(searchCalls().at(-1).filters).toEqual([{ facet: 'navigationTree', node }]);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove filter Ordner: In: SharePoint › Einkauf › Verträge'
      })
    );
    await settleSearch();
    expect(searchCalls().at(-1).filters).toEqual([]);
  });

  test('Given a chosen folder, then the Folder group opens at once, though the profile closes it', async () => {
    const node = ['SharePoint', 'Verträge'];
    await renderBrowser({ start: { filters: [{ facet: 'navigationTree', node }] } });
    await search('rahmenvertrag');
    const heading = screen.getAllByRole('button', { name: 'Ordner' })[0];
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(treeCalls().map(request => request.node)).toEqual([[]]);
    // The chosen folder is selected once it is on screen.
    act(() => item(ROOT[0]).focus());
    await press('ArrowRight');
    expect(item(CHILDREN[0]).getAttribute('aria-selected')).toBe('true');
  });
});

describe('the folder helpers', () => {
  test('setTreeFilter sets, replaces and removes the one folder of a facet; the path stays a list', () => {
    const terms = { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } };
    const one = setTreeFilter([terms], 'navigationTree', ['A', 'B']);
    expect(one).toEqual([terms, { facet: 'navigationTree', node: ['A', 'B'] }]);
    const two = setTreeFilter(one, 'navigationTree', ['C']);
    expect(two).toEqual([terms, { facet: 'navigationTree', node: ['C'] }]);
    expect(setTreeFilter(two, 'navigationTree', null)).toEqual([terms]);
    expect(setTreeFilter(two, 'navigationTree', [])).toEqual([terms]);
    expect(toWireFilters(two)).toEqual([
      { facet: 'application.keyword', values: ['PDF'] },
      { facet: 'navigationTree', node: ['C'] }
    ]);
    expect(folderNodeOf(two)).toEqual(['C']);
    expect(folderNodeOf(two, 'other')).toBeNull();
    expect(folderNodeOf([terms])).toBeNull();
  });

  test('setTreeFilter copies the path: changing the given array later does not change the filter', () => {
    const path = ['A', 'B'];
    const filters = setTreeFilter([], 'navigationTree', path);
    path.push('C');
    expect(filters[0].node).toEqual(['A', 'B']);
  });

  test('middleTruncatedPath keeps up to 3 levels and cuts a longer path in the middle', () => {
    expect(middleTruncatedPath(['A'])).toBe('A');
    expect(middleTruncatedPath(['A', 'B', 'C'])).toBe('A › B › C');
    expect(middleTruncatedPath(['A', 'B', 'C', 'D'])).toBe('A › … › D');
    expect(middleTruncatedPath(null)).toBe('');
  });

  test('a folder chip: short text cut in the middle, full text with the facet; other chips unchanged', () => {
    const [chip] = chipsOf([{ facet: 'navigationTree', node: ['A', 'B', 'C', 'D'] }]);
    const label = chipLabelOf(enT, chip, () => 'Ordner');
    expect(label).toBe('Ordner: In: A › B › C › D');
    expect(chipShortTextOf(enT, chip, label)).toBe('In: A › … › D');
    const [terms] = chipsOf([{ facet: 'f', values: ['PDF'], labels: { PDF: 'PDF' } }]);
    expect(chipShortTextOf(enT, terms, 'Dateityp: PDF')).toBe('Dateityp: PDF');
  });

  test('countTextOf names the folder of a browse, not of a query', () => {
    expect(countTextOf(enT, { q: '', total: 37, profileName: 'P', folder: ['A', 'Hosting'] })).toBe(
      '37 documents in Hosting'
    );
    expect(countTextOf(enT, { q: '', total: 1, profileName: 'P', folder: ['Hosting'] })).toBe(
      '1 document in Hosting'
    );
    expect(countTextOf(enT, { q: '', total: 37, profileName: 'P', folder: null })).toBe(
      '37 documents in P'
    );
    expect(countTextOf(enT, { q: 'x', total: 37, profileName: 'P', folder: ['Hosting'] })).toBe(
      '37 results for "x" in P'
    );
  });
});
