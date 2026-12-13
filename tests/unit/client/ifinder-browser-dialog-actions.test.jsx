// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ways out of the iFinder browser in the add dialog, and the edit's own
 * action (product owner feedback on "Edit search"):
 *
 * - Cancel in the footer calls the dialog's `requestClose`, when adding
 *   documents and when editing a saved search.
 * - "Edit search": no "Keep this search" in the results header; the footer's
 *   primary "Save search" is enabled on open (the review also sets the number
 *   of documents) and opens the search review.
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
  CONTROL_HEIGHT_CLASS
} = require('../../../client/src/features/ifinder-browser/components/buttonClasses');

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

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

  test('Given the saved search unchanged, then "Keep this search" is not in the results header, "Save search" is enabled and opens the search review; Back returns focus to it', async () => {
    renderEditing();
    await flush();
    expect(screen.queryByRole('button', { name: 'Keep this search' })).toBeNull();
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
