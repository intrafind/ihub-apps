// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';
import AnnouncerProvider from '../../../client/src/shared/announce/AnnouncerProvider';
import { sendMessageFeedback } from '../../../client/src/api';

/**
 * Accessibility of a chat message (#4218): a hidden sender label, accessible
 * names on the icon-only action buttons, and the feedback dialog (a named
 * modal dialog with focus handling, Escape, and an inline error instead of
 * `alert()`).
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : fallback?.defaultValue || key),
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: { featuresMap: {} } })
}));

jest.mock('../../../client/src/api', () => ({
  sendMessageFeedback: jest.fn(),
  answerInteraction: jest.fn()
}));

jest.mock('../../../client/src/features/chat/components/StreamingMarkdown', () => ({
  __esModule: true,
  default: ({ content }) => <div data-testid="content">{content}</div>
}));

jest.mock('../../../client/src/shared/components/CustomResponseRenderer', () => ({
  __esModule: true,
  default: () => null
}));

// A star the test can press: rates 4 (the real component draws SVG stars).
jest.mock('../../../client/src/shared/components/StarRating', () => ({
  __esModule: true,
  default: ({ onRatingChange, readonly }) => (
    <button type="button" disabled={readonly} onClick={() => onRatingChange?.(4)}>
      Rate 4 stars
    </button>
  )
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  apiClient: { get: jest.fn(), post: jest.fn() },
  default: { get: jest.fn(), post: jest.fn() }
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`,
  buildAssetUrl: path => path,
  buildPath: path => path
}));

const assistantMessage = {
  id: 'msg-1',
  role: 'assistant',
  content: 'Paris is the capital of France.'
};

const userMessage = { id: 'msg-0', role: 'user', content: 'What is the capital of France?' };

function renderMessage(message = assistantMessage, props = {}) {
  return render(
    <AnnouncerProvider>
      <ChatMessage
        message={message}
        appId="chat"
        chatId="chat-1"
        modelId="m"
        app={{ id: 'chat' }}
        {...props}
      />
    </AnnouncerProvider>
  );
}

describe('ChatMessage sender label', () => {
  it('starts a user message with a hidden "You said:"', () => {
    renderMessage(userMessage);
    const label = screen.getByTestId('message-sender-label');
    expect(label).toHaveClass('sr-only');
    expect(label).toHaveTextContent('You said:');
    // First in the message, so a screen reader hears it before the text.
    expect(label.parentElement.firstElementChild).toBe(label);
  });

  it('names an answer by its header ("AI-generated") instead of a hidden label', () => {
    renderMessage();
    expect(screen.getByRole('group', { name: /AI-generated/ })).toBeInTheDocument();
    expect(screen.queryByTestId('message-sender-label')).not.toBeInTheDocument();
  });

  it('gives the placeholder of an answer without words yet no sender label', () => {
    renderMessage({ ...assistantMessage, content: '', loading: true });
    expect(screen.queryByTestId('message-sender-label')).not.toBeInTheDocument();
  });

  it('names an answer that is still streaming in', () => {
    renderMessage({ ...assistantMessage, loading: true });
    expect(screen.getByRole('group', { name: /AI-generated/ })).toBeInTheDocument();
  });

  it('gives a question the assistant waits on no sender label', () => {
    renderMessage({
      ...assistantMessage,
      content: '',
      clarification: { question: 'Which year?', inputType: 'text' },
      clarificationAnswered: false
    });
    expect(screen.queryByTestId('message-sender-label')).not.toBeInTheDocument();
  });

  it('gives an error notice no sender label', () => {
    renderMessage({ ...assistantMessage, error: true, content: 'Something failed' });
    expect(screen.queryByTestId('message-sender-label')).not.toBeInTheDocument();
  });
});

describe('ChatMessage action buttons', () => {
  it('give the copy and copy-options buttons an accessible name', () => {
    renderMessage();
    expect(screen.getByRole('button', { name: 'Copy answer' })).toBeInTheDocument();
    const options = screen.getByRole('button', { name: 'More copy options' });
    // A disclosure of three buttons, not a menu.
    expect(options).not.toHaveAttribute('aria-haspopup');
    expect(options).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(options);
    expect(options).toHaveAttribute('aria-expanded', 'true');
  });

  it('name every icon-only button of a user message', () => {
    renderMessage(userMessage, { editable: true });
    for (const name of [
      'Download message',
      'Edit message',
      'Resend message',
      'Copy link',
      'Delete message'
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('leave no button without an accessible name', () => {
    renderMessage(userMessage, { editable: true });
    for (const button of screen.getAllByRole('button')) {
      const name =
        button.getAttribute('aria-label') ||
        button.getAttribute('aria-labelledby') ||
        button.textContent.trim();
      expect(name).toBeTruthy();
    }
  });
});

describe('ChatMessage feedback dialog', () => {
  beforeEach(() => sendMessageFeedback.mockReset());

  // The star dialog belongs to the five-star style an app can keep.
  function openDialog() {
    renderMessage(assistantMessage, { app: { id: 'chat', features: { feedbackStyle: 'stars' } } });
    const star = screen.getByRole('button', { name: 'Rate 4 stars' });
    act(() => star.focus());
    fireEvent.click(star);
    return { star, dialog: screen.getByRole('dialog', { name: 'Rate this response' }) };
  }

  it('is a modal dialog named by its heading, and takes the focus', async () => {
    const { dialog } = openDialog();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveFocus());
  });

  it('closes on Escape and returns the focus to the star', async () => {
    const { star } = openDialog();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveFocus());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(star).toHaveFocus());
  });

  it('shows a failed submission inline, not with alert()', async () => {
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    sendMessageFeedback.mockRejectedValue(new Error('offline'));
    openDialog();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send Feedback' }));
    });

    const error = await screen.findByTestId('feedback-error');
    expect(error).toHaveTextContent('Error submitting feedback. Please try again.');
    // Said once through the page's live region, not a region of its own.
    await waitFor(() =>
      expect(screen.getByTestId('announcer')).toHaveTextContent(
        'Error submitting feedback. Please try again.'
      )
    );
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveAttribute(
      'aria-describedby',
      error.id
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(alertSpy).not.toHaveBeenCalled();

    // Typing again clears the stale error.
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
      target: { value: 'More detail' }
    });
    expect(screen.queryByTestId('feedback-error')).not.toBeInTheDocument();

    alertSpy.mockRestore();
    errorSpy.mockRestore();
    console.log.mockRestore();
  });

  it('throws a discarded comment away', async () => {
    openDialog();
    const comment = screen.getByRole('textbox', { name: 'Comment' });
    fireEvent.change(comment, { target: { value: 'Too long' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    // A typed comment asks first.
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog', { name: 'Rate this response' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rate 4 stars' }));
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('');
  });

  it('moves the focus to the thank-you note once the feedback is sent', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    sendMessageFeedback.mockResolvedValue({});
    openDialog();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send Feedback' }));
    });
    const thanks = await screen.findByTestId('feedback-thank-you');
    expect(thanks).toHaveAttribute('tabindex', '-1');
    await waitFor(() => expect(thanks).toHaveFocus());
    console.log.mockRestore();
  });

  it('uses token colours, so it has a dark style', () => {
    const { dialog } = openDialog();
    expect(dialog).toHaveClass('bg-surface');
    expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveClass(
      'bg-surface',
      'text-fg',
      'border-line-control'
    );
  });
});
