// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chat input with the iAssistant patterns (`features.intrafindLook`):
 * "/" and "+" open the one command menu. A prompt or skill picked after "/"
 * replaces the typed slash; one picked after "+" goes in at the caret, apart
 * from the words around it, and consumes nothing. Escape from a "/" menu
 * returns to the text; a press outside does not pull the focus back.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';
import ChatInput from '../../../client/src/features/chat/components/ChatInput';
import { insertAtCaret } from '../../../client/src/features/chat/utils/slashCommand';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, defaultOrOptions) => (typeof defaultOrOptions === 'string' ? defaultOrOptions : key)
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
// The IntraFind look's switch is on: "+" and "/" open the command menu.
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: id => id === 'intrafindLook', isBothEnabled: () => false })
}));
// The menu itself is tested in command-menu.test.jsx; here it shows its props.
let mockMenuProps = null;
jest.mock('../../../client/src/features/chat/components/command-menu/CommandMenu', () => ({
  __esModule: true,
  default: props => {
    mockMenuProps = props;
    return (
      <button type="button" aria-label="Commands" onClick={props.onOpen}>
        +
      </button>
    );
  }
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
// The picker itself is tested elsewhere; here it only exposes its props.
let mockPickerProps = null;
jest.mock('../../../client/src/features/prompts/components/PromptSearch', () => props => {
  mockPickerProps = props;
  return props.isOpen ? <div data-testid="picker" /> : null;
});
const mockLaunch = jest.fn();
jest.mock('../../../client/src/features/prompts/hooks/usePromptLauncher', () => () => ({
  launch: mockLaunch,
  dialog: null
}));
jest.mock('../../../client/src/features/chat/components/WorkflowMentionSearch', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectChips', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectPicker', () => ({
  __esModule: true,
  default: () => null,
  useOfferedProjects: () => []
}));
jest.mock('../../../client/src/features/chat/components/ChatInputActionsMenu', () => () => null);
jest.mock('../../../client/src/features/chat/components/ModelHintBanner', () => () => null);
jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: () => null
}));

const SKILL = { _type: 'skill', id: 'usk_abc', name: 'weekly-report', scope: 'mine' };
const PROMPT = { _type: 'prompt', id: 'p1', name: 'Summarize' };

function Harness({ initial = '', onSubmit = () => {} }) {
  const [value, setValue] = useState(initial);
  return (
    <ChatInput
      app={{ id: 'chat' }}
      value={value}
      onChange={event => setValue(event.target.value)}
      onSubmit={onSubmit}
      isProcessing={false}
      showModelSelector={false}
      skillsSlashEnabled
    />
  );
}

const textbox = () => screen.getByRole('textbox');
const placeCaret = at => {
  textbox().focus();
  textbox().setSelectionRange(at, at);
};
const menu = () => waitFor(() => expect(mockMenuProps).not.toBeNull());

beforeEach(() => {
  mockMenuProps = null;
  mockLaunch.mockReset();
});

describe('insertAtCaret', () => {
  test('keeps the pick apart from the words around it', () => {
    expect(insertAtCaret('see', 3, 'Summarize')).toEqual({ value: 'see Summarize', caret: 13 });
    expect(insertAtCaret('ab', 1, 'X')).toEqual({ value: 'a X b', caret: 4 });
    expect(insertAtCaret('a b', 2, 'X')).toEqual({ value: 'a X b', caret: 4 });
  });

  test('never consumes a slash at the caret', () => {
    expect(insertAtCaret('a/b', 1, 'X')).toEqual({ value: 'a X /b', caret: 4 });
  });

  test('an empty input becomes the pick; a skill token ends in a space', () => {
    expect(insertAtCaret('', null, 'Hello', 2)).toEqual({ value: 'Hello', caret: 2 });
    expect(insertAtCaret('', null, '/weekly-report', null, { trailingSpace: true })).toEqual({
      value: '/weekly-report ',
      caret: 15
    });
    expect(insertAtCaret('see', 3, '/weekly-report', null, { trailingSpace: true })).toEqual({
      value: 'see /weekly-report ',
      caret: 19
    });
  });
});

describe('ChatInput with the command menu', () => {
  test('"/" mid-text opens the menu, and a pick replaces the typed slash', async () => {
    render(<Harness initial="Please " />);
    await menu();
    placeCaret(7);
    fireEvent.keyDown(textbox(), { key: '/' });
    expect(textbox()).toHaveValue('Please /');
    await waitFor(() => expect(mockMenuProps.isOpen).toBe(true));
    expect(mockMenuProps.openedVia).toBe('slash');
    act(() => {
      mockMenuProps.onClose('action');
      mockMenuProps.onPick(SKILL);
    });
    expect(textbox()).toHaveValue('Please /weekly-report ');
  });

  test('"+" with text inserts at the caret and consumes nothing', async () => {
    mockLaunch.mockResolvedValue({ text: 'Summarize this', caret: null });
    render(<Harness initial="see/x" />);
    await menu();
    placeCaret(3);
    fireEvent.click(screen.getByRole('button', { name: 'Commands' }));
    await waitFor(() => expect(mockMenuProps.isOpen).toBe(true));
    expect(mockMenuProps.openedVia).toBe('plus');
    await act(async () => {
      mockMenuProps.onClose('action');
      await mockMenuProps.onPick(PROMPT);
    });
    expect(textbox()).toHaveValue('see Summarize this /x');
  });

  test('Escape from a "/" menu returns to the text; a press outside does not', async () => {
    jest.useFakeTimers();
    render(<Harness initial="Go " />);
    await act(async () => {});
    placeCaret(3);
    fireEvent.keyDown(textbox(), { key: '/' });
    textbox().blur();
    act(() => mockMenuProps.onClose('escape'));
    act(() => jest.runAllTimers());
    expect(textbox()).toHaveFocus();
    expect(textbox()).toHaveValue('Go /');

    // A "/" opens the menu only after whitespace, so start from a space.
    fireEvent.change(textbox(), { target: { value: 'Go / ' } });
    placeCaret(5);
    fireEvent.keyDown(textbox(), { key: '/' });
    expect(mockMenuProps.isOpen).toBe(true);
    textbox().blur();
    act(() => mockMenuProps.onClose('outside'));
    act(() => jest.runAllTimers());
    jest.useRealTimers();
    expect(textbox()).not.toHaveFocus();
  });

  // The menu's code loads lazily; until it shows, the keys stay in the text.
  // The mocked menu never takes the focus, like one that is still loading.
  test('while the menu is loading, Enter sends nothing and Escape closes it', async () => {
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);
    await menu();
    textbox().focus();
    fireEvent.keyDown(textbox(), { key: '/' });
    expect(mockMenuProps.isOpen).toBe(true);
    fireEvent.change(textbox(), { target: { value: 'summary' } });
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(mockMenuProps.isOpen).toBe(true);

    fireEvent.keyDown(textbox(), { key: 'Escape' });
    expect(mockMenuProps.isOpen).toBe(false);
    fireEvent.keyDown(textbox(), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
