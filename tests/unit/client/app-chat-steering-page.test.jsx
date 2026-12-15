// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The chat page's part of a message while iHub is working (#3191), driven
 * through the real `AppChat`, `useAppChat` and `useRunSteering`; the composer
 * is a stub that hands its `whileRunning` and draws what waits:
 *
 * - a message the server refused while something new was typed keeps the new
 *   draft and comes back as a notice; with the field empty it comes back there;
 * - the first read of a chat for `maySteer` is tried again after a failure.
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
  keepChat: jest.fn().mockResolvedValue({ chat: {} }),
  deleteChat: jest.fn().mockResolvedValue({ deleted: true }),
  sendAppChatMessage: jest.fn().mockResolvedValue({}),
  sendHumanEvent: jest.fn(),
  removeHumanEvent: jest.fn()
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
jest.mock('../../../client/src/shared/hooks/useChats', () => ({
  __esModule: true,
  default: () => ({ chats: [] }),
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
  isEnabled: (flag, fallback = false) => (flag === 'steering' ? true : fallback),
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
jest.mock('../../../client/src/features/apps/components/SharedAppHeader', () => ({
  __esModule: true,
  default: () => null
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
    <div data-testid="transcript">{messages.map(m => m.content).join('|')}</div>
  )
}));
// The composer: its props for the test, its value and what waits drawn.
const mockComposer = { props: null };
jest.mock('../../../client/src/features/chat/components/ChatInput', () => ({
  __esModule: true,
  default: props => {
    mockComposer.props = props;
    return (
      <form ref={props.formRef} onSubmit={props.onSubmit} data-testid="composer">
        <span data-testid="composer-value">{props.value}</span>
        <textarea data-testid="field" aria-label="field" readOnly value={props.value} />
        {props.pendingWork}
      </form>
    );
  }
}));

const AppChat = require('../../../client/src/features/apps/pages/AppChat').default;
const { fetchChat, sendHumanEvent } = require('../../../client/src/api');

const APP = {
  id: 'acme',
  name: { en: 'Acme' },
  description: { en: 'An app' },
  color: '#4f46e5',
  icon: 'chat',
  greeting: { en: 'Hello there' },
  variables: []
};
const RUN = 'run-live';

function renderChat(path = '/apps/acme/c/chat-1') {
  window.history.replaceState({}, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/apps/:appId/c/:chatId" element={<AppChat preloadedApp={APP} />} />
      </Routes>
    </MemoryRouter>
  );
}

/** The run's start on the chat's stream. */
async function startRun() {
  await act(async () => {
    await mockEventSource.onEvent({
      envelope: {
        v: 2,
        seq: 1,
        runId: RUN,
        ts: new Date().toISOString(),
        type: 'run/started',
        data: { kind: 'chat' }
      }
    });
  });
}

/** A chat that runs `RUN`, read with the server's yes for this person. */
async function openRunningChat() {
  fetchChat.mockResolvedValue({
    chat: { id: 'chat-1', status: 'running', activeRunId: RUN },
    messages: [{ id: 'q1', role: 'user', content: 'Write the report' }],
    pending: [],
    maySteer: true
  });
  renderChat();
  await act(async () => {
    await Promise.resolve();
  });
  await startRun();
  expect(mockComposer.props.whileRunning).toBeTruthy();
}

beforeEach(() => {
  mockStreams.length = 0;
  mockComposer.props = null;
  sessionStorage.clear();
  fetchChat.mockReset();
  sendHumanEvent.mockReset();
});

test('a refused message keeps a newer draft and comes back as a notice', async () => {
  await openRunningChat();
  let refuse;
  sendHumanEvent.mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = () => reject(Object.assign(new Error('busy'), { status: 503 }));
    })
  );
  act(() => {
    mockComposer.props.whileRunning.onSteer('Use the 2025 numbers');
  });
  expect(screen.getAllByTestId('composer-value')[0]).toHaveTextContent('');
  act(() => {
    mockComposer.props.onChange({ target: { value: 'And in euros' } });
  });
  await act(async () => {
    refuse();
  });
  expect(screen.getAllByTestId('composer-value')[0]).toHaveTextContent('And in euros');
  expect(screen.getAllByTestId('dropped-message')[0]).toHaveTextContent('Use the 2025 numbers');
});

test('a refused message comes back into an empty field', async () => {
  await openRunningChat();
  sendHumanEvent.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503 }));
  await act(async () => {
    mockComposer.props.whileRunning.onSteer('Use the 2025 numbers');
  });
  expect(screen.getAllByTestId('composer-value')[0]).toHaveTextContent('Use the 2025 numbers');
  expect(screen.queryAllByTestId('dropped-message')).toHaveLength(0);
});

test('two refusals before a render keep both texts: one in the field, one as a notice', async () => {
  await openRunningChat();
  const refusals = [];
  for (let i = 0; i < 2; i++) {
    sendHumanEvent.mockReturnValueOnce(
      new Promise((_, reject) => {
        refusals.push(() => reject(Object.assign(new Error('busy'), { status: 503 })));
      })
    );
  }
  act(() => {
    mockComposer.props.whileRunning.onSteer('Use the 2025 numbers');
  });
  act(() => {
    mockComposer.props.whileRunning.onSteer('And in euros');
  });
  // Both refusals come back before React renders again.
  await act(async () => {
    refusals[0]();
    refusals[1]();
  });
  expect(screen.getAllByTestId('composer-value')[0]).toHaveTextContent('Use the 2025 numbers');
  expect(screen.getAllByTestId('dropped-message')[0]).toHaveTextContent('And in euros');
});

test('the first read for maySteer is tried again after a failure while the run goes on', async () => {
  jest.useFakeTimers();
  try {
    // The chat cannot be read when it opens, nor for the first read once its run starts.
    fetchChat
      .mockRejectedValueOnce(Object.assign(new Error('down'), { status: 500 }))
      .mockRejectedValueOnce(Object.assign(new Error('down'), { status: 500 }))
      .mockResolvedValue({
        chat: { id: 'chat-1', status: 'running', activeRunId: RUN },
        messages: [],
        pending: [],
        maySteer: true
      });
    renderChat();
    await act(async () => {
      await Promise.resolve();
    });
    await startRun();
    expect(mockComposer.props.whileRunning).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockComposer.props.whileRunning).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test('Copy to input puts the focus in the composer whose notice it was', async () => {
  jest.useFakeTimers();
  try {
    await openRunningChat();
    sendHumanEvent.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503 }));
    act(() => {
      mockComposer.props.onChange({ target: { value: 'And in euros' } });
    });
    await act(async () => {
      mockComposer.props.whileRunning.onSteer('Use the 2025 numbers');
    });
    act(() => {
      mockComposer.props.onChange({ target: { value: 'And in euros' } });
    });
    const forms = screen.getAllByTestId('composer');
    const form = forms.at(-1);
    const copy = form.querySelector('[data-testid="dropped-message"] button');
    await act(async () => {
      copy.click();
      jest.runOnlyPendingTimers();
    });
    expect(form.querySelector('textarea')).toHaveFocus();
  } finally {
    jest.useRealTimers();
  }
});
