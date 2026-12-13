// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser's layout and what its controls say (frontend.md 1.2, 1.13;
 * accessibility review B3, B5, SF1, SF4, SF5, SF6, SF8, SF9, SF13, SF14; code
 * review S12, N4, N5):
 *
 * - below lg (1023 px) the preview covers the browser and everything under it
 *   is inert; the rail folds into "Filters (n)", whose panel follows it;
 * - the facet panel is mounted once, in the rail or behind "Filters (n)";
 * - at 400 % zoom the browser scrolls as one page and the list keeps a floor;
 * - a row and the preview say the file type in text;
 * - Select in the preview keeps its label and says its state with
 *   `aria-pressed`, and a full project gives its reason next to it;
 * - the sort shows the server's default (newest first for a browse);
 * - touch targets, contrast and dark mode classes.
 *
 * `useMediaQuery` is false in jsdom (the wide layout); the narrow tests mock
 * `window.matchMedia` for `(max-width: 1023px)`.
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
const queryField = () => screen.getByRole('searchbox', { name: 'Search documents in iFinder' });

async function search(query) {
  fireEvent.change(queryField(), { target: { value: query } });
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

const { enT } = require('./helpers/i18nMock');
const {
  PRIMARY_BUTTON_CLASS
} = require('../../../client/src/features/ifinder-browser/components/buttonClasses');
const FileTypeTile =
  require('../../../client/src/features/ifinder-browser/components/FileTypeTile').default;

/** Make `(max-width: 1023px)` match, as on a tablet or a phone. */
function narrowScreen() {
  window.matchMedia = query => ({
    matches: query === '(max-width: 1023px)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  });
}

afterEach(() => {
  delete window.matchMedia;
});

async function openPreviewOfRow(index) {
  act(() => options()[index].focus());
  fireEvent.keyDown(resultList(), { key: 'Enter' });
  await flush();
  return screen
    .getByRole('heading', { level: 3, name: PAGE1.items[index].title })
    .closest('section');
}

describe('below lg the preview covers the browser (S12, SF1)', () => {
  test('Given a narrow screen, when a preview opens, then it is a layer over the browser and the list under it is inert', async () => {
    narrowScreen();
    await renderBrowser();
    await search('rahmenvertrag');
    const preview = await openPreviewOfRow(1);

    expect(preview.parentElement.className).toContain('absolute inset-0');
    expect(resultList().closest('[inert]')).not.toBeNull();
    expect(preview.closest('[inert]')).toBeNull();
  });

  test('Given the layer is open, when it is closed, then nothing is inert and focus is back on the row', async () => {
    narrowScreen();
    await renderBrowser();
    await search('rahmenvertrag');
    await openPreviewOfRow(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    await flush();

    expect(document.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(options()[1]);
  });

  test('Given a wide screen, when a preview opens, then it sits beside the list and nothing is inert', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const preview = await openPreviewOfRow(1);
    expect(preview.parentElement.className).not.toContain('absolute');
    expect(document.querySelector('[inert]')).toBeNull();
  });
});

describe('one facet panel, and "Filters (n)" below lg (N4, SF13)', () => {
  test('Given a wide screen, then each facet value exists once (the panel is mounted once, in the rail)', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Filters \(\d+\)$/ })).toBeNull();
  });

  test('Given a narrow screen, then there is no rail; "Filters (0)" opens the one panel, which it controls and which follows it', async () => {
    narrowScreen();
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.queryAllByRole('checkbox', { name: 'PDF, 64 documents' })).toHaveLength(0);

    const button = screen.getByRole('button', { name: 'Filters (0)' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    expect(panel).not.toBeNull();
    expect(within(panel).getAllByRole('checkbox', { name: 'PDF, 64 documents' })).toHaveLength(1);
    expect(screen.getAllByRole('checkbox', { name: 'PDF, 64 documents' })).toHaveLength(1);
    // Reading order: the button, then its panel, then the results.
    expect(button.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      panel.compareDocumentPosition(options()[0]) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});

describe('400 % zoom (B5)', () => {
  test('Given the browser, then it scrolls as one page and the results row keeps a floor of 12rem', async () => {
    const { container } = await renderBrowser();
    await search('rahmenvertrag');
    expect(container.firstChild.className).toContain('overflow-y-auto');
    expect(resultList().closest('.min-h-48')).not.toBeNull();
  });
});

describe('the file type is text (SF4)', () => {
  test('Given a PDF hit, then its option says "PDF" in text, not only in the hidden tile', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const row = options()[2];
    const spokenText = [...row.querySelectorAll('.sr-only')]
      .map(node => node.textContent)
      .join(' ');
    expect(spokenText).toContain(enT('ifinderBrowser.fileTypes.pdf'));
  });

  test('Given the preview of a Word hit, then its details list a Type row', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const preview = await openPreviewOfRow(1);
    const terms = [...preview.querySelectorAll('dt')].map(node => node.textContent);
    expect(terms).toContain('Type');
    const type = [...preview.querySelectorAll('dt')].find(node => node.textContent === 'Type');
    expect(type.nextElementSibling.textContent).toBe(enT('ifinderBrowser.fileTypes.word'));
  });
});

describe('Select in the preview (SF8)', () => {
  test('Given the preview, when Select is pressed, then its label stays "Select" and aria-pressed turns true', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const preview = await openPreviewOfRow(1);
    const select = within(preview).getByRole('button', { name: 'Select' });
    expect(select.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(select);
    expect(
      within(preview).getByRole('button', { name: 'Select' }).getAttribute('aria-pressed')
    ).toBe('true');
  });

  test('Given a full project, then Select is disabled and described by the reason shown next to it', async () => {
    await renderBrowser({
      destination: { ...PROJECT, room: { used: 200, limit: 200, remaining: 0 } }
    });
    await search('rahmenvertrag');
    const preview = await openPreviewOfRow(1);
    const select = within(preview).getByRole('button', { name: 'Select' });
    expect(select.disabled).toBe(true);
    const reason = document.getElementById(select.getAttribute('aria-describedby'));
    expect(reason.textContent).toBe('The project takes no more documents');
    expect(preview.contains(reason)).toBe(true);
  });
});

describe('the sort shows what the server applies (N5)', () => {
  test('Given a browse without a query and no sort chosen, then the sort shows newest first', async () => {
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('-modificationDate');
  });

  test('Given a query and no sort chosen, then the sort shows relevance', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.getByRole('combobox', { name: 'Sort' }).value).toBe('relevance');
  });
});

describe('touch targets, contrast and dark mode (B3, SF5, SF6, SF9, SF14)', () => {
  test('Given a coarse pointer, then the preview eye, the profile button and the value filter field are 44 px high', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    const eye = options()[1].querySelector('[data-icon="eye"]').parentElement;
    expect(eye.className).toContain('pointer-coarse:min-h-11');
    expect(eye.className).toContain('pointer-coarse:min-w-11');
    expect(screen.getByRole('button', { name: /Search in/ }).className).toContain(
      'pointer-coarse:min-h-11'
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
    await flush();
    expect(screen.getByRole('searchbox', { name: 'Filter Dateityp' }).className).toContain(
      'pointer-coarse:min-h-11'
    );
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    expect(screen.getByRole('combobox', { name: 'Filter profiles' }).className).toContain(
      'pointer-coarse:min-h-11'
    );
  });

  test('Given dark mode, then "Search in" is fg-muted-strong (gray-300) and filled buttons stay bg-primary (600)', async () => {
    await renderBrowser();
    // --if-fg-muted-strong: gray-600 in light, gray-300 in dark mode (docs/design-tokens.md).
    expect(screen.getByText('Search in').className.split(' ')).toContain('text-fg-muted-strong');
    const searchButton = screen.getByRole('button', { name: 'Search' });
    // bg-primary is the 600 step in both modes: white on primary-500 falls below 4.5:1.
    expect(searchButton.className.split(' ')).toEqual(
      expect.arrayContaining(['bg-primary', 'text-on-primary', 'hover:bg-primary-hover'])
    );
    expect(searchButton.className).not.toMatch(/dark:(hover:)?bg-/);
    expect(PRIMARY_BUTTON_CLASS).not.toMatch(/dark:/);
  });

  test('Given Excel and PowerPoint tiles, then their text is the -800 shade, and tile fonts are in rem', () => {
    const { container } = render(
      <>
        <FileTypeTile fileType="excel" />
        <FileTypeTile fileType="powerpoint" size="sm" />
      </>
    );
    const [excel, powerpoint] = container.querySelectorAll('span');
    expect(excel.className).toContain('text-green-800');
    expect(powerpoint.className).toContain('text-orange-800');
    expect(excel.className + powerpoint.className).not.toMatch(/text-\[\d+px\]/);
    // 12px (text-xs, in rem) on both tiles; they keep their height and grow sideways.
    expect(excel.className.split(' ')).toEqual(
      expect.arrayContaining(['text-xs', 'h-9', 'min-w-9'])
    );
    expect(powerpoint.className.split(' ')).toEqual(
      expect.arrayContaining(['text-xs', 'h-6', 'min-w-8'])
    );
    expect(excel.className + powerpoint.className).not.toMatch(/text-\[/);
    expect(powerpoint.className).toContain('min-w-8');
  });
});

describe('small things the accessibility review asked for (nits)', () => {
  test('Given the query field, then it has a real label element and the browser clear button is hidden', async () => {
    await renderBrowser();
    const field = queryField();
    expect(field.labels).toHaveLength(1);
    expect(field.labels[0].textContent).toBe('Search documents in iFinder');
    expect(field.hasAttribute('aria-label')).toBe(false);
    expect(field.className).toContain('[&::-webkit-search-cancel-button]:appearance-none');
  });

  test('Given a selection, then View says it opens a dialog', async () => {
    await renderBrowser();
    await search('rahmenvertrag');
    fireEvent.click(options()[1]);
    expect(screen.getByRole('button', { name: 'View' }).getAttribute('aria-haspopup')).toBe(
      'dialog'
    );
  });

  test('Given 5000 hits, then each option says it is one of 1000 (the reachable ones)', async () => {
    await renderBrowser();
    api.__control.resolveNext('searchIFinderDocuments', { ...PAGE1, total: 5000 });
    await search('vertrag');
    expect(options()[0].getAttribute('aria-setsize')).toBe('1000');
  });

  test('Given a restore note, when a row is ticked afterwards, then the note goes', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, [
      { documentId: PAGE1.items[1].documentId, profile: 'contracts' },
      { documentId: 'sharepoint-einkauf:revoked-0000', profile: 'contracts' }
    ]);
    await renderBrowser();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await flush();
    expect(screen.getByText('1 document is no longer available.')).toBeTruthy();

    await search('rahmenvertrag');
    fireEvent.click(options()[3]);
    expect(screen.queryByText('1 document is no longer available.')).toBeNull();
  });
});
