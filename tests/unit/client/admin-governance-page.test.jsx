// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Governance is the only page that changes who may read other people's chats:
 * the group page leads to it, the group list and the user form only show the group.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockCall = jest.fn();
// The group page shows its Sub-agents section with the preview feature only.
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => false })
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  getAdminApiErrorMessage: err => err?.message || 'error',
  makeAdminApiCall: (...args) => mockCall(...args)
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => '',
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildApiUrl: path => `/api${path}`
}));

let mockUser;
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  __esModule: true,
  useOptionalAuth: () => ({ user: mockUser, refreshUser: async () => {} })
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

const page = name => require(`../../../client/src/features/admin/pages/${name}`).default;
const AdminGovernancePage = page('AdminGovernancePage');
const AdminGroupEditPage = page('AdminGroupEditPage');
const AdminGroupsPage = page('AdminGroupsPage');
const UserFormEditor =
  require('../../../client/src/features/admin/components/UserFormEditor').default;
const { assignableGroups } = require('../../../client/src/features/admin/utils/assignableGroups');

const ID = 'chat-governance';
const GROUPS = {
  [ID]: { id: ID, name: 'Governance', permissions: { governance: true } },
  users: { id: 'users', name: 'Standard users', permissions: {} }
};
const USERS = {
  a: { id: 'a', username: 'ada', name: 'Ada', active: true },
  b: { id: 'b', username: 'bob', name: 'Bob', active: true }
};

const EXPORT = {
  id: 'cex_1',
  scope: 'all',
  person: null,
  from: null,
  to: null,
  status: 'running',
  error: null,
  progress: { done: 1, total: 4 },
  counts: null,
  files: [],
  startedBy: { id: 'a', name: 'Ada' },
  isOwn: true,
  createdAt: '2026-12-27T10:00:00Z',
  finishedAt: null,
  expiresAt: null
};
const FINISHED = {
  ...EXPORT,
  status: 'done',
  counts: { chats: 4, messages: 20, files: 2, missingFiles: 1 },
  files: [{ bytes: 2048 }, { bytes: 1024 }],
  finishedAt: '2026-12-27T10:05:00Z',
  expiresAt: '2026-12-28T10:05:00Z'
};

let members;
let entries;
let chatExports;
let settings;
let settingsError;
beforeEach(() => {
  settings = { ownChatExport: false };
  settingsError = null;
  chatExports = [];
  mockLanguage = 'en';
  mockUser = { id: 'a', isAdmin: true };
  members = [];
  entries = [];
  mockCall.mockReset();
  mockCall.mockImplementation(async (url, options = {}) => {
    if (url === '/admin/auth/users') return { data: { users: USERS } };
    if (url === '/admin/groups') return { data: { groups: GROUPS } };
    if (url === '/admin/governance/candidates') return { data: { items: Object.values(USERS) } };
    if (url.startsWith('/admin/governance/record?kind=reads')) {
      const second = url.includes('cursor=next');
      return {
        data: {
          items: [
            {
              ts: '2026-12-26T10:00:00Z',
              summary: "Read another person's chat",
              actor: { name: 'Ada Lovelace' },
              resourceId: second ? 'chat-2' : 'chat-1'
            }
          ],
          nextCursor: second ? null : 'next'
        }
      };
    }
    if (url.startsWith('/admin/governance/record')) return { data: { items: [...entries] } };
    if (url === '/admin/governance/settings') {
      if (options.method === 'PATCH') {
        if (settingsError) throw settingsError;
        settings = options.body;
      }
      return { data: settings };
    }
    if (url === '/admin/governance/exports' && options.method === 'POST') {
      const { userId, from = null, to = null } = options.body;
      const started = {
        ...EXPORT,
        from,
        to,
        ...(userId ? { scope: 'person', person: { id: userId, name: USERS[userId].name } } : {})
      };
      chatExports = [started];
      return { status: 201, data: { ...started, password: 'abcd-efgh' } };
    }
    if (url === '/admin/governance/exports') return { data: { items: [...chatExports] } };
    if (url.startsWith('/admin/governance/exports/') && options.method === 'DELETE') {
      chatExports = [];
      return { status: 204 };
    }
    if (options.method === 'POST') {
      members = options.body.userIds.map(id => USERS[id]);
      entries = [
        {
          ts: '2026-12-25T10:00:00Z',
          summary: "May now read other people's chats (Governance): bob",
          actor: { name: 'Ada Lovelace' }
        }
      ];
      return { status: 201, data: { items: members } };
    }
    return { data: { items: [...members] } };
  });
});

const show = async element => {
  await act(async () => {
    render(<MemoryRouter>{element}</MemoryRouter>);
  });
};

describe('Admin → Governance', () => {
  test('says what the right is, and that nobody has it', async () => {
    await show(<AdminGovernancePage />);
    expect(screen.getByTestId('governance-right')).toHaveTextContent(
      "Members can read other people's chats"
    );
    expect(await screen.findByTestId('group-members-empty')).toHaveTextContent(
      "Nobody can read other people's chats."
    );
    expect(screen.getByRole('link', { name: 'Open in the audit log' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/admin\/audit-log\?resource=governance&from=\d{4}-\d\d-\d\d$/)
    );
  });

  test('adds a person through its own route and shows the entry at once', async () => {
    await show(<AdminGovernancePage />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Bob/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Add 1/ }));
    });
    expect(mockCall).toHaveBeenCalledWith('/admin/governance/members', {
      method: 'POST',
      body: { userIds: ['b'] }
    });
    expect(
      await within(screen.getByTestId('governance-record')).findByText(/\(Governance\): bob$/)
    ).toBeInTheDocument();
    const when = within(screen.getByTestId('governance-record')).getByText(/Ada Lovelace$/);
    expect(when).toHaveTextContent(/2026/);
  });

  test('shows who read what, page by page', async () => {
    await show(<AdminGovernancePage />);
    const record = within(screen.getByTestId('governance-record'));
    await act(async () => {
      fireEvent.click(record.getByRole('button', { name: 'Who read what' }));
    });
    expect(record.getByText(/Ada Lovelace · chat-1$/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(record.getByRole('button', { name: 'Show more' }));
    });
    expect(record.getByText(/chat-1$/)).toBeInTheDocument();
    expect(record.getByText(/chat-2$/)).toBeInTheDocument();
    expect(record.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  test('asks and links nothing a member without admin rights cannot open', async () => {
    mockUser = { id: 'a', isGovernance: true, permissions: {} };
    await show(<AdminGovernancePage />);
    expect(await screen.findByRole('checkbox', { name: /Bob/ })).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toEqual([]);
    for (const [url] of mockCall.mock.calls) expect(url).toMatch(/^\/admin\/governance\//);
  });

  test('lets people export their own chats, and says when that could not be saved', async () => {
    await show(<AdminGovernancePage />);
    const card = within(screen.getByTestId('own-chat-export-switch'));
    const toggle = card.getByRole('switch', { name: 'People can export their own chats' });
    expect(toggle).not.toBeChecked();
    await act(async () => fireEvent.click(toggle));
    expect(mockCall).toHaveBeenCalledWith('/admin/governance/settings', {
      method: 'PATCH',
      body: { ownChatExport: true }
    });
    expect(toggle).toBeChecked();

    settingsError = new Error('offline');
    await act(async () => fireEvent.click(toggle));
    expect(toggle).toBeChecked();
    expect(card.getByText(/could not be saved|offline/)).toBeInTheDocument();
  });

  test('is in German', async () => {
    mockLanguage = 'de';
    await show(<AdminGovernancePage />);
    expect(screen.getByTestId('governance-right')).toHaveTextContent(
      'Mitglieder können Chats anderer Personen lesen'
    );
  });
});

describe('the export of chats', () => {
  const card = () => within(screen.getByTestId('chat-export'));
  const posts = () => mockCall.mock.calls.filter(([, options]) => options?.method === 'POST');
  const click = async button => {
    await act(async () => {
      fireEvent.click(button);
    });
  };
  beforeEach(() => {
    mockUser = { id: 'a', isAdmin: true, isGovernance: true };
  });

  test('is for members only', async () => {
    mockUser = { id: 'a', isAdmin: true };
    await show(<AdminGovernancePage />);
    expect(screen.queryByTestId('chat-export')).not.toBeInTheDocument();
    for (const [url] of mockCall.mock.calls) expect(url).not.toMatch(/exports/);
  });

  test('of all chats asks first, shows the password once and follows the export', async () => {
    jest.useFakeTimers();
    try {
      await show(<AdminGovernancePage />);
      await click(card().getByRole('button', { name: 'Start export' }));
      expect(posts()).toEqual([]);
      const question = screen.getByRole('alertdialog');
      expect(question).toHaveTextContent('Export the chats of everybody?');
      await click(within(question).getByRole('button', { name: 'Start export' }));
      expect(posts()).toEqual([['/admin/governance/exports', { method: 'POST', body: {} }]]);

      const reveal = screen.getByRole('dialog');
      expect(within(reveal).getByLabelText('Password')).toHaveValue('abcd-efgh');
      await click(within(reveal).getByRole('button', { name: 'Done' }));
      await click(within(reveal).getByRole('button', { name: 'Close anyway' }));
      expect(screen.queryByDisplayValue('abcd-efgh')).not.toBeInTheDocument();

      expect(card().getByText('1 of 4 chats')).toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Start export' })).toBeDisabled();
      // The server restarts: the page keeps looking.
      chatExports = null;
      for (let look = 0; look < 3; look += 1) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(3000);
        });
      }
      expect(card().getByRole('button', { name: 'Retry' })).toBeInTheDocument();
      chatExports = [FINISHED];
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      expect(card().queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      expect(card().getByRole('link', { name: 'File 1 of 2 (2.0 KB)' })).toHaveAttribute(
        'href',
        '/api/admin/governance/exports/cex_1/files/1'
      );
      expect(card().getByText(/Chats: 4, messages: 20, files: 2\./)).toHaveTextContent(
        'No longer on the server: 1 files.'
      );
      expect(card().getByRole('button', { name: 'Start export' })).toBeEnabled();

      // Nothing runs any more: the page stops asking.
      mockCall.mockClear();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(mockCall).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test('of one person names the person and the period', async () => {
    await show(<AdminGovernancePage />);
    await click(card().getByRole('radio', { name: 'One person' }));
    await click(card().getByRole('button', { name: 'Start export' }));
    expect(card().getByTestId('chat-export-error')).toHaveTextContent('Choose a person first.');

    await click(card().getByRole('button', { name: 'Choose a person' }));
    await click(card().getByRole('option', { name: /Bob/ }));
    fireEvent.change(card().getByLabelText('From (optional)'), { target: { value: '2026-02-01' } });
    fireEvent.change(card().getByLabelText('To (optional)'), { target: { value: '2026-01-01' } });
    await click(card().getByRole('button', { name: 'Start export' }));
    expect(card().getByTestId('chat-export-error')).toHaveTextContent('must not be after');
    expect(posts()).toEqual([]);

    fireEvent.change(card().getByLabelText('To (optional)'), { target: { value: '2026-02-28' } });
    await click(card().getByRole('button', { name: 'Start export' }));
    expect(posts()[0][1].body).toEqual({ userId: 'b', from: '2026-02-01', to: '2026-02-28' });
    expect(card().getByText('Chats of Bob · 2/1/2026 to 2/28/2026')).toBeInTheDocument();
  });

  test('of another member can be deleted, not downloaded', async () => {
    chatExports = [{ ...FINISHED, isOwn: false, startedBy: { id: 'b', name: 'Bob' } }];
    await show(<AdminGovernancePage />);
    expect(card().getByText('Only Bob can download it.')).toBeInTheDocument();
    expect(card().queryByRole('link')).not.toBeInTheDocument();
    await click(card().getByRole('button', { name: 'Delete the export: All chats' }));
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(mockCall).toHaveBeenCalledWith('/admin/governance/exports/cex_1', { method: 'DELETE' });
    expect(screen.queryByTestId('chat-export-cex_1')).not.toBeInTheDocument();
  });

  test('says why it failed', async () => {
    chatExports = [{ ...EXPORT, status: 'failed', error: { code: 'EXPORT_NO_SPACE' } }];
    await show(<AdminGovernancePage />);
    expect(card().getByText(/too little free disk space/)).toBeInTheDocument();
  });
});

describe('the group elsewhere', () => {
  test('its group page leads to the Governance page', async () => {
    await act(async () => {
      render(
        <MemoryRouter initialEntries={[`/admin/groups/${ID}`]}>
          <Routes>
            <Route path="/admin/groups/:groupId" element={<AdminGroupEditPage />} />
            <Route path="/admin/governance" element={<p>the page</p>} />
          </Routes>
        </MemoryRouter>
      );
    });
    expect(screen.getByText('the page')).toBeInTheDocument();
  });

  test('the group list offers to open the page, and nothing that changes the group', async () => {
    await show(<AdminGroupsPage />);
    const row = (await screen.findByText('ID: chat-governance')).closest('tr');
    expect(within(row).getByRole('button', { name: /Open Governance/ })).toBeInTheDocument();
    expect(
      within(row).queryByRole('button', { name: /^(Edit|Clone|Delete)/ })
    ).not.toBeInTheDocument();
  });

  test('the user form shows the membership and keeps it when other groups change', async () => {
    const onChange = jest.fn();
    await show(
      <UserFormEditor
        value={{ id: 'a', username: 'ada', internalGroups: ['users', ID] }}
        onChange={onChange}
        availableGroups={Object.values(assignableGroups(GROUPS))}
      />
    );
    expect(screen.getByTestId('user-governance-member')).toHaveTextContent('Open Governance');
    expect(screen.queryByText('Governance')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Remove.*Standard users/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ internalGroups: [ID] }));
  });
});
