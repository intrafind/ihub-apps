// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The groundwork of the project "Add item" dialog for the iFinder browser
 * (slice S6b, PR 1; frontend concept F1):
 *   - the kind tabs follow the WAI-ARIA tabs pattern (roving tabindex,
 *     ←/→/Home/End, disabled tabs skipped, one tabpanel labelled by the tab);
 *   - `initialTab` opens the dialog on a given tab;
 *   - a tab that declares `wide` gets the wide sheet, the others keep today's size;
 *   - a tab can collapse the header (`onCompactChange`) and arm the discard
 *     question (`onDirtyChange`).
 *
 * The forms behind the tabs are replaced by a stub that shows which tab is
 * active and calls the two layout callbacks; their own behaviour is covered
 * in project-item-pickers.test.jsx and project-page.test.jsx.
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

/** The id of the tab that the next render marks `wide` (none by default). */
let mockWideTabId = null;
jest.mock('../../../client/src/features/projects/utils/projectItems', () => {
  const actual = jest.requireActual('../../../client/src/features/projects/utils/projectItems');
  return {
    ...actual,
    buildItemDialogTabs: (...args) =>
      actual
        .buildItemDialogTabs(...args)
        .map(tab => (tab.id === mockWideTabId ? { ...tab, wide: true } : tab))
  };
});

jest.mock('../../../client/src/features/projects/components/item-dialog/ItemFormBody', () => ({
  __esModule: true,
  default: function ItemFormBodyStub({ tab, onCompactChange, onDirtyChange }) {
    return (
      <div data-testid="tab-body" data-tab={tab.id}>
        <button type="button" onClick={() => onCompactChange(true)}>
          Collapse header
        </button>
        <button type="button" onClick={() => onCompactChange(false)}>
          Expand header
        </button>
        <button type="button" onClick={() => onDirtyChange(true, '12 selected documents')}>
          Select documents
        </button>
      </div>
    );
  }
}));

const AddProjectItemDialog =
  require('../../../client/src/features/projects/components/AddProjectItemDialog').default;
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');
const {
  nextItemDialogTab,
  itemDialogModalSizing,
  itemDialogHeaderClassName
} = require('../../../client/src/features/projects/utils/itemDialogLayout');

/**
 * Kinds as `_config` sends them. With no `hideUnavailable`, the dialog shows
 * every tab: Upload, Text, Web page, iHub page (disabled), iFinder document,
 * then the disabled `ifinder-query` and cloud tabs.
 */
const KINDS = [
  { id: 'upload', name: { en: 'Upload' } },
  { id: 'url', name: { en: 'Web page' } },
  { id: 'page', name: { en: 'iHub page' }, enabled: false },
  { id: 'ifinder-document', name: { en: 'iFinder document' } }
];
const PROJECT = { id: 'prj_1', items: [], usage: { items: 3, bytes: 0 } };
const CONFIG = { limits: { maxFiles: 10 } };

function renderDialog(props = {}) {
  const onClose = jest.fn();
  const utils = render(
    <AddProjectItemDialog
      isOpen
      onClose={onClose}
      projectId="prj_1"
      kinds={KINDS}
      config={CONFIG}
      onAdded={jest.fn()}
      api={{}}
      project={PROJECT}
      {...props}
    />
  );
  return { ...utils, onClose };
}

const tab = name => screen.getByRole('tab', { name });
const tabsInTabOrder = () =>
  screen.getAllByRole('tab').filter(candidate => candidate.getAttribute('tabindex') === '0');
/** The dialog panel (`role="dialog"`) that the Modal sizes. */
const dialogPanel = () => screen.getByRole('dialog', { name: 'Add item' });
/** The overlay around the panel, which carries the padding classes. */
const overlay = () => dialogPanel().parentElement;

beforeEach(() => {
  mockWideTabId = null;
});

afterEach(() => {
  expect(getOpenOverlayCount()).toBe(0);
});

describe('Add item dialog: kind tabs as an ARIA tab list', () => {
  test('Given the add dialog, when focus is on a tab and → is pressed, then the next enabled tab is selected and focused, and only one tab is in the Tab order', () => {
    const { unmount } = renderDialog();
    expect(tabsInTabOrder()).toEqual([tab('Upload')]);
    tab('Upload').focus();
    fireEvent.keyDown(tab('Upload'), { key: 'ArrowRight' });
    expect(tab('Text')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Text')).toHaveFocus();
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'false');
    expect(tabsInTabOrder()).toEqual([tab('Text')]);
    expect(screen.getByTestId('tab-body')).toHaveAttribute('data-tab', 'text');
    unmount();
  });

  test('Given the Web page tab, when → is pressed, then the disabled iHub page tab is skipped', () => {
    const { unmount } = renderDialog({ initialTab: 'url' });
    tab('Web page').focus();
    fireEvent.keyDown(tab('Web page'), { key: 'ArrowRight' });
    expect(tab('iFinder document')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iFinder document')).toHaveFocus();
    expect(tab('iHub page')).toHaveAttribute('aria-selected', 'false');
    unmount();
  });

  test('Given the first tab, when ← is pressed, then focus wraps to the last enabled tab; Home and End go to the first and last enabled tab', () => {
    const { unmount } = renderDialog();
    tab('Upload').focus();
    fireEvent.keyDown(tab('Upload'), { key: 'ArrowLeft' });
    // The disabled iFinder search and cloud tabs at the end are skipped.
    expect(tab('iFinder document')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iFinder document')).toHaveFocus();

    fireEvent.keyDown(tab('iFinder document'), { key: 'ArrowRight' });
    expect(tab('Upload')).toHaveFocus();

    fireEvent.keyDown(tab('Upload'), { key: 'End' });
    expect(tab('iFinder document')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iFinder document')).toHaveFocus();

    fireEvent.keyDown(tab('iFinder document'), { key: 'Home' });
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Upload')).toHaveFocus();
    expect(tabsInTabOrder()).toHaveLength(1);
    unmount();
  });

  test('Given a tab, when an arrow key is pressed with a modifier, then the browser keeps it', () => {
    const { unmount } = renderDialog();
    tab('Upload').focus();
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      const notPrevented = fireEvent.keyDown(tab('Upload'), {
        key: 'ArrowRight',
        [modifier]: true
      });
      expect(notPrevented).toBe(true);
    }
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'true');
    unmount();
  });

  test('Given the selected tab, then it controls one tabpanel, which is labelled by that tab', () => {
    const { unmount } = renderDialog({ initialTab: 'url' });
    const panel = screen.getByRole('tabpanel', { name: 'Web page' });
    expect(tab('Web page')).toHaveAttribute('aria-controls', panel.id);
    expect(tab('Upload')).not.toHaveAttribute('aria-controls');
    expect(within(panel).getByTestId('tab-body')).toHaveAttribute('data-tab', 'url');
    unmount();
  });

  test('Given a disabled tab, when it is clicked, then it is still selected as before (its form explains why)', () => {
    const { unmount } = renderDialog();
    fireEvent.click(tab('iHub page'));
    expect(tab('iHub page')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iHub page')).toHaveAttribute('aria-disabled', 'true');
    unmount();
  });
});

describe('Add item dialog: initialTab', () => {
  test('Given initialTab, then that tab opens selected', () => {
    const { unmount } = renderDialog({ initialTab: 'url' });
    expect(tab('Web page')).toHaveAttribute('aria-selected', 'true');
    expect(tabsInTabOrder()).toEqual([tab('Web page')]);
    expect(screen.getByTestId('tab-body')).toHaveAttribute('data-tab', 'url');
    unmount();
  });

  test('Given an initialTab the dialog does not offer, then the first usable tab opens', () => {
    const { unmount } = renderDialog({ initialTab: 'no-such-tab' });
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'true');
    unmount();
  });
});

describe('Add item dialog: size per tab', () => {
  test('Given a tab that declares wide, then the Modal receives the wide classes; other tabs keep today’s classes', () => {
    mockWideTabId = 'url';
    const { unmount } = renderDialog({ initialTab: 'url' });
    expect(dialogPanel()).toHaveClass(
      'max-w-6xl',
      'max-h-[88vh]',
      'h-[88vh]',
      'max-sm:h-full',
      'max-sm:max-h-none',
      'max-sm:rounded-none'
    );
    expect(dialogPanel()).not.toHaveClass('max-w-3xl');
    expect(overlay()).toHaveClass('p-0', 'sm:p-4');
    // The tab panel fills the fixed height so the tab can scroll inside.
    expect(screen.getByRole('tabpanel')).toHaveClass('flex-1');

    fireEvent.click(tab('Upload'));
    expect(dialogPanel()).toHaveClass('max-w-3xl', 'max-h-[90vh]');
    expect(dialogPanel()).not.toHaveClass('max-w-6xl', 'h-[88vh]', 'max-sm:h-full');
    expect(overlay()).toHaveClass('p-4');
    expect(overlay()).not.toHaveClass('p-0');
    expect(screen.getByRole('tabpanel')).not.toHaveClass('flex-1');
    unmount();
  });

  test('Given no wide tab, then the dialog keeps today’s size', () => {
    const { unmount } = renderDialog();
    expect(dialogPanel()).toHaveClass('max-w-3xl', 'max-h-[90vh]');
    expect(overlay()).toHaveClass('p-4');
    unmount();
  });

  test('itemDialogModalSizing sets only the width for an ordinary tab', () => {
    expect(itemDialogModalSizing({ id: 'url' })).toEqual({ maxWidthClassName: 'max-w-3xl' });
    expect(itemDialogModalSizing(null)).toEqual({ maxWidthClassName: 'max-w-3xl' });
    expect(itemDialogModalSizing({ id: 'ifinder', wide: true })).toEqual({
      maxWidthClassName: 'max-w-6xl',
      maxHeightClassName: 'max-h-[88vh] h-[88vh]',
      overlayPaddingClassName: 'p-0 sm:p-4',
      panelClassName: 'max-sm:h-full max-sm:max-h-none max-sm:rounded-none'
    });
  });
});

describe('Add item dialog: compact header', () => {
  test('Given the active tab calls onCompactChange(true), then the header collapses to one 44 px row and the usage bar moves to the foot', () => {
    const { unmount } = renderDialog();
    const header = screen.getByTestId('add-item-header');
    expect(header).toHaveAttribute('data-compact', 'false');
    expect(within(header).getByTestId('project-usage')).toBeInTheDocument();
    expect(screen.queryByTestId('add-item-footer-usage')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse header' }));
    expect(header).toHaveAttribute('data-compact', 'true');
    expect(header).toHaveClass('h-11');
    expect(within(header).queryByTestId('project-usage')).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId('add-item-footer-usage')).getByTestId('project-usage')
    ).toHaveTextContent('3 of 10');
    // Title and tabs stay in the row.
    expect(within(header).getByRole('heading', { name: 'Add item' })).toHaveClass('truncate');
    expect(within(header).getByRole('tablist')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand header' }));
    expect(header).toHaveAttribute('data-compact', 'false');
    expect(within(header).getByTestId('project-usage')).toBeInTheDocument();
    unmount();
  });

  test('Given a collapsed header, when another tab is chosen, then the header expands again', () => {
    const { unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse header' }));
    expect(screen.getByTestId('add-item-header')).toHaveAttribute('data-compact', 'true');
    tab('Upload').focus();
    fireEvent.keyDown(tab('Upload'), { key: 'ArrowRight' });
    expect(screen.getByTestId('add-item-header')).toHaveAttribute('data-compact', 'false');
    unmount();
  });

  test('Given prefers-reduced-motion, then the header has no transition', () => {
    for (const compact of [false, true]) {
      const classes = itemDialogHeaderClassName(compact).split(' ');
      expect(classes).toContain('motion-reduce:transition-none');
      // Every transition class is limited to motion-safe.
      expect(classes.filter(name => name.includes('transition'))).toEqual([
        'motion-safe:transition-[padding]',
        'motion-reduce:transition-none'
      ]);
    }
    // Expanded is today's header.
    expect(itemDialogHeaderClassName(false)).toMatch(/^px-6 pt-5 pb-3 border-b/);
  });
});

describe('Add item dialog: unsaved input of the active tab', () => {
  test('Given the active tab reports isDirty with a title, when Escape is pressed, then the dialog asks before discarding, naming that title', async () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select documents' }));
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    const question = screen.getByRole('alertdialog', { name: 'Discard changes?' });
    expect(question).toHaveAccessibleDescription(
      'What you entered in "12 selected documents" will be lost.'
    );
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('Given a clean tab, when Escape is pressed, then the dialog closes at once', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    unmount();
  });

  test('Given a dirty tab, when another tab is chosen, then the dialog is clean again', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select documents' }));
    fireEvent.click(tab('Web page'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe('nextItemDialogTab', () => {
  const TABS = [
    { id: 'a', enabled: false },
    { id: 'b', enabled: true },
    { id: 'c', enabled: false },
    { id: 'd', enabled: true },
    { id: 'e', enabled: false }
  ];

  test.each([
    ['b', 'ArrowRight', 'd'],
    ['d', 'ArrowRight', 'b'],
    ['b', 'ArrowLeft', 'd'],
    ['d', 'ArrowLeft', 'b'],
    ['d', 'Home', 'b'],
    ['b', 'End', 'd'],
    // A disabled current tab (clicked) moves to its nearest enabled neighbour.
    ['c', 'ArrowRight', 'd'],
    ['c', 'ArrowLeft', 'b'],
    ['a', 'ArrowLeft', 'd']
  ])('from %s, %s goes to %s', (from, key, to) => {
    expect(nextItemDialogTab(TABS, from, key)).toBe(to);
  });

  test('other keys and a list without an enabled tab move nowhere', () => {
    expect(nextItemDialogTab(TABS, 'b', 'ArrowDown')).toBeNull();
    expect(nextItemDialogTab(TABS, 'b', 'Enter')).toBeNull();
    expect(nextItemDialogTab([{ id: 'x', enabled: false }], 'x', 'ArrowRight')).toBeNull();
    expect(nextItemDialogTab([], null, 'Home')).toBeNull();
  });

  test('the only enabled tab stays where it is', () => {
    expect(nextItemDialogTab([{ id: 'x', enabled: true }], 'x', 'ArrowRight')).toBe('x');
  });
});
