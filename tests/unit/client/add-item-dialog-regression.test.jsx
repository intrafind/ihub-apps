// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression watch for the existing tabs of the project "Add item" dialog
 * after the S6b groundwork (plan 5.2 S6b PR 1, 6.9 "the other add-dialog tabs
 * (sizing, focus)"; frontend concept F1 DoD "no visual change to other tabs
 * except focus behaviour").
 *
 * Unlike add-item-dialog-tabs.test.jsx, the real forms render here (Upload,
 * Text, Web page, iFinder document), and the elements get a layout box so the
 * focus trap of the shared Modal sees them, as in a browser:
 *   - the Modal, the overlay, the header and the tab buttons carry exactly the
 *     classes they had on origin/main for every ordinary tab;
 *   - each tab's form sits in the one tab panel, submits and cancels as before;
 *   - focus on open lands on the selected tab, Tab from the tab list goes into
 *     the panel, and Shift+Tab never leaves the dialog.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

const AddProjectItemDialog =
  require('../../../client/src/features/projects/components/AddProjectItemDialog').default;
const { getOpenOverlayCount } = require('../../../client/src/shared/hooks/useOverlayStack');

// jsdom has no layout: every element has no size and no offsetParent, which
// the focus trap reads as "not rendered". Give elements a box, as a browser
// would, so the trap sees the dialog's controls (as in shared-drawer.test.jsx).
const layoutProps = ['offsetWidth', 'offsetHeight', 'offsetParent'];
const originals = {};
beforeAll(() => {
  for (const prop of layoutProps) {
    originals[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
  }
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 100
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 20
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return this.parentNode;
    }
  });
});
afterAll(() => {
  for (const prop of layoutProps) {
    if (originals[prop]) Object.defineProperty(HTMLElement.prototype, prop, originals[prop]);
  }
});

/** Every kind the existing tabs cover, as `_config` sends them. */
const KINDS = [
  { id: 'upload', name: { en: 'Upload' } },
  { id: 'text', name: { en: 'Text' } },
  { id: 'url', name: { en: 'Web page' } },
  { id: 'ifinder-document', name: { en: 'iFinder document' } }
];
const PROJECT = { id: 'prj_1', items: [], usage: { items: 3, bytes: 0 } };
const CONFIG = {
  limits: { maxFiles: 10 },
  upload: { available: true, accept: ['.pdf'], summary: 'PDF' }
};

/**
 * Class lists exactly as origin/main renders them (commit fe8ed1a91) for an
 * ordinary tab. Compared as sets: the order of the class names does not matter.
 */
const MAIN_CLASSES = {
  panel:
    'relative bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-h-[90vh] overflow-hidden flex flex-col max-w-3xl',
  overlay:
    'fixed inset-0 bg-gray-600/50 overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4',
  header: 'px-6 pt-5 pb-3 border-b border-gray-200 dark:border-gray-700',
  title: 'text-lg font-medium text-gray-900 dark:text-gray-100',
  tablist: 'mt-3 flex flex-wrap gap-1',
  selectedTab:
    'inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md bg-indigo-600 text-white',
  otherTab:
    'inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
};

/** The class names of an element, as a sorted list without blanks. */
const classesOf = element => element.className.split(/\s+/).filter(Boolean).sort();
/** A class string as a sorted list. */
const classList = value => value.split(/\s+/).filter(Boolean).sort();

function makeApi() {
  return {
    addItem: jest.fn().mockResolvedValue({ id: 'itm_new', kind: 'text', status: 'ready' }),
    uploadItem: jest.fn().mockResolvedValue({ id: 'itm_up', status: 'pending' }),
    checkUrl: jest.fn().mockResolvedValue({ ok: true }),
    previewUrl: jest.fn(),
    crawlUrl: jest.fn(),
    searchIFinder: jest.fn().mockResolvedValue({ results: [] }),
    fetchIFinderProfiles: jest.fn().mockResolvedValue({ profiles: [], fixed: false }),
    fetchPages: jest.fn().mockResolvedValue([]),
    errorMessage: error => error.message
  };
}

function renderDialog(props = {}) {
  const onClose = jest.fn();
  const onAdded = jest.fn();
  const api = props.api || makeApi();
  const utils = render(
    <>
      <button type="button">Page behind the dialog</button>
      <AddProjectItemDialog
        isOpen
        onClose={onClose}
        projectId="prj_1"
        kinds={KINDS}
        config={CONFIG}
        onAdded={onAdded}
        api={api}
        project={PROJECT}
        {...props}
      />
    </>
  );
  return { ...utils, onClose, onAdded, api };
}

const dialog = () => screen.getByRole('dialog', { name: 'Add item' });
const tab = name => within(dialog()).getByRole('tab', { name });
const panel = () => within(dialog()).getByRole('tabpanel');

afterEach(() => {
  expect(getOpenOverlayCount()).toBe(0);
});

describe('Add item dialog regression: sizes of the existing tabs', () => {
  test.each(['Upload', 'Text', 'Web page', 'iFinder document'])(
    'Given the %s tab, then the Modal, overlay, header and tab buttons carry exactly the classes of origin/main',
    name => {
      const { unmount } = renderDialog();
      fireEvent.click(tab(name));
      expect(tab(name)).toHaveAttribute('aria-selected', 'true');

      expect(classesOf(dialog())).toEqual(classList(MAIN_CLASSES.panel));
      expect(classesOf(dialog().parentElement)).toEqual(classList(MAIN_CLASSES.overlay));
      // The header gained only reduced-motion-safe transition classes.
      const header = screen.getByTestId('add-item-header');
      const extra = classesOf(header).filter(
        value => !classList(MAIN_CLASSES.header).includes(value)
      );
      expect(classList(MAIN_CLASSES.header).every(value => header.classList.contains(value))).toBe(
        true
      );
      expect(extra.every(value => value.startsWith('motion-'))).toBe(true);
      expect(classesOf(within(header).getByRole('heading', { name: 'Add item' }))).toEqual(
        classList(MAIN_CLASSES.title)
      );
      expect(classesOf(within(header).getByRole('tablist'))).toEqual(
        classList(MAIN_CLASSES.tablist)
      );
      for (const candidate of within(header).getAllByRole('tab')) {
        const expected =
          candidate.getAttribute('aria-selected') === 'true'
            ? MAIN_CLASSES.selectedTab
            : MAIN_CLASSES.otherTab;
        // A disabled tab (the iHub page, iFinder search and cloud kinds this
        // config does not offer) is dimmed, as on origin/main.
        const dimmed = candidate.getAttribute('aria-disabled') === 'true' ? ' opacity-50' : '';
        expect(classesOf(candidate)).toEqual(classList(expected + dimmed));
      }
      // The usage bar stays in the header, as before.
      expect(within(header).getByTestId('project-usage')).toHaveTextContent('3 of 10');
      expect(screen.queryByTestId('add-item-footer-usage')).not.toBeInTheDocument();
      unmount();
    }
  );
});

describe('Add item dialog regression: the forms behind the existing tabs', () => {
  test('Given each existing tab, then its form renders inside the one tab panel', async () => {
    const { unmount, api } = renderDialog();
    expect(within(panel()).getByLabelText('File')).toBeInTheDocument();

    fireEvent.click(tab('Text'));
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(within(panel()).getByRole('textbox', { name: 'Text' })).toBeInTheDocument();

    fireEvent.click(tab('Web page'));
    expect(within(panel()).getByLabelText('URL')).toBeInTheDocument();

    fireEvent.click(tab('iFinder document'));
    await waitFor(() => expect(api.fetchIFinderProfiles).toHaveBeenCalled());
    expect(within(panel()).getByRole('button', { name: 'Add' })).toBeInTheDocument();
    unmount();
  });

  test('Given the Text tab, when text is entered and Add is pressed, then the item is added and the dialog closes as before', async () => {
    const { unmount, api, onAdded, onClose } = renderDialog();
    fireEvent.click(tab('Text'));
    fireEvent.change(within(panel()).getByRole('textbox', { name: 'Text' }), {
      target: { value: 'Vacation is 30 days.' }
    });
    fireEvent.change(within(panel()).getByLabelText('Name'), { target: { value: 'Vacation' } });
    await act(async () => {
      fireEvent.click(within(panel()).getByRole('button', { name: 'Add' }));
    });
    expect(api.addItem).toHaveBeenCalledWith(
      'prj_1',
      expect.objectContaining({ text: 'Vacation is 30 days.', name: 'Vacation' })
    );
    expect(onAdded).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  test.each(['Upload', 'Text', 'Web page', 'iFinder document'])(
    'Given the %s tab, when Cancel is pressed, then the dialog closes',
    name => {
      const { unmount, onClose } = renderDialog();
      fireEvent.click(tab(name));
      fireEvent.click(within(panel()).getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
    }
  );

  test('Given text typed into an existing tab, when Escape is pressed, then the dialog closes at once as before (no tab reports unsaved input yet)', () => {
    const { unmount, onClose } = renderDialog();
    fireEvent.click(tab('Text'));
    fireEvent.change(within(panel()).getByRole('textbox', { name: 'Text' }), {
      target: { value: 'Draft' }
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    unmount();
  });

  test('Given a backdrop click on a clean dialog, then it closes as before', () => {
    const { unmount, onClose } = renderDialog();
    fireEvent.click(dialog().previousElementSibling);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });
});

describe('Add item dialog regression: focus', () => {
  test('Given the dialog opens, then focus is on the selected tab', () => {
    const { unmount } = renderDialog();
    expect(tab('Upload')).toHaveFocus();
    unmount();
  });

  // DEFECT: the Modal's focus trap moves focus to the first `button:not([disabled])`
  // in the dialog, and a tab button with tabindex="-1" still matches it
  // (useFocusTrap.js FOCUSABLE_SELECTOR). With `initialTab` the first tab in
  // the list is not the selected one, so focus lands on a tab that is out of
  // the Tab order. AddProjectItemDialog.jsx:275 passes no initialFocusRef to
  // the Modal; useFocusTrap.js:14 and :155 pick the first matching button.
  test.failing(
    'Given initialTab, when the dialog opens, then focus is on that selected tab',
    () => {
      const { unmount } = renderDialog({ initialTab: 'url' });
      expect(tab('Web page')).toHaveAttribute('aria-selected', 'true');
      expect(tab('Web page')).toHaveFocus();
      unmount();
    }
  );

  test('Given focus on the selected tab, when Tab is pressed, then focus skips the other tabs and goes into the tab panel', async () => {
    const user = userEvent.setup();
    const { unmount } = renderDialog();
    fireEvent.click(tab('Text'));
    tab('Text').focus();
    await user.tab();
    expect(within(panel()).getByRole('textbox', { name: 'Text' })).toHaveFocus();
    unmount();
  });

  test('Given the first tab selected, when Shift+Tab is pressed on it, then focus wraps to the last control of the dialog', async () => {
    const user = userEvent.setup();
    const { unmount } = renderDialog();
    expect(tab('Upload')).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog()).toContainElement(document.activeElement);
    unmount();
  });

  // DEFECT: after → moved the selection to "Text", the Modal's focus trap
  // still counts the "Upload" tab (tabindex="-1") as the first focusable
  // element, so Shift+Tab on "Text" is not wrapped and the browser moves
  // focus out of the modal to the page behind it (WCAG 2.4.3, aria-modal).
  // useFocusTrap.js:12-19 (selector), AddProjectItemDialog.jsx:322 (roving tabindex).
  test.failing(
    'Given → moved to the Text tab, when Shift+Tab is pressed, then focus stays inside the dialog',
    async () => {
      const user = userEvent.setup();
      const { unmount } = renderDialog();
      tab('Upload').focus();
      fireEvent.keyDown(tab('Upload'), { key: 'ArrowRight' });
      expect(tab('Text')).toHaveFocus();
      await user.tab({ shift: true });
      expect(dialog()).toContainElement(document.activeElement);
      expect(screen.getByRole('button', { name: 'Page behind the dialog' })).not.toHaveFocus();
      unmount();
    }
  );
});
