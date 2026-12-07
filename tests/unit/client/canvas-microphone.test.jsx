// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The canvas follows the app's microphone setting like the chat does: with
 * `inputMode.microphone.enabled: false` neither the dictation button of the
 * editor toolbar nor the one of the canvas chat panel is shown. While the
 * microphone is on, text dictated into the chat panel reaches its prompt field.
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockComposerProps = [];

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultValue) => (typeof defaultValue === 'string' ? defaultValue : key),
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildAssetUrl: p => p,
  buildApiUrl: p => `/api/${p}`,
  getBasePath: () => '',
  KNOWN_ROUTES: []
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => false, isBothEnabled: () => false })
}));
jest.mock('../../../client/src/features/canvas/components/CanvasVoiceInput', () => ({
  __esModule: true,
  default: () => <button type="button">Dictate text to editor</button>
}));
jest.mock('../../../client/src/features/canvas/components/ExportMenu', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/ChatMessageList', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/ChatInput', () => ({
  __esModule: true,
  default: props => {
    mockComposerProps.push(props);
    return null;
  }
}));

import QuillToolbar from '../../../client/src/features/canvas/components/QuillToolbar';
import CanvasChatPanel from '../../../client/src/features/canvas/components/CanvasChatPanel';

const appWithMicrophone = enabled => ({
  id: 'email-composer',
  inputMode: { type: 'multiline', microphone: { enabled, mode: 'manual' } }
});

describe('canvas editor toolbar', () => {
  const renderToolbar = app =>
    render(
      <QuillToolbar
        content=""
        showExportMenu={false}
        onToggleExportMenu={jest.fn()}
        quillRef={{ current: null }}
        app={app}
        onVoiceInput={jest.fn()}
      />
    );

  test('shows no dictation button when the app turned its microphone off', () => {
    renderToolbar(appWithMicrophone(false));
    expect(screen.queryByText('Dictate text to editor')).not.toBeInTheDocument();
  });

  test('shows it while the microphone is on or unset', () => {
    renderToolbar(appWithMicrophone(true));
    expect(screen.getByText('Dictate text to editor')).toBeInTheDocument();
  });

  test('the older top-level microphone setting counts too', () => {
    renderToolbar({ id: 'legacy', microphone: { enabled: false } });
    expect(screen.queryByText('Dictate text to editor')).not.toBeInTheDocument();
  });
});

describe('canvas chat panel', () => {
  const renderPanel = (app, onInputChange = jest.fn()) => {
    mockComposerProps.length = 0;
    render(
      <CanvasChatPanel
        messages={[]}
        inputValue=""
        onInputChange={onInputChange}
        onSubmit={jest.fn()}
        isProcessing={false}
        onCancel={jest.fn()}
        app={app}
        appId={app.id}
        chatId="c1"
        width={40}
        inputRef={{ current: null }}
      />
    );
    return mockComposerProps.at(-1);
  };

  test('gives the composer no dictation when the app turned its microphone off', () => {
    expect(renderPanel(appWithMicrophone(false)).onVoiceInput).toBeUndefined();
  });

  test('hands dictated text to the prompt field while the microphone is on', () => {
    const onInputChange = jest.fn();
    const props = renderPanel(appWithMicrophone(true), onInputChange);
    props.onVoiceInput('Hello team');
    expect(onInputChange).toHaveBeenCalledWith({ target: { value: 'Hello team' } });
  });
});
