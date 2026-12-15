import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The usage guide (issue #2838), driven through the real `AppChat`.
 *
 * The guide is help, not a conversation turn: one "Usage guide" control — in the
 * same place in every state — opens it in a dialog, and nothing is added to the
 * transcript, so the starter prompts stay and the model never sees it.
 *
 * The mock setup mirrors app-chat-start-form.test.jsx; `useAppChat`, the starter
 * prompts, the start form and the guide dialog are real.
 */

jest.mock('uuid', () => ({
  __esModule: true,
  v4: () => `uuid-${(global.__uuidSeq = (global.__uuidSeq || 0) + 1)}`
}));

// Every hook stubbed below returns a *stable* identity: `AppChat` has effects
// keyed on these objects, and a fresh one per render turns them into loops.
const mockT = (key, def, opts) =>
  typeof def === 'string'
    ? def.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(opts?.[name] ?? `{{${name}}}`))
    : key;
const mockTranslation = { t: mockT, i18n: { language: 'en' } };
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => mockTranslation
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: jest.fn()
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
  sendAppChatMessage: jest.fn().mockResolvedValue({})
}));
jest.mock('../../../client/src/api/endpoints/apps', () => ({
  __esModule: true
}));
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  __esModule: true
}));
// Capture the SSE handler so the test decides when the stream reports itself
// connected — which is when the request is actually made.
const mockStream = { onEvent: null, opened: 0 };
jest.mock('../../../client/src/shared/hooks/useEventSource', () => ({
  __esModule: true,
  default: ({ onEvent }) => {
    mockStream.onEvent = onEvent;
    return {
      initEventSource: () => {
        mockStream.opened += 1;
      },
      detachEventSource: jest.fn(),
      stopEventSource: jest.fn()
    };
  }
}));

// By default a transcript that lives in this tab: every request posts the
// whole history, so what earlier turns carry is visible in the payload.
const mockPersistence = { on: false };
jest.mock('../../../client/src/shared/hooks/useChats', () => ({
  __esModule: true,
  default: () => ({ chats: [] }),
  invalidateChatsCache: jest.fn(),
  useChatPersistence: () => mockPersistence.on,
  useChatPersistenceResolving: () => false
}));

const mockNoop = jest.fn();
const mockSettings = {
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
  ephemeral: false,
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
  setEphemeral: mockNoop,
  modelsLoading: false
};
jest.mock('../../../client/src/shared/hooks/useAppSettings', () => ({
  __esModule: true,
  default: () => mockSettings
}));

// Uploads are off here; the drop zone and the attachment list have suites of their own.
const mockUpload = {
  config: { enabled: false, localUploadEnabled: false },
  handler: {
    selectedFile: null,
    showUploader: false,
    handleFileSelect: jest.fn(),
    createUploadConfig: () => mockUpload.config,
    toggleUploader: jest.fn(),
    hideUploader: jest.fn(),
    clearSelectedFile: jest.fn(),
    setSelectedFile: jest.fn()
  }
};
jest.mock('../../../client/src/shared/hooks/useFileUploadHandler', () => ({
  __esModule: true,
  default: () => mockUpload.handler
}));
jest.mock('../../../client/src/features/upload/components/UnifiedUploader', () => ({
  __esModule: true,
  default: ({ children }) => children
}));
jest.mock('../../../client/src/features/upload/components/AttachedFilesList', () => ({
  __esModule: true,
  default: () => null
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
const mockVoiceMode = { active: false, toggle: jest.fn(), end: jest.fn() };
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
  default: () => mockVoiceMode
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
  consumePendingChatStart: jest.fn(() => null)
}));
jest.mock('../../../client/src/shared/utils/tokenEstimatorClient.js', () => ({
  __esModule: true,
  ensureTokenizer: jest.fn(() => Promise.resolve()),
  estimateTokensSync: () => 0
}));
jest.mock('../../../client/src/utils/recentApps', () => ({
  __esModule: true,
  recordAppUsage: jest.fn()
}));
jest.mock('../../../client/src/utils/appSettings', () => ({
  __esModule: true,
  saveAppSettings: jest.fn(),
  loadAppSettings: jest.fn(() => null)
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
// Compare mode has its own suites; here it is never switched on.
jest.mock('../../../client/src/features/chat/components/CompareModeView', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: React.forwardRef(function MockCompareModeView() {
      return null;
    })
  };
});
jest.mock('../../../client/src/features/chat/components/GreetingView', () => ({
  __esModule: true,
  default: () => <div data-testid="greeting" />
}));
jest.mock('../../../client/src/features/chat/components/NoMessagesView', () => ({
  __esModule: true,
  default: () => <div data-testid="no-messages" />
}));
const mockMessageList = { props: null };
jest.mock('../../../client/src/features/chat/components/ChatMessageList', () => ({
  __esModule: true,
  default: props => {
    mockMessageList.props = props;
    return <div data-testid="transcript">{props.messages.map(m => m.content).join('|')}</div>;
  }
}));
// The dialog's body is the guide's markdown; the markdown renderer has suites of its own.
jest.mock('../../../client/src/features/chat/components/StreamingMarkdown', () => ({
  __esModule: true,
  default: ({ content }) => <div data-testid="guide-body">{content}</div>
}));
// The composer renders what AppChat hands it for the line below the input, and keeps
// the `autoFocusSuspended` it got last as it is (a boolean, or a function it asks).
const mockComposer = { autoFocusSuspended: undefined };
jest.mock('../../../client/src/features/chat/components/ChatInput', () => ({
  __esModule: true,
  default: ({ formRef, onSubmit, onChange, value, leadingAction, autoFocusSuspended }) => {
    mockComposer.autoFocusSuspended = autoFocusSuspended;
    return (
      <form
        ref={formRef}
        onSubmit={onSubmit}
        data-testid="composer"
        data-autofocus-suspended={String(Boolean(autoFocusSuspended))}
      >
        <input data-testid="composer-input" value={value} onChange={onChange} />
        <div data-testid="composer-leading">{leadingAction}</div>
      </form>
    );
  }
}));

const AppChat = require('../../../client/src/features/apps/pages/AppChat').default;
const { fetchChat, sendAppChatMessage } = require('../../../client/src/api');

const GUIDE = {
  question: { en: 'How do I use Acme?' },
  content: { en: '1. Pick a prompt.\n2. Send it.' }
};

const APP = {
  id: 'acme',
  name: { en: 'Acme' },
  description: { en: 'An app' },
  color: '#4f46e5',
  icon: 'chat',
  system: { en: 'You help.' },
  prompt: { en: '{{content}}' },
  starterPrompts: [{ title: { en: 'Summarize' }, message: { en: 'Summarize this' } }],
  usageGuide: GUIDE
};

const START_FORM_APP = {
  ...APP,
  starterPrompts: undefined,
  prompt: { en: 'Write to {{recipient}}.\n\n{{content}}' },
  variables: [
    { name: 'recipient', label: { en: 'Recipient' }, placeholder: { en: 'Who' }, type: 'string' }
  ],
  startForm: { enabled: true, submitLabel: { en: 'Draft it' } }
};

function renderApp(app = APP, url = '/apps/acme', chatProps = {}) {
  window.history.replaceState({}, '', url);
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/apps/:appId" element={<AppChat preloadedApp={app} {...chatProps} />} />
        <Route
          path="/apps/:appId/c/:chatId"
          element={<AppChat preloadedApp={app} {...chatProps} />}
        />
      </Routes>
    </MemoryRouter>
  );
}

/** The guide control in the line below the first composer. */
const composerGuideButton = () =>
  within(screen.getAllByTestId('composer-leading')[0]).getByRole('button', {
    name: /usage guide/i
  });

beforeEach(() => {
  mockStream.onEvent = null;
  mockStream.opened = 0;
  mockHeader.props = null;
  mockMessageList.props = null;
  mockComposer.autoFocusSuspended = undefined;
  mockUpload.config = { enabled: false, localUploadEnabled: false };
  mockPersistence.on = false;
  fetchChat.mockReset();
  sendAppChatMessage.mockClear();
  sessionStorage.clear();
});

describe('AppChat usage guide', () => {
  test('the start screen offers the guide under the input and under the starter prompts', async () => {
    renderApp();
    await screen.findAllByTestId('composer');

    // Under the input, in the line the composer reserves for it ...
    expect(composerGuideButton()).toBeInTheDocument();
    // ... and as a plain text link in the starter prompts' subtitle. No pill
    // sits between the prompt cards and the input any more.
    expect(screen.getAllByText('New here?').length).toBeGreaterThan(0);
    expect(screen.queryByText('How do I use Acme?')).toBeNull();
  });

  test('opening the guide shows a dialog and adds nothing to the chat', async () => {
    renderApp();
    await screen.findAllByTestId('composer');

    fireEvent.click(composerGuideButton());

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'How do I use Acme?' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('guide-body')).toHaveTextContent('Pick a prompt.');
    // No transcript was started, and the starter prompts are still there.
    expect(screen.queryByTestId('transcript')).toBeNull();
    expect(screen.getAllByText('Summarize').length).toBeGreaterThan(0);
    expect(sendAppChatMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('the composer is told not to take the focus while the dialog is open', async () => {
    // An answer that finishes while the guide is open would otherwise move the
    // focus to the composer behind the dialog (see chat-input-voice-mode.test.jsx
    // for the composer's side of this).
    renderApp();
    await screen.findAllByTestId('composer');
    const suspended = () => screen.getAllByTestId('composer')[0].dataset.autofocusSuspended;
    expect(suspended()).toBe('false');

    fireEvent.click(composerGuideButton());
    await screen.findByRole('dialog');
    expect(suspended()).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(suspended()).toBe('false');
  });

  test('the link under the starter prompts opens the same dialog', async () => {
    renderApp();
    await screen.findAllByTestId('composer');

    const link = within(screen.getAllByText('New here?')[0].closest('p')).getByRole('button', {
      name: 'Usage guide'
    });
    fireEvent.click(link);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('transcript')).toBeNull();
  });

  test('in a running chat the control stays and still leaves the transcript alone', async () => {
    renderApp();
    await screen.findAllByTestId('composer');
    fireEvent.change(screen.getAllByTestId('composer-input')[0], { target: { value: 'Hello' } });
    fireEvent.submit(screen.getAllByTestId('composer')[0]);
    await screen.findAllByTestId('transcript');
    const before = screen.getAllByTestId('transcript')[0].textContent;
    expect(before).toContain('Hello');

    // The starter prompts are gone with the start screen; the guide is not.
    expect(screen.queryByText('New here?')).toBeNull();
    fireEvent.click(composerGuideButton());

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByTestId('transcript')[0].textContent).toBe(before);
  });

  test('the start form has the control in its action row', async () => {
    renderApp(START_FORM_APP);
    const form = await screen.findByTestId('start-form');

    fireEvent.click(within(form).getByRole('button', { name: /usage guide/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'How do I use Acme?' })).toBeInTheDocument();
    // Still the form: the guide did not start a chat.
    expect(screen.getByTestId('start-form')).toBeInTheDocument();
    expect(screen.queryByTestId('transcript')).toBeNull();
  });

  test('without a guide there is no control and no link', async () => {
    renderApp({ ...APP, usageGuide: undefined });
    await screen.findAllByTestId('composer');

    expect(screen.queryByRole('button', { name: /usage guide/i })).toBeNull();
    expect(screen.queryByText('New here?')).toBeNull();
  });

  test('a guide without its own question is headed by the built-in one', async () => {
    renderApp({ ...APP, usageGuide: { content: GUIDE.content } });
    await screen.findAllByTestId('composer');

    fireEvent.click(composerGuideButton());

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'How do I use this app?' })
    ).toBeInTheDocument();
  });
});

/**
 * A host that decides when the chat has loaded whether the message box may take the
 * focus (the app editor's test panel) passes `focusComposerOnStart` as a function. The
 * composer gets a function it asks at the moment it would take the focus, and the
 * answer is the host's, inverted (suspended = not allowed). Once a message exists the
 * start is over and nothing is held back.
 */
describe('AppChat focusComposerOnStart as a function', () => {
  test('a host that says no: the composer gets a function that holds the focus back', async () => {
    // Given a host that does not let the composer take the focus now
    renderApp(APP, '/apps/acme', { focusComposerOnStart: () => false });

    // When the chat has rendered its composer
    await screen.findAllByTestId('composer');

    // Then the composer is handed a function, and asking it says "suspended"
    expect(typeof mockComposer.autoFocusSuspended).toBe('function');
    expect(mockComposer.autoFocusSuspended()).toBe(true);
  });

  test('a host that says yes: the composer gets a function that lets the focus go', async () => {
    // Given a host that lets the composer take the focus now
    renderApp(APP, '/apps/acme', { focusComposerOnStart: () => true });

    // When the chat has rendered its composer
    await screen.findAllByTestId('composer');

    // Then the function the composer asks says "not suspended"
    expect(typeof mockComposer.autoFocusSuspended).toBe('function');
    expect(mockComposer.autoFocusSuspended()).toBe(false);
  });

  test('once a message exists, nothing is held back', async () => {
    // Given a host that does not let the composer take the focus at the start
    renderApp(APP, '/apps/acme', { focusComposerOnStart: () => false });
    await screen.findAllByTestId('composer');

    // When the first message is sent
    fireEvent.change(screen.getAllByTestId('composer-input')[0], { target: { value: 'Hello' } });
    fireEvent.submit(screen.getAllByTestId('composer')[0]);
    await screen.findAllByTestId('transcript');

    // Then the composer gets a plain `false`
    expect(mockComposer.autoFocusSuspended).toBe(false);
  });
});
