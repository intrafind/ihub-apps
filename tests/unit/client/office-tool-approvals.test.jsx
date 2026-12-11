// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

/**
 * Tool approvals in the Office add-in and the browser extension (issue #4176).
 *
 * The server only waits for a person's decision on a tool call that needs
 * approval when the chat tells it it can show the approval card
 * (`toolApprovalCapable`, sent by useAppChat with `toolApprovals: true` — see
 * chat-post-stream.test.jsx). Without it every such call is refused with
 * APPROVAL_REQUIRED_NO_USER, which is what broke the GitHub tools in Outlook.
 * Pinned here:
 *
 * - the Office chat adapter forwards `toolApprovals` to useAppChat (off by default),
 * - the Office chat panel — the Outlook pane, its pop-out window and the
 *   extension side panel all render it — turns it on, passes `onToolApproval`
 *   to the message list, which answers with the model, style, output format
 *   and language a typed message sends, and lets an MCP App view's own call
 *   show a card too.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultValue) => (typeof defaultValue === 'string' ? defaultValue : key),
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/features/upload/utils/fileProcessing', () => ({
  processDocumentFile: jest.fn(),
  resizeImageCanvas: jest.fn()
}));

// `runtimeBasePath` reads `import.meta.env`, which the CJS test transform
// cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildAssetUrl: path => path,
  buildApiUrl: path => `/api/${path}`,
  getBasePath: () => '',
  KNOWN_ROUTES: []
}));

jest.mock('../../../client/src/api', () => ({
  fetchApps: jest.fn(() => Promise.resolve([]))
}));

jest.mock('../../../client/src/features/office/contexts/OfficeConfigContext', () => ({
  useOfficeConfig: () => ({ starterPrompts: [], calendarStarterPrompts: [] })
}));

jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => null
}));

const mockSubmitToolApproval = jest.fn();
const mockUseAppChat = jest.fn();
jest.mock('../../../client/src/features/chat/hooks/useAppChat', () => ({
  __esModule: true,
  default: options => mockUseAppChat(options)
}));

jest.mock('../../../client/src/features/chat/hooks/useStoredChatHydration', () => ({
  __esModule: true,
  default: () => ({ chatSettings: null, chatVariables: null })
}));

jest.mock('../../../client/src/shared/hooks/useAppSettings', () => ({
  __esModule: true,
  default: () => ({
    models: [{ id: 'gpt' }],
    selectedModel: 'gpt',
    setSelectedModel: jest.fn(),
    enabledTools: [],
    setEnabledTools: jest.fn(),
    websearchEnabled: false,
    setWebsearchEnabled: jest.fn(),
    hostContextFlags: null,
    setHostContextFlags: jest.fn(),
    modelsLoading: false
  })
}));

jest.mock('../../../client/src/shared/hooks/useFileUploadHandler', () => ({
  __esModule: true,
  default: () => ({
    createUploadConfig: () => ({}),
    selectedFile: null,
    handleFileSelect: jest.fn(),
    showUploader: false,
    toggleUploader: jest.fn(),
    clearSelectedFile: jest.fn(),
    setSelectedFile: jest.fn()
  })
}));

jest.mock('../../../client/src/features/office/hooks/useOutlookMailContextSnapshot', () => ({
  __esModule: true,
  default: () => ({
    loading: false,
    ctx: null,
    visibleAttachments: [],
    removedAttachmentIds: new Set(),
    removeAttachment: jest.fn(),
    restoreAttachments: jest.fn(),
    buildSnapshotOverride: () => null,
    includeBody: true,
    setIncludeBody: jest.fn(),
    generation: 0
  })
}));

const mockMessageListProps = jest.fn();
jest.mock('../../../client/src/features/chat/components/ChatMessageList', () => ({
  __esModule: true,
  default: props => {
    mockMessageListProps(props);
    return null;
  }
}));

jest.mock('../../../client/src/features/chat/components/ChatInput', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/features/office/components/chat/OfficeContextStrip', () => ({
  __esModule: true,
  default: () => null
}));

const useOfficeChatAdapter =
  require('../../../client/src/features/office/hooks/useOfficeChatAdapter').default;
const OfficeChatPanel =
  require('../../../client/src/features/office/components/OfficeChatPanel').default;

const chatStub = () => ({
  messages: [],
  processing: false,
  hydrating: false,
  sendMessage: jest.fn(),
  submitToolApproval: mockSubmitToolApproval,
  clearMessages: jest.fn(),
  deleteMessage: jest.fn(),
  editMessage: jest.fn(),
  resendMessage: jest.fn(),
  cancelGeneration: jest.fn()
});

const app = {
  id: 'outlook-assistant',
  name: { en: 'Outlook assistant' },
  system: { en: 'You are helpful.' },
  starterPrompts: [],
  preferredStyle: 'concise',
  preferredOutputFormat: 'markdown'
};

const lastListProps = () => mockMessageListProps.mock.calls.at(-1)[0];

beforeEach(() => {
  mockUseAppChat.mockReset();
  mockUseAppChat.mockImplementation(chatStub);
  mockSubmitToolApproval.mockReset();
  mockMessageListProps.mockReset();
});

describe('useOfficeChatAdapter', () => {
  test('forwards toolApprovals to useAppChat', () => {
    renderHook(() => useOfficeChatAdapter({ appId: 'a', chatId: 'c1', toolApprovals: true }));
    expect(mockUseAppChat).toHaveBeenCalledWith(expect.objectContaining({ toolApprovals: true }));
  });

  test('a surface that does not ask for approval cards does not claim them', () => {
    renderHook(() => useOfficeChatAdapter({ appId: 'a', chatId: 'c1' }));
    expect(mockUseAppChat).toHaveBeenCalledWith(expect.objectContaining({ toolApprovals: false }));
  });
});

describe('<OfficeChatPanel /> and tool approvals', () => {
  const renderPanel = () =>
    render(
      <MemoryRouter initialEntries={['/chat']}>
        <OfficeChatPanel
          authData={{ user: { name: 'Ada' } }}
          selectedApp={app}
          setSelectedApp={jest.fn()}
          onLogout={jest.fn()}
          homePath="/start"
          openChatId="c1"
        />
      </MemoryRouter>
    );

  test('tells the server it draws approval cards', () => {
    renderPanel();
    expect(mockUseAppChat).toHaveBeenCalledWith(expect.objectContaining({ toolApprovals: true }));
  });

  test('the message list answers a card with the continuation parameters of a typed message', () => {
    renderPanel();
    const { onToolApproval } = lastListProps();
    expect(typeof onToolApproval).toBe('function');

    const answer = { interactionId: 'ia-1', decision: 'approve', grant: 'chat' };
    onToolApproval(answer);

    expect(mockSubmitToolApproval).toHaveBeenCalledTimes(1);
    const [sentAnswer, params] = mockSubmitToolApproval.mock.calls[0];
    expect(sentAnswer).toBe(answer);
    expect(params).toEqual(
      expect.objectContaining({
        modelId: 'gpt',
        style: 'concise',
        outputFormat: 'markdown',
        language: expect.any(String)
      })
    );
  });

  test("an MCP App view's own call can show an approval card", () => {
    renderPanel();
    const { mcpAppHost } = lastListProps();
    expect(mcpAppHost).toEqual(
      expect.objectContaining({
        toolApprovals: true,
        isProcessing: false,
        sendMessage: expect.any(Function)
      })
    );
  });
});
