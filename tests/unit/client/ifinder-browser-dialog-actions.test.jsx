// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ways out of the iFinder browser in the add dialog, and the edit's own
 * action (product owner feedback on "Edit search"):
 *
 * - `isSameSavedSearch`: the search on screen is still the saved one (same
 *   profile, query, filters and order, compared by meaning).
 * - Cancel in the footer calls the dialog's `requestClose`, when adding
 *   documents and when editing a saved search.
 * - "Edit search": no "Keep this search" in the results header; the footer's
 *   primary "Save search" is disabled with "No changes yet" while nothing
 *   changed, enabled after a query, scope or sort change, and opens the search
 *   review.
 * - Every control of the results header has the same height token.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrl: jest.fn(() => true)
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const IFinderItemTab =
  require('../../../client/src/features/projects/components/item-dialog/IFinderItemTab').default;
const {
  isSameSavedSearch
} = require('../../../client/src/features/ifinder-browser/review/savedSearch');
const {
  CONTROL_HEIGHT_CLASS
} = require('../../../client/src/features/ifinder-browser/components/buttonClasses');

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

// --- isSameSavedSearch -------------------------------------------------------------------

describe('isSameSavedSearch: the search on screen is still the saved one', () => {
  const REF = {
    query: 'rahmenvertrag',
    searchProfile: 'contracts',
    maxResults: 20,
    filters: [
      { facet: 'application.keyword', values: ['PDF', 'Word'] },
      { facet: 'navigationTree', node: ['Verträge', '2025'] }
    ],
    sort: '-modificationDate'
  };
  const SAME = {
    profileId: 'contracts',
    query: 'rahmenvertrag',
    filters: [
      { facet: 'navigationTree', node: ['Verträge', '2025'] },
      { facet: 'application.keyword', values: ['Word', 'PDF'], labels: { PDF: 'PDF' } }
    ],
    sort: '-modificationDate'
  };

  test('Given the same profile, query, filters and order, then it is the same, whatever the order of the filters and their values', () => {
    expect(isSameSavedSearch(SAME, REF)).toBe(true);
    expect(isSameSavedSearch({ ...SAME, query: '  rahmenvertrag ' }, REF)).toBe(true);
  });

  test('Given a change of the query, the profile, a filter, a folder or the order, then it is not the same', () => {
    expect(isSameSavedSearch({ ...SAME, query: 'mietvertrag' }, REF)).toBe(false);
    expect(isSameSavedSearch({ ...SAME, profileId: 'offers' }, REF)).toBe(false);
    expect(isSameSavedSearch({ ...SAME, sort: 'relevance' }, REF)).toBe(false);
    expect(
      isSameSavedSearch(
        { ...SAME, filters: [{ facet: 'application.keyword', values: ['PDF'] }, SAME.filters[0]] },
        REF
      )
    ).toBe(false);
    expect(
      isSameSavedSearch(
        {
          ...SAME,
          filters: [SAME.filters[1], { facet: 'navigationTree', node: ['2025', 'Verträge'] }]
        },
        REF
      )
    ).toBe(false);
    expect(
      isSameSavedSearch(
        { ...SAME, filters: [{ ...SAME.filters[1], exclude: true }, SAME.filters[0]] },
        REF
      )
    ).toBe(false);
  });

  test('Given a stored browse, a default order or no profile, then they compare by meaning', () => {
    // A stored `*` is the empty query field, newest first.
    const browse = { query: '*', searchProfile: 'contracts', sort: '-modificationDate' };
    expect(
      isSameSavedSearch({ profileId: 'contracts', query: '', filters: [], sort: null }, browse)
    ).toBe(true);
    // No stored order: the query's default; picking that default is no change.
    const noSort = { query: 'x', searchProfile: 'contracts' };
    expect(
      isSameSavedSearch({ profileId: 'contracts', query: 'x', filters: [], sort: null }, noSort)
    ).toBe(true);
    expect(
      isSameSavedSearch(
        { profileId: 'contracts', query: 'x', filters: [], sort: 'relevance' },
        noSort
      )
    ).toBe(true);
    // No stored profile: the user's default profile.
    const noProfile = { query: 'x', sort: 'relevance' };
    const shown = { profileId: 'contracts', query: 'x', filters: [], sort: null };
    expect(isSameSavedSearch(shown, noProfile, { defaultProfileId: 'contracts' })).toBe(true);
    expect(isSameSavedSearch(shown, noProfile, { defaultProfileId: 'offers' })).toBe(false);
    // A date range compares by its dates.
    const dated = {
      query: 'x',
      searchProfile: 'contracts',
      filters: [{ facet: 'modificationDate', range: { from: '2025-01-01' } }]
    };
    const range = from => ({
      ...shown,
      filters: [{ facet: 'modificationDate', range: { from }, preset: 'custom' }]
    });
    expect(isSameSavedSearch(range('2025-01-01'), dated)).toBe(true);
    expect(isSameSavedSearch(range('2025-02-01'), dated)).toBe(false);
  });

  test('Given nothing on screen yet or no stored search, then it is not the same', () => {
    expect(isSameSavedSearch(null, REF)).toBe(false);
    expect(isSameSavedSearch(SAME, null)).toBe(false);
  });
});

// --- the browser in the add dialog's iFinder tab -----------------------------------------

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
const PROJECT = {
  id: 'prj_1',
  name: 'Contracts',
  usage: { items: 3, weight: 22, bytes: 0 },
  items: [ITEM]
};
const CONFIG = { limits: { maxFiles: 100 } };

function renderTab({ editSearch = null } = {}) {
  const requestClose = jest.fn();
  const onClose = jest.fn();
  render(
    <IFinderItemTab
      projectId="prj_1"
      project={PROJECT}
      config={CONFIG}
      api={{
        addIFinderDocuments: api.addProjectItems,
        addItem: jest.fn(),
        errorMessage: error => error.message
      }}
      onAdded={() => {}}
      onClose={onClose}
      onCompactChange={() => {}}
      onDirtyChange={() => {}}
      onBusyChange={() => {}}
      requestClose={requestClose}
      keepSearches
      editSearch={editSearch}
    />
  );
  return { requestClose, onClose };
}

const footer = () => screen.getByTestId('ifinder-footer');
/** Adding documents opens without a search: run one, so the results header shows. */
const runSearch = async () => {
  const field = screen.getByRole('searchbox', { name: 'Search documents in iFinder' });
  fireEvent.change(field, { target: { value: 'rahmenvertrag' } });
  fireEvent.submit(field.closest('form'));
  await flush();
};
const footerSave = () => within(footer()).getByRole('button', { name: 'Save search' });

beforeEach(() => {
  api.__control.reset();
  mockAnnounce.mockReset();
  sessionStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('Cancel in the browser footer', () => {
  test('Given documents are added, then the footer has Cancel left of "Review and add", and Cancel calls the dialog\'s requestClose', async () => {
    const { requestClose, onClose } = renderTab();
    await flush();
    await runSearch();
    const buttons = within(footer()).getAllByRole('button');
    const cancel = within(footer()).getByRole('button', { name: 'Cancel' });
    const review = within(footer()).getByRole('button', { name: /^Review and add/ });
    expect(buttons.indexOf(cancel)).toBeLessThan(buttons.indexOf(review));
    // The header keeps "Keep this search" when adding documents.
    expect(screen.getByRole('button', { name: 'Keep this search' })).toBeInTheDocument();
    fireEvent.click(cancel);
    expect(requestClose).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('Given a saved search is edited, then the footer has Cancel and "Save search", and Cancel calls requestClose', async () => {
    const { requestClose } = renderTab({ editSearch: { item: ITEM, save: jest.fn() } });
    await flush();
    expect(
      within(footer())
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Cancel', 'Save search']);
    fireEvent.click(within(footer()).getByRole('button', { name: 'Cancel' }));
    expect(requestClose).toHaveBeenCalledTimes(1);
  });

  test('Given both footers, then Cancel and the primary action share the footer height token', async () => {
    renderTab({ editSearch: { item: ITEM, save: jest.fn() } });
    await flush();
    for (const button of within(footer()).getAllByRole('button')) {
      expect(button).toHaveClass(CONTROL_HEIGHT_CLASS.footer, 'inline-flex', 'items-center');
      expect(button.className).not.toMatch(/\bpy-/);
    }
  });
});

describe('"Edit search": the footer\'s "Save search"', () => {
  const renderEditing = () => renderTab({ editSearch: { item: ITEM, save: jest.fn() } });

  test('Given the saved search unchanged, then "Keep this search" is not in the results header and "Save search" is disabled with "No changes yet"', async () => {
    renderEditing();
    await flush();
    expect(screen.queryByRole('button', { name: 'Keep this search' })).toBeNull();
    expect(footerSave()).toBeDisabled();
    expect(within(footer()).getByText('No changes yet')).toBeVisible();
    expect(footerSave()).toHaveAccessibleDescription('No changes yet');
  });

  test('Given a new query is searched, then "Save search" is enabled; searching the saved query again disables it', async () => {
    renderEditing();
    await flush();
    const field = screen.getByRole('searchbox', { name: 'Search documents in iFinder' });
    fireEvent.change(field, { target: { value: 'mietvertrag' } });
    // Typed but not searched: the search on screen is still the saved one.
    expect(footerSave()).toBeDisabled();
    fireEvent.submit(field.closest('form'));
    await flush();
    expect(footerSave()).toBeEnabled();
    expect(within(footer()).queryByText('No changes yet')).toBeNull();
    fireEvent.change(field, { target: { value: 'rahmenvertrag' } });
    fireEvent.submit(field.closest('form'));
    await flush();
    expect(footerSave()).toBeDisabled();
  });

  test('Given another order, then "Save search" is enabled and opens the search review; Back returns focus to it', async () => {
    renderEditing();
    await flush();
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'relevance' } });
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await flush();
    expect(footerSave()).toBeEnabled();
    fireEvent.click(footerSave());
    await flush();
    expect(screen.getByRole('heading', { name: 'Edit this search' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    expect(footerSave()).toHaveFocus();
  });
});

describe('The results header: one height for every control', () => {
  test('Given the header with Sort, "Select all shown" and "Keep this search", then each carries the toolbar height and no vertical padding', async () => {
    renderTab();
    await flush();
    await runSearch();
    const controls = [
      screen.getByLabelText('Sort'),
      screen.getByRole('button', { name: 'Select all shown' }),
      screen.getByRole('button', { name: 'Keep this search' })
    ];
    for (const control of controls) {
      expect(control).toHaveClass(CONTROL_HEIGHT_CLASS.toolbar);
      expect(control.className).not.toMatch(/\bpy-[1-9]/);
    }
  });
});
