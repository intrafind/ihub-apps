// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The load-all cap of Admin → Projects → Project settings
 * (`platform.projects.loadAllMaxTokens`): empty means no limit; saving an
 * emptied field sends null (the server removes the key), never 0.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProjectSharingSettingsPanel from '../../../client/src/features/admin/components/ProjectSharingSettingsPanel';
import {
  SaveSectionsBar,
  SaveSectionsProvider
} from '../../../client/src/features/admin/components/SaveSections';
import { fetchProjectSettings, saveProjectSettings } from '../../../client/src/api/adminApi';
import {
  loadAllCapPatch,
  loadAllCapText,
  parseLoadAllCap
} from '../../../client/src/features/admin/utils/loadAllCap';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  fetchProjectSettings: jest.fn(),
  saveProjectSettings: jest.fn(),
  getAdminApiErrorMessage: err => String(err?.message)
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ refreshConfig: jest.fn() })
}));
jest.mock('../../../client/src/features/projects/components/ProjectAppSelect', () => () => null);

const LABEL = 'Most tokens loaded in full per request';

const renderPanel = () =>
  render(
    <SaveSectionsProvider>
      <ProjectSharingSettingsPanel />
      <SaveSectionsBar />
    </SaveSectionsProvider>
  );

const SETTINGS = {
  sharing: { allowUsers: true, allowGroups: true, allowEveryone: false, allowCatalog: false },
  tierPolicy: 'ihub',
  defaultAppId: '',
  limits: {
    maxFiles: 100,
    maxFileBytes: 20971520,
    maxProjectBytes: 524288000,
    maxProjectsPerUser: 20
  },
  loadAllMaxTokens: null,
  maxFilesCeiling: 200
};

beforeEach(() => {
  jest.clearAllMocks();
  saveProjectSettings.mockImplementation(async body => ({
    ...SETTINGS,
    loadAllMaxTokens: body.loadAllMaxTokens ?? null
  }));
});

describe('loadAllCap utils', () => {
  test('an empty field is no cap; only positive whole numbers are valid', () => {
    expect(parseLoadAllCap('')).toEqual({ valid: true, value: null });
    expect(parseLoadAllCap('  ')).toEqual({ valid: true, value: null });
    expect(parseLoadAllCap('50000')).toEqual({ valid: true, value: 50000 });
    for (const bad of ['0', '-1', '1.5', 'abc']) {
      expect(parseLoadAllCap(bad).valid).toBe(false);
    }
    expect(loadAllCapText(null)).toBe('');
    expect(loadAllCapText(50000)).toBe('50000');
  });

  test('the patch sends only a change: the number, or null to remove the cap', () => {
    expect(loadAllCapPatch(parseLoadAllCap(''), null)).toEqual({});
    expect(loadAllCapPatch(parseLoadAllCap(''), undefined)).toEqual({});
    expect(loadAllCapPatch(parseLoadAllCap('50000'), 50000)).toEqual({});
    expect(loadAllCapPatch(parseLoadAllCap('50000'), null)).toEqual({ loadAllMaxTokens: 50000 });
    expect(loadAllCapPatch(parseLoadAllCap(''), 50000)).toEqual({ loadAllMaxTokens: null });
    expect(loadAllCapPatch(parseLoadAllCap('0'), 50000)).toEqual({});
  });
});

describe('ProjectSharingSettingsPanel: the load-all cap', () => {
  test('empty shows "No limit" and the help says so', async () => {
    fetchProjectSettings.mockResolvedValue(SETTINGS);
    renderPanel();
    const field = await screen.findByLabelText(LABEL);
    expect(field).toHaveValue(null);
    expect(field).toHaveAttribute('placeholder', 'No limit');
    expect(screen.getByText(/Empty: no limit\./)).toBeInTheDocument();
  });

  test('a number typed into an empty field is saved', async () => {
    fetchProjectSettings.mockResolvedValue(SETTINGS);
    renderPanel();
    fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saveProjectSettings).toHaveBeenCalled());
    expect(saveProjectSettings.mock.calls[0][0].loadAllMaxTokens).toBe(50000);
  });

  test('emptying a set cap saves null, never 0', async () => {
    fetchProjectSettings.mockResolvedValue({ ...SETTINGS, loadAllMaxTokens: 50000 });
    renderPanel();
    const field = await screen.findByLabelText(LABEL);
    expect(field).toHaveValue(50000);
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saveProjectSettings).toHaveBeenCalled());
    const body = saveProjectSettings.mock.calls[0][0];
    expect(body).toHaveProperty('loadAllMaxTokens', null);
    expect(body.loadAllMaxTokens).not.toBe(0);
  });

  test('an unchanged cap is not sent with another change', async () => {
    fetchProjectSettings.mockResolvedValue({ ...SETTINGS, loadAllMaxTokens: 50000 });
    renderPanel();
    await screen.findByLabelText(LABEL);
    fireEvent.click(screen.getByLabelText('Groups'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saveProjectSettings).toHaveBeenCalled());
    expect(saveProjectSettings.mock.calls[0][0]).not.toHaveProperty('loadAllMaxTokens');
  });

  test('zero blocks the save and the field says why', async () => {
    fetchProjectSettings.mockResolvedValue(SETTINGS);
    renderPanel();
    fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: '0' } });
    expect(screen.getByText('Enter a whole number above 0, or leave empty.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByTestId('save-bar-message')).toHaveTextContent(
      'Fix the highlighted fields'
    );
    expect(saveProjectSettings).not.toHaveBeenCalled();
  });
});
