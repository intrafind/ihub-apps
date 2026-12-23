// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser's select step end to end (plan S6b core acceptance; frontend.md
 * F2): `IFinderBrowser` with its real hooks and components over the S6a API
 * mock. The one live region is `useAnnounce` (K15), mocked here to read what
 * is said; the full document preview is mocked to a stub, so this suite stays
 * off pdf.js.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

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
  default: props =>
    require('react').createElement(
      'div',
      {
        role: 'dialog',
        'aria-modal': 'true',
        'data-testid': 'document-preview',
        'data-source': JSON.stringify(props.source)
      },
      props.title
    )
}));
// "Open in iFinder" hands the deep link to the host (C33); the test sees what it gets.
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrl: jest.fn(() => true)
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { assertSearchRequest } = require('../../../client/src/features/ifinder-browser/contract');
const {
  selectionKey,
  writeSelection
} = require('../../../client/src/features/ifinder-browser/selectionStorage');

const PAGE1 = loadFixture('search-page1');
const PAGE2 = loadFixture('search-page2');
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

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);
const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const resultList = () =>
  screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));
const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);

async function search(query) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: query }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
}

/** Tick the facet value named `label` in the rail (the first copy) and let the debounce run. */
async function tickFacet(name) {
  fireEvent.click(screen.getAllByRole('checkbox', { name })[0]);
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

describe('searching', () => {
  test('Given the browser opens, then the profiles and the profile config are read and nothing is searched', async () => {
    await renderBrowser();
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(1);
    expect(api.fetchIFinderProfileConfig.mock.calls[0][0].profileId).toBe('contracts');
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();
  });

  test('Given "rahmenvertrag" typed, when Enter (submit) is pressed, then one search runs and "143 results for rahmenvertrag in Verträge (SharePoint)." is announced', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    expect(searchCalls()).toHaveLength(1);
    expect(() => assertSearchRequest(searchCalls()[0])).not.toThrow();
    expect(searchCalls()[0]).toMatchObject({
      profileId: 'contracts',
      q: 'rahmenvertrag',
      limit: 20,
      facets: true,
      projectId: 'prj_1'
    });
    expect(spoken()).toContain('143 results for rahmenvertrag in Verträge (SharePoint).');
    expect(options()).toHaveLength(20);
    expect(
      screen
        .getAllByRole('heading', { level: 3 })
        .some(heading => heading.textContent.includes('143'))
    ).toBe(true);
  });

  test('Given 20 of 143 shown and focus on row 20, when PageDown is pressed, then page 2 is asked with the cursor and facets false, row 21 gets focus, and "Showing 21–40 of 143" is announced', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[19].focus());
    fireEvent.keyDown(resultList(), { key: 'PageDown' });
    await flush();
    const request = searchCalls()[1];
    expect(request.cursor).toBe(PAGE1.nextCursor);
    expect(request.facets).toBe(false);
    expect(options()).toHaveLength(40);
    expect(document.activeElement).toBe(options()[20]);
    expect(spoken()).toContain('Showing 21–40 of 143');
  });

  test('Given a query iFinder cannot read, then the field is aria-invalid with the message under it, and no notice replaces the list', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'validation-query-syntax');
    await renderBrowser();
    await search('Vertrag (2024');
    const field = screen.getByRole('searchbox');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const described = field
      .getAttribute('aria-describedby')
      .split(' ')
      .map(id => document.getElementById(id).textContent);
    expect(described).toContain('iFinder cannot read this query. Check brackets and quotes.');
    expect(document.querySelector('[data-notice]')).toBeNull();
  });

  test('Given iFinder fails with 502, then the unavailable notice with "Try again" is shown, and Try again searches again', async () => {
    api.__control.rejectNext('searchIFinderDocuments', 'upstream-error');
    await renderBrowser();
    await search('rahmenvertrag');
    expect(document.querySelector('[data-notice="unavailable"]')).not.toBeNull();
    expect(screen.queryByText(/connected service failed/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(searchCalls()).toHaveLength(2);
    expect(document.querySelector('[data-notice]')).toBeNull();
  });

  test('Given a date preset in the filter rail, when "Last 30 days" is chosen, then a range filter is sent and announced', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(screen.getAllByRole('button', { name: 'Geändert' })[0]);
    fireEvent.click(screen.getAllByRole('radio', { name: 'Last 30 days' })[0]);
    act(() => jest.advanceTimersByTime(300));
    await flush();
    const filter = searchCalls()
      .at(-1)
      .filters.find(entry => entry.facet === 'modificationDate');
    expect(filter.range.from).toEqual(expect.any(String));
    expect(filter.preset).toBeUndefined();
    expect(filter.labels).toBeUndefined();
    expect(spoken().at(-1)).toContain('Filtered by Geändert: Last 30 days.');
  });
});

describe('a filter or sort the profile does not offer (plan 4.4, amended after S3a)', () => {
  /** A saved search's filters: values on the date facet (stale), then a terms filter. */
  const STALE_FILTERS = [
    { facet: 'modificationDate', values: ['2024'], labels: { 2024: '2024' } },
    { facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } }
  ];

  test('Given a restored filter that no longer fits its facet, when the search is refused with FACET_KIND_MISMATCH and "Remove the filter" is pressed, then the search runs at once without that filter and keeps the others', async () => {
    await renderBrowser({ start: { filters: STALE_FILTERS } });
    await search('rahmenvertrag');

    expect(document.querySelector('[data-notice="filterMismatch"]')).not.toBeNull();
    expect(screen.getByText('A filter does not fit this search profile.')).toBeTruthy();
    expect(spoken()).toContain('A filter does not fit this search profile.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    const before = searchCalls().length;

    fireEvent.click(screen.getByRole('button', { name: 'Remove the filter' }));
    await flush();

    expect(searchCalls()).toHaveLength(before + 1);
    expect(searchCalls().at(-1)).toMatchObject({
      q: 'rahmenvertrag',
      filters: [{ facet: 'application.keyword', values: ['PDF'] }]
    });
    expect(document.querySelector('[data-notice]')).toBeNull();
    expect(options().length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /^Remove filter/ })).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  test('Given a restored sort the profile does not offer, when the search is refused with INVALID_SORT and "Use the default sort" is pressed, then the search runs at once without a sort and the sort shows relevance', async () => {
    await renderBrowser({ start: { sort: 'size' } });
    await search('rahmenvertrag');

    expect(document.querySelector('[data-notice="invalidSort"]')).not.toBeNull();
    expect(
      screen.getByText('This search profile does not offer the chosen sort order.')
    ).toBeTruthy();
    expect(searchCalls().at(-1).sort).toBe('size');

    fireEvent.click(screen.getByRole('button', { name: 'Use the default sort' }));
    await flush();

    expect(searchCalls().at(-1).sort).toBeUndefined();
    expect(searchCalls().at(-1).q).toBe('rahmenvertrag');
    expect(document.querySelector('[data-notice]')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('relevance');
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  test('Given a filter value iFinder cannot carry, when the search is refused with UNSUPPORTED_CHARACTERS at /filters/i/values/j, then the notice names a filter value', async () => {
    const pending = api.__control.deferNext('searchIFinderDocuments');
    await renderBrowser();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const { AxiosError, AxiosHeaders } = require('axios');
    const data = {
      ...loadFixture('errors/validation-unsupported-characters'),
      errors: [{ pointer: '/filters/0/values/0', code: 'UNSUPPORTED_CHARACTERS', message: 'x' }]
    };
    const headers = new AxiosHeaders({ 'content-type': 'application/problem+json' });
    const response = { status: 400, data, headers, config: {} };
    pending.reject(new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, {}, {}, response));
    await flush();

    expect(document.querySelector('[data-notice="unsupportedValue"]')).not.toBeNull();
    expect(
      screen.getByText(
        'A filter value contains characters iFinder cannot search for. Remove the value and search again.'
      )
    ).toBeTruthy();
  });
});

describe('a hit that is in the project, and the room', () => {
  test('Given a hit already in the project, then its option is aria-disabled, checked and says "In project"; Space does not change it', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const option = options()[0];
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(within(option).getByText('In project')).toBeTruthy();
    act(() => option.focus());
    fireEvent.keyDown(resultList(), { key: ' ' });
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  test('Given room for 2 more documents, when 3 hits are ticked, then the third is not selected and "The project takes no more documents" is said and shown', async () => {
    await renderBrowser({
      destination: { ...PROJECT, room: { used: 48, limit: 50, remaining: 2 } }
    });
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(options()[2]);
    expect(options()[3].getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(options()[3]);
    expect(options()[3].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('2 selected')).toBeTruthy();
    act(() => jest.advanceTimersByTime(400));
    expect(spoken().at(-1)).toBe('The project takes no more documents');
    expect(within(options()[3]).getByText('The project takes no more documents')).toBeTruthy();
  });

  test('Given room 5, when "Select all shown" is pressed, then 5 are selected and "Selected 5 of 19; the project is full." is announced', async () => {
    await renderBrowser({
      destination: { ...PROJECT, room: { used: 45, limit: 50, remaining: 5 } }
    });
    await search('rahmenvertrag');
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByText('5 selected')).toBeTruthy();
    act(() => jest.advanceTimersByTime(400));
    expect(spoken().at(-1)).toBe('Selected 5 of 19; the project is full.');
  });

  test('Given a tick, then the dialog is told the browser holds a selection (dirty)', async () => {
    const onDirtyChange = jest.fn();
    await renderBrowser({ onDirtyChange });
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    // With the question the dialog asks before it discards them (S6c).
    expect(onDirtyChange).toHaveBeenLastCalledWith(true, {
      message: 'Discard your selected document?'
    });
    act(() => jest.advanceTimersByTime(400));
    expect(spoken().at(-1)).toBe('Selected. 1 document selected.');
    fireEvent.click(options()[2]);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true, {
      message: 'Discard 2 selected documents?'
    });
  });
});

describe('switching the profile', () => {
  test('Given 2 active filters and 1 selected, when the profile changes, then the query and the selection stay, the filters are cleared, the user is told, and "Switch back" restores them', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[2]);
    await tickFacet('PDF, 64 documents');
    await tickFacet('Fileshare Recht, 33 documents');
    expect(searchCalls().at(-1).filters).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /^Remove filter/ })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    expect(screen.getByText('Switching keeps your selected document.')).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();

    const note = '2 filters were removed when you switched to Angebote & Ausschreibungen.';
    expect(screen.getByText(note)).toBeTruthy();
    expect(spoken()).toContain(note);
    expect(searchCalls().at(-1)).toMatchObject({
      profileId: 'offers',
      q: 'rahmenvertrag',
      filters: []
    });
    expect(screen.getByRole('searchbox').value).toBe('rahmenvertrag');
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Remove filter/ })).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    await flush();
    expect(searchCalls().at(-1)).toMatchObject({ profileId: 'contracts', q: 'rahmenvertrag' });
    expect(searchCalls().at(-1).filters).toHaveLength(2);
    expect(screen.queryByText(note)).toBeNull();
  });
});

describe('the scope selector', () => {
  test('Given one profile, then its name is shown as text, without a menu', async () => {
    const one = { ...loadFixture('profiles'), items: [loadFixture('profiles').items[0]] };
    api.__control.resolveNext('fetchIFinderProfiles', one);
    await renderBrowser();
    expect(screen.getByText('Verträge (SharePoint)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Search in/ })).toBeNull();
    expect(screen.queryByText('Set by your administrator')).toBeNull();
  });

  test('Given a profile set by the administrator (fixed), then a lock and "Set by your administrator" are shown, without a menu', async () => {
    api.__control.resolveNext('fetchIFinderProfiles', { ...loadFixture('profiles'), fixed: true });
    const { container } = await renderBrowser();
    expect(screen.getByText('Set by your administrator')).toBeTruthy();
    expect(container.querySelector('[data-icon="lock-closed"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Search in/ })).toBeNull();
  });

  test('Given 3 profiles, when the selector opens, then "Your default" comes first with the default profile, then the others', async () => {
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    const listbox = screen
      .getAllByRole('listbox')
      .find(list => !list.getAttribute('aria-multiselectable'));
    const groups = within(listbox).getAllByRole('group');
    expect(groups[0].getAttribute('aria-labelledby')).toBeTruthy();
    expect(document.getElementById(groups[0].getAttribute('aria-labelledby')).textContent).toBe(
      'Your default'
    );
    expect(
      within(groups[0])
        .getAllByRole('option')
        .map(option => option.textContent)
    ).toEqual(['Verträge (SharePoint)']);
    expect(
      within(groups[1])
        .getAllByRole('option')
        .map(option => option.textContent)
    ).toEqual(['Angebote & Ausschreibungen', 'Intranet (English)']);
    expect(screen.getByRole('combobox', { name: 'Filter profiles' })).toBe(document.activeElement);
  });
});

describe('restoring a stored selection', () => {
  test('Given 3 stored documents, then "Restore your 3 selected documents?" is offered, nothing is selected, and Restore asks iFinder with documentIds as the current user', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' },
      { documentId: PAGE2.items[0].documentId, profile: 'contracts' },
      { documentId: 'sharepoint-einkauf:revoked-0000', profile: 'contracts' }
    ]);
    await renderBrowser();
    expect(screen.getByText('Restore your 3 selected documents?')).toBeTruthy();
    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(api.searchIFinderDocuments).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    const request = searchCalls()[0];
    expect(() => assertSearchRequest(request)).not.toThrow();
    expect(request.documentIds).toHaveLength(3);
    expect(request.projectId).toBe('prj_1');
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByText('1 document is no longer available.')).toBeTruthy();
    expect(spoken()).toContain('2 documents restored. 1 document is no longer available.');
    expect(document.body.innerHTML).not.toContain('revoked-0000');
    expect(screen.queryByText('Restore your 3 selected documents?')).toBeNull();
  });

  test('Given an offer, when Discard is pressed, then the offer goes and new ticks are stored', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: 'x', profile: 'contracts' }
    ]);
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText(/Restore your/)).toBeNull();
    await search('rahmenvertrag');
    fireEvent.click(options()[4]);
    act(() => jest.advanceTimersByTime(600));
    const stored = JSON.parse(sessionStorage.getItem(selectionKey('user-a', PROJECT.key)));
    expect(stored.entries).toEqual([
      { documentId: PAGE1.items[4].documentId, profile: 'contracts' }
    ]);
  });
});

describe('the selection bar', () => {
  test('Given 2 selected from 2 profiles, then the bar says so; Clear empties it and Undo brings it back', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    fireEvent.click(options()[3]);
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(screen.getByText(/from 2 profiles/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    const popover = screen.getByRole('dialog');
    expect(
      within(popover).getAllByRole('button', { name: /^Remove .* from the selection$/ })
    ).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('Selection cleared.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('2 selected')).toBeTruthy();
  });

  test('Given onReview, then "Review and add (n)" hands over the entries; without it the button is absent', async () => {
    const onReview = jest.fn();
    const { unmount } = await renderBrowser({ onReview });
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (1)' }));
    expect(onReview.mock.calls[0][0].map(entry => entry.documentId)).toEqual([
      PAGE1.items[1].documentId
    ]);
    unmount();
    await renderBrowser();
    expect(screen.queryByRole('button', { name: /Review and add/ })).toBeNull();
  });
});

describe('preview', () => {
  test('Given a row, when Enter is pressed, then the preview opens with its heading focused, the passages are aria-pressed chips, and Show document portals the full preview to the body', async () => {
    const { container } = await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[1].focus());
    fireEvent.keyDown(resultList(), { key: 'Enter' });
    await flush();

    const heading = screen.getByRole('heading', { name: PAGE1.items[1].title });
    expect(document.activeElement).toBe(heading);
    const chips = screen
      .getAllByRole('button', { pressed: false })
      .filter(button => button.closest('li'));
    expect(chips.length).toBeGreaterThan(0);
    fireEvent.click(chips[0]);
    expect(chips[0].getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Show document' }));
    await flush();
    const modal = await screen.findByTestId('document-preview');
    expect(container.contains(modal)).toBe(false);
    expect(modal.parentElement.closest('body')).toBe(document.body);
    expect(JSON.parse(modal.dataset.source)).toEqual({
      id: `ifinder:${PAGE1.items[1].documentId}`,
      provider: 'ifinder',
      kind: 'document',
      ref: { id: PAGE1.items[1].documentId, scope: 'contracts' },
      // A download is named after the file, never after the document id.
      fileName: PAGE1.items[1].fileName,
      title: PAGE1.items[1].title,
      // "Open original" where the document has no preview.
      url: PAGE1.items[1].deepLink
    });
    // A click inside the portalled preview does not reach the row behind it.
    fireEvent.click(modal);
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  test('Given the preview is open, when it is closed, then focus goes back to the row it came from', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[4].focus());
    fireEvent.keyDown(resultList(), { key: 'Enter' });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    await flush();
    expect(document.activeElement).toBe(options()[4]);
  });

  test('Given the preview, then "Open in iFinder" is a button that hands the deep link to openExternalUrl, never a link (C33)', async () => {
    const { openExternalUrl } = require('../../../client/src/utils/externalNavigation');
    openExternalUrl.mockClear();
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1].querySelector('[title="Preview"]'));
    await flush();
    expect(document.querySelector('a[href]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in iFinder' }));
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    expect(openExternalUrl.mock.calls[0][0]).toMatch(/^https:\/\/sharepoint\.example\.com\//);
  });
});

describe('text from the server is text', () => {
  test('Given a snippet and a title holding <img onerror>, then they render as text and no element is created', async () => {
    const hostile = loadFixture('search-page1');
    hostile.items[1].title = '<img src=x onerror="window.__pwned=1">Vertrag';
    hostile.items[1].snippets = [[{ text: '<img src=x onerror="window.__pwned=1">', match: true }]];
    api.__control.resolveNext('searchIFinderDocuments', hostile);
    const { container } = await renderBrowser();
    await search('rahmenvertrag');
    expect(container.querySelector('img')).toBeNull();
    expect(window.__pwned).toBeUndefined();
    expect(within(options()[1]).getByText('<img src=x onerror="window.__pwned=1">')).toBeTruthy();
    fireEvent.click(options()[1].querySelector('[title="Preview"]'));
    await flush();
    expect(
      screen.getByRole('heading', { name: '<img src=x onerror="window.__pwned=1">Vertrag' })
    ).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  test('Given a hit without title or file name, then it is shown as "Untitled document", never by its id', async () => {
    const page = loadFixture('search-page1');
    page.items[2].title = null;
    page.items[2].fileName = null;
    api.__control.resolveNext('searchIFinderDocuments', page);
    const { container } = await renderBrowser();
    await search('rahmenvertrag');
    expect(within(options()[2]).getByText('Untitled document')).toBeTruthy();
    expect(container.textContent).not.toContain(page.items[2].documentId);
  });
});

describe('the facet panel', () => {
  test('Given a terms facet with more values, when "Show more" is pressed, then E4 is asked without the facet\'s own filter, a typed beginning narrows it after 200 ms, and "Show less" folds it', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('Fileshare Recht, 33 documents');
    await tickFacet('PDF, 64 documents');

    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    await flush();
    expect(api.searchIFinderFacetValues).toHaveBeenCalledTimes(1);
    const request = api.searchIFinderFacetValues.mock.calls[0][0];
    expect(request).toMatchObject({
      facetId: 'application.keyword',
      profileId: 'contracts',
      q: 'rahmenvertrag'
    });
    expect(request.filters).toEqual([{ facet: 'sourceName.keyword', values: ['Fileshare Recht'] }]);
    expect(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })[0].checked).toBe(true);

    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Filter Dateityp' })[0], {
      target: { value: 'Ex' }
    });
    act(() => jest.advanceTimersByTime(199));
    expect(api.searchIFinderFacetValues).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(1));
    await flush();
    expect(api.searchIFinderFacetValues.mock.calls[1][0].prefix).toBe('Ex');

    fireEvent.click(screen.getAllByRole('button', { name: 'Show less' })[0]);
    expect(screen.queryAllByRole('searchbox', { name: 'Filter Dateityp' })).toHaveLength(0);
  });

  /** The exclude toggle in the header row of the group named `facet` in the rail (plan S13). */
  const excludeToggle = facet =>
    screen.queryAllByRole('button', { name: 'Exclude ticked values', description: facet })[0] ??
    null;

  /** The heading button of the group named `facet` in the rail. */
  const groupHeading = facet =>
    screen.getAllByRole('button', { name: new RegExp(`^${facet}( \\(excluded\\))?$`) })[0];

  /** Press a group's exclude toggle and let the debounce run. */
  async function pressExclude(facet) {
    fireEvent.click(excludeToggle(facet));
    act(() => jest.advanceTimersByTime(300));
    await flush();
  }

  test('Given the facet groups, then every terms group has an exclude toggle in its header row, after the fold button, unpressed with the tooltip "Exclude (is not)"; the date group has none (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    for (const facet of ['Quelle', 'Dateityp', 'Autor']) {
      const toggle = excludeToggle(facet);
      expect(toggle).not.toBeNull();
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      expect(toggle.getAttribute('title')).toBe('Exclude (is not)');
      expect(toggle.querySelector('[data-icon="funnel-slash"]')).not.toBeNull();
      // One header row: the fold button, then the toggle.
      const heading = groupHeading(facet);
      expect(heading.closest('h4').nextElementSibling).toBe(toggle);
    }
    expect(excludeToggle('Geändert')).toBeNull();
    // No segmented "Include | Exclude" row any more.
    expect(screen.queryAllByRole('radio', { name: 'Exclude' })).toHaveLength(0);
  });

  test('Given File type with PDF ticked, when its exclude toggle is pressed, then E3 is called once with exclude: true, the chip says "not PDF", the heading says "not", PDF is struck through and stays ticked, and the change is said (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');

    const before = searchCalls().length;
    mockAnnounce.mockClear();
    await pressExclude('Dateityp');
    expect(searchCalls()).toHaveLength(before + 1);
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'], exclude: true }
    ]);
    expect(spoken()).toContain('Dateityp: results have none of the ticked values.');
    expect(screen.getAllByRole('button', { name: 'Remove filter Dateityp: not PDF' })).toHaveLength(
      1
    );
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('true');
    // Not by colour alone: the heading shows "not" and reads "(excluded)".
    const heading = screen.getAllByRole('button', { name: 'Dateityp (excluded)' })[0];
    expect(heading.getAttribute('aria-expanded')).not.toBeNull();
    expect(within(heading).getByTestId('ifinder-excluded-badge').textContent).toBe('not(excluded)');
    expect(within(heading).getByText('not').getAttribute('aria-hidden')).toBe('true');
    const pdf = screen.getAllByRole('checkbox', { name: 'not PDF, 64 documents' })[0];
    expect(pdf.checked).toBe(true);
    expect(within(pdf.closest('label')).getByText('PDF').className).toContain('line-through');
    // An unticked value of the group is not struck through.
    const word = screen.getAllByRole('checkbox', { name: 'Word, 31 documents' })[0];
    expect(within(word.closest('label')).getByText('Word').className).not.toContain('line-through');
    // Only the pressed group says "not".
    expect(screen.queryAllByRole('button', { name: 'Quelle (excluded)' })).toHaveLength(0);

    mockAnnounce.mockClear();
    await pressExclude('Dateityp');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);
    expect(spoken()).toContain('Dateityp: results have one of the ticked values.');
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('false');
    expect(within(groupHeading('Dateityp')).queryByTestId('ifinder-excluded-badge')).toBeNull();
  });

  test('Given a group with nothing ticked, when its exclude toggle is pressed, then nothing is searched, the mode is said, and the next tick creates an excluding filter (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const before = searchCalls().length;
    mockAnnounce.mockClear();
    await pressExclude('Dateityp');
    expect(searchCalls()).toHaveLength(before);
    expect(spoken()).toContain('Dateityp: results will have none of the values you tick.');
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'Dateityp (excluded)' })).not.toHaveLength(0);

    await tickFacet('PDF, 64 documents');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'], exclude: true }
    ]);
    expect(screen.getAllByRole('checkbox', { name: 'not PDF, 64 documents' })[0].checked).toBe(
      true
    );
    // Another group keeps including.
    await tickFacet('Fileshare Recht, 33 documents');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'], exclude: true },
      { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
    ]);
  });

  test('Given an excluding group, when its last value is unticked, then no filter for it is sent, the toggle stays pressed, and the next tick excludes again (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');
    await pressExclude('Dateityp');
    await tickFacet('Word, 31 documents');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF', 'Word'], exclude: true }
    ]);
    await tickFacet('not PDF, 64 documents');
    await tickFacet('not Word, 31 documents');
    expect(searchCalls().at(-1).filters).toEqual([]);
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('true');
    await tickFacet('Excel, 22 documents');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['Excel'], exclude: true }
    ]);
  });

  test('Given a group set to exclude before a tick, when Reset (or Clear all) is pressed, then the mode is forgotten and the next tick includes (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await pressExclude('Dateityp');
    await tickFacet('Fileshare Recht, 33 documents');
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' })[0]);
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('false');
    await tickFacet('PDF, 64 documents');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);

    await pressExclude('Quelle');
    expect(excludeToggle('Quelle').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(excludeToggle('Quelle').getAttribute('aria-pressed')).toBe('false');
  });

  test('Given the keyboard, then Tab goes from a group heading to its exclude toggle, and Enter and Space press it (S13)', async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');
    act(() => groupHeading('Dateityp').focus());
    await user.tab();
    expect(document.activeElement).toBe(excludeToggle('Dateityp'));
    await user.keyboard('{Enter}');
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('true');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'], exclude: true }
    ]);
    await user.keyboard(' ');
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(excludeToggle('Dateityp').getAttribute('aria-pressed')).toBe('false');
    expect(searchCalls().at(-1).filters).toEqual([
      { facet: 'application.keyword', values: ['PDF'] }
    ]);
  });

  test('Given an excluded value iFinder no longer counts on page 1, then it stays ticked on top of its group, without a count, struck through (S13)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('PDF, 64 documents');
    // iFinder counts page 1 with every filter: the excluded PDF is gone from the block.
    const page = structuredClone(PAGE1);
    const block = page.facets.find(entry => entry.id === 'application.keyword');
    block.values = block.values.filter(value => value.value !== 'PDF');
    api.__control.resolveNext('searchIFinderDocuments', page);
    await pressExclude('Dateityp');
    const pdf = screen.getAllByRole('checkbox', { name: 'not PDF' })[0];
    expect(pdf.checked).toBe(true);
    const group = pdf.closest('ul');
    expect(within(group).getAllByRole('checkbox')[0]).toBe(pdf);
    expect(pdf.closest('label').textContent).toBe('PDF');
    expect(within(pdf.closest('label')).getByText('PDF').className).toContain('line-through');
    await tickFacet('not PDF');
    expect(searchCalls().at(-1).filters).toEqual([]);
  });

  test('Given 2 filters, when Reset is pressed, then the search runs without filters and the chips are gone', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    await tickFacet('Fileshare Recht, 33 documents');
    await tickFacet('PDF, 64 documents');
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' })[0]);
    act(() => jest.advanceTimersByTime(300));
    await flush();
    expect(searchCalls().at(-1).filters).toEqual([]);
    expect(screen.queryAllByRole('button', { name: /^Remove filter/ })).toHaveLength(0);
  });

  test('Given the facet groups, then the folder facet (S8) comes first, closed as the profile says, and every group is a disclosure', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const rail = screen.getAllByRole('region', { name: 'Filters' })[0];
    // "+ Add filter" (S14) opens a popup (`aria-haspopup`); it is no group.
    const groups = within(rail)
      .getAllByRole('button')
      .filter(
        button => button.hasAttribute('aria-expanded') && !button.hasAttribute('aria-haspopup')
      );
    expect(groups.map(button => button.textContent)).toEqual([
      'Ordner',
      'Quelle',
      'Dateityp',
      'Autor',
      'Geändert'
    ]);
    expect(groups[0].getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('button', { name: 'Quelle' })[0].getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getAllByRole('button', { name: 'Autor' })[0].getAttribute('aria-expanded')).toBe(
      'false'
    );
  });
});
