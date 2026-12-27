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
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  getAdminApiErrorMessage: err => err?.message || 'error',
  makeAdminApiCall: (...args) => mockCall(...args)
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => '',
  buildPath: path => path,
  buildAssetUrl: path => path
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

let members;
let entries;
beforeEach(() => {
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

  test('is in German', async () => {
    mockLanguage = 'de';
    await show(<AdminGovernancePage />);
    expect(screen.getByTestId('governance-right')).toHaveTextContent(
      'Mitglieder können Chats anderer Personen lesen'
    );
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
