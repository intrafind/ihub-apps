// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The add dialog's header after the "Edit search" feedback:
 *
 * - a close button (✕, "Close") on every tab, which goes through the Modal's
 *   `requestClose`: it closes a clean dialog, asks first while a tab holds
 *   unsaved input, and does nothing while a tab adds items;
 * - no tab list when only one tab is offered (Edit search, a smart
 *   collection): the content is then no tab panel, and focus starts on the ✕;
 * - "Edit search" puts one line of help under the title.
 *
 * The tab bodies are stubs that expose the layout props (`requestClose`,
 * `onDirtyChange`, `onBusyChange`, `onCompactChange`).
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
  default: () => null
}));

/** A tab body that hands the dialog's layout props to buttons. */
function mockTabBody(kind) {
  return function TabBodyStub({ onCompactChange, onDirtyChange, onBusyChange }) {
    return (
      <div data-testid="tab-body" data-tab={kind}>
        <button type="button" onClick={() => onCompactChange(true)}>
          Collapse header
        </button>
        <button type="button" onClick={() => onDirtyChange(true, { title: 'Draft' })}>
          Type something
        </button>
        <button type="button" onClick={() => onBusyChange(true)}>
          Start adding
        </button>
      </div>
    );
  };
}

jest.mock('../../../client/src/features/projects/components/item-dialog/ItemFormBody', () => ({
  __esModule: true,
  default: mockTabBody('form')
}));
jest.mock('../../../client/src/features/projects/components/item-dialog/IFinderItemTab', () => ({
  __esModule: true,
  default: mockTabBody('ifinder')
}));

const AddProjectItemDialog =
  require('../../../client/src/features/projects/components/AddProjectItemDialog').default;
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');

const KINDS = [
  { id: 'upload', name: { en: 'Upload' } },
  { id: 'text', name: { en: 'Text' } },
  { id: 'ifinder-document', name: { en: 'iFinder document' } },
  { id: 'ifinder-query', name: { en: 'iFinder search' } }
];
const PROJECT = {
  id: 'prj_1',
  name: { en: 'Contracts' },
  items: [],
  usage: { items: 3, weight: 3, bytes: 0 }
};
const CONFIG = { limits: { maxFiles: 10 } };

function renderDialog(props = {}) {
  const onClose = jest.fn();
  const utils = render(
    <>
      <button type="button">Page behind the dialog</button>
      <AddProjectItemDialog
        isOpen
        onClose={onClose}
        projectId="prj_1"
        kinds={KINDS}
        config={CONFIG}
        onAdded={jest.fn()}
        api={{}}
        project={PROJECT}
        hideUnavailable
        {...props}
      />
    </>
  );
  return { ...utils, onClose };
}

const dialog = () => screen.getByRole('dialog');
const closeButton = () => within(dialog()).getByRole('button', { name: 'Close' });

afterEach(() => {
  expect(getOpenOverlayCount()).toBe(0);
});

describe('The close button of the add dialog', () => {
  test('Given a clean tab, when ✕ is pressed, then the dialog closes', () => {
    const { onClose } = renderDialog();
    expect(
      within(screen.getByTestId('add-item-header')).getByRole('button', { name: 'Close' })
    ).toBeInTheDocument();
    fireEvent.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test.each(['Upload', 'Text', 'iFinder'])(
    'Given the %s tab, then the header offers ✕, in the expanded and the collapsed header',
    async name => {
      const { onClose, unmount } = renderDialog();
      fireEvent.click(screen.getByRole('tab', { name }));
      // The iFinder tab is a lazy chunk.
      await screen.findByTestId('tab-body');
      expect(closeButton()).toBeInTheDocument();
      fireEvent.click(within(screen.getByTestId('tab-body')).getByText('Collapse header'));
      expect(screen.getByTestId('add-item-header')).toHaveAttribute('data-compact', 'true');
      fireEvent.click(closeButton());
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
    }
  );

  test('Given unsaved input, when ✕ is pressed, then the discard question comes first; Discard closes', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByText('Type something'));
    fireEvent.click(closeButton());
    expect(onClose).not.toHaveBeenCalled();
    const question = screen.getByRole('alertdialog', { name: 'Discard changes?' });
    fireEvent.click(within(question).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Given a tab that is adding items, when ✕ is pressed, then the dialog stays open', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByText('Start adding'));
    fireEvent.click(closeButton());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // jsdom lays nothing out, so the focus trap finds no Tab stops there: the Tab order is
  // checked as the DOM order it follows in a browser.
  test("Given several tabs, then ✕ comes after the title and before the tabs, and the tab list is the header's last part: Tab goes from the selected tab into the panel", () => {
    renderDialog();
    const header = screen.getByTestId('add-item-header');
    const tablist = within(header).getByRole('tablist');
    const following = node => closeButton().compareDocumentPosition(node);
    expect(following(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      following(within(header).getByRole('heading')) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
    expect(header.lastElementChild).toBe(tablist);
    expect(screen.getByRole('tab', { selected: true })).toHaveFocus();
  });
});

describe('A dialog with one tab has no tab list', () => {
  test("Given a smart collection (iFinder only), then there is no tab list and no tab panel, and ✕ is the dialog's first control (where focus starts)", async () => {
    renderDialog({ allowedKinds: ['ifinder-document'] });
    expect(await screen.findByTestId('tab-body')).toHaveAttribute('data-tab', 'ifinder');
    expect(within(dialog()).queryByRole('tablist')).toBeNull();
    expect(within(dialog()).queryAllByRole('tab')).toEqual([]);
    expect(within(dialog()).queryByRole('tabpanel')).toBeNull();
    // Without a tab to focus, the focus trap starts on the first control: the ✕.
    expect(within(dialog()).getAllByRole('button')[0]).toBe(closeButton());
    expect(within(dialog()).queryByTestId('add-item-edit-search-hint')).toBeNull();
  });

  test('Given Edit search, then the title names the search, one line of help stands under it, there is no tab list, and ✕ closes', async () => {
    const editSearch = {
      item: { id: 's1', kind: 'ifinder-query', name: 'PDF', ref: { query: '*' } },
      save: jest.fn()
    };
    const { onClose } = renderDialog({ editSearch, hideUnavailable: false });
    await screen.findByTestId('tab-body');
    expect(screen.getByRole('dialog', { name: 'Edit search in Contracts' })).toBeInTheDocument();
    expect(screen.getByTestId('add-item-edit-search-hint')).toHaveTextContent(
      'Change the words, the scope or the filters. Save search replaces the saved search; the project keeps it up to date.'
    );
    expect(within(dialog()).queryByRole('tablist')).toBeNull();
    // The help stays when the header collapses to one row.
    fireEvent.click(screen.getByText('Collapse header'));
    expect(screen.getByTestId('add-item-edit-search-hint')).toBeVisible();
    act(() => closeButton().click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Given adding documents with several tabs, then the help line is not shown', () => {
    renderDialog();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.queryByTestId('add-item-edit-search-hint')).toBeNull();
  });
});
