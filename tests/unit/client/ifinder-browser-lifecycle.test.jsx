// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser over time: a user change, an unmount during a restore, a
 * profile switch that is still running, a start profile the user may not use,
 * a profile config that failed, and the preview that follows the focused row
 * (security review L1, L2, L4, I3; code review S3, S4, S9).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';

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
const { loadFixture, problemError } = require('./helpers/ifinderBrowserApiMock');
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

const searchCalls = () => api.searchIFinderDocuments.mock.calls.map(([request]) => request);
const options = () =>
  screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
const resultList = () =>
  screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));
const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);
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

const { selectionKey } = require('../../../client/src/features/ifinder-browser/selectionStorage');
const {
  hitSource
} = require('../../../client/src/features/ifinder-browser/components/IFinderPreviewPane');
const { normalizeHit } = require('../../../client/src/features/ifinder-browser/contract');

const STORED = [{ documentId: PAGE1.items[1].documentId, profile: 'contracts' }];

describe('a restore that outlives the browser or its user (L1)', () => {
  test('Given Restore is running, when the browser unmounts, then the restore request is aborted', async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, STORED);
    const view = await renderBrowser();
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    const request = searchCalls()[0];
    expect(request.documentIds).toHaveLength(1);
    expect(request.signal.aborted).toBe(false);

    view.unmount();
    expect(request.signal.aborted).toBe(true);
  });

  test("Given user A's Restore is running, when user B takes over and A's answer arrives, then B has nothing selected and nothing stored", async () => {
    writeSelection(sessionStorage, 'user-a', PROJECT.key, STORED);
    const view = await renderBrowser();
    const answer = api.__control.deferNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    const request = searchCalls()[0];

    view.rerender(<IFinderBrowser destination={PROJECT} userId="user-b" />);
    await flush();
    expect(request.signal.aborted).toBe(true);
    await act(async () =>
      answer.resolve({ ...PAGE1, items: PAGE1.items.slice(1, 2), nextCursor: null, total: 1 })
    );
    await flush();
    act(() => jest.advanceTimersByTime(1000));

    expect(screen.getByText('0 selected')).toBeTruthy();
    expect(sessionStorage.getItem(selectionKey('user-b', PROJECT.key))).toBeNull();
  });
});

describe('a user change starts over (L2)', () => {
  test("Given user A's results, when the browser is rendered for user B, then A's hits are gone and the profiles and the config are read again for B", async () => {
    const view = await renderBrowser();
    await search('rahmenvertrag');
    expect(options()).toHaveLength(20);
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(1);
    const configReads = api.fetchIFinderProfileConfig.mock.calls.length;

    view.rerender(<IFinderBrowser destination={PROJECT} userId="user-b" />);
    await flush();

    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.queryByText(PAGE1.items[1].title)).toBeNull();
    expect(queryField().value).toBe('');
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(2);
    expect(api.fetchIFinderProfileConfig.mock.calls.length).toBeGreaterThan(configReads);
  });
});

describe('a tick while a profile switch still runs (L4, S2)', () => {
  test('Given hits of "contracts", when the profile switches and a row is ticked before the new page arrives, then the entry records "contracts"', async () => {
    const onReview = jest.fn();
    await renderBrowser({ onReview });
    await search('rahmenvertrag');
    api.__control.hangNext('searchIFinderDocuments');
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    expect(searchCalls().at(-1).profileId).toBe('offers');

    fireEvent.click(options()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (1)' }));
    expect(onReview.mock.calls[0][0][0]).toMatchObject({
      documentId: PAGE1.items[1].documentId,
      profile: 'contracts'
    });
  });
});

describe('a start profile the user may not use (S4)', () => {
  test('Given start.profile is not in the listing, then the default profile is used: its config is read and it is searched', async () => {
    await renderBrowser({ start: { profile: 'not-listed' } });
    const configProfiles = api.fetchIFinderProfileConfig.mock.calls.map(
      ([request]) => request.profileId
    );
    expect(configProfiles).not.toContain('not-listed');
    expect(configProfiles).toContain('contracts');
    await search('vertrag');
    expect(searchCalls().at(-1).profileId).toBe('contracts');
    expect(screen.getByRole('button', { name: /Search in/ }).textContent).toContain(
      'Verträge (SharePoint)'
    );
  });

  test('Given start.profile is listed, then it is used', async () => {
    await renderBrowser({ start: { profile: 'offers' } });
    await search('vertrag');
    expect(searchCalls().at(-1).profileId).toBe('offers');
  });
});

describe('a profile config that failed or still loads (S9)', () => {
  test('Given the profile config fails, then the panel says the filters could not be loaded, not that there are none', async () => {
    api.__control.rejectNext('fetchIFinderProfileConfig', 'upstream-error');
    await renderBrowser();
    await search('rahmenvertrag');
    expect(
      screen.getByText('The filters of this search profile could not be loaded.')
    ).toBeTruthy();
    expect(screen.queryByText('This search profile has no filters.')).toBeNull();
  });

  test('Given the profile config still loads, then the panel does not say there are no filters', async () => {
    api.__control.hangNext('fetchIFinderProfileConfig');
    await renderBrowser();
    await search('rahmenvertrag');
    expect(screen.getByRole('heading', { name: 'Filters' })).toBeTruthy();
    expect(screen.queryByText('This search profile has no filters.')).toBeNull();
  });

  test('Given the config of the chosen profile is refused as no longer allowed, then the browser falls back to the default and says so', async () => {
    await renderBrowser();
    api.__control.rejectNext('fetchIFinderProfileConfig', 'integration-scope-not-allowed');
    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    await flush();
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(2);
    expect(spoken()).toContain(
      'Angebote & Ausschreibungen is no longer available to you. Searching in Verträge (SharePoint) instead.'
    );
  });
});

describe('a profile taken away, refused twice before the listing is read again (review of PR 4122)', () => {
  const FORBIDDEN = 'Your account may not search iFinder.';
  const OFFERS_GONE =
    'Angebote & Ausschreibungen is no longer available to you. Searching in Verträge (SharePoint) instead.';

  /** The profile listing as E1 answers it, with only the profiles `ids`; the first is the default. */
  function listingOf(ids) {
    const wire = loadFixture('profiles');
    const items = wire.items
      .filter(item => ids.includes(item.id))
      .map(item => ({ ...item, isDefault: item.id === ids[0] }));
    return { ...wire, items, defaultProfile: ids[0] };
  }

  test('Given a search ran, when the user switches to a revoked profile and its config and its search are refused one after the other, then only the fallback is announced, not that iFinder cannot be used', async () => {
    await renderBrowser();
    await search('vertrag');
    mockAnnounce.mockReset();
    api.__control.rejectNext('fetchIFinderProfileConfig', 'integration-scope-not-allowed');
    const offersSearch = api.__control.deferNext('searchIFinderDocuments');
    api.__control.deferNext('fetchIFinderProfiles'); // the reload after the config: still running
    api.__control.resolveNext('fetchIFinderProfiles', listingOf(['contracts', 'intranet']));

    fireEvent.click(screen.getByRole('button', { name: /Search in/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Angebote & Ausschreibungen' }));
    await flush();
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(2);

    await act(async () => offersSearch.reject(problemError('integration-scope-not-allowed')));
    await flush();
    await flush();

    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(3);
    expect(spoken()).not.toContain(FORBIDDEN);
    expect(spoken().filter(text => text === OFFERS_GONE)).toHaveLength(1);
    expect(searchCalls().at(-1).profileId).toBe('contracts');
    expect(screen.queryByText(FORBIDDEN)).toBeNull();
  });

  test('Given the forbidden notice after a reload that still listed the refused profile, when a later reload offers another profile, then a further refusal does not show the forbidden notice while its listing is read', async () => {
    await renderBrowser();
    await search('vertrag');

    // The reload still lists "contracts", the profile just refused: nothing to fall back to.
    api.__control.rejectNext('searchIFinderDocuments', 'integration-scope-not-allowed');
    api.__control.resolveNext('fetchIFinderProfiles', listingOf(['contracts', 'offers']));
    await search('vertrag');
    await flush();
    expect(screen.getByText(FORBIDDEN)).toBeTruthy();

    // Refused again; this reload offers "offers": the browser moves there.
    api.__control.rejectNext('searchIFinderDocuments', 'integration-scope-not-allowed');
    api.__control.resolveNext('fetchIFinderProfiles', listingOf(['offers', 'intranet']));
    await search('vertrag');
    await flush();
    expect(searchCalls().at(-1).profileId).toBe('offers');
    expect(screen.queryByText(FORBIDDEN)).toBeNull();

    // "offers" is refused as well; while its listing is read, a usable profile may still exist.
    api.__control.rejectNext('searchIFinderDocuments', 'integration-scope-not-allowed');
    api.__control.deferNext('fetchIFinderProfiles');
    await search('vertrag');
    await flush();
    expect(api.fetchIFinderProfiles).toHaveBeenCalledTimes(4);
    expect(screen.queryByText(FORBIDDEN)).toBeNull();
  });
});

describe('the preview that follows the focused row (S3)', () => {
  async function previewOfRow1() {
    await renderBrowser();
    await search('rahmenvertrag');
    act(() => options()[1].focus());
    fireEvent.keyDown(resultList(), { key: 'Enter' });
    await flush();
  }

  test('Given the preview is open and ↓ moved focus, when the preview is closed within 250 ms, then it does not open again', async () => {
    await previewOfRow1();
    act(() => options()[1].focus());
    fireEvent.keyDown(resultList(), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    act(() => jest.advanceTimersByTime(500));
    expect(screen.queryByRole('button', { name: 'Close preview' })).toBeNull();
  });

  test('Given the preview is open and ↓ moved focus, when a new search replaces the list within 250 ms, then no preview opens on the new list', async () => {
    await previewOfRow1();
    act(() => options()[1].focus());
    fireEvent.keyDown(resultList(), { key: 'ArrowDown' });
    await search('hosting');
    act(() => jest.advanceTimersByTime(500));
    expect(screen.queryByRole('button', { name: 'Close preview' })).toBeNull();
  });
});

describe('the download name of the full preview (I3)', () => {
  test('Given a hit with a file name, then its preview source carries the file name and the shown title', () => {
    const hit = normalizeHit(PAGE1.items[1]);
    expect(hitSource(hit, 'contracts', hit.title)).toEqual({
      id: `ifinder:${hit.documentId}`,
      provider: 'ifinder',
      kind: 'document',
      ref: { id: hit.documentId, scope: 'contracts' },
      fileName: PAGE1.items[1].fileName,
      title: PAGE1.items[1].title,
      url: PAGE1.items[1].deepLink
    });
  });
});
