import '@testing-library/jest-dom';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

/**
 * Opening, starting and continuing a chat — driven through the real `AppChat`.
 *
 * The hooks have their own suites; what only shows up here is the page's own
 * wiring around them: which effect fires when, what the hydration guard lets
 * through a second time, and what the 300 ms auto-start timer does if the
 * world moves underneath it. Each of those has an empty transcript at the
 * centre of it, and in server-backed mode an empty transcript is what a chat
 * with a hundred stored turns looks like until `GET /api/chats/:id` answers.
 *
 * Everything below `AppChat` that talks to the network, the microphone or a
 * heavy child component is stubbed; `useAppChat`, `useChatMessages` and the
 * page's own effects are real.
 */

jest.mock('uuid', () => ({
  __esModule: true,
  v4: () => `uuid-${(global.__uuidSeq = (global.__uuidSeq || 0) + 1)}`
}));

// Every hook stubbed below returns a *stable* identity: `AppChat` has effects
// keyed on these objects, and a fresh one per render turns them into loops.
const mockT = (key, def) => (typeof def === 'string' ? def : key);
const mockTranslation = { t: mockT, i18n: { language: 'en' } };
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => mockTranslation
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`,
  buildPath: path => path
}));

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchAppDetails: jest.fn(),
  fetchChat: jest.fn(),
  fetchRunInteractions: jest.fn(),
  keepChat: jest.fn().mockResolvedValue({ chat: {} }),
  deleteChat: jest.fn().mockResolvedValue({ deleted: true }),
  sendAppChatMessage: jest.fn().mockResolvedValue({})
}));
jest.mock('../../../client/src/api/endpoints/apps', () => ({
  __esModule: true
}));
// Reached through AppChat's citation document actions. Stubbed like the rest
// of the api layer: `api/client.js` reads `import.meta.env`, which the Jest
// transform cannot compile.
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  __esModule: true
}));
// The stream: record what was opened, deliver nothing — unless a test hands
// an event to the surface through the captured `onEvent`.
const mockStreams = [];
const mockEventSource = { onEvent: null };
jest.mock('../../../client/src/shared/hooks/useEventSource', () => ({
  __esModule: true,
  default: options => {
    mockEventSource.onEvent = options?.onEvent || null;
    return {
      initEventSource: jest.fn(url => mockStreams.push(url)),
      detachEventSource: jest.fn(),
      stopEventSource: jest.fn()
    };
  }
}));

const mockCapability = { persistence: true, resolving: false };
// The viewer's chat list (the sidebar's Recents), as `useChats` has it.
const mockStoredChats = { current: [] };
jest.mock('../../../client/src/shared/hooks/useChats', () => ({
  __esModule: true,
  default: () => ({ chats: mockStoredChats.current }),
  invalidateChatsCache: jest.fn(),
  useChatPersistence: () => mockCapability.persistence,
  useChatPersistenceResolving: () => mockCapability.resolving
}));

// App settings, with the one switch these tests drive (incognito) held in real
// React state so flipping it re-renders `AppChat` the way the toggle does.
const mockSettings = { current: null, initialEphemeral: false };
const mockNoop = () => {};
const mockBaseSettings = {
  selectedModel: 'model-x',
  selectedStyle: 'normal',
  selectedOutputFormat: 'markdown',
  sendChatHistory: true,
  thinkingEnabled: null,
  thinkingBudget: null,
  thinkingThoughts: null,
  enabledTools: null,
  websearchEnabled: false,
  imageAspectRatio: null,
  imageQuality: null,
  models: [{ id: 'model-x', name: { en: 'Model X' }, contextWindow: 8192 }],
  styles: {},
  setSelectedModel: mockNoop,
  setSelectedStyle: mockNoop,
  setSelectedOutputFormat: mockNoop,
  setSendChatHistory: mockNoop,
  setThinkingEnabled: mockNoop,
  setThinkingBudget: mockNoop,
  setThinkingThoughts: mockNoop,
  setEnabledTools: mockNoop,
  setWebsearchEnabled: mockNoop,
  setIntegrationSearches: mockNoop,
  setImageAspectRatio: mockNoop,
  setImageQuality: mockNoop,
  modelsLoading: false
};
jest.mock('../../../client/src/shared/hooks/useAppSettings', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: () => {
      // The one switch these tests drive, held in real React state so flipping
      // it re-renders `AppChat` the way the incognito toggle does.
      const [ephemeral, setEphemeral] = React.useState(mockSettings.initialEphemeral);
      mockSettings.current = { setEphemeral };
      return React.useMemo(
        () => ({ ...mockBaseSettings, ephemeral, setEphemeral }),
        [ephemeral, setEphemeral]
      );
    }
  };
});

const mockUploadConfig = {};
const mockUploadHandler = {
  selectedFile: null,
  showUploader: false,
  handleFileSelect: mockNoop,
  createUploadConfig: () => mockUploadConfig,
  toggleUploader: mockNoop,
  hideUploader: mockNoop,
  clearSelectedFile: mockNoop,
  setSelectedFile: mockNoop
};
jest.mock('../../../client/src/shared/hooks/useFileUploadHandler', () => ({
  __esModule: true,
  default: () => mockUploadHandler
}));
const mockMagicPrompt = {
  showUndoMagicPrompt: false,
  magicLoading: false,
  resetMagicPrompt: mockNoop,
  runMagicPrompt: mockNoop,
  undoMagicPrompt: mockNoop
};
jest.mock('../../../client/src/shared/hooks/useMagicPrompt', () => ({
  __esModule: true,
  default: () => mockMagicPrompt
}));
jest.mock(
  '../../../client/src/features/nextcloud-embed/hooks/useNextcloudEmbedAttachments',
  () => ({
    __esModule: true,
    default: () => undefined
  })
);
const mockFeatureFlags = {
  isEnabled: (_flag, fallback = false) => fallback,
  isBothEnabled: (_app, _flag, fallback = false) => fallback,
  isAppFeatureEnabled: (_app, _path, fallback = false) => fallback
};
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFeatureFlags
}));
// The continuation after connecting an integration has its own tests (connect-resume.test.jsx).
jest.mock('../../../client/src/features/integrations/connect/useConnectResume', () => ({
  __esModule: true,
  useConnectResume: () => {}
}));
const mockVoice = { handleVoiceInput: mockNoop, handleVoiceCommand: mockNoop };
// Voice mode (issue #2868) has its own tests; the chat page only renders its
// button and overlay, so it is switched off here.
jest.mock('../../../client/src/features/voice/hooks/useVoiceModeAvailability', () => ({
  __esModule: true,
  default: () => ({
    available: false,
    reason: 'feature-off',
    settings: { maxSessionMinutes: 30 },
    speech: { service: 'browser', modelId: '' },
    ttsModelId: ''
  })
}));
jest.mock('../../../client/src/features/voice/hooks/useVoiceMode', () => ({
  __esModule: true,
  default: () => ({ active: false, toggle: () => {}, end: () => {} })
}));
jest.mock('../../../client/src/features/voice/components/VoiceModeDock', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/voice/hooks/useVoiceCommands', () => ({
  __esModule: true,
  default: () => mockVoice
}));
jest.mock('../../../client/src/features/chat/startChatHandoff', () => ({
  __esModule: true,
  consumePendingChatStart: () => null
}));
jest.mock('../../../client/src/shared/utils/tokenEstimatorClient.js', () => ({
  __esModule: true,
  ensureTokenizer: jest.fn().mockResolvedValue(undefined),
  estimateTokensSync: () => 0
}));
jest.mock('../../../client/src/utils/recentApps', () => ({
  __esModule: true,
  recordAppUsage: jest.fn()
}));
jest.mock('../../../client/src/utils/appSettings', () => ({
  __esModule: true,
  saveAppSettings: jest.fn(),
  loadAppSettings: () => null
}));
jest.mock('../../../client/src/features/upload/utils/fileProcessing', () => ({
  __esModule: true,
  processDocumentFile: jest.fn(),
  decodeAudioFileToBuffer: jest.fn()
}));
jest.mock('../../../client/src/utils/transcribeAudioBuffer', () => ({
  __esModule: true,
  transcribeAudioBuffer: jest.fn()
}));
jest.mock('../../../client/src/utils/audioRecorder', () => ({
  __esModule: true,
  AudioBufferRecorder: class {}
}));

// Child components: only what the assertions read.
jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: ({ message }) => <div data-testid="spinner">{message}</div>
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/ShareDialog', () => ({
  __esModule: true,
  default: () => null
}));
// The header's last props: the chat title it is given.
const mockHeader = { props: null };
jest.mock('../../../client/src/features/apps/components/SharedAppHeader', () => ({
  __esModule: true,
  default: props => {
    mockHeader.props = props;
    return null;
  }
}));
jest.mock('../../../client/src/features/chat/components/AIDisclaimerBanner', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/CompareModeView', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/InputVariables', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/StarterPromptsView', () => ({
  __esModule: true,
  default: () => <div data-testid="starter-prompts" />
}));
jest.mock('../../../client/src/features/chat/components/GreetingView', () => ({
  __esModule: true,
  default: ({ welcomeMessage }) => <div data-testid="greeting">{welcomeMessage}</div>
}));
jest.mock('../../../client/src/features/chat/components/NoMessagesView', () => ({
  __esModule: true,
  default: () => <div data-testid="no-messages" />
}));
jest.mock('../../../client/src/features/chat/components/ChatMessageList', () => ({
  __esModule: true,
  default: ({ messages }) => (
    <div
      data-testid="transcript"
      data-approvals={messages
        .filter(m => m.toolApproval)
        .map(m => `${m.runId}:${m.toolApproval.interactionId}`)
        .join(',')}
    >
      {messages.map(m => m.content).join('|')}
    </div>
  )
}));
// A real <form> bound to `formRef`, because the auto-send path dispatches a
// submit event on it — that is how the start-page handoff sends its message.
// The incognito toggle is exposed as a button when the page offers it. The
// project the chat runs in is what the composer is handed as `projectContext`.
jest.mock('../../../client/src/features/chat/components/ChatInput', () => ({
  __esModule: true,
  default: ({ formRef, onSubmit, ephemeral, onEphemeralChange, projectContext }) => (
    <form ref={formRef} onSubmit={onSubmit} data-testid="composer">
      <span data-testid="project-bar">{projectContext?.containerProjectId || ''}</span>
      {onEphemeralChange && (
        <button
          type="button"
          data-testid="incognito"
          aria-pressed={ephemeral ? 'true' : 'false'}
          onClick={() => onEphemeralChange(!ephemeral)}
        />
      )}
    </form>
  )
}));

const AppChat = require('../../../client/src/features/apps/pages/AppChat').default;
const {
  fetchChat,
  fetchRunInteractions,
  keepChat,
  deleteChat,
  sendAppChatMessage
} = require('../../../client/src/api');
const { SSE_V2_EVENTS } = require('../../../shared/runEvents.js');

const APP = {
  id: 'acme',
  name: { en: 'Acme' },
  description: { en: 'An app' },
  color: '#4f46e5',
  icon: 'chat',
  greeting: { en: 'Hello there' },
  variables: []
};

const STORED_MESSAGES = [
  { id: 'srv-1', role: 'user', content: 'stored question', ts: '2026-03-15T09:00:00.000Z' },
  { id: 'srv-2', role: 'assistant', content: 'stored answer', ts: '2026-03-15T09:00:04.000Z' }
];

/**
 * Render the page at one of the two chat routes.
 *
 * @param {Object} [options] - Render options.
 * @param {string} [options.path] - Initial URL.
 * @param {Object} [options.app] - The app config handed in as `preloadedApp`.
 * @returns {Object} The testing-library result.
 */
const mockToasts = { show: jest.fn() };
jest.mock('../../../client/src/shared/components/ToastHost', () => ({
  ...jest.requireActual('../../../client/src/shared/components/ToastHost'),
  useToasts: () => mockToasts
}));

// In-app navigation for the tests, the way a sidebar link moves the router
// without remounting the page.
const mockRouter = { navigate: null };
function LocationProbe() {
  mockRouter.navigate = useNavigate();
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderChat({ path = '/apps/acme', app = APP } = {}) {
  // The auto-send effect strips its query parameters with
  // `navigate(window.location.pathname + …)`, so jsdom's URL has to agree with
  // the router's or that navigation lands on a route that does not exist.
  window.history.replaceState({}, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/apps/:appId" element={<AppChat preloadedApp={app} />} />
        <Route path="/apps/:appId/c/:chatId" element={<AppChat preloadedApp={app} />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
}

/** The page embedded in a host page, as the admin project editor's chat is. */
function renderEmbedded({ app = APP, testProjectId } = {}) {
  const path = '/admin/projects/handbook/edit';
  window.history.replaceState({}, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/admin/projects/:id/edit"
          element={
            <AppChat embedded appId="acme" preloadedApp={app} testProjectId={testProjectId} />
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

/** A `fetchChat` that stays out until the test resolves it. */
function deferredChat(chat = {}) {
  let settle;
  const promise = new Promise(resolve => {
    settle = resolve;
  });
  fetchChat.mockReturnValueOnce(promise);
  return messages => {
    settle({ chat: { id: 'chat-stored', ...chat }, messages });
    return promise;
  };
}

beforeEach(() => {
  mockStreams.length = 0;
  mockCapability.persistence = true;
  mockCapability.resolving = false;
  mockSettings.initialEphemeral = false;
  mockSettings.current = null;
  mockStoredChats.current = [];
  mockHeader.props = null;
  sessionStorage.clear();
  fetchChat.mockReset();
  fetchChat.mockResolvedValue({ chat: {}, messages: [] });
  fetchRunInteractions.mockReset();
  fetchRunInteractions.mockResolvedValue({ items: [] });
  keepChat.mockClear();
  deleteChat.mockClear();
  mockToasts.show.mockClear();
});

describe('opening a stored chat', () => {
  test('shows a loading state, then the stored transcript — never the greeting', async () => {
    const resolveChat = deferredChat();
    renderChat({ path: '/apps/acme/c/chat-stored' });

    expect(screen.getAllByTestId('spinner')[0]).toHaveTextContent('Loading chat...');
    expect(screen.queryByTestId('greeting')).toBeNull();

    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });

    expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent(
      'stored question|stored answer'
    );
    expect(screen.queryByTestId('greeting')).toBeNull();
  });
});

describe('a link to a chat that does not exist (#4387)', () => {
  test('says the chat was not found and opens a new chat under the app URL', async () => {
    fetchChat.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    renderChat({ path: '/apps/acme/c/chat-00000000-0000-0000-0000-000000000000' });

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/apps\/acme$/));
    expect(mockToasts.show).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('This chat was not found') })
    );
    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
  });

  test('a chat this tab remembers but never sent stays quiet', async () => {
    mockCapability.persistence = false;
    sessionStorage.setItem('ai_hub_chat_id_acme', 'chat-never-sent');
    fetchChat.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    renderChat();

    await waitFor(() => expect(fetchChat).toHaveBeenCalledWith('chat-never-sent'));
    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(mockToasts.show).not.toHaveBeenCalled();
  });
});

describe('a chat opened from the Activity page’s link to a run (#3782)', () => {
  const approval = (overrides = {}) => ({
    id: 'int-1',
    runId: 'run-9',
    kind: 'approval',
    origin: 'tool',
    status: 'pending',
    source: { chatId: 'chat-stored', toolId: 'send_mail' },
    prompt: { displayData: { toolId: 'send_mail', toolName: 'Send mail', args: {} } },
    ...overrides
  });

  test('puts the card of an approval that still waits back, to be answered here', async () => {
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-stored', status: 'active' },
      messages: STORED_MESSAGES
    });
    fetchRunInteractions.mockResolvedValue({ items: [approval()] });
    renderChat({ path: '/apps/acme/c/chat-stored#run-run-9' });

    await waitFor(() =>
      expect(screen.getAllByTestId('transcript')[0]).toHaveAttribute(
        'data-approvals',
        'run-9:int-1'
      )
    );
    expect(fetchRunInteractions).toHaveBeenCalledWith('run-9');
  });

  test('puts nothing back for an approval of another chat or one already answered', async () => {
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-stored', status: 'active' },
      messages: STORED_MESSAGES
    });
    fetchRunInteractions.mockResolvedValue({
      items: [
        approval({ id: 'int-other', source: { chatId: 'chat-elsewhere' } }),
        approval({ id: 'int-done', status: 'answered' })
      ]
    });
    renderChat({ path: '/apps/acme/c/chat-stored#run-run-9' });

    await waitFor(() => expect(fetchRunInteractions).toHaveBeenCalledWith('run-9'));
    await act(async () => {});
    expect(screen.getAllByTestId('transcript')[0]).toHaveAttribute('data-approvals', '');
  });

  test('asks nothing when the link names no run', async () => {
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-stored', status: 'active' },
      messages: STORED_MESSAGES
    });
    renderChat({ path: '/apps/acme/c/chat-stored' });

    await waitFor(() =>
      expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent('stored answer')
    );
    expect(fetchRunInteractions).not.toHaveBeenCalled();
  });
});

describe('the stored chat title in the header', () => {
  test('passes the stored title of the open chat, not the app name', async () => {
    const resolveChat = deferredChat({ title: 'Quarterly plan' });
    renderChat({ path: '/apps/acme/c/chat-stored' });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    expect(mockHeader.props.conversationTitle).toBe('Quarterly plan');
  });

  test('prefers the title in the chat list, which has renames first', async () => {
    mockStoredChats.current = [{ id: 'chat-stored', title: 'Renamed in the sidebar' }];
    const resolveChat = deferredChat({ title: 'Quarterly plan' });
    renderChat({ path: '/apps/acme/c/chat-stored' });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    expect(mockHeader.props.conversationTitle).toBe('Renamed in the sidebar');
  });

  test('drops the title when another chat opens', async () => {
    const resolveChat = deferredChat({ title: 'Quarterly plan' });
    renderChat({ path: '/apps/acme/c/chat-stored' });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    deferredChat();
    await act(async () => {
      mockRouter.navigate('/apps/acme/c/chat-other');
    });
    expect(mockHeader.props.conversationTitle).toBeNull();
  });
});

describe('reopening a chat whose turn is still running', () => {
  test('re-attaches when the answer has not been stored yet', async () => {
    const resolveChat = deferredChat({ status: 'running', activeRunId: 'run-live' });
    renderChat({ path: '/apps/acme/c/chat-stored' });

    await act(async () => {
      await resolveChat([STORED_MESSAGES[0]]);
    });

    // The whole point of durability: the turn outlived the tab, so reopening
    // has to follow it rather than wait for a second page load.
    expect(mockStreams).toEqual([
      '/api/apps/acme/chat/chat-stored?resumeRun=run-live&afterLedgerSeq=0'
    ]);
  });

  test('does not re-attach when the answer is already in the transcript', async () => {
    // The server stores the answer *before* it releases the run — the two take
    // the chat lock separately, and the other order lets a reader see a settled
    // chat whose answer is not stored yet and clear its unseen flag for good.
    // The cost of the safe order is this window: `status` still says `running`
    // while the reply is already here.
    const resolveChat = deferredChat({ status: 'running', activeRunId: 'run-done' });
    renderChat({ path: '/apps/acme/c/chat-stored' });

    await act(async () => {
      await resolveChat([STORED_MESSAGES[0], { ...STORED_MESSAGES[1], runId: 'run-done' }]);
    });

    // Keyed off the status alone, the client renders this answer and then mints
    // a second bubble and replays the same tokens into it — and never recovers,
    // because the run has ended and there is no settle left to wait for, so the
    // processing state sticks until a reload.
    expect(mockStreams).toEqual([]);
    expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent(
      'stored question|stored answer'
    );
  });

  test('re-attaches when the stored answer belongs to an earlier run', async () => {
    const resolveChat = deferredChat({ status: 'running', activeRunId: 'run-two' });
    renderChat({ path: '/apps/acme/c/chat-stored' });

    await act(async () => {
      await resolveChat([
        STORED_MESSAGES[0],
        { ...STORED_MESSAGES[1], runId: 'run-one' },
        { id: 'srv-3', role: 'user', content: 'and again', ts: '2026-03-15T09:01:00.000Z' }
      ]);
    });

    // A previous turn's answer says nothing about this one. Matching on
    // "is there any assistant message" rather than on the run id would leave
    // every continued chat unable to follow its live turn.
    expect(mockStreams).toEqual([
      '/api/apps/acme/chat/chat-stored?resumeRun=run-two&afterLedgerSeq=0'
    ]);
  });
});

describe('starting a new chat', () => {
  test('a chat id this tab minted is never asked for — it can only 404', async () => {
    // `/apps/:appId` with nothing in sessionStorage mints an id on the spot.
    // Fetching it buys a guaranteed 404, a red `API Error` in the console, and
    // a spinner where the greeting and the starter prompts belong.
    renderChat();

    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(fetchChat).not.toHaveBeenCalled();
    expect(screen.queryByTestId('spinner')).toBeNull();
  });

  test('opening the app starts a new chat instead of the one this tab held', async () => {
    // Durable chats keep the previous conversation in the history, one click
    // away, so opening the app itself means "a new chat".
    sessionStorage.setItem('ai_hub_chat_id_acme', 'chat-from-a-previous-load');
    renderChat();

    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(fetchChat).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('ai_hub_chat_id_acme')).not.toBe('chat-from-a-previous-load');
  });

  test('without a chat history the chat this tab held is reopened from the store', async () => {
    // There is no list to find it in again, so the tab remembers its id — not
    // its transcript, which the server holds like any other chat's.
    mockCapability.persistence = false;
    sessionStorage.setItem('ai_hub_chat_id_acme', 'chat-local');
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-local', temporary: true },
      messages: [{ id: 'srv-9', role: 'user', content: 'remembered question' }]
    });
    renderChat();

    await waitFor(() =>
      expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent('remembered question')
    );
    expect(fetchChat).toHaveBeenCalledWith('chat-local');
  });

  test('returning to the bare app route does not restore the previous chat URL', async () => {
    // Start at the bare route, visit a stored chat, then return. Both routes
    // render the same page instance, which briefly still holds the previous
    // chat and its transcript.
    const resolveChat = deferredChat();
    renderChat();
    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());

    await act(async () => {
      mockRouter.navigate('/apps/acme/c/chat-stored');
    });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent('stored question');

    await act(async () => {
      mockRouter.navigate('/apps/acme');
    });

    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/apps\/acme$/);
    expect(fetchChat).toHaveBeenCalledTimes(1);
  });

  test('the first message pins the chat into the URL, so a reload keeps it', async () => {
    jest.useFakeTimers();
    try {
      renderChat({ path: '/apps/acme?prefill=first%20question&send=true' });

      await act(async () => {
        jest.advanceTimersByTime(200);
      });

      expect(mockStreams).toHaveLength(1);
      const chatId = mockStreams[0].split('/').pop();
      expect(screen.getByTestId('location')).toHaveTextContent(`/apps/acme/c/${chatId}`);
      // Pinning the URL is not a chat switch: nothing is fetched or re-sent.
      expect(fetchChat).not.toHaveBeenCalled();
      expect(mockStreams).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a chat started from a project page', () => {
  test('sends the project as projectId on the first turn (#1036)', async () => {
    jest.useFakeTimers();
    try {
      renderChat({ path: '/apps/acme?project=prj_case&prefill=first%20question&send=true' });
      await act(async () => {
        jest.advanceTimersByTime(200);
      });
      expect(mockStreams).toHaveLength(1);
      const chatId = mockStreams[0].split('/').pop();

      // The stream is up: the queued message goes out with the project.
      await act(async () => {
        await mockEventSource.onEvent({
          type: SSE_V2_EVENTS.STREAM_CONNECTED,
          envelope: { type: SSE_V2_EVENTS.STREAM_CONNECTED, seq: 0, data: {} }
        });
      });
      expect(sendAppChatMessage).toHaveBeenCalledWith(
        'acme',
        chatId,
        expect.any(Array),
        expect.objectContaining({ projectId: 'prj_case' }),
        // The server of this test does not offer the messages route.
        { messagesRoute: false }
      );
    } finally {
      jest.useRealTimers();
    }
  });

  test('an app that starts itself keeps the project once the URL names the chat', async () => {
    jest.useFakeTimers();
    try {
      renderChat({ path: '/apps/acme?project=prj_case', app: { ...APP, autoStart: true } });
      // Auto-start waits for the integration scope list (#3050) to settle.
      await act(async () => {});
      // The auto-start timer is 300 ms.
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(mockStreams).toHaveLength(1);
      const chatId = mockStreams[0].split('/').pop();

      await act(async () => {
        await mockEventSource.onEvent({
          type: SSE_V2_EVENTS.STREAM_CONNECTED,
          envelope: { type: SSE_V2_EVENTS.STREAM_CONNECTED, seq: 0, data: {} }
        });
      });
      expect(sendAppChatMessage).toHaveBeenCalledWith(
        'acme',
        chatId,
        expect.any(Array),
        expect.objectContaining({ projectId: 'prj_case' }),
        // The server of this test does not offer the messages route.
        { messagesRoute: false }
      );

      // The blank turn started the chat: the URL is pinned to it and drops
      // `?project=`, but the chat still runs in the project.
      expect(screen.getByTestId('location')).toHaveTextContent(`/apps/acme/c/${chatId}`);
      expect(screen.getAllByTestId('project-bar')[0]).toHaveTextContent('prj_case');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a chat that tests an admin project (#3309)', () => {
  /** Let the auto-started first turn out and return what it posted. */
  async function firstTurnParams() {
    await act(async () => {});
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(mockStreams).toHaveLength(1);
    await act(async () => {
      await mockEventSource.onEvent({
        type: SSE_V2_EVENTS.STREAM_CONNECTED,
        envelope: { type: SSE_V2_EVENTS.STREAM_CONNECTED, seq: 0, data: {} }
      });
    });
    expect(sendAppChatMessage).toHaveBeenCalledTimes(1);
    return sendAppChatMessage.mock.calls[0][3];
  }

  beforeEach(() => {
    sendAppChatMessage.mockClear();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('names the project on its turn, and no container or attached project', async () => {
    renderEmbedded({ app: { ...APP, autoStart: true }, testProjectId: 'handbook' });
    const params = await firstTurnParams();
    expect(params.testProjectId).toBe('handbook');
    expect(params).not.toHaveProperty('projectId');
    expect(params).not.toHaveProperty('projects');
  });

  test('sends nothing of the kind from an embedded chat that tests no project', async () => {
    renderEmbedded({ app: { ...APP, autoStart: true } });
    expect(await firstTurnParams()).not.toHaveProperty('testProjectId');
  });

  test("never tests a project on the app's own route, whatever the prop says", async () => {
    window.history.replaceState({}, '', '/apps/acme');
    render(
      <MemoryRouter initialEntries={['/apps/acme']}>
        <Routes>
          <Route
            path="/apps/:appId"
            element={
              <AppChat preloadedApp={{ ...APP, autoStart: true }} testProjectId="handbook" />
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(await firstTurnParams()).not.toHaveProperty('testProjectId');
  });
});

describe('the incognito toggle', () => {
  test('switching it on in a kept chat starts a new, temporary chat', async () => {
    const resolveChat = deferredChat();
    renderChat({ path: '/apps/acme/c/chat-stored' });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    expect(screen.getAllByTestId('incognito')[0]).toHaveAttribute('aria-pressed', 'false');

    await act(async () => {
      screen.getAllByTestId('incognito')[0].click();
    });

    // The kept chat stays in the history; this tab moves on from it.
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/apps\/acme$/));
    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(deleteChat).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('incognito')[0]).toHaveAttribute('aria-pressed', 'true');
  });

  test('switching it off in a temporary chat keeps that chat, with nothing lost', async () => {
    const resolveChat = deferredChat({ temporary: true });
    renderChat({ path: '/apps/acme/c/chat-stored' });
    await act(async () => {
      await resolveChat(STORED_MESSAGES);
    });
    expect(screen.getAllByTestId('incognito')[0]).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      screen.getAllByTestId('incognito')[0].click();
    });

    expect(keepChat).toHaveBeenCalledWith('chat-stored');
    expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent(
      'stored question|stored answer'
    );
    await waitFor(() =>
      expect(screen.getAllByTestId('incognito')[0]).toHaveAttribute('aria-pressed', 'false')
    );
    expect(fetchChat).toHaveBeenCalledTimes(1);
  });

  test('is not offered without a chat history: every chat is temporary already', async () => {
    mockCapability.persistence = false;
    renderChat();
    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(screen.queryByTestId('incognito')).toBeNull();
  });
});

describe('a turn that races the hydrate', () => {
  test('the stored transcript still lands in front of the turn that was sent', async () => {
    // A message handed over as `?prefill=…&send=true` onto a stored chat — one
    // that already has a transcript. The auto-send fires ~100 ms in, while the
    // hydrate is still out.
    jest.useFakeTimers();
    try {
      const resolveChat = deferredChat();
      renderChat({ path: '/apps/acme/c/chat-handoff?prefill=a%20second%20question&send=true' });

      await act(async () => {
        jest.advanceTimersByTime(200);
      });
      expect(mockStreams).toEqual(['/api/apps/acme/chat/chat-handoff']);

      await act(async () => {
        await resolveChat(STORED_MESSAGES);
      });

      expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent(
        'stored question|stored answer|a second question|'
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('an app that starts the conversation by itself', () => {
  const AUTO_START_APP = { ...APP, autoStart: true };

  test('waits for the stored transcript instead of appending a blank turn to it', async () => {
    jest.useFakeTimers();
    try {
      const resolveChat = deferredChat();
      renderChat({ path: '/apps/acme/c/chat-stored', app: AUTO_START_APP });

      // The auto-start timer is 300 ms; the hydrate has not answered yet.
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(mockStreams).toEqual([]);

      await act(async () => {
        await resolveChat(STORED_MESSAGES);
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });

      expect(mockStreams).toEqual([]);
      expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent(
        'stored question|stored answer'
      );
    } finally {
      jest.useRealTimers();
    }
  });

  test('still starts itself when the chat really is empty', async () => {
    jest.useFakeTimers();
    try {
      const resolveChat = deferredChat();
      renderChat({ path: '/apps/acme/c/chat-empty', app: AUTO_START_APP });

      await act(async () => {
        await resolveChat([]);
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });

      expect(mockStreams).toEqual(['/api/apps/acme/chat/chat-empty']);
    } finally {
      jest.useRealTimers();
    }
  });

  test('does not fire while the chat mode is still unknown', async () => {
    jest.useFakeTimers();
    try {
      mockCapability.resolving = true;
      mockCapability.persistence = false;
      renderChat({ path: '/apps/acme/c/chat-unknown', app: AUTO_START_APP });

      await act(async () => {
        jest.advanceTimersByTime(1000);
      });

      expect(mockStreams).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a chat with an agent (/agents/:agentId/chats/…)', () => {
  const AGENT = 'agt_0123456789abcdef0123456789abcdef';

  function renderAgentChat(path) {
    window.history.replaceState({}, '', path);
    const app = { ...APP, id: AGENT };
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/agents/:agentId/chats/new"
            element={<AppChat preloadedApp={app} agentId={AGENT} />}
          />
          <Route
            path="/agents/:agentId/chats/:chatId"
            element={<AppChat preloadedApp={app} agentId={AGENT} />}
          />
          <Route path="/apps/:appId/c/:chatId" element={<div>app chat</div>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    );
  }

  test('a new chat starts fresh, also without a chat history', async () => {
    // The address says "new": the chat this tab held for the agent stays in
    // the store and is not reopened.
    mockCapability.persistence = false;
    sessionStorage.setItem(`ai_hub_chat_id_${AGENT}`, 'chat-held');
    renderAgentChat(`/agents/${AGENT}/chats/new`);

    await waitFor(() => expect(screen.getAllByTestId('greeting')[0]).toBeInTheDocument());
    expect(fetchChat).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`ai_hub_chat_id_${AGENT}`)).not.toBe('chat-held');
  });

  test('a chat of another app opens at its own address, not under the agent', async () => {
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-other', appId: 'acme' },
      messages: STORED_MESSAGES
    });
    renderAgentChat(`/agents/${AGENT}/chats/chat-other`);

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/apps/acme/c/chat-other')
    );
  });

  test('offers no link to the agent, which only its owner can open', async () => {
    renderAgentChat(`/agents/${AGENT}/chats/new`);
    await waitFor(() => expect(mockHeader.props).not.toBeNull());
    expect(mockHeader.props.showShareButton).toBe(false);
  });

  test('a chat of the agent stays where it is', async () => {
    fetchChat.mockResolvedValue({
      chat: { id: 'chat-mine', appId: AGENT },
      messages: STORED_MESSAGES
    });
    renderAgentChat(`/agents/${AGENT}/chats/chat-mine`);

    await waitFor(() =>
      expect(screen.getAllByTestId('transcript')[0]).toHaveTextContent('stored question')
    );
    expect(screen.getByTestId('location')).toHaveTextContent(`/agents/${AGENT}/chats/chat-mine`);
  });
});
