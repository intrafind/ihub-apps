// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When the test chat of the app editor starts (`AppTestPanel`), its message box
 * takes the focus once the chat has loaded, but only while the focus is still
 * where the page put it: on the page, inside the panel, or on the button that
 * opened it. An author who went on into the form while the chat loaded (after
 * "Create and test") keeps the focus and the typing there. A heading outside the
 * panel (the next-steps card's, focused to be announced) and anything in a
 * dialog keep the focus too: a second move with nothing done by the author would
 * cut the announcement off (WCAG 2.4.3).
 *
 * The panel, the chat's start (`TestChat`) and the message box (`ChatInput`)
 * are the real ones. The chat page in between is a stand-in that hands the box
 * what the chat page hands it at the start of a chat (`holdStartFocus`), and the
 * request for the app is a promise the test settles.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import {
  focusStillWherePlaced,
  holdStartFocus
} from '../../../client/src/shared/utils/focusPolicy';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, defaultOrOptions) => (typeof defaultOrOptions === 'string' ? defaultOrOptions : key)
  })
}));

const mockApi = { fetchAppDetails: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchAppDetails: (...args) => mockApi.fetchAppDetails(...args)
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAppHref: path => path,
  buildPath: path => path
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

// What the message box needs around it, as in chat-input-voice-mode.test.jsx.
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
jest.mock(
  '../../../client/src/features/chat/components/command-menu/CommandMenu',
  () => () => null
);
jest.mock('../../../client/src/features/chat/components/ModelHintBanner', () => () => null);
jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: () => null
}));

// The chat page at the start of a chat: no messages yet, so the message box gets
// `holdStartFocus(focusComposerOnStart)` as `autoFocusSuspended`, as in AppChat.
jest.mock('../../../client/src/features/apps/pages/AppChat', () => {
  const ChatInput = jest.requireActual(
    '../../../client/src/features/chat/components/ChatInput'
  ).default;
  const { holdStartFocus: hold } = jest.requireActual(
    '../../../client/src/shared/utils/focusPolicy'
  );
  return {
    __esModule: true,
    default: ({ focusComposerOnStart = true }) => (
      <ChatInput
        app={{ id: 'support' }}
        value=""
        onChange={() => {}}
        onSubmit={() => {}}
        isProcessing={false}
        showModelSelector={false}
        autoFocusSuspended={hold(focusComposerOnStart)}
      />
    )
  };
});

const AppTestPanel = require('../../../client/src/features/admin/components/AppTestPanel').default;

const original = window.matchMedia;

/** From `lg` up the panel sits beside the editor, as in the e2e run. */
function wideWindow() {
  window.matchMedia = () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {}
  });
}

/** The request for the app, settled by the test: the chat "finishes loading". */
function pendingApp() {
  let resolve;
  mockApi.fetchAppDetails.mockReturnValue(
    new Promise(done => {
      resolve = done;
    })
  );
  return async () => {
    await act(async () => {
      resolve({ id: 'support', type: 'chat' });
    });
  };
}

/**
 * The editor around the panel: its heading, the next-steps card's heading, a form field,
 * a checkbox, the Test button, and (`dialogOpen`) a dialog with a heading of its own.
 * Without it the dialog is closed: an open modal dialog keeps the focus from the
 * message box anyway.
 */
function editorPage({ dialogOpen = false } = {}) {
  const page = document.createElement('div');
  page.innerHTML = `
    <h1 tabindex="-1">Support</h1>
    <h2 tabindex="-1" data-id="next-steps">Your app is ready to test</h2>
    <label>Short description <input type="text" value="Before the edit." /></label>
    <label><input type="checkbox" /> Published</label>
    <button type="button" data-id="test">Test</button>
    <div role="dialog" aria-modal="true"${dialogOpen ? '' : ' hidden'}>
      <h2 tabindex="-1" data-id="dialog-heading">Publish "Support"?</h2>
      <button type="button" data-id="dialog-button">Publish</button>
    </div>
  `;
  document.body.appendChild(page);
  return {
    heading: page.querySelector('h1'),
    nextStepsHeading: page.querySelector('[data-id="next-steps"]'),
    description: page.querySelector('input[type="text"]'),
    checkbox: page.querySelector('input[type="checkbox"]'),
    testButton: page.querySelector('[data-id="test"]'),
    dialogHeading: page.querySelector('[data-id="dialog-heading"]'),
    dialogButton: page.querySelector('[data-id="dialog-button"]')
  };
}

function renderPanel(props = {}) {
  return render(
    <MemoryRouter>
      <AppTestPanel
        appId="support"
        enabled
        isDirty={false}
        reloadKey={0}
        onClose={() => {}}
        {...props}
      />
    </MemoryRouter>
  );
}

const composer = () => screen.getByRole('textbox', { name: 'Type your message' });

beforeEach(() => {
  wideWindow();
  mockApi.fetchAppDetails.mockReset();
});

afterEach(() => {
  window.matchMedia = original;
  document.body.replaceChildren();
});

describe('the test chat starting after "Create and test"', () => {
  test('leaves the focus in the form field the author moved to while the chat loaded', async () => {
    // Given the test panel opened after creation, with the focus on the page
    const { description } = editorPage();
    const chatLoaded = pendingApp();
    renderPanel();
    // and the author then put the focus into a form field
    description.focus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the focus stays in the field
    expect(composer()).toBeInTheDocument();
    expect(description).toHaveFocus();
  });

  test('leaves the focus on a checkbox the author moved to while the chat loaded', async () => {
    // Given the panel opened, and the author then moved the focus to another control
    const { checkbox } = editorPage();
    const chatLoaded = pendingApp();
    renderPanel();
    checkbox.focus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the focus stays on that control
    expect(checkbox).toHaveFocus();
  });

  test('gives the focus to the message box while the focus is still on the page', async () => {
    // Given the panel opened, and the focus on the page itself
    editorPage();
    const chatLoaded = pendingApp();
    renderPanel();
    expect(document.body).toHaveFocus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the message box has the focus
    expect(composer()).toHaveFocus();
  });

  test('leaves the focus on the next-steps heading the page focused to announce it', async () => {
    // Given the panel opened, and the page moved the focus to the next-steps card's heading
    const { nextStepsHeading } = editorPage();
    const chatLoaded = pendingApp();
    renderPanel();
    nextStepsHeading.focus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the heading keeps the focus; the message box does not take it
    expect(nextStepsHeading).toHaveFocus();
    expect(composer()).not.toHaveFocus();
  });

  test('leaves the focus on the heading of a dialog that opened over the page', async () => {
    // Given the panel opened, and a dialog over the page has the focus on its heading
    const { dialogHeading } = editorPage({ dialogOpen: true });
    const chatLoaded = pendingApp();
    renderPanel();
    dialogHeading.focus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the dialog keeps the focus
    expect(dialogHeading).toHaveFocus();
  });
});

describe('the test chat opened or restarted by the author', () => {
  test('opened by the Test button: the message box takes the focus from the button', async () => {
    // Given the author opened the panel with the Test button, which keeps the focus
    const { testButton } = editorPage();
    testButton.focus();
    const chatLoaded = pendingApp();
    renderPanel();

    // When the chat finishes loading
    await chatLoaded();

    // Then the message box has the focus
    expect(composer()).toHaveFocus();
  });

  test('opened by the Test button, then into the form: the focus stays in the form', async () => {
    // Given the author opened the panel with the Test button, then went into the form
    const { testButton, description } = editorPage();
    testButton.focus();
    const chatLoaded = pendingApp();
    renderPanel();
    description.focus();

    // When the chat finishes loading
    await chatLoaded();

    // Then the focus stays in the field
    expect(description).toHaveFocus();
  });

  test('Restart: the message box takes the focus from the Restart button', async () => {
    // Given a running chat, and the author pressed Restart
    editorPage();
    const firstLoad = pendingApp();
    renderPanel();
    await firstLoad();
    const restart = screen.getByRole('button', { name: 'Restart with a new chat' });
    restart.focus();
    const restartLoaded = pendingApp();
    fireEvent.click(restart);

    // When the new chat finishes loading
    await restartLoaded();

    // Then the message box has the focus
    expect(composer()).toHaveFocus();
  });

  test('beside the app conversation, opening never takes the focus', async () => {
    // Given the panel opened beside the conversation, with the focus on the page
    editorPage();
    const chatLoaded = pendingApp();
    renderPanel({ focusChatOnOpen: false });

    // When the chat finishes loading
    await chatLoaded();

    // Then the message box does not take the focus
    expect(composer()).not.toHaveFocus();
  });
});

describe('focusStillWherePlaced', () => {
  test('is true on the page, inside the region (a heading there too) and on the start button', () => {
    const { testButton } = editorPage();
    const region = document.createElement('aside');
    region.innerHTML = '<h2 tabindex="-1">Test app</h2><button type="button">Restart</button>';
    document.body.appendChild(region);

    document.body.focus();
    expect(focusStillWherePlaced({ region })).toBe(true);
    region.querySelector('button').focus();
    expect(focusStillWherePlaced({ region })).toBe(true);
    region.querySelector('h2').focus();
    expect(focusStillWherePlaced({ region })).toBe(true);
    testButton.focus();
    expect(focusStillWherePlaced({ region, startedOn: testButton })).toBe(true);
  });

  test('is false on a heading outside the region and in a dialog, even where it started', () => {
    const { heading, nextStepsHeading, dialogHeading, dialogButton } = editorPage({
      dialogOpen: true
    });
    const region = document.createElement('aside');
    document.body.appendChild(region);

    for (const element of [heading, nextStepsHeading, dialogHeading, dialogButton]) {
      element.focus();
      expect(focusStillWherePlaced({ region })).toBe(false);
      expect(focusStillWherePlaced({ region, startedOn: element })).toBe(false);
    }
  });

  test('is false on another field or control, and on a text field it started on', () => {
    const { description, checkbox, testButton } = editorPage();

    description.focus();
    expect(focusStillWherePlaced({ startedOn: testButton })).toBe(false);
    expect(focusStillWherePlaced({ startedOn: description })).toBe(false);
    checkbox.focus();
    expect(focusStillWherePlaced({ startedOn: testButton })).toBe(false);
    testButton.focus();
    expect(focusStillWherePlaced({ startedOn: null })).toBe(false);
  });
});

describe('holdStartFocus', () => {
  test('holds back for false, lets go for true, and asks a function each time', () => {
    expect(holdStartFocus(false)).toBe(true);
    expect(holdStartFocus(true)).toBe(false);
    let allowed = false;
    const hold = holdStartFocus(() => allowed);
    expect(hold()).toBe(true);
    allowed = true;
    expect(hold()).toBe(false);
  });
});
