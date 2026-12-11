// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import IfinderThemeSync from '../../../client/src/features/admin/components/IfinderThemeSync';
import {
  withServerSync,
  withThemeSyncEnabled
} from '../../../client/src/features/admin/utils/ifinderSync';
import { withImportedTheme } from '../../../client/src/features/admin/utils/ifinderImport';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';

/**
 * Sync from iFinder in Admin → UI Customization → Theme & styles (#4233):
 * shown only with an iFinder integration, the switch goes into the draft,
 * "Sync now" puts what the server stored into the saved and the draft
 * configuration, a failed sync shows its reason.
 */

jest.mock('../../../client/src/api/adminApi', () => ({ makeAdminApiCall: jest.fn() }));

/** Fills `{{x}}` placeholders of the English fallback. */
const t = (key, fallback, options = {}) =>
  typeof fallback === 'string'
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''))
    : key;

const STATE = {
  available: true,
  enabled: true,
  lastSyncedAt: '2026-12-11T08:00:00.000Z',
  lastAttemptAt: '2026-12-11T08:00:00.000Z',
  lastStatus: 'synced',
  lastReason: null,
  nextSyncAt: null,
  runAsName: 'Ada Admin'
};
const SYNCED = {
  source: 'ifinder-sync',
  importedAt: '2026-12-11T08:00:00.000Z',
  tokens: { '--if-primary': '#005c99' }
};

beforeEach(() => {
  makeAdminApiCall.mockReset();
});

const renderSync = (config, props = {}) =>
  render(
    <IfinderThemeSync
      config={config}
      onUpdate={jest.fn()}
      onServerSync={jest.fn()}
      t={t}
      {...props}
    />
  );

describe('IfinderThemeSync', () => {
  it('stays hidden without an iFinder integration', async () => {
    makeAdminApiCall.mockResolvedValue({ data: { ...STATE, available: false } });
    renderSync({ theme: {} });
    await waitFor(() => expect(makeAdminApiCall).toHaveBeenCalled());
    expect(screen.queryByTestId('ifinder-theme-sync')).not.toBeInTheDocument();
  });

  it('shows when it synced, how many values, and as whom the daily sync signs in', async () => {
    makeAdminApiCall.mockResolvedValue({ data: STATE });
    renderSync({
      theme: { imported: SYNCED, sync: { enabled: true, ...STATE, available: undefined } }
    });
    expect(await screen.findByTestId('ifinder-sync-status')).toHaveTextContent(
      /Synced from iFinder on .+\. 1 values in use\./
    );
    expect(
      screen.getByText('The daily sync signs in to iFinder as Ada Admin.')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Sync colours from iFinder')).toBeChecked();
  });

  it('the switch goes into the draft', async () => {
    makeAdminApiCall.mockResolvedValue({ data: { ...STATE, enabled: false } });
    const onUpdate = jest.fn();
    renderSync({ theme: {} }, { onUpdate });
    fireEvent.click(await screen.findByLabelText('Sync colours from iFinder'));
    expect(onUpdate).toHaveBeenCalledWith({ theme: { sync: { enabled: true } } });
  });

  it('Sync now hands what the server stored to the page', async () => {
    const onServerSync = jest.fn();
    makeAdminApiCall.mockImplementation(async (url, options) =>
      options?.method === 'POST'
        ? {
            data: {
              outcome: 'synced',
              accepted: 1,
              theme: { imported: SYNCED, sync: { enabled: true, lastStatus: 'synced' } },
              state: STATE
            }
          }
        : { data: STATE }
    );
    renderSync({ theme: { sync: { enabled: true } } }, { onServerSync });
    const button = await screen.findByTestId('ifinder-sync-now');
    await act(async () => fireEvent.click(button));
    expect(makeAdminApiCall).toHaveBeenCalledWith('/admin/ui/theme/_sync-from-ifinder', {
      method: 'POST'
    });
    expect(onServerSync).toHaveBeenCalledWith({
      imported: SYNCED,
      sync: { enabled: true, lastStatus: 'synced' }
    });
  });

  it('a failed sync shows its reason and the status the server recorded', async () => {
    const onServerSync = jest.fn();
    const failedState = { ...STATE, lastStatus: 'failed', lastReason: 'unauthorized' };
    makeAdminApiCall.mockImplementation(async (url, options) => {
      if (options?.method === 'POST') {
        const error = new Error('502');
        error.response = {
          status: 502,
          data: { code: 'THEME_SYNC_FAILED', details: { status: 'failed', reason: 'unauthorized' } }
        };
        throw error;
      }
      return { data: failedState };
    });
    renderSync({ theme: { sync: { enabled: true } } }, { onServerSync });
    const button = await screen.findByTestId('ifinder-sync-now');
    await act(async () => fireEvent.click(button));
    expect(screen.getByTestId('ifinder-sync-error')).toHaveTextContent(
      'iFinder did not accept the sign-in (401).'
    );
    expect(onServerSync).toHaveBeenCalledWith({
      sync: expect.objectContaining({ lastStatus: 'failed', lastReason: 'unauthorized' })
    });
  });
});

describe('ifinderSync helpers', () => {
  it('withServerSync keeps the configuration’s own switch and takes the server’s status', () => {
    const draft = {
      theme: { sync: { enabled: false, lastReason: 'timeout' }, primaryColor: '#111' }
    };
    const next = withServerSync(draft, {
      imported: SYNCED,
      sync: { enabled: true, lastStatus: 'synced', lastReason: null }
    });
    expect(next.theme).toEqual({
      primaryColor: '#111',
      imported: SYNCED,
      sync: { enabled: false, lastStatus: 'synced' }
    });
    expect(draft.theme.imported).toBeUndefined();
  });

  it('withServerSync ignores an import that is not synced', () => {
    const next = withServerSync(
      { theme: {} },
      { imported: { source: 'ifinder-file', tokens: {} } }
    );
    expect(next.theme.imported).toBeUndefined();
  });

  it('withThemeSyncEnabled sets only the switch', () => {
    expect(
      withThemeSyncEnabled({ theme: { sync: { lastStatus: 'synced' } } }, true).theme.sync
    ).toEqual({ lastStatus: 'synced', enabled: true });
  });

  it('a file import switches the sync off', () => {
    const next = withImportedTheme({ theme: { sync: { enabled: true } } }, {}, new Date(0));
    expect(next.theme.sync.enabled).toBe(false);
    expect(next.theme.imported.source).toBe('ifinder-file');
  });
});
