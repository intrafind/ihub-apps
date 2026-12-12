// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook } from '@testing-library/react';

/**
 * The Office add-in and the browser extension (both send through
 * `useOfficeChatAdapter`) stay on the app chat POST (#3777): they ask
 * `useAppChat` for it, whatever the server advertises. What `useAppChat` does
 * with `messagesRoute: false` is pinned in `chat-messages-route.test.jsx`.
 */

const mockUseAppChat = jest.fn(() => ({ sendMessage: jest.fn(), messages: [] }));
jest.mock('../../../client/src/features/chat/hooks/useAppChat', () => ({
  __esModule: true,
  default: (...args) => mockUseAppChat(...args)
}));
jest.mock('../../../client/src/features/chat/hooks/useStoredChatHydration', () => ({
  __esModule: true,
  default: () => ({ chatSettings: null, chatVariables: null })
}));
jest.mock('../../../client/src/features/office/contexts/EmbeddedHostContext', () => ({
  __esModule: true,
  useEmbeddedHost: () => ({ readMessageContext: async () => ({ available: false }) }),
  applyHostContextFlags: ctx => ctx
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: { chats: { messagesRoute: true } } })
}));
jest.mock('../../../client/src/features/office/utilities/buildChatApiMessages', () => ({
  __esModule: true,
  buildHostItems: () => [],
  buildImageDataFromMailAttachments: () => null,
  buildFileDataFromMailAttachments: () => null,
  collectAttachmentsForSend: () => []
}));
jest.mock('../../../client/src/features/chat/utils/chatFileUpload', () => ({
  __esModule: true,
  preUploadAvailable: () => false,
  resolveUploadMode: () => 'inline'
}));
jest.mock('../../../client/src/features/office/utilities/outlookMailContext', () => ({
  __esModule: true,
  fetchCurrentMailEml: async () => null
}));

const useOfficeChatAdapter =
  require('../../../client/src/features/office/hooks/useOfficeChatAdapter').default;

test('the adapter of the add-in and the extension keeps the app chat POST', () => {
  renderHook(() => useOfficeChatAdapter({ appId: 'mail', chatId: 'office-1' }));
  expect(mockUseAppChat).toHaveBeenCalledWith(
    expect.objectContaining({ appId: 'mail', chatId: 'office-1', messagesRoute: false })
  );
});
