// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The groundwork of the project "Add item" dialog for the iFinder browser
 * (slice S6b, PR 1; frontend concept F1):
 *   - the kind tabs follow the WAI-ARIA tabs pattern (roving tabindex,
 *     ←/→/Home/End over every tab, disabled ones included, one tabpanel
 *     labelled by the tab);
 *   - `initialTab` opens the dialog on a given tab;
 *   - a usable tab that declares `wide` gets the wide sheet, the others keep
 *     today's size; a tab that declares `ownsUsage` hides the dialog's usage bar;
 *   - a tab can collapse the header (`onCompactChange`), arm the discard
 *     question (`onDirtyChange`), report work in progress (`onBusyChange`)
 *     and close through the dirty guard (`requestClose`).
 *
 * Decision (coordinator, 2026-12-03): APG tabs pattern — disabled tabs stay in
 * the arrow-key walk; supersedes frontend.md F1's "next enabled tab".
 *
 * The forms behind the tabs are replaced by a stub that shows which tab is
 * active and calls the layout callbacks; their own behaviour is covered
 * in project-item-pickers.test.jsx and project-page.test.jsx.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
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

/**
 * Static flags the next render adds to tabs, by tab id (`{ url: { wide: true } }`);
 * none by default.
 */
let mockTabFlags = {};
jest.mock('../../../client/src/features/projects/utils/projectItems', () => {
  const actual = jest.requireActual('../../../client/src/features/projects/utils/projectItems');
  return {
    ...actual,
    buildItemDialogTabs: (...args) =>
      actual.buildItemDialogTabs(...args).map(tab => ({ ...tab, ...mockTabFlags[tab.id] }))
  };
});

jest.mock('../../../client/src/features/projects/components/item-dialog/ItemFormBody', () => ({
  __esModule: true,
  default: function ItemFormBodyStub({
    tab,
    onCompactChange,
    onDirtyChange,
    onBusyChange,
    requestClose
  }) {
    return (
      <div data-testid="tab-body" data-tab={tab.id}>
        <button type="button" onClick={() => onCompactChange(true)}>
          Collapse header
        </button>
        <button type="button" onClick={() => onCompactChange(false)}>
          Expand header
        </button>
        <button
          type="button"
          onClick={() => onDirtyChange(true, { title: '12 selected documents' })}
        >
          Select documents
        </button>
        <button
          type="button"
          onClick={() => onDirtyChange(true, { message: 'Discard 12 selected documents?' })}
        >
          Select with message
        </button>
        <button type="button" onClick={() => onBusyChange(true)}>
          Start adding
        </button>
        <button type="button" onClick={requestClose}>
          Cancel
        </button>
      </div>
    );
  }
}));

// The iFinder browser's tab (S6c) is its own lazy chunk; here a stub stands for it.
jest.mock('../../../client/src/features/projects/components/item-dialog/IFinderItemTab', () => ({
  __esModule: true,
  default: function IFinderItemTabStub() {
    return <div data-testid="tab-body" data-tab="ifinder" />;
  }
}));

const AddProjectItemDialog =
  require('../../../client/src/features/projects/components/AddProjectItemDialog').default;
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');
const {
  nextItemDialogTab,
  itemDialogModalSizing,
  itemDialogHeaderClassName,
  itemDialogTabOwnsUsage
} = require('../../../client/src/features/projects/utils/itemDialogLayout');

/**
 * Kinds as `_config` sends them. With no `hideUnavailable`, the dialog shows
 * every tab: Upload, Text, Web page, iHub page (disabled), iFinder (the
 * browser's tab, S6c), then the disabled cloud tabs.
 */
const KINDS = [
  { id: 'upload', name: { en: 'Upload' } },
  { id: 'url', name: { en: 'Web page' } },
  { id: 'page', name: { en: 'iHub page' }, enabled: false },
  { id: 'ifinder-document', name: { en: 'iFinder document' } }
];
const PROJECT = { id: 'prj_1', items: [], usage: { items: 3, weight: 3, bytes: 0 } };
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
  mockTabFlags = {};
});

afterEach(() => {
  expect(getOpenOverlayCount()).toBe(0);
});

describe('Add item dialog: kind tabs as an ARIA tab list', () => {
  test('Given the add dialog, when focus is on a tab and → is pressed, then the next tab is selected and focused, and only one tab is in the Tab order', () => {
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

  // Decision (coordinator, 2026-12-03): APG tabs pattern — disabled tabs stay
  // in the arrow-key walk, so a keyboard user reaches the notice that says why
  // a kind cannot be used, as a mouse user does by clicking the tab.
  test('Given the Web page tab, when → is pressed, then the disabled iHub page tab is selected and focused, keeps aria-disabled, and its panel is a Tab stop', () => {
    const { unmount } = renderDialog({ initialTab: 'url' });
    expect(screen.getByRole('tabpanel')).not.toHaveAttribute('tabindex');
    tab('Web page').focus();
    fireEvent.keyDown(tab('Web page'), { key: 'ArrowRight' });
    expect(tab('iHub page')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iHub page')).toHaveAttribute('aria-disabled', 'true');
    expect(tab('iHub page')).toHaveFocus();
    expect(tabsInTabOrder()).toEqual([tab('iHub page')]);
    // The panel shows the disabled tab's notice and holds nothing to focus:
    // the panel itself takes the Tab stop.
    expect(screen.getByRole('tabpanel', { name: 'iHub page' })).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(tab('iHub page'), { key: 'ArrowRight' });
    expect(tab('iFinder')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iFinder')).toHaveFocus();
    expect(screen.getByRole('tabpanel')).not.toHaveAttribute('tabindex');
    unmount();
  });

  test('Given the first tab, when ← is pressed, then focus wraps to the last tab; Home and End go to the first and last tab', () => {
    const { unmount } = renderDialog();
    const lastTab = () => screen.getAllByRole('tab').at(-1);
    tab('Upload').focus();
    fireEvent.keyDown(tab('Upload'), { key: 'ArrowLeft' });
    // The last tab is a disabled cloud tab: it is a stop like any other.
    expect(lastTab()).toHaveAttribute('aria-disabled', 'true');
    expect(lastTab()).toHaveAttribute('aria-selected', 'true');
    expect(lastTab()).toHaveFocus();

    fireEvent.keyDown(lastTab(), { key: 'ArrowRight' });
    expect(tab('Upload')).toHaveFocus();

    fireEvent.keyDown(tab('Upload'), { key: 'End' });
    expect(lastTab()).toHaveAttribute('aria-selected', 'true');
    expect(lastTab()).toHaveFocus();

    fireEvent.keyDown(lastTab(), { key: 'Home' });
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Upload')).toHaveFocus();
    expect(tabsInTabOrder()).toHaveLength(1);
    unmount();
  });

  test('Given focus on a tab other than the selected one, when → is pressed, then the walk starts from the focused tab', () => {
    const { unmount } = renderDialog();
    expect(tab('Upload')).toHaveAttribute('aria-selected', 'true');
    tab('Web page').focus();
    fireEvent.keyDown(tab('Web page'), { key: 'ArrowRight' });
    expect(tab('iHub page')).toHaveAttribute('aria-selected', 'true');
    expect(tab('iHub page')).toHaveFocus();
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
    mockTabFlags = { url: { wide: true } };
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

  test('Given a disabled tab that declares wide, then the dialog keeps today’s size (the tab shows only its notice)', () => {
    mockTabFlags = { page: { wide: true } };
    const { unmount } = renderDialog({ initialTab: 'page' });
    expect(tab('iHub page')).toHaveAttribute('aria-selected', 'true');
    expect(dialogPanel()).toHaveClass('max-w-3xl', 'max-h-[90vh]');
    expect(dialogPanel()).not.toHaveClass('max-w-6xl', 'h-[88vh]');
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
    expect(itemDialogModalSizing({ id: 'ifinder', wide: true, enabled: false })).toEqual({
      maxWidthClassName: 'max-w-3xl'
    });
  });
});

describe('Add item dialog: compact header', () => {
  // Decision (coordinator, 2026-12-03): compact mode collapses only title and
  // tabs; the dialog no longer keeps a usage strip at its foot. A tab that
  // shows the usage itself declares `ownsUsage`.
  test('Given the active tab calls onCompactChange(true), then the title and tabs collapse to one 44 px row and the usage bar stays visible under it', () => {
    const { unmount } = renderDialog();
    const header = screen.getByTestId('add-item-header');
    expect(header).toHaveAttribute('data-compact', 'false');
    expect(within(header).getByTestId('project-usage')).toBeInTheDocument();
    expect(screen.queryByTestId('add-item-compact-usage')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse header' }));
    expect(header).toHaveAttribute('data-compact', 'true');
    expect(header).toHaveClass('h-11');
    expect(within(header).queryByTestId('project-usage')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('project-usage')).toHaveLength(1);
    expect(
      within(screen.getByTestId('add-item-compact-usage')).getByTestId('project-usage')
    ).toHaveTextContent('3 of 10');
    // Nothing of the usage sits at the foot of the dialog any more.
    expect(screen.getByTestId('add-item-compact-usage').nextElementSibling).toHaveAttribute(
      'role',
      'tabpanel'
    );
    // Title and tabs stay in the row.
    expect(within(header).getByRole('heading', { name: 'Add item' })).toHaveClass('truncate');
    expect(within(header).getByRole('tablist')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand header' }));
    expect(header).toHaveAttribute('data-compact', 'false');
    expect(within(header).getByTestId('project-usage')).toBeInTheDocument();
    unmount();
  });

  test('Given a tab that declares ownsUsage, then the dialog shows no usage bar of its own, expanded or compact; other tabs keep it', () => {
    mockTabFlags = { url: { ownsUsage: true } };
    const { unmount } = renderDialog({ initialTab: 'url' });
    expect(screen.queryByTestId('project-usage')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse header' }));
    expect(screen.queryByTestId('project-usage')).not.toBeInTheDocument();
    expect(screen.queryByTestId('add-item-compact-usage')).not.toBeInTheDocument();

    fireEvent.click(tab('Upload'));
    expect(
      within(screen.getByTestId('add-item-header')).getByTestId('project-usage')
    ).toBeInTheDocument();
    unmount();
  });

  test('itemDialogTabOwnsUsage is true only for a usable tab that declares it', () => {
    expect(itemDialogTabOwnsUsage({ id: 'ifinder', ownsUsage: true, enabled: true })).toBe(true);
    expect(itemDialogTabOwnsUsage({ id: 'ifinder', ownsUsage: true })).toBe(true);
    expect(itemDialogTabOwnsUsage({ id: 'ifinder', ownsUsage: true, enabled: false })).toBe(false);
    expect(itemDialogTabOwnsUsage({ id: 'url', enabled: true })).toBe(false);
    expect(itemDialogTabOwnsUsage(null)).toBe(false);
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
    fireEvent.keyDown(window, { key: 'Escape' });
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

  test('Given the active tab reports isDirty with a message, when Escape is pressed, then the question says that message instead of the default sentence, as text', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select with message' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    const question = screen.getByRole('alertdialog', { name: 'Discard changes?' });
    expect(question).toHaveAccessibleDescription('Discard 12 selected documents?');
    expect(within(question).queryByText(/will be lost/)).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    unmount();
  });

  test('Given a dirty tab, when its Cancel calls requestClose, then the dialog asks first; Keep editing keeps it open', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select documents' }));
    fireEvent.click(within(screen.getByTestId('tab-body')).getByRole('button', { name: 'Cancel' }));
    const question = screen.getByRole('alertdialog', { name: 'Discard changes?' });
    fireEvent.click(within(question).getByRole('button', { name: 'Keep editing' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Add item' })).toBeInTheDocument();
    unmount();
  });

  test('Given a clean tab, when its Cancel calls requestClose, then the dialog closes at once', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(within(screen.getByTestId('tab-body')).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    unmount();
  });

  test('Given a dirty tab that is busy adding, when Escape or its Cancel is pressed, then nothing closes and no discard question appears', () => {
    const { onClose, unmount } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Select documents' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start adding' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(within(screen.getByTestId('tab-body')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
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
  // Decision (coordinator, 2026-12-03): APG tabs pattern — every tab is a
  // stop of the arrow keys, disabled ones included.
  const TABS = [
    { id: 'a', enabled: false },
    { id: 'b', enabled: true },
    { id: 'c', enabled: false },
    { id: 'd', enabled: true },
    { id: 'e', enabled: false }
  ];

  test.each([
    ['b', 'ArrowRight', 'c'],
    ['c', 'ArrowRight', 'd'],
    ['d', 'ArrowLeft', 'c'],
    ['b', 'ArrowLeft', 'a'],
    // Wrap-around at either end.
    ['e', 'ArrowRight', 'a'],
    ['a', 'ArrowLeft', 'e'],
    ['d', 'Home', 'a'],
    ['b', 'End', 'e'],
    // A current id that is not among the tabs starts outside the list.
    ['gone', 'ArrowRight', 'a'],
    ['gone', 'ArrowLeft', 'e'],
    [null, 'ArrowRight', 'a'],
    [undefined, 'ArrowLeft', 'e']
  ])('from %s, %s goes to %s', (from, key, to) => {
    expect(nextItemDialogTab(TABS, from, key)).toBe(to);
  });

  test('other keys and an empty list move nowhere', () => {
    expect(nextItemDialogTab(TABS, 'b', 'ArrowDown')).toBeNull();
    expect(nextItemDialogTab(TABS, 'b', 'Enter')).toBeNull();
    expect(nextItemDialogTab([], null, 'Home')).toBeNull();
    expect(nextItemDialogTab(null, null, 'ArrowRight')).toBeNull();
  });

  test('the only tab stays where it is, enabled or not', () => {
    expect(nextItemDialogTab([{ id: 'x', enabled: true }], 'x', 'ArrowRight')).toBe('x');
    expect(nextItemDialogTab([{ id: 'x', enabled: false }], 'x', 'ArrowLeft')).toBe('x');
  });
});
