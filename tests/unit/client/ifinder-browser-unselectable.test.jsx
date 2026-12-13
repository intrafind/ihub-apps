// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A hit the server marks `selectable: false` (S3b, `normalizeHit`): its
 * document id can be neither restored nor added to a project, as with ids from
 * iFinder's Indexing API or Confluence Data Center. The browser shows it, but
 * no click, key, "Select all shown" or Shift range adds it, the counts leave
 * it out, and its row says why, as text inside the option, so screen readers
 * say the reason with the row.
 *
 * The answers come from the S6a mock: {@link UNSELECTABLE_QUERY} answers page 1
 * led by {@link UNSELECTABLE_HIT}; page 1's second row (the fixture's first) is
 * already in the project. Also here: a restore sends exactly
 * `{ q: '', documentIds, facets: false }` plus profile, project and language,
 * which is what the S3b server takes for a restore (anything more is refused
 * with `NOT_WITH_DOCUMENT_IDS`).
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
const {
  loadFixture,
  UNSELECTABLE_HIT,
  UNSELECTABLE_QUERY
} = require('./helpers/ifinderBrowserApiMock');
const { assertSearchRequest } = require('../../../client/src/features/ifinder-browser/contract');
const {
  selectionKey,
  writeSelection
} = require('../../../client/src/features/ifinder-browser/selectionStorage');
const { canSelectHit } = require('../../../client/src/features/ifinder-browser/hooks/useSelection');
const { enT } = require('./helpers/i18nMock');

const PAGE1 = loadFixture('search-page1');
const REASON = 'This document cannot be added to a project.';
const PROJECT = {
  key: 'project:prj_1',
  projectId: 'prj_1',
  room: { used: 10, limit: 200, remaining: 190 }
};
/** The same destination without a project id: the answer marks no hit as in the project. */
const NO_PROJECT_MARKS = { key: 'project:prj_1', room: PROJECT.room };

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
/** What the browser says once the user pauses after a selection change. */
const lastSaid = () => {
  act(() => jest.advanceTimersByTime(400));
  return spoken().at(-1);
};
const selectedCount = () => options().filter(o => o.getAttribute('aria-selected') === 'true');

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

describe('canSelectHit', () => {
  test('Given hits as normalizeHit makes them, then only a selectable hit that is not in the project may be selected', () => {
    expect(canSelectHit({ documentId: 'a', selectable: true, inProject: null })).toBe(true);
    expect(canSelectHit({ documentId: 'b', selectable: false, inProject: null })).toBe(false);
    expect(canSelectHit({ documentId: 'c', selectable: true, inProject: { itemId: 'i' } })).toBe(
      false
    );
    expect(canSelectHit(null)).toBe(false);
  });
});

describe('a hit the server marks selectable: false', () => {
  test('Given the search answers an unselectable hit, then it is shown, aria-disabled and unchecked, and the reason is part of the name screen readers say', async () => {
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    const option = options()[0];
    expect(within(option).getByText(UNSELECTABLE_HIT.title)).toBeTruthy();
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.getAttribute('aria-selected')).toBe('false');
    expect(within(option).getByText(REASON)).toBeTruthy();
    // The option is named from its content: the reason is said with the row.
    expect(
      screen.getByRole('option', {
        name: name => name.startsWith(UNSELECTABLE_HIT.title) && name.includes(REASON)
      })
    ).toBe(option);
    // The text is the i18n key's, in English and German.
    expect(enT('ifinderBrowser.results.notSelectable')).toBe(REASON);
    expect(require('../../../shared/i18n/de.json').ifinderBrowser.results.notSelectable).toBe(
      'Dieses Dokument kann keinem Projekt hinzugefügt werden.'
    );
    // Only that row carries the reason; the page keeps its 20 rows.
    expect(options()).toHaveLength(20);
    expect(screen.getAllByText(REASON)).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain(UNSELECTABLE_HIT.documentId);
  });

  test('Given an unselectable hit, when it is clicked, then it is not selected, "0 selected" stays, and the reason is announced', async () => {
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    fireEvent.click(options()[0]);
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(lastSaid()).toBe(REASON);
  });

  test('Given focus on an unselectable hit, when Space is pressed, then it is not selected and the reason is announced', async () => {
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    act(() => options()[0].focus());
    fireEvent.keyDown(resultList(), { key: ' ' });
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(lastSaid()).toBe(REASON);
  });

  test('Given focus on the row below it, when Shift+↑ moves onto the unselectable hit, then it is not selected', async () => {
    await renderBrowser({ destination: NO_PROJECT_MARKS });
    await search(UNSELECTABLE_QUERY);
    act(() => options()[1].focus());
    fireEvent.keyDown(resultList(), { key: 'ArrowUp', shiftKey: true });
    expect(document.activeElement).toBe(options()[0]);
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  test('Given an unselectable hit and one in the project, when "Select all shown" is pressed, then the other 18 are selected and the count leaves both out', async () => {
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(selectedCount()).toHaveLength(19); // 18 selected + the one in the project (checked)
    expect(screen.getByText('18 selected')).toBeTruthy();
    expect(lastSaid()).toBe('Selected. 18 documents selected.');
  });

  test('Given room for 5, when Ctrl+A is pressed, then 5 of the 18 selectable hits are selected and "Selected 5 of 18" is announced', async () => {
    await renderBrowser({
      destination: { ...PROJECT, room: { used: 45, limit: 50, remaining: 5 } }
    });
    await search(UNSELECTABLE_QUERY);
    act(() => options()[2].focus());
    fireEvent.keyDown(resultList(), { key: 'a', ctrlKey: true });
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('5 selected')).toBeTruthy();
    expect(lastSaid()).toBe('Selected 5 of 18; the project is full.');
  });

  test('Given an unselectable hit in the middle of a page, when a Shift+click range spans it, then the rows around it are selected and it is not', async () => {
    const page = loadFixture('search-page1');
    const items = page.items.map(({ inProject: _, ...hit }) => hit);
    page.items = [items[0], items[1], structuredClone(UNSELECTABLE_HIT), items[2], items[3]];
    api.__control.resolveNext('searchIFinderDocuments', page);
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    fireEvent.click(options()[0]);
    fireEvent.click(options()[4], { shiftKey: true });
    expect(options().map(option => option.getAttribute('aria-selected'))).toEqual([
      'true',
      'true',
      'false',
      'true',
      'true'
    ]);
    expect(screen.getByText('4 selected')).toBeTruthy();
    expect(lastSaid()).toBe('Selected. 4 documents selected.');
  });

  test('Given an anchor, when a Shift+click ends on the unselectable hit, then nothing is added and the reason is announced', async () => {
    await renderBrowser({ destination: NO_PROJECT_MARKS });
    await search(UNSELECTABLE_QUERY);
    fireEvent.click(options()[3]);
    fireEvent.click(options()[0], { shiftKey: true });
    expect(options()[0].getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(lastSaid()).toBe(REASON);
  });

  test('Given only unselectable and in-project hits are shown, then "Select all shown" is not offered', async () => {
    const page = loadFixture('search-page1');
    page.items = [structuredClone(UNSELECTABLE_HIT), page.items[0]];
    expect(page.items[1].inProject).toBeTruthy();
    api.__control.resolveNext('searchIFinderDocuments', page);
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    const selectPage = screen.queryByRole('button', { name: 'Select all shown' });
    expect(selectPage === null || selectPage.disabled).toBe(true);
  });

  test('Given the preview of an unselectable hit, then Select is disabled and described by the reason', async () => {
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    act(() => options()[0].focus());
    fireEvent.keyDown(resultList(), { key: 'Enter' });
    await flush();
    const pane = screen.getByRole('region', { name: UNSELECTABLE_HIT.title });
    const select = within(pane).getByRole('button', { name: 'Select' });
    expect(select.disabled).toBe(true);
    const reason = document.getElementById(select.getAttribute('aria-describedby'));
    expect(reason.textContent).toBe(REASON);
    fireEvent.click(select);
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  test('Given the result list with an unselectable row, then axe finds no critical or serious violation', async () => {
    const axe = require('axe-core');
    await renderBrowser();
    await search(UNSELECTABLE_QUERY);
    jest.useRealTimers();
    // jsdom computes no layout, so contrast is left to the Playwright scan
    // (tests/e2e/accessibility.spec.js); every other WCAG rule runs here.
    const results = await axe.run(resultList(), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } }
    });
    const blocking = results.violations
      .filter(violation => violation.impact === 'critical' || violation.impact === 'serious')
      .map(violation => `${violation.id}: ${violation.nodes.map(n => n.target.join(' ')).join()}`);
    expect(blocking).toEqual([]);
  });
});

describe('a restore sends what the server takes for a restore', () => {
  test('Given a stored selection, when Restore is pressed, then E3 is asked with exactly q "", the documentIds, facets false, the profile, the project and the language', async () => {
    const ids = [PAGE1.items[1].documentId, PAGE1.items[2].documentId];
    writeSelection(
      sessionStorage,
      'user-a',
      PROJECT.key,
      ids.map(documentId => ({ documentId, profile: 'contracts' }))
    );
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    const [{ signal, ...request }] = searchCalls();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(request).toEqual({
      profileId: 'contracts',
      q: '',
      documentIds: ids,
      facets: false,
      projectId: 'prj_1',
      lang: 'en'
    });
    expect(() => assertSearchRequest(request)).not.toThrow();
    // The S6a mock refuses a restore with anything more (NOT_WITH_DOCUMENT_IDS); this one is taken.
    expect(screen.getByText('2 selected')).toBeTruthy();
  });

  test('Given a restore answers a hit marked selectable: false, then it is not selected and counts as no longer available', async () => {
    const ids = [PAGE1.items[1].documentId, UNSELECTABLE_HIT.documentId];
    writeSelection(
      sessionStorage,
      'user-a',
      PROJECT.key,
      ids.map(documentId => ({ documentId, profile: 'contracts' }))
    );
    api.__control.resolveNext('searchIFinderDocuments', {
      items: [
        (({ inProject: _, ...hit }) => hit)(PAGE1.items[1]),
        structuredClone(UNSELECTABLE_HIT)
      ],
      nextCursor: null,
      total: 2,
      truncated: false,
      facets: null,
      profileId: 'contracts'
    });
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByText('1 document is no longer available.')).toBeTruthy();
    act(() => jest.advanceTimersByTime(600));
    const stored = JSON.parse(sessionStorage.getItem(selectionKey('user-a', PROJECT.key)));
    expect(stored.entries).toEqual([
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' }
    ]);
  });
});
