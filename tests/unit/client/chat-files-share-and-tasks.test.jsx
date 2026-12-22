// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Slice 3 (#3159): the share dialog's control over uploaded files
 * (`uploadedFilesAccess`, `sharedFileIds`), and the file chips of a message that open
 * the Files drawer. The sources of a scheduled task: `task-sources.test.jsx`.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultValue, options) => {
      const template =
        typeof defaultValue === 'string' ? defaultValue : (defaultValue?.defaultValue ?? key);
      return String(template).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        String((options ?? defaultValue)?.[name] ?? '')
      );
    },
    i18n: { language: 'en' }
  })
}));

const mockApi = {
  fetchChatShares: jest.fn(),
  fetchChatFiles: jest.fn(),
  createChatShare: jest.fn(),
  lookupUsers: jest.fn(),
  revokeChatShare: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChatShares: (...args) => mockApi.fetchChatShares(...args),
  fetchChatFiles: (...args) => mockApi.fetchChatFiles(...args),
  createChatShare: (...args) => mockApi.createChatShare(...args),
  lookupUsers: (...args) => mockApi.lookupUsers(...args),
  revokeChatShare: (...args) => mockApi.revokeChatShare(...args)
}));

let mockPlatformConfig = {
  chats: {
    sharing: {
      enabled: true,
      allowUsers: true,
      allowAuthenticated: true,
      allowPublic: false
    }
  },
  uploads: { enabled: true, storageMode: 'original_and_text' }
};
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: mockPlatformConfig })
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildPath: path => path
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));

const ChatSharePanel =
  require('../../../client/src/features/chat/components/ChatSharePanel').default;

const FILES = [
  { id: 'file_a', name: 'plan.docx', hasOriginal: true },
  { id: 'file_b', name: 'salaries.csv', hasOriginal: false }
];

beforeEach(() => {
  Object.values(mockApi).forEach(fn => fn.mockReset());
  mockApi.fetchChatShares.mockResolvedValue({ items: [] });
  mockApi.fetchChatFiles.mockResolvedValue({ items: FILES });
  mockApi.createChatShare.mockResolvedValue({ share: { id: 'shr_1', mode: 'authenticated' } });
});

describe('ChatSharePanel: files you uploaded', () => {
  it('shares no file by default and offers the choice only when the chat has files', async () => {
    mockApi.fetchChatFiles.mockResolvedValue({ items: [] });
    const { unmount } = render(<ChatSharePanel chatId="chat-1" />);
    await waitFor(() => expect(mockApi.fetchChatFiles).toHaveBeenCalledWith('chat-1'));
    expect(screen.queryByTestId('share-files-access')).not.toBeInTheDocument();
    unmount();

    mockApi.fetchChatFiles.mockResolvedValue({ items: FILES });
    render(<ChatSharePanel chatId="chat-1" />);
    const group = await screen.findByTestId('share-files-access');
    expect(within(group).getByLabelText(/Do not share the files/)).toBeChecked();
    expect(within(group).queryByRole('list')).not.toBeInTheDocument();
  });

  it('sends no file fields while "do not share" is chosen', async () => {
    render(<ChatSharePanel chatId="chat-1" />);
    await screen.findByTestId('share-files-access');
    fireEvent.click(screen.getByRole('button', { name: /Create link/i }));
    await waitFor(() => expect(mockApi.createChatShare).toHaveBeenCalled());
    expect(mockApi.createChatShare.mock.calls[0][1]).not.toHaveProperty('uploadedFilesAccess');
    expect(mockApi.createChatShare.mock.calls[0][1]).not.toHaveProperty('sharedFileIds');
  });

  it('shares the text of the ticked files only', async () => {
    render(<ChatSharePanel chatId="chat-1" />);
    const group = await screen.findByTestId('share-files-access');
    fireEvent.click(within(group).getByLabelText(/Share the text of the files/));
    const list = within(group).getByRole('list', { name: 'Files to share' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.click(within(list).getByLabelText('salaries.csv'));

    fireEvent.click(screen.getByRole('button', { name: /Create link/i }));
    await waitFor(() => expect(mockApi.createChatShare).toHaveBeenCalled());
    expect(mockApi.createChatShare.mock.calls[0][1]).toMatchObject({
      uploadedFilesAccess: 'extracted_text',
      sharedFileIds: ['file_a']
    });
  });

  it('marks files that have no original and disables "original" when none has one', async () => {
    mockApi.fetchChatFiles.mockResolvedValue({ items: [FILES[1]] });
    render(<ChatSharePanel chatId="chat-1" />);
    const group = await screen.findByTestId('share-files-access');
    expect(within(group).getByLabelText(/Share the original files/)).toBeDisabled();
  });

  it('can share the originals, and says which file is text only', async () => {
    render(<ChatSharePanel chatId="chat-1" />);
    const group = await screen.findByTestId('share-files-access');
    fireEvent.click(within(group).getByLabelText(/Share the original files/));
    expect(within(group).getByText('(text only)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Create link/i }));
    await waitFor(() => expect(mockApi.createChatShare).toHaveBeenCalled());
    expect(mockApi.createChatShare.mock.calls[0][1]).toMatchObject({
      uploadedFilesAccess: 'original',
      sharedFileIds: ['file_a', 'file_b']
    });
  });
});
