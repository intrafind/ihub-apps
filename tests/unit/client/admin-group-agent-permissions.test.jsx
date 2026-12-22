// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The group editor's rows for agents: "Use agents", "Publish agents" and "Share agents", in
 * English and German, with their hints as accessible descriptions, and the
 * permission they write.
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, act } from '@testing-library/react';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

jest.mock('../../../client/src/api/integrationsAdminApi', () => ({
  __esModule: true,
  fetchInstalledIntegrations: async () => ({ data: [] })
}));

jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  getAdminApiErrorMessage: err => err?.message || 'error',
  fetchAdminModels: async () => [],
  makeAdminApiCall: async () => ({ data: {} }),
  previewAccessRestriction: async () => ({}),
  restrictItemAccess: async () => ({})
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => '',
  buildPath: path => path,
  buildAssetUrl: path => path
}));

let mockLanguage = 'en';
jest.mock('react-i18next', () => {
  const { enT, deT } = require('./helpers/i18nMock');
  const translations = {
    en: { t: enT, i18n: { language: 'en' } },
    de: { t: deT, i18n: { language: 'de' } }
  };
  return { useTranslation: () => translations[mockLanguage] };
});

const GroupFormEditor =
  require('../../../client/src/features/admin/components/GroupFormEditor').default;

const RESOURCES = { apps: [], models: [], prompts: [], workflows: [], skills: [] };

const group = permissions => ({
  id: 'pilots',
  name: 'Pilots',
  description: '',
  permissions: { apps: [], models: [], ...permissions },
  mappings: [],
  inherits: []
});

async function renderEditor(permissions = {}, onChange = jest.fn()) {
  await act(async () => {
    render(
      <GroupFormEditor value={group(permissions)} onChange={onChange} resources={RESOURCES} />
    );
  });
  return onChange;
}

afterEach(() => {
  mockLanguage = 'en';
});

describe('group editor: agents', () => {
  test('shows the rows with their hints after the personal workflow rows', async () => {
    await renderEditor({ agents: true });
    const ids = screen.getAllByRole('checkbox').map(box => box.id);
    const triggers = ids.indexOf('group-permission-user-workflow-triggers');
    expect(ids.slice(triggers + 1, triggers + 4)).toEqual([
      'group-permission-agents',
      'group-permission-publish-agents',
      'group-permission-agent-sharing'
    ]);
    const sharing = screen.getByRole('checkbox', { name: en.admin.groups.agentSharing });
    expect(sharing).not.toBeChecked();
    expect(sharing).toHaveAccessibleDescription(en.admin.groups.agentSharingHint);
    const use = screen.getByRole('checkbox', { name: en.admin.groups.agents });
    const publish = screen.getByRole('checkbox', { name: en.admin.groups.publishAgents });
    expect(use).toBeChecked();
    expect(publish).not.toBeChecked();
    expect(use).toHaveAccessibleDescription(en.admin.groups.agentsHint);
    expect(publish).toHaveAccessibleDescription(en.admin.groups.publishAgentsHint);
  });

  test('writes the permissions it changes', async () => {
    const onChange = await renderEditor();
    fireEvent.click(screen.getByRole('checkbox', { name: en.admin.groups.agents }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ permissions: expect.objectContaining({ agents: true }) })
    );
    fireEvent.click(screen.getByRole('checkbox', { name: en.admin.groups.publishAgents }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ permissions: expect.objectContaining({ publishAgents: true }) })
    );
    fireEvent.click(screen.getByRole('checkbox', { name: en.admin.groups.agentSharing }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ permissions: expect.objectContaining({ agentSharing: true }) })
    );
  });

  test('reads in German', async () => {
    mockLanguage = 'de';
    await renderEditor();
    expect(screen.getByRole('checkbox', { name: de.admin.groups.agents })).toBeInTheDocument();
    expect(de.admin.groups.agents).toBe('Agenten nutzen');
    expect(de.admin.groups.publishAgents).toBe('Agenten bereitstellen');
    expect(de.admin.groups.agentSharing).toBe('Agenten teilen');
  });
});
