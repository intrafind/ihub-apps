// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the browser says through the page's one live region (`useAnnounce`,
 * K15; accessibility review B1, SF10, SF11; code review S7; i18n review 2, 6):
 *
 * - a failed search, a failed "Load more", a query iFinder cannot read, a slow
 *   search (once), a profile taken away, and facet values that failed;
 * - clearing, undoing, removing and restoring the selection, and Space on a
 *   row that is already in the project;
 * - several ticks in a row are said once, 400 ms after the last one;
 * - a browse without a query that found nothing says "No documents in …",
 *   and a browse that found documents ends its sentence with a full stop.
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
const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);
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

const { enT } = require('./helpers/i18nMock');
const { NOTICES } = require('../../../client/src/features/ifinder-browser/errorStates');

/** Search with an empty query: the browser browses the profile. */
async function browse() {
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

describe('failures and waits are announced (B1, S7)', () => {
  test('Given iFinder fails with 502, when the search ends, then "iFinder can\'t be reached right now" is announced', async () => {
    await renderBrowser();
    api.__control.rejectNext('searchIFinderDocuments', 'upstream-error');
    await search('rahmenvertrag');
    expect(spoken()).toContain(enT(NOTICES.unavailable.titleKey));
  });

  test('Given 20 of 143, when "Load more" fails, then the failure is announced', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    mockAnnounce.mockReset();
    api.__control.rejectNext('searchIFinderDocuments', 'service-unavailable');
    fireEvent.click(screen.getByRole('button', { name: /^Load \d+ more$/ }));
    await flush();
    expect(spoken()).toContain(enT(NOTICES.unavailable.titleKey));
  });

  test('Given a query iFinder cannot read, then "iFinder cannot read this query" is announced', async () => {
    await renderBrowser();
    api.__control.rejectNext('searchIFinderDocuments', 'validation-query-syntax');
    await search('(vertrag');
    expect(spoken()).toContain('iFinder cannot read this query. Check brackets and quotes.');
  });

  test('Given a search that takes longer than 5 s, then "taking longer than usual" is announced once', async () => {
    await renderBrowser();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.change(queryField(), { target: { value: 'vertrag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    act(() => jest.advanceTimersByTime(5000));
    act(() => jest.advanceTimersByTime(5000));
    expect(spoken().filter(text => text === 'iFinder is taking longer than usual…')).toHaveLength(
      1
    );
  });

  test('Given a search in a profile the user lost meanwhile, then the fallback is announced', async () => {
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    api.__control.rejectNext('searchIFinderDocuments', 'integration-scope-not-allowed');
    await search('vertrag');
    await flush();
    expect(spoken()).toContain(
      'Angebote & Ausschreibungen is no longer available to you. Searching in Verträge (SharePoint) instead.'
    );
  });

  test('Given "Show more" of a facet, when its values fail to load, then "The values of this filter could not be loaded." is shown and announced', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    api.__control.rejectNext('searchIFinderFacetValues', 'upstream-error');
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    await flush();
    const text = 'The values of this filter could not be loaded.';
    expect(screen.getByText(text)).toBeTruthy();
    expect(spoken()).toContain(text);
  });
});

describe('selection changes are announced once the user pauses (SF10, SF11)', () => {
  test('Given 3 rows ticked within 400 ms, then one announcement is made, 400 ms after the last tick, with the final count', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    mockAnnounce.mockReset();
    fireEvent.click(options()[1]);
    act(() => jest.advanceTimersByTime(200));
    fireEvent.click(options()[2]);
    act(() => jest.advanceTimersByTime(200));
    fireEvent.click(options()[3]);
    act(() => jest.advanceTimersByTime(399));
    expect(spoken()).toEqual([]);
    act(() => jest.advanceTimersByTime(1));
    expect(spoken()).toEqual(['Selected. 3 documents selected.']);
  });

  test('Given 2 selected, when Clear and then Undo are pressed, then "Selection cleared." and "Selection restored. 2 documents selected." are said', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
    act(() => jest.advanceTimersByTime(400));
    mockAnnounce.mockReset();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toEqual(['Selection cleared.']);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toEqual(['Selection cleared.', 'Selection restored. 2 documents selected.']);
  });

  test('Given 2 selected, when one is removed in View, then "Removed from selection. 1 document selected." is said', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
    act(() => jest.advanceTimersByTime(400));
    mockAnnounce.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getAllByRole('button', {
        name: /^Remove .* from the selection$/
      })[0]
    );
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toEqual(['Removed from selection. 1 document selected.']);
  });

  test('Given a stored selection, when it is restored, then "1 document restored." is said', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    expect(spoken()).toContain('1 document restored.');
  });

  test('Given a row already in the project, when Space is pressed on it, then "In project" is said and nothing is selected', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const index = PAGE1.items.findIndex(hit => hit.inProject);
    expect(index).toBeGreaterThanOrEqual(0);
    act(() => options()[index].focus());
    mockAnnounce.mockReset();
    fireEvent.keyDown(resultList(), { key: ' ' });
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toEqual(['In project']);
    expect(screen.getByText('0 selected')).toBeTruthy();
  });
});

describe('browsing without a query (i18n 2, 6)', () => {
  test('Given an empty query that finds nothing, then "No documents in Verträge (SharePoint)" is shown and said, without empty quotes', async () => {
    await renderBrowser();
    api.__control.resolveNext('searchIFinderDocuments', loadFixture('search-empty'));
    await browse();
    const text = 'No documents in Verträge (SharePoint)';
    expect(screen.getByText(text)).toBeTruthy();
    expect(spoken()).toContain(text);
    expect(spoken().join(' ')).not.toContain('""');
  });

  test('Given an empty query that finds 143, then "143 documents in Verträge (SharePoint)." is said, with a full stop', async () => {
    await renderBrowser();
    await browse();
    expect(spoken()).toContain('143 documents in Verträge (SharePoint).');
  });

  test('Given a browse with a filter, then the filter follows the full stop: "… (SharePoint). Filtered by Dateityp: PDF."', async () => {
    await renderBrowser();
    await browse();
    await tickFacet('PDF, 64 documents');
    expect(spoken().at(-1)).toBe(
      '143 documents in Verträge (SharePoint). Filtered by Dateityp: PDF.'
    );
  });

  test('Given a browse with an excluded folder, then the count line says "outside" the folder, not "in" it, on screen and when said', async () => {
    const node = ['SharePoint', 'Verträge'];
    await renderBrowser({
      start: { filters: [{ facet: 'navigationTree', node, exclude: true }] }
    });
    await browse();
    expect(screen.getByText('143 documents outside Verträge')).toBeTruthy();
    expect(screen.queryByText('143 documents in Verträge')).toBeNull();
    expect(spoken().at(-1)).toMatch(/^143 documents outside Verträge\. Filtered by /);
  });

  test('Given a browse in a folder that is not excluded, then the count line says "in" the folder', async () => {
    await renderBrowser({
      start: { filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Verträge'] }] }
    });
    await browse();
    expect(screen.getByText('143 documents in Verträge')).toBeTruthy();
  });
});
