// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatInput from '../../../client/src/features/chat/components/ChatInput';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, defaultOrOptions) => (typeof defaultOrOptions === 'string' ? defaultOrOptions : key)
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => false, isBothEnabled: () => false })
}));
jest.mock('../../../client/src/shared/hooks/useEstimatedTokenCount.js', () => ({
  useEstimatedTokenCount: () => 0,
  useEstimatedTokensForFragments: () => 0
}));
jest.mock('../../../client/src/features/upload/components', () => ({
  UnifiedUploader: ({ children }) => children,
  CloudStoragePicker: () => null,
  AttachedFilesList: () => null
}));
jest.mock('../../../client/src/features/prompts/components/PromptSearch', () => () => null);
jest.mock('../../../client/src/features/prompts/hooks/usePromptLauncher', () => () => ({
  launch: async () => null,
  dialog: null
}));
jest.mock('../../../client/src/features/chat/components/WorkflowMentionSearch', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectChips', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectPicker', () => ({
  __esModule: true,
  default: () => null,
  useOfferedProjects: () => []
}));
jest.mock('../../../client/src/features/chat/components/ChatInputActionsMenu', () => () => (
  <button type="button">+</button>
));
jest.mock('../../../client/src/features/chat/components/ModelHintBanner', () => () => null);
jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: ({ disabled }) => (
    <button type="button" data-testid="dictation" disabled={disabled}>
      mic
    </button>
  )
}));

const inputElement = props => (
  <ChatInput
    app={{ id: 'a' }}
    value=""
    onChange={() => {}}
    onSubmit={() => {}}
    isProcessing={false}
    showModelSelector={false}
    onVoiceInput={() => {}}
    // A second quick action, so dictation is its own button and not folded
    // into the actions menu.
    uploadConfig={{ localUploadEnabled: true }}
    {...props}
  />
);
const renderInput = props => {
  const view = render(inputElement(props));
  return { ...view, update: next => view.rerender(inputElement({ ...props, ...next })) };
};

/**
 * The record button of the chat input (#4218): its accessible name says what a
 * press does now, like its tooltip, so it is not also a pressed toggle.
 */
describe('record button in the chat input', () => {
  const recordProps = { transcriptionRecordEnabled: true, onRecordTranscription: () => {} };

  test('is named after recording while idle', () => {
    renderInput(recordProps);
    const button = screen.getByRole('button', { name: 'Record audio for the selected model' });
    expect(button).toHaveAttribute('title', 'Record audio for the selected model');
    expect(button).not.toHaveAttribute('aria-pressed');
  });

  test('is named after stopping while it records', () => {
    renderInput({ ...recordProps, isRecordingTranscription: true });
    const button = screen.getByRole('button', { name: 'Stop recording and send' });
    expect(button).toHaveAttribute('title', 'Stop recording and send');
    fireEvent.click(button);
  });
});
