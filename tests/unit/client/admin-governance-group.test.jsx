// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The form of the Governance group: what its members may do, a name and a description, and
 * no setting that would hand its right to a group.
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, act } from '@testing-library/react';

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

const GOVERNANCE = {
  id: 'chat-governance',
  name: 'Governance',
  description: '',
  permissions: { governance: true },
  mappings: [],
  inherits: []
};

async function renderEditor(value, props = {}) {
  await act(async () => {
    render(<GroupFormEditor value={value} onChange={jest.fn()} resources={RESOURCES} {...props} />);
  });
}

afterEach(() => {
  mockLanguage = 'en';
});

describe('the Governance group in the editor', () => {
  test('explains the right and offers a name and a description only', async () => {
    const onChange = jest.fn();
    await renderEditor(GOVERNANCE, { onChange });
    expect(screen.getByTestId('governance-group-notice')).toHaveTextContent(
      "Members can read other people's chats"
    );
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText(/Group Name/), { target: { value: 'Compliance' } });
    expect(onChange).toHaveBeenCalledWith({ ...GOVERNANCE, name: 'Compliance' });
  });

  test('is explained in German', async () => {
    mockLanguage = 'de';
    await renderEditor(GOVERNANCE);
    expect(screen.getByTestId('governance-group-notice')).toHaveTextContent(
      'Mitglieder können Chats anderer Personen lesen'
    );
  });

  test('is no parent another group can inherit from', async () => {
    await renderEditor(group({}), {
      groups: { [GOVERNANCE.id]: GOVERNANCE, users: { id: 'users', name: 'Standard users' } }
    });
    expect(document.body).not.toHaveTextContent('chat-governance');
    expect(screen.queryByText("Members can read other people's chats")).not.toBeInTheDocument();
  });
});
