// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The excerpt settings of Admin → Projects → Project settings
 * (`platform.projects.excerpts`): a save sends only what changed, the score as
 * a share although the form shows a percentage.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProjectSharingSettingsPanel from '../../../client/src/features/admin/components/ProjectSharingSettingsPanel';
import {
  SaveSectionsBar,
  SaveSectionsProvider
} from '../../../client/src/features/admin/components/SaveSections';
import { fetchProjectSettings, saveProjectSettings } from '../../../client/src/api/adminApi';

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

const SETTINGS = {
  sharing: { allowUsers: true, allowGroups: true, allowEveryone: false, allowCatalog: false },
  tierPolicy: 'ihub',
  defaultAppId: '',
  limits: {
    maxFiles: 100,
    maxFileBytes: 1048576,
    maxProjectBytes: 1048576,
    maxProjectsPerUser: 20
  },
  loadAllMaxTokens: null,
  maxFilesCeiling: 200,
  excerpts: { placement: 'system', unit: 'section', maxSections: 12, minRelativeScore: 0.2 }
};

test('shows the stored values and saves what changed', async () => {
  fetchProjectSettings.mockResolvedValue(SETTINGS);
  saveProjectSettings.mockImplementation(async body => ({
    ...SETTINGS,
    excerpts: { ...SETTINGS.excerpts, ...body.excerpts }
  }));
  render(
    <SaveSectionsProvider>
      <ProjectSharingSettingsPanel />
      <SaveSectionsBar />
    </SaveSectionsProvider>
  );
  const place = await screen.findByLabelText('Where the sections go');
  expect(place).toHaveValue('system');
  expect(screen.getByLabelText('Most sections per question')).toHaveValue(12);
  const score = screen.getByLabelText('Minimum match (% of the best section)');
  expect(score).toHaveValue(20);

  fireEvent.change(place, { target: { value: 'message' } });
  fireEvent.change(screen.getByLabelText('What is sent of a section'), {
    target: { value: 'passage' }
  });
  fireEvent.change(score, { target: { value: '35' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(saveProjectSettings).toHaveBeenCalledTimes(1));
  expect(saveProjectSettings.mock.calls[0][0].excerpts).toEqual({
    placement: 'message',
    unit: 'passage',
    minRelativeScore: 0.35
  });
});
