// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Bulk edit of an installation's actions (Overview → Actions): filter by what
 * an action does, select many, set what they are ("Treat as") and how they ask
 * ("Approval"), or apply the recommended setup. Nothing is saved until the
 * page's save bar saves it: the side effects through
 * `POST …/actions/_set-side-effects`, the modes through the approval.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';

const mockApi = {
  fetchInstalledIntegration: jest.fn(),
  fetchInstalledIntegrations: jest.fn(),
  updateInstalledIntegration: jest.fn(),
  testInstalledIntegration: jest.fn(),
  deleteInstalledIntegration: jest.fn(),
  setInstalledIntegrationEnabled: jest.fn(),
  fetchAdminApps: jest.fn(),
  fetchAdminPlatformConfig: jest.fn(),
  markInstalledIntegrationActionsReviewed: jest.fn(),
  fetchIntegrationDefinition: jest.fn(),
  installIntegration: jest.fn(),
  fetchIntegrationAction: jest.fn(),
  saveIntegrationInstructions: jest.fn(),
  setInstalledIntegrationApproval: jest.fn(),
  setIntegrationActionSideEffects: jest.fn()
};
jest.mock('../../../client/src/api/integrationsAdminApi', () => ({
  fetchInstalledIntegration: (...args) => mockApi.fetchInstalledIntegration(...args),
  fetchInstalledIntegrations: (...args) => mockApi.fetchInstalledIntegrations(...args),
  updateInstalledIntegration: (...args) => mockApi.updateInstalledIntegration(...args),
  testInstalledIntegration: (...args) => mockApi.testInstalledIntegration(...args),
  deleteInstalledIntegration: (...args) => mockApi.deleteInstalledIntegration(...args),
  setInstalledIntegrationEnabled: (...args) => mockApi.setInstalledIntegrationEnabled(...args),
  fetchIntegrationDefinitionFile: jest.fn(),
  markInstalledIntegrationActionsReviewed: (...args) =>
    mockApi.markInstalledIntegrationActionsReviewed(...args),
  fetchIntegrationDefinition: (...args) => mockApi.fetchIntegrationDefinition(...args),
  installIntegration: (...args) => mockApi.installIntegration(...args),
  testIntegrationDraft: jest.fn(),
  fetchIntegrationConnections: jest.fn().mockResolvedValue([]),
  fetchIntegrationAction: (...args) => mockApi.fetchIntegrationAction(...args),
  saveIntegrationInstructions: (...args) => mockApi.saveIntegrationInstructions(...args),
  setInstalledIntegrationApproval: (...args) => mockApi.setInstalledIntegrationApproval(...args),
  setIntegrationActionSideEffects: (...args) => mockApi.setIntegrationActionSideEffects(...args)
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  fetchAdminApps: (...args) => mockApi.fetchAdminApps(...args),
  fetchAdminPlatformConfig: (...args) => mockApi.fetchAdminPlatformConfig(...args),
  fetchAdminGroups: jest.fn().mockResolvedValue({
    groups: {
      staff: { name: 'Staff', permissions: { integrations: ['ifinder'] } },
      guests: { name: 'Guests', permissions: { integrations: ['type:storage'] } }
    }
  }),
  getAdminApiErrorMessage: err => err?.message || 'error',
  makeAdminApiCall: jest.fn(),
  listCredentials: jest.fn().mockResolvedValue([])
}));
// runtimeBasePath uses `import.meta`, which the Jest transform cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => ''
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/admin/components/IntegrationTestResults', () => ({
  __esModule: true,
  default: ({ title }) => <div data-testid="test-results">{title}</div>
}));
jest.mock(
  '../../../client/src/features/admin/components/integrations/IntegrationReleaseNotes',
  () => ({ __esModule: true, default: () => <div data-testid="release-notes" /> })
);
jest.mock('../../../client/src/features/admin/components/OpenApiToolEditor', () => ({
  CredentialRefSelect: ({ id, label, value }) => (
    <div data-testid={`credential-${id}`}>
      {label}: {value}
    </div>
  )
}));

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

const AdminInstallationPage =
  require('../../../client/src/features/admin/pages/AdminInstallationPage').default;

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en } },
    // A key missing from en.json shows as the key, so the assertions below
    // catch it instead of passing on the code's English default.
    parseMissingKeyHandler: key => `MISSING:${key}`,
    saveMissing: false
  });
});

const GITHUB_DETAIL = {
  instance: {
    id: 'github',
    definition: 'mcp/github',
    definitionName: 'GitHub',
    definitionVersion: '1.1.1',
    label: 'GitHub',
    labelLocalized: { en: 'GitHub' },
    enabled: true,
    protocol: 'mcp',
    builtIn: false,
    auth: { mode: 'oauth-user' },
    approval: { default: 'always' },
    actions: { enabled: ['*'], disabled: [], overrides: {} }
  },
  values: {},
  actions: [
    {
      name: 'list_issues',
      toolId: 'github__list_issues',
      title: 'List issues',
      sideEffect: 'read'
    },
    { name: 'ui_get', toolId: 'github__ui_get', title: 'UI get', sideEffect: 'read' },
    {
      name: 'issue_write',
      toolId: 'github__issue_write',
      title: 'Write issue',
      sideEffect: 'write'
    },
    {
      name: 'delete_file',
      toolId: 'github__delete_file',
      title: 'Delete file',
      sideEffect: 'destructive'
    },
    { name: 'mystery', toolId: 'github__mystery', title: 'Mystery', sideEffect: 'unknown' }
  ],
  definition: {
    id: 'mcp/github',
    name: 'GitHub',
    version: '1.1.1',
    protocol: 'mcp',
    dynamicActions: true,
    authModes: ['oauth-user'],
    releases: [],
    install: [],
    actions: []
  }
};

let stored;

beforeEach(() => {
  jest.clearAllMocks();
  stored = structuredClone(GITHUB_DETAIL);
  mockApi.fetchInstalledIntegrations.mockResolvedValue({ items: [GITHUB_DETAIL.instance] });
  mockApi.fetchAdminApps.mockResolvedValue([]);
  mockApi.fetchInstalledIntegration.mockImplementation(async () => structuredClone(stored));
  mockApi.setInstalledIntegrationApproval.mockImplementation(async (id, approval) => {
    stored.instance.approval = approval;
    return {};
  });
  mockApi.setIntegrationActionSideEffects.mockImplementation(async (id, sideEffects) => {
    for (const action of stored.actions) {
      if (Object.hasOwn(sideEffects, action.name)) {
        action.sideEffectOverride = sideEffects[action.name];
      }
    }
    return { changed: Object.keys(sideEffects) };
  });
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/integrations/github']}>
      <Routes>
        <Route path="/admin/integrations/:instanceId" element={<AdminInstallationPage />} />
      </Routes>
    </MemoryRouter>
  );
}

const rows = () =>
  within(screen.getByTestId('installation-actions'))
    .getAllByRole('listitem')
    .map(li => li.querySelector('input[type="checkbox"]').getAttribute('data-testid'));
const pick = (testId, value) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const SAVE = { name: 'Save Changes' };

describe('installation page: bulk edit of actions', () => {
  test('the filter chips count and show the actions by what they do', async () => {
    renderPage();
    await screen.findByTestId('actions-bulk-toolbar');
    expect(screen.getByTestId('actions-filter-all')).toHaveTextContent('All5');
    expect(screen.getByTestId('actions-filter-read')).toHaveTextContent('Reads2');
    expect(screen.getByTestId('actions-filter-destructive')).toHaveTextContent('Deletes1');
    expect(screen.getByTestId('actions-filter-unknown')).toHaveTextContent('Not declared1');

    fireEvent.click(screen.getByTestId('actions-filter-read'));
    expect(screen.getByTestId('actions-filter-read')).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toEqual(['action-select-list_issues', 'action-select-ui_get']);
    expect(document.body.textContent).not.toMatch(/MISSING:/);
  });

  test('select the shown reads, treat them as read, and save only those', async () => {
    renderPage();
    await screen.findByTestId('actions-bulk-toolbar');
    fireEvent.click(screen.getByTestId('actions-filter-read'));
    fireEvent.click(screen.getByTestId('actions-select-shown'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    pick('actions-bulk-treat-as', 'read');
    expect(screen.getByTestId('action-confirmed-list_issues')).toHaveTextContent('confirmed');
    expect(screen.getByTestId('action-confirmed-ui_get')).toHaveTextContent('confirmed');

    fireEvent.click(await screen.findByRole('button', SAVE));
    await waitFor(() =>
      expect(mockApi.setIntegrationActionSideEffects).toHaveBeenCalledWith('github', {
        list_issues: 'read',
        ui_get: 'read'
      })
    );
    expect(mockApi.setInstalledIntegrationApproval).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', SAVE)).not.toBeInTheDocument());
  });

  test('apply recommended to all: reads free, changes ask, deletes always ask', async () => {
    renderPage();
    await screen.findByTestId('actions-bulk-toolbar');
    fireEvent.click(screen.getByTestId('actions-bulk-recommended'));
    expect(screen.getByLabelText('Ask before an action runs')).toHaveValue('writes');
    expect(screen.getByLabelText('Approval for Delete file')).toHaveValue('strict');

    fireEvent.click(await screen.findByRole('button', SAVE));
    await waitFor(() =>
      expect(mockApi.setInstalledIntegrationApproval).toHaveBeenCalledWith('github', {
        default: 'writes',
        actions: { delete_file: 'strict' }
      })
    );
    await waitFor(() =>
      expect(mockApi.setIntegrationActionSideEffects).toHaveBeenCalledWith('github', {
        list_issues: 'read',
        ui_get: 'read',
        issue_write: 'write',
        delete_file: 'destructive'
      })
    );
  });

  test('set the approval of the selected actions, and back to the integration', async () => {
    renderPage();
    await screen.findByTestId('actions-bulk-toolbar');
    fireEvent.click(screen.getByTestId('action-select-issue_write'));
    fireEvent.click(screen.getByTestId('action-select-delete_file'));
    pick('actions-bulk-mode', 'strict');
    expect(screen.getByLabelText('Approval for Write issue')).toHaveValue('strict');
    expect(screen.getByLabelText('Approval for Delete file')).toHaveValue('strict');
    pick('actions-bulk-mode', 'inherit');
    expect(screen.getByLabelText('Approval for Write issue')).toHaveValue('');
    expect(screen.queryByRole('button', SAVE)).not.toBeInTheDocument();
  });

  test('an admin value that differs from what the system says is shown as such', async () => {
    stored.actions[2].sideEffectOverride = 'read';
    renderPage();
    expect(await screen.findByTestId('action-confirmed-issue_write')).toHaveTextContent(
      'set by you; the system says: '
    );
  });

  test('the mode select names the four modes and explains the chosen one', async () => {
    renderPage();
    const select = await screen.findByLabelText('Ask before an action runs');
    const labels = within(select)
      .getAllByRole('option')
      .map(option => option.textContent);
    expect(labels).toEqual([
      'Platform default',
      'Never ask',
      "Don't ask for reads",
      'Ask (can be allowed for the chat)',
      'Always ask, every call'
    ]);
    expect(
      screen.getByText(/The user can allow an action for the rest of the chat\./)
    ).toBeInTheDocument();
  });
});
