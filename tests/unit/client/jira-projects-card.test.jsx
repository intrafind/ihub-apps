// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The projects of the Jira integration on its admin page: only what differs
 * from the default is saved, a setting of a project the admin's own account
 * cannot see stays visible, and a missing connection offers to connect.
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';

const mockFetch = jest.fn();
const mockSave = jest.fn();
jest.mock('../../../client/src/api/integrationsAdminApi', () => ({
  fetchInstallationProjects: (...args) => mockFetch(...args),
  saveInstallationProjectSettings: (...args) => mockSave(...args)
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error.message
}));
jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: ({ message }) => <p>{message}</p>
}));
const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

const JiraProjectsCard =
  require('../../../client/src/features/admin/components/integrations/JiraProjectsCard').default;
const {
  useJiraProjectSettings
} = require('../../../client/src/features/admin/components/integrations/useJiraProjectSettings');
const {
  SaveSectionsBar,
  SaveSectionsProvider,
  useSaveSection
} = require('../../../client/src/features/admin/components/SaveSections');

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en } },
    parseMissingKeyHandler: key => `MISSING:${key}`
  });
});
beforeEach(() => {
  mockFetch.mockReset().mockResolvedValue({
    items: [
      { key: 'DEMO', name: 'Demo' },
      { key: 'HR', name: 'People' }
    ],
    truncated: false
  });
  mockSave.mockReset().mockResolvedValue({});
});

/** The page: it holds the edits, the card goes with its tab. */
function Page({ settings }) {
  const [shown, setShown] = useState(true);
  const { draft, setDraft, section } = useJiraProjectSettings({
    instanceId: 'jira',
    settings,
    onSaved: async () => {}
  });
  useSaveSection('jiraProjects', section);
  return (
    <>
      <button onClick={() => setShown(!shown)}>Other tab</button>
      {shown && (
        <JiraProjectsCard
          instanceId="jira"
          settings={settings}
          draft={draft}
          onDraftChange={setDraft}
        />
      )}
    </>
  );
}

const show = settings =>
  render(
    <MemoryRouter>
      <SaveSectionsProvider>
        <Page settings={settings} />
        <SaveSectionsBar />
      </SaveSectionsProvider>
    </MemoryRouter>
  );
const choose = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

test('saves the default and only the projects with their own setting', async () => {
  show(null);
  await screen.findByTestId('jira-project-HR');
  expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  choose('All other projects', 'read');
  choose('Access to Demo', 'write');
  choose('Content of Demo', 'outside');
  save();
  await waitFor(() =>
    expect(mockSave).toHaveBeenCalledWith('jira', {
      defaultAccess: 'read',
      projects: { DEMO: { name: 'Demo', access: 'write', content: 'outside' } }
    })
  );
  expect(document.body).not.toHaveTextContent('MISSING:');
});

test('taking the last setting back removes them all', async () => {
  show({ projects: { HR: { name: 'People', access: 'none' } } });
  await screen.findByTestId('jira-project-HR');
  expect(screen.getByLabelText('Content of People')).toBeDisabled();
  choose('Access to People', '');
  save();
  await waitFor(() => expect(mockSave).toHaveBeenCalledWith('jira', null));
});

test('shows a project with a setting that the own account does not see', async () => {
  show({ projects: { OLD: { name: 'Archive', access: 'none' } } });
  const row = await screen.findByTestId('jira-project-OLD');
  await waitFor(() =>
    expect(within(row).getByText('Your account does not see this project.')).toBeInTheDocument()
  );
});

test('finds the setting of a project whose key was renamed, and stores it under the new key', async () => {
  mockFetch.mockResolvedValue({ items: [{ key: 'PEOPLE', id: '2', name: 'People' }] });
  show({ projects: { HR: { id: '2', name: 'People', access: 'none' } } });
  await screen.findByTestId('jira-project-PEOPLE');
  expect(screen.queryByTestId('jira-project-HR')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Access to People')).toHaveValue('none');
  choose('Access to People', 'read');
  save();
  await waitFor(() =>
    expect(mockSave).toHaveBeenCalledWith('jira', {
      projects: { PEOPLE: { id: '2', name: 'People', access: 'read' } }
    })
  );
});

test('says nothing about a missing project when the list was cut off', async () => {
  mockFetch.mockResolvedValue({ items: [{ key: 'DEMO', name: 'Demo' }], truncated: true });
  show({ projects: { OLD: { name: 'Archive', access: 'none' } } });
  await screen.findByTestId('jira-project-DEMO');
  expect(screen.getByTestId('jira-project-OLD')).toBeInTheDocument();
  expect(screen.queryByText('Your account does not see this project.')).not.toBeInTheDocument();
});

test('keeps the edits while another tab is shown', async () => {
  show(null);
  await screen.findByTestId('jira-project-HR');
  choose('Access to People', 'none');
  fireEvent.click(screen.getByText('Other tab'));
  expect(screen.queryByTestId('jira-project-HR')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
  fireEvent.click(screen.getByText('Other tab'));
  await screen.findByTestId('jira-project-HR');
  expect(screen.getByLabelText('Access to People')).toHaveValue('none');
});

test('a failed save can be saved again after the edit is taken back', async () => {
  mockSave.mockRejectedValueOnce(new Error('connection lost'));
  show({ defaultAccess: 'none' });
  await screen.findByTestId('jira-project-HR');
  choose('All other projects', 'write');
  save();
  await screen.findByText(/connection lost/);
  choose('All other projects', 'none');
  save();
  await waitFor(() => expect(mockSave).toHaveBeenLastCalledWith('jira', { defaultAccess: 'none' }));
});

test('offers to connect, and keeps the settings editable', async () => {
  mockFetch.mockRejectedValue(
    Object.assign(new Error('no'), {
      response: { data: { code: 'INTEGRATION_AUTH_REQUIRED' } }
    })
  );
  show({ projects: { HR: { name: 'People', access: 'none' } } });
  expect(await screen.findByRole('link', { name: 'Connect Jira' })).toHaveAttribute(
    'href',
    '/settings/integrations'
  );
  expect(screen.getByLabelText('Access to People')).toBeEnabled();
  expect(screen.queryByText('Your account does not see this project.')).not.toBeInTheDocument();
});

test('a large Jira is searched and shown in parts', async () => {
  mockFetch.mockResolvedValue({
    items: Array.from({ length: 60 }, (_, i) => ({ key: `P${i}`, name: `Project ${i}` })),
    truncated: true
  });
  show(null);
  fireEvent.click(await screen.findByRole('button', { name: 'Show more (35 left)' }));
  expect(screen.getAllByTestId(/^jira-project-/)).toHaveLength(50);
  fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'p59' } });
  expect(screen.getAllByTestId(/^jira-project-/)).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'zzz' } });
  expect(screen.getByText('No project matches your search.')).toBeInTheDocument();
});
