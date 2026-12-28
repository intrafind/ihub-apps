// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Governance → Read chats of a person: opening an access with a reason, the chats it
 * covers, and a chat that opens only through an access of one's own.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockCall = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: (...args) => mockCall(...args)
}));

const mockFetchChat = jest.fn();
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChat: (...args) => mockFetchChat(...args)
}));
jest.mock('../../../client/src/features/chat/components/ArtifactViewerHost', () => ({
  __esModule: true,
  default: ({ children }) => children
}));
jest.mock('../../../client/src/features/chat/components/ChatMessageList', () => ({
  __esModule: true,
  default: ({ messages, readOnly }) => (
    <ul data-readonly={readOnly}>
      {messages.map(({ id, content }) => (
        <li key={id}>{content}</li>
      ))}
    </ul>
  )
}));
jest.mock('../../../client/src/features/chat/hooks/useChatMessages', () => ({
  __esModule: true,
  transformStoredMessages: messages => messages
}));

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const page = name => require(`../../../client/src/features/admin/pages/${name}`).default;
const AccessPage = page('AdminGovernanceAccessPage');
const ChatPage = page('AdminGovernanceChatPage');
const ChatAccessSection =
  require('../../../client/src/features/admin/components/ChatAccessSection').default;

const ACCESSES = '/admin/governance/accesses';
const ACCESS = {
  id: 'gac_1',
  person: { id: 'b', name: 'Bob' },
  reason: 'Ticket 4711',
  from: '2026-01-01',
  to: null,
  openedBy: { id: 'a', name: 'Ada' },
  isOwn: true,
  createdAt: '2026-12-28T10:00:00Z',
  expiresAt: '2027-01-04T10:00:00Z'
};
const CHAT = {
  id: 'chat-1',
  title: 'Holiday plans',
  kind: 'chat',
  app: { id: 'chat', name: { en: 'Chat' } },
  messageCount: 2,
  createdAt: '2026-02-01T10:00:00Z',
  lastMessageAt: '2026-02-01T10:05:00Z'
};

let accesses;
beforeEach(() => {
  accesses = [ACCESS];
  mockFetchChat.mockReset();
  mockCall.mockReset();
  mockCall.mockImplementation(async (url, options = {}) => {
    if (url === '/admin/governance/members') return { data: { items: [] } };
    if (url === '/admin/governance/candidates') {
      return { data: { items: [{ id: 'b', name: 'Bob', username: 'bob' }] } };
    }
    if (options.method === 'POST') return { status: 201, data: ACCESS };
    if (options.method === 'DELETE') {
      accesses = [];
      return { status: 204 };
    }
    if (url === ACCESSES) return { data: { items: [...accesses] } };
    if (url.startsWith(`${ACCESSES}/gac_1/chats`)) {
      return url.includes('cursor=next')
        ? {
            data: {
              items: [{ ...CHAT, id: 'chat-2', title: null, kind: 'temporary', messageCount: 1 }],
              nextCursor: null
            }
          }
        : { data: { items: [CHAT], nextCursor: 'next' } };
    }
    throw new Error(`Unexpected call: ${url}`);
  });
});

const show = async path => {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/governance" element={<ChatAccessSection />} />
          <Route path="/admin/governance/accesses/:accessId" element={<AccessPage />} />
          <Route path="/admin/governance/accesses/:accessId/chats/:chatId" element={<ChatPage />} />
        </Routes>
      </MemoryRouter>
    );
  });
};
const click = async element => {
  await act(async () => {
    fireEvent.click(element);
  });
};
const posts = () => mockCall.mock.calls.filter(([, options]) => options?.method === 'POST');

describe('opening an access', () => {
  test('takes a person and a reason, and leads to the chats', async () => {
    await show('/admin/governance');
    const open = screen.getByRole('button', { name: 'Open access' });
    await click(open);
    expect(screen.getByTestId('chat-access-error')).toHaveTextContent('Choose a person first.');
    await click(screen.getByRole('button', { name: 'Choose a person' }));
    await click(screen.getByRole('option', { name: /Bob/ }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  why ' } });
    await click(open);
    expect(screen.getByTestId('chat-access-error')).toHaveTextContent(/at least 5 characters/);
    expect(posts()).toEqual([]);

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: ' Ticket 4711 ' } });
    fireEvent.change(screen.getByLabelText('From (optional)'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('Ends after'), { target: { value: '1' } });
    await click(open);
    expect(posts()).toEqual([
      [
        ACCESSES,
        {
          method: 'POST',
          body: { userId: 'b', reason: 'Ticket 4711', days: 1, from: '2026-01-01' }
        }
      ]
    ]);
    expect(await screen.findByRole('heading', { name: 'Chats of Bob' })).toBeInTheDocument();
  });

  test('shows the open accesses; another member’s can be ended but not used', async () => {
    accesses = [{ ...ACCESS, isOwn: false, openedBy: { id: 'c', name: 'Cleo' } }];
    await show('/admin/governance');
    const list = within(screen.getByTestId('chat-access-list'));
    expect(list.getByText(/Chats of Bob · since/)).toBeInTheDocument();
    expect(list.getByText('Reason: Ticket 4711')).toBeInTheDocument();
    expect(list.getByText('Only Cleo can read through it.')).toBeInTheDocument();
    expect(list.queryByRole('link')).not.toBeInTheDocument();
    await click(list.getByRole('button', { name: 'End the access to the chats of Bob' }));
    await click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'End access' })
    );
    expect(mockCall).toHaveBeenCalledWith(`${ACCESSES}/gac_1`, { method: 'DELETE' });
    expect(screen.queryByTestId('chat-access-list')).not.toBeInTheDocument();
  });
});

describe('the chats of an access', () => {
  test('are listed page by page with a link to each', async () => {
    await show(`${ACCESSES}/gac_1`);
    expect(screen.getByText('Reason: Ticket 4711')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Holiday plans' })).toHaveAttribute(
      'href',
      `${ACCESSES}/gac_1/chats/chat-1`
    );
    expect(screen.getByText(/Chat · 2 messages$/)).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Show more chats' }));
    expect(screen.getByRole('link', { name: 'Holiday plans' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Chat without a title' })).toBeInTheDocument();
    expect(screen.getByText(/1 message · Temporary$/)).toBeInTheDocument();
  });

  test('are not asked for when the access has ended or is somebody else’s', async () => {
    accesses = [{ ...ACCESS, isOwn: false }];
    await show(`${ACCESSES}/gac_1`);
    expect(screen.getByRole('heading', { name: 'This access has ended' })).toBeInTheDocument();
    expect(mockCall.mock.calls.map(([url]) => url)).toEqual([ACCESSES]);
  });
});

describe('a chat of another person', () => {
  const URL = `${ACCESSES}/gac_1/chats/chat-1`;

  test('is shown read-only, with whose it is and why', async () => {
    mockFetchChat.mockResolvedValue({
      chat: CHAT,
      messages: [{ id: 'm1', role: 'user', content: 'Where to?' }]
    });
    await show(URL);
    expect(screen.getByRole('note')).toHaveTextContent(
      'You are reading a chat of Bob. This is in the audit log. Reason: Ticket 4711'
    );
    expect(screen.getByRole('heading', { name: 'Holiday plans' })).toBeInTheDocument();
    expect(screen.getByText('Where to?').parentElement).toHaveAttribute('data-readonly', 'true');
  });

  test('is not asked for without an open access', async () => {
    accesses = [];
    await show(URL);
    expect(screen.getByRole('heading', { name: 'This access has ended' })).toBeInTheDocument();
    expect(mockFetchChat).not.toHaveBeenCalled();
  });

  test('says so when it is gone', async () => {
    mockFetchChat.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    await show(URL);
    expect(screen.getByRole('heading', { name: 'This chat cannot be opened' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the chats' })).toHaveAttribute(
      'href',
      `${ACCESSES}/gac_1`
    );
  });
});
