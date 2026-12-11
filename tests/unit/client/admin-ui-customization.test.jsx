// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import AdminUICustomization, {
  normalizeUIConfig
} from '../../../client/src/features/admin/pages/AdminUICustomization';
import { followsProductName } from '../../../client/src/features/admin/components/LocalizedWithDefaultField';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';

/**
 * UI Customization saves the whole configuration. An edit of one field (the site
 * title was the one that broke) must leave every other section in what is sent,
 * and the site title follows the product name unless the admin writes their own.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => {
      if (key === 'product.name') return 'Acme AI';
      return typeof fallback === 'string' ? fallback : key;
    },
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(),
  translateText: jest.fn(),
  fetchAdminApps: jest.fn().mockResolvedValue([])
}));

// The look picker in Theme & styles reads the internal switch; it is off here.
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({ isEnabled: (_id, fallback) => fallback })
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildUploadUrl: path => path,
  buildApiUrl: path => path
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span aria-hidden="true" />
}));

const mockRefreshUIConfig = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: null, refreshUIConfig: mockRefreshUIConfig })
}));

const STORED = {
  title: { en: '$t(product.name)', de: '$t(product.name)' },
  header: { defaultColor: 'rgb(0, 53, 87)', links: [], tagline: { en: '$t(product.tagline)' } },
  footer: { text: { en: 'footer' }, links: [] },
  pwa: { enabled: false, name: '$t(product.name)', shortName: 'iHub' },
  appsList: { title: { en: 'Apps' } },
  disclaimer: { enabled: true, text: { en: 'Hello' } }
};

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderPage() {
  makeAdminApiCall.mockImplementation(async (url, options = {}) => {
    if (url === '/admin/ui/config' && !options.method) {
      return { data: JSON.parse(JSON.stringify(STORED)) };
    }
    return { data: {} };
  });
  render(
    <MemoryRouter initialEntries={['/admin/ui']}>
      <AdminUICustomization />
    </MemoryRouter>
  );
  await flush();
}

describe('AdminUICustomization', () => {
  beforeEach(() => {
    makeAdminApiCall.mockReset();
    mockRefreshUIConfig.mockClear();
  });

  it('has six tabs and no disclaimer', async () => {
    await renderPage();
    const tabs = screen.getAllByRole('tab').map(tab => tab.textContent.trim());
    expect(tabs).toEqual([
      'Branding',
      'Navigation',
      'Start & apps page',
      'Theme & styles',
      'Error Pages',
      'Assets'
    ]);
    expect(screen.queryByText(/Disclaimer/i)).toBeNull();
  });

  it('shows what the default site title resolves to', async () => {
    await renderPage();
    // Site title, logo alt text and PWA name all follow the product name.
    const resolved = screen.getAllByTestId('resolved-product-name');
    expect(resolved).toHaveLength(3);
    resolved.forEach(node => expect(node).toHaveTextContent('Acme AI'));
    expect(screen.queryByRole('region', { name: 'Save changes' })).toBeNull();
  });

  it('saves a custom site title together with every other section', async () => {
    await renderPage();

    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    fireEvent.change(screen.getByDisplayValue('Acme AI'), { target: { value: 'My Hub' } });
    expect(screen.getByRole('region', { name: 'Save changes' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });
    await flush();

    const save = makeAdminApiCall.mock.calls.find(([url, options]) => options?.method === 'POST');
    expect(save[0]).toBe('/admin/ui/config');
    const sent = save[1].body.config;
    expect(sent.title).toEqual({ en: 'My Hub' });
    expect(sent.header).toEqual(STORED.header);
    expect(sent.footer).toEqual(STORED.footer);
    expect(sent.pwa).toEqual(STORED.pwa);
    expect(sent.disclaimer).toEqual(STORED.disclaimer);
    expect(mockRefreshUIConfig).toHaveBeenCalled();
    // Saved: nothing left to save.
    expect(screen.queryByRole('region', { name: 'Save changes' })).toBeNull();
  });

  it('reads the page list back after a save, so pages created meanwhile are offered (R10)', async () => {
    await renderPage();
    makeAdminApiCall.mockImplementation(async url => {
      if (url === '/admin/pages') {
        return {
          data: { items: [{ id: 'news', title: { en: 'News' }, contentType: 'markdown' }] }
        };
      }
      return { data: {} };
    });

    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    fireEvent.change(screen.getByDisplayValue('Acme AI'), { target: { value: 'My Hub' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await flush();
    fireEvent.change(screen.getByDisplayValue('My Hub'), { target: { value: 'Our Hub' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await flush();

    const saves = makeAdminApiCall.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(saves).toHaveLength(2);
    expect(saves[1][1].body.config.pages).toEqual({
      news: { title: { en: 'News' }, contentType: 'markdown' }
    });
  });

  it('keeps edits made while the page list is read back after a save', async () => {
    await renderPage();
    let releasePages;
    makeAdminApiCall.mockImplementation(url => {
      if (url === '/admin/pages') {
        return new Promise(resolve => {
          releasePages = () =>
            resolve({
              data: { items: [{ id: 'news', title: { en: 'News' }, contentType: 'markdown' }] }
            });
        });
      }
      return Promise.resolve({ data: {} });
    });

    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    fireEvent.change(screen.getByDisplayValue('Acme AI'), { target: { value: 'My Hub' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });
    await flush();

    // The save went out; the page-list read is still pending. Keep editing.
    fireEvent.change(screen.getByDisplayValue('My Hub'), { target: { value: 'Our Hub' } });
    await act(async () => releasePages());
    await flush();

    expect(screen.getByDisplayValue('Our Hub')).toBeInTheDocument();
    // The edit was not sent, so it is still reported as unsaved.
    expect(screen.getByRole('region', { name: 'Save changes' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });
    await flush();
    const saves = makeAdminApiCall.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(saves[1][1].body.config.title).toEqual({ en: 'Our Hub' });
    expect(saves[1][1].body.config.pages).toEqual({
      news: { title: { en: 'News' }, contentType: 'markdown' }
    });
  });

  it('marks the tab that holds unsaved changes', async () => {
    await renderPage();
    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    expect(screen.getByRole('tab', { name: /Branding/ })).toHaveTextContent('unsaved changes');
    expect(screen.getByRole('tab', { name: /Navigation/ })).not.toHaveTextContent('unsaved');
  });

  it('goes back to the product name without losing the custom text until saved', async () => {
    await renderPage();
    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    fireEvent.change(screen.getByDisplayValue('Acme AI'), { target: { value: 'My Hub' } });
    fireEvent.click(siteTitle().getByLabelText('Use the product name (default)'));
    expect(screen.getAllByTestId('resolved-product-name')).toHaveLength(3);
    fireEvent.click(siteTitle().getByLabelText('Custom text per language'));
    expect(screen.getByDisplayValue('My Hub')).toBeInTheDocument();
  });
});

/**
 * Theme & styles with the iFinder theme sync (#4233): removing synced colours
 * is sent as `theme.imported: null`, every other save leaves the import to the
 * server (review P2); the switch hint compares with the saved switch (P3).
 */
describe('AdminUICustomization: iFinder theme sync', () => {
  const SYNCED = {
    source: 'ifinder-sync',
    importedAt: '2026-12-11T08:00:00.000Z',
    tokens: { '--if-primary': '#005c99' }
  };
  const SYNC_STATE = {
    available: true,
    enabled: true,
    lastSyncedAt: SYNCED.importedAt,
    lastAttemptAt: SYNCED.importedAt,
    lastStatus: 'synced',
    lastReason: null,
    nextSyncAt: null,
    runAsName: 'Ada Admin'
  };

  beforeEach(() => {
    makeAdminApiCall.mockReset();
    mockRefreshUIConfig.mockClear();
  });

  async function renderStyles(theme) {
    makeAdminApiCall.mockImplementation(async (url, options = {}) => {
      if (url === '/admin/ui/config' && !options.method) {
        return { data: JSON.parse(JSON.stringify({ ...STORED, theme })) };
      }
      if (url === '/admin/ui/theme/ifinder-sync') return { data: SYNC_STATE };
      return { data: {} };
    });
    render(
      <MemoryRouter initialEntries={['/admin/ui?tab=styles']}>
        <AdminUICustomization />
      </MemoryRouter>
    );
    await flush();
    await flush();
  }

  const saveChanges = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });
    await flush();
  };
  const sentConfigs = () =>
    makeAdminApiCall.mock.calls
      .filter(([url, options]) => url === '/admin/ui/config' && options?.method === 'POST')
      .map(([, options]) => options.body.config);

  it('removing synced colours sends theme.imported null once', async () => {
    await renderStyles({ sync: { enabled: false, lastStatus: 'synced' }, imported: SYNCED });
    fireEvent.click(await screen.findByTestId('ifinder-sync-remove'));
    await saveChanges();
    expect(sentConfigs()[0].theme.imported).toBeNull();
    expect(screen.queryByRole('region', { name: 'Save changes' })).toBeNull();

    // The next save no longer asks to remove: colours synced meanwhile stay.
    fireEvent.click(screen.getByTestId('ifinder-sync-enabled'));
    await saveChanges();
    expect(Object.hasOwn(sentConfigs()[1].theme, 'imported')).toBe(false);
  });

  it('a save that does not touch the import does not remove it', async () => {
    await renderStyles({ sync: { enabled: false, lastStatus: 'synced' }, imported: SYNCED });
    fireEvent.click(await screen.findByTestId('ifinder-sync-enabled'));
    fireEvent.click(screen.getByTestId('ifinder-sync-enabled'));
    fireEvent.click(screen.getByTestId('ifinder-sync-enabled'));
    await saveChanges();
    expect(sentConfigs()[0].theme.imported).toEqual(SYNCED);
  });

  it('the switch hint follows the saved switch, not the state read on load (P3)', async () => {
    await renderStyles({ sync: { enabled: true, lastStatus: 'synced' }, imported: SYNCED });
    const saveHint = 'Save to apply. With the sync on, iHub syncs right after saving.';
    const enableHint = 'iHub signs in to iFinder as the admin who last synced.';
    expect(await screen.findByText(enableHint)).toBeInTheDocument();
    expect(screen.getByText(/The daily sync signs in to iFinder as/)).toBeInTheDocument();

    // Switch off and save: saved, so no "Save to apply".
    fireEvent.click(screen.getByTestId('ifinder-sync-enabled'));
    expect(screen.getByText(saveHint)).toBeInTheDocument();
    await saveChanges();
    expect(sentConfigs()[0].theme.sync.enabled).toBe(false);
    expect(screen.getByText(enableHint)).toBeInTheDocument();
    expect(screen.queryByText(saveHint)).toBeNull();

    // Switch on again without saving: the save forgot the identity, so it
    // asks to save and names nobody.
    fireEvent.click(screen.getByTestId('ifinder-sync-enabled'));
    expect(screen.getByText(saveHint)).toBeInTheDocument();
    expect(screen.queryByText(enableHint)).toBeNull();
    expect(screen.queryByText(/The daily sync signs in to iFinder as/)).toBeNull();
  });
});

/** Queries inside the "Site title" field of the Branding tab. */
function siteTitle() {
  return within(screen.getByRole('group', { name: 'Site title' }));
}

describe('normalizeUIConfig', () => {
  it('saves an empty site title and PWA name as the product name', () => {
    const config = normalizeUIConfig({ ...STORED, title: { en: '  ' }, pwa: { name: '' } });
    expect(config.title).toEqual({ en: '$t(product.name)' });
    expect(config.pwa.name).toBe('$t(product.name)');
  });

  it('keeps written names and adds no PWA section', () => {
    const config = normalizeUIConfig({ title: { en: 'Mine' }, header: {}, footer: {} });
    expect(config.title).toEqual({ en: 'Mine' });
    expect(config.pwa).toBeUndefined();
  });
});

describe('followsProductName', () => {
  it.each([
    [undefined, true],
    [{}, true],
    [{ en: '$t(product.name)', de: '$t(product.name)' }, true],
    ['$t(product.name)', true],
    [{ en: '$t(product.name)', de: 'Mein Hub' }, false],
    [{ en: 'iHub Apps' }, false],
    ['$t(product.tagline)', false]
  ])('%j → %s', (value, expected) => {
    expect(followsProductName(value)).toBe(expected);
  });
});
