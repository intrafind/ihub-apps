// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatPageHeader, {
  chatHeaderMenuItems
} from '../../../client/src/features/chat/components/ChatPageHeader';
import { deleteChat, renameChat } from '../../../client/src/api/endpoints/chats';

/**
 * The calm chat header of the iAssistant patterns (#4225): the title renamed
 * in place, Share and Sources as ghost buttons, and every other action of
 * today's header in the "More chat actions" menu.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) =>
      typeof fallback === 'string'
        ? fallback
        : (fallback?.defaultValue || key).replace(/\{\{(\w+)\}\}/g, (_, name) => fallback[name]),
    i18n: { language: 'en' }
  })
}));
const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  Link: ({ to, children, ...props }) => (
    <a href={to} {...props}>
      {children}
    </a>
  )
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', isAdmin: false } })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isBothEnabled: () => true, isEnabled: () => true })
}));
jest.mock('../../../client/src/features/apps/utils/appEditTarget', () => ({
  appEditPath: () => '/admin/apps/chat'
}));
jest.mock('../../../client/src/features/chat/components/ExportDialog', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/ConfirmDialog', () => ({
  __esModule: true,
  default: ({ isOpen, title, message, onConfirm }) =>
    isOpen ? (
      <div role="alertdialog" aria-label={title}>
        <p>{message}</p>
        <button type="button" onClick={onConfirm}>
          Confirm delete
        </button>
      </div>
    ) : null
}));
jest.mock('../../../client/src/api/endpoints/chats', () => ({
  renameChat: jest.fn(),
  deleteChat: jest.fn()
}));
jest.mock('../../../client/src/shared/hooks/chatListStore', () => ({
  invalidateChatsCache: jest.fn(),
  patchChatInCache: jest.fn(),
  removeChatFromCache: jest.fn()
}));

const t = (_key, fallback) => fallback;

const baseProps = {
  app: { id: 'chat', name: 'Chat' },
  title: 'Chat',
  description: 'Ask anything',
  appId: 'chat',
  chatId: 'c1',
  chatStored: true,
  conversationTitle: 'Trip to Paris',
  showClearButton: true,
  showShareButton: true,
  showSourcesButton: true,
  messages: [{ id: 'm', role: 'user', content: 'hi' }],
  onShare: jest.fn(),
  onToggleSources: jest.fn(),
  onClearChat: jest.fn(),
  onToggleConfig: jest.fn()
};

beforeEach(() => {
  renameChat.mockReset();
  mockNavigate.mockReset();
});

describe('chatHeaderMenuItems', () => {
  it('keeps the order and drops what the page does not offer', () => {
    const items = chatHeaderMenuItems({
      t,
      show: { newChat: true, compare: true, settings: true, deleteChat: true, share: false },
      checked: { compare: true },
      disabled: { compare: false },
      handlers: {}
    });
    expect(items.map(item => item.id)).toEqual(['newChat', 'compare', 'settings', 'deleteChat']);
    expect(items[1]).toMatchObject({ checked: true });
    expect(items[0].checked).toBeUndefined();
  });

  it('offers the handoff to an agent before deleting, only when the page passes it', () => {
    const onHandOff = jest.fn();
    expect(
      chatHeaderMenuItems({ t, show: { deleteChat: true }, handlers: {} }).map(item => item.id)
    ).toEqual(['deleteChat']);
    const items = chatHeaderMenuItems({
      t,
      show: { handoff: true, deleteChat: true },
      handlers: { handoff: onHandOff }
    });
    expect(items.map(item => item.id)).toEqual(['handoff', 'deleteChat']);
    expect(items[0].label).toBe('Hand over to an agent');
    items[0].onSelect();
    expect(onHandOff).toHaveBeenCalled();
  });
});

describe('ChatPageHeader', () => {
  it('shows the chat title, the app name, Share and Sources', () => {
    render(<ChatPageHeader {...baseProps} sourcesOpen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Trip to Paris' })).toBeInTheDocument();
    expect(screen.getByTestId('chat-header-app')).toHaveTextContent('Chat');
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    const sources = screen.getByRole('button', { name: 'Sources' });
    expect(sources).toHaveAttribute('aria-expanded', 'true');
    expect(sources).toHaveAttribute('aria-controls', 'workspace-pane');
    fireEvent.click(sources);
    expect(baseProps.onToggleSources).toHaveBeenCalled();
  });

  it('falls back to the app name before the chat has a title', () => {
    render(<ChatPageHeader {...baseProps} conversationTitle={null} chatStored={false} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Chat' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename chat' })).not.toBeInTheDocument();
  });

  it('links the name of an agent to its page, under the title and as the heading', () => {
    const agent = { id: 'agt_1', name: 'Weekly report', agent: { id: 'agt_1', version: 1 } };
    const props = { ...baseProps, app: agent, title: agent.name, appId: agent.id };
    const { rerender } = render(<ChatPageHeader {...props} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Trip to Paris' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Weekly report' })).toHaveAttribute(
      'href',
      '/agents/agt_1'
    );
    expect(screen.queryByTestId('chat-header-app')).not.toBeInTheDocument();

    rerender(<ChatPageHeader {...props} conversationTitle={null} chatStored={false} />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Weekly report' });
    expect(heading.querySelector('a')).toHaveAttribute('href', '/agents/agt_1');
    expect(screen.queryByTestId('chat-header-app')).not.toBeInTheDocument();
  });

  it('renames the chat on Enter and shows the stored title', async () => {
    renameChat.mockResolvedValue({ title: 'Trip to Rome' });
    render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename chat' }));
    const field = screen.getByRole('textbox', { name: 'Rename chat' });
    fireEvent.change(field, { target: { value: 'Trip to Rome ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Trip to Rome' })).toBeInTheDocument()
    );
    expect(renameChat).toHaveBeenCalledWith('c1', 'Trip to Rome');
  });

  it('keeps the title when the rename is cancelled with Escape', () => {
    render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename chat' }));
    const field = screen.getByRole('textbox', { name: 'Rename chat' });
    fireEvent.change(field, { target: { value: 'Something else' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(renameChat).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Trip to Paris' })).toBeInTheDocument();
  });

  it('lists the other actions in the menu, following the props', () => {
    render(
      <ChatPageHeader
        {...baseProps}
        showCompareModeToggle
        compareModeActive
        showParametersButton
        parametersVisible={false}
      />
    );
    const more = screen.getByRole('button', { name: 'More chat actions' });
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More chat actions' });
    const names = Array.from(menu.querySelectorAll('[role^="menuitem"]')).map(
      item => item.textContent
    );
    expect(names).toEqual([
      'New Chat',
      'Export',
      'Compare Mode',
      'Parameters',
      'Settings',
      'Edit App',
      'Back to apps list',
      'Delete chat'
    ]);
    expect(screen.getByRole('menuitemcheckbox', { name: 'Compare Mode' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('menuitem', { name: 'New Chat' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Export' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it('runs an item and asks before deleting the chat', () => {
    render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(baseProps.onToggleConfig).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    });
    expect(screen.getByRole('alertdialog', { name: 'Delete chat' })).toBeInTheDocument();
  });

  it('forgets a rename when another chat is shown', async () => {
    renameChat.mockResolvedValue({ title: 'Trip to Rome' });
    const { rerender } = render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename chat' }));
    const field = screen.getByRole('textbox', { name: 'Rename chat' });
    fireEvent.change(field, { target: { value: 'Trip to Rome' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByRole('heading', { level: 1, name: 'Trip to Rome' });
    rerender(<ChatPageHeader {...baseProps} chatId="c2" conversationTitle="Budget" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Budget' })).toBeInTheDocument();
  });

  it('keeps a rename answered after a switch off the chat now shown', async () => {
    let answer;
    renameChat.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const { rerender } = render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename chat' }));
    const field = screen.getByRole('textbox', { name: 'Rename chat' });
    fireEvent.change(field, { target: { value: 'Trip to Rome' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    rerender(<ChatPageHeader {...baseProps} chatId="c2" conversationTitle="Budget" />);
    await act(async () => {
      answer({ title: 'Trip to Rome' });
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Budget' })).toBeInTheDocument();
  });

  it('names a chat without a title "Untitled chat" when asking to delete it', () => {
    render(<ChatPageHeader {...baseProps} conversationTitle={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete chat' });
    expect(dialog).toHaveTextContent('Delete “Untitled chat”?');
    expect(dialog).not.toHaveTextContent('Delete “Chat”?');
  });

  it('names the chat by its title when asking to delete it', () => {
    render(<ChatPageHeader {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete chat' })).toHaveTextContent(
      'Delete “Trip to Paris”?'
    );
  });

  it('leaves the chat it deleted through onChatDeleted', async () => {
    deleteChat.mockResolvedValue({});
    const onChatDeleted = jest.fn();
    render(<ChatPageHeader {...baseProps} onChatDeleted={onChatDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(onChatDeleted).toHaveBeenCalledTimes(1));
    expect(deleteChat).toHaveBeenCalledWith('c1');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('stays on the chat now shown when a delete is answered after a switch', async () => {
    let answer;
    deleteChat.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const onChatDeleted = jest.fn();
    const { rerender } = render(<ChatPageHeader {...baseProps} onChatDeleted={onChatDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'More chat actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    rerender(
      <ChatPageHeader
        {...baseProps}
        chatId="c2"
        conversationTitle="Budget"
        onChatDeleted={onChatDeleted}
      />
    );
    await act(async () => {
      answer({});
    });
    expect(deleteChat).toHaveBeenCalledWith('c1');
    expect(onChatDeleted).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('offers the app info before the chat has a title', () => {
    render(<ChatPageHeader {...baseProps} conversationTitle={null} />);
    const info = screen.getByRole('button', { name: 'App info' });
    fireEvent.click(info);
    expect(screen.getByRole('dialog', { name: 'App info' })).toHaveTextContent('Ask anything');
  });
});
