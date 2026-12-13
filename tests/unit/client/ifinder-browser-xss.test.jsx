// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every text the iFinder API returns is rendered as text (plan S6b acceptance
 * 8, frontend.md 1.12, security plan 6.5): not only the snippet and the title
 * the builder's suite covers, but each server field the browser shows.
 *
 * One payload goes into every field: profile names (E1); facet and sort labels
 * (E2); title, file name, author, source, folder, snippet segments, facet
 * block and value labels (E3); facet value labels (E4). The browser is walked
 * through every surface that shows them (scope selector, rows, facet rail,
 * chips, sort, "Show more", selection popover, preview pane, the note after a
 * profile switch), and after each step the document must hold the payload as
 * text and contain no element or event handler made from it.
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

/** Closes an attribute and a tag, then tries an element, a script and an entity. */
const X = '"><img src=x onerror="window.__xss=1"><script>window.__xss=2</script>&amp;';
/** The same payload, distinct per field, so a test can find each one. */
const x = field => `${X}[${field}]`;

const DANGEROUS = 'img, script, iframe, object, embed, link, style, a[href], form[action]';

/** Nothing of the payload became an element, an attribute or a handler. */
function expectInert() {
  expect(document.querySelectorAll(DANGEROUS)).toHaveLength(0);
  for (const element of document.querySelectorAll('*')) {
    for (const { name, value } of element.attributes) {
      expect(name.startsWith('on')).toBe(false);
      if (name === 'src' || name === 'href') expect(value).not.toMatch(/^javascript:/i);
    }
  }
  expect(window.__xss).toBeUndefined();
}

const flush = async () => {
  await act(async () => {});
  await act(async () => {});
};

function hostileProfiles() {
  const listing = loadFixture('profiles');
  listing.items[0].name = x('profile-contracts');
  listing.items[0].description = x('profile-description');
  listing.items[1].name = x('profile-offers');
  return listing;
}

function hostileConfig() {
  const config = loadFixture('profile-config');
  config.name = x('config-name');
  for (const facet of config.facets) facet.label = x(`facet-${facet.id}`);
  for (const option of config.sortOptions) option.label = x(`sort-${option.id}`);
  return config;
}

function hostilePage() {
  const page = loadFixture('search-page1');
  const hit = page.items[1];
  hit.title = x('title');
  hit.fileName = x('fileName');
  hit.creators = [x('creator')];
  hit.source = x('source');
  hit.path = [x('path-0'), x('path-1'), x('path-2'), x('path-3')];
  hit.snippets = [
    [
      { text: x('snippet-plain'), match: false },
      { text: x('snippet-match'), match: true }
    ],
    [{ text: x('snippet-second'), match: false }]
  ];
  hit.deepLink = 'javascript:window.__xss=3';
  hit.mediaType = x('mediaType');
  hit.fileTypeLabel = x('fileTypeLabel');
  hit.modifiedAt = x('modifiedAt');
  const untitled = page.items[2];
  untitled.title = null;
  untitled.fileName = x('fileName-only');
  for (const block of page.facets) {
    block.label = x(`block-${block.id}`);
    for (const value of block.values) value.label = x(`value-${value.value}`);
  }
  page.didYouMean = x('didYouMean');
  return page;
}

function hostileFacetValues() {
  const values = loadFixture('facet-values');
  for (const value of values.items) value.label = x(`e4-${value.value}`);
  return values;
}

const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));

beforeEach(() => {
  api.__control.reset();
  mockAnnounce.mockReset();
  sessionStorage.clear();
  delete window.__xss;
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

test('Given every text field of E1–E4 holds markup, when the browser is used on every surface, then each field shows as text and no element or handler is created', async () => {
  api.__control.resolveNext('fetchIFinderProfiles', hostileProfiles());
  api.__control.resolveNext('fetchIFinderProfileConfig', hostileConfig());
  // Every search of the walk (query, filter, profile switch) answers the hostile page.
  for (let call = 0; call < 5; call += 1) {
    api.__control.resolveNext('searchIFinderDocuments', hostilePage());
  }
  api.__control.resolveNext('searchIFinderFacetValues', hostileFacetValues());

  render(<IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="u" />);
  await flush();

  // Scope selector: the current profile and the list of profiles.
  expect(document.body.textContent).toContain(x('profile-contracts'));
  fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
  expect(screen.getByRole('option', { name: x('profile-offers') })).toBeTruthy();
  expectInert();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });

  // Rows: title, file name fallback, folder, snippets, author.
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: 'vertrag' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
  const row = options()[1];
  for (const field of ['title', 'path-1', 'snippet-plain', 'snippet-match', 'creator']) {
    expect(row.textContent).toContain(x(field));
  }
  expect(options()[2].textContent).toContain(x('fileName-only'));
  expect(within(row).getByText(x('snippet-match')).tagName).toBe('MARK');
  expectInert();

  // Facet rail: group labels and value labels; then a chip from a hostile value label.
  expect(document.body.textContent).toContain(x('facet-application.keyword'));
  const valueBox = screen.getAllByRole('checkbox', {
    name: `${x('value-PDF')}, 64 documents`
  })[0];
  fireEvent.click(valueBox);
  act(() => jest.advanceTimersByTime(300));
  await flush();
  expect(
    screen.getByRole('button', {
      name: `Remove filter ${x('facet-application.keyword')}: ${x('value-PDF')}`
    })
  ).toBeTruthy();
  expectInert();

  // Sort options.
  expect(document.body.textContent).toContain(x('sort--modificationDate'));
  expectInert();

  // "Show more": E4 value labels.
  fireEvent.click(screen.getAllByRole('button', { name: 'Show more' })[0]);
  await flush();
  expect(document.body.textContent).toContain(x('e4-Excel'));
  expectInert();

  // Selection popover: the titles and the remove buttons named by them.
  fireEvent.click(options()[1]);
  fireEvent.click(options()[2]);
  fireEvent.click(screen.getByRole('button', { name: 'View' }));
  const popover = screen.getByRole('dialog');
  expect(popover.textContent).toContain(x('title'));
  expect(popover.textContent).toContain(x('fileName-only'));
  expect(
    within(popover).getByRole('button', { name: `Remove ${x('title')} from the selection` })
  ).toBeTruthy();
  expectInert();
  fireEvent.keyDown(document, { key: 'Escape' });

  // Preview pane: heading, metadata and passages.
  fireEvent.click(options()[1].querySelector('[title="Preview"]'));
  await flush();
  expect(screen.getByRole('heading', { name: x('title') })).toBeTruthy();
  for (const field of ['source', 'creator', 'path-3', 'snippet-second']) {
    expect(document.body.textContent).toContain(x(field));
  }
  expect(document.body.textContent).not.toContain('javascript:');
  expectInert();
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  await flush();

  // Profile switch: the note names the hostile profile.
  fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
  fireEvent.click(screen.getByRole('option', { name: x('profile-offers') }));
  await flush();
  expect(
    screen.getByText(`1 filter was removed when you switched to ${x('profile-offers')}.`)
  ).toBeTruthy();
  expectInert();

  // What the announcer is handed is plain text too (it renders it as text).
  for (const [message] of mockAnnounce.mock.calls) expect(typeof message).toBe('string');
});

test('Given a profile name with markup and no results, then the empty state names it as text', async () => {
  api.__control.resolveNext('fetchIFinderProfiles', hostileProfiles());
  api.__control.resolveNext('searchIFinderDocuments', loadFixture('search-empty'));
  render(<IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="u" />);
  await flush();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
    target: { value: x('query') }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await flush();
  expect(document.body.textContent).toContain(x('profile-contracts'));
  expect(document.body.textContent).toContain(x('query'));
  expectInert();
});

test('Given a profile that is fixed and named with markup, then the locked scope shows it as text', async () => {
  api.__control.resolveNext('fetchIFinderProfiles', { ...hostileProfiles(), fixed: true });
  render(<IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="u" />);
  await flush();
  expect(screen.getByText('Set by your administrator')).toBeTruthy();
  expect(document.body.textContent).toContain(x('profile-contracts'));
  expectInert();
});
