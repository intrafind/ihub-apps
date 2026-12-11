// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';
import { sendMessageFeedback } from '../../../client/src/api';
import {
  forgetRecordedThumbs,
  resolveFeedbackStyle,
  thumbOfRating
} from '../../../client/src/features/chat/utils/feedbackStyle';
import { isAnswerToolbarPinned } from '../../../client/src/features/chat/utils/answerToolbar';

/**
 * The answer patterns of the iAssistant look (#4224), behind the internal
 * switch `features.intrafindLook`: the answer header, the toolbar that stays
 * visible on the newest answer, and thumbs feedback (up records 5 at once,
 * down records 1 with an optional comment on Send, Cancel records nothing).
 * Stars stay available as the app setting `features.feedbackStyle: 'stars'`,
 * and with the switch off the message is as before.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : fallback?.defaultValue || key),
    i18n: { language: 'en' }
  })
}));

const mockPlatformConfig = { featuresMap: {} };
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: mockPlatformConfig })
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
jest.mock('../../../client/src/shared/components/StarRating', () => ({
  __esModule: true,
  default: () => (
    <div data-testid="star-rating">
      <button type="button">1 star</button>
      <button type="button">2 stars</button>
    </div>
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

const answer = { id: 'msg-1', role: 'assistant', content: 'Paris is the capital of France.' };
const app = { id: 'chat', name: { en: 'Chat Assistant' }, color: '#123456' };

function renderAnswer({ family = true, appConfig = app, latest = true, message = answer } = {}) {
  mockPlatformConfig.featuresMap = family ? { intrafindLook: true } : {};
  return render(
    <ChatMessage
      message={message}
      appId="chat"
      chatId="chat-1"
      modelId="m"
      app={appConfig}
      isLatestAssistantMessage={latest}
    />
  );
}

beforeEach(() => {
  forgetRecordedThumbs();
  sendMessageFeedback.mockReset();
  sendMessageFeedback.mockResolvedValue({});
});

describe('feedback style', () => {
  it('is stars while the switch is off, whatever the app says', () => {
    expect(resolveFeedbackStyle({ features: { feedbackStyle: 'thumbs' } }, false)).toBe('stars');
  });

  it('is thumbs by default while the switch is on, and stars when the app asks', () => {
    expect(resolveFeedbackStyle({}, true)).toBe('thumbs');
    expect(resolveFeedbackStyle({ features: { feedbackStyle: 'stars' } }, true)).toBe('stars');
    expect(resolveFeedbackStyle({ features: { feedbackStyle: 'other' } }, true)).toBe('thumbs');
  });

  it('maps a stored rating back to its thumb', () => {
    expect(thumbOfRating(0)).toBeNull();
    expect(thumbOfRating(5)).toBe('up');
    expect(thumbOfRating(1)).toBe('down');
  });
});

describe('toolbar visibility rule', () => {
  const base = {
    family: true,
    isUser: false,
    isLatestAssistantMessage: false,
    coarsePointer: false
  };

  it('pins the newest answer with the patterns on', () => {
    expect(isAnswerToolbarPinned({ ...base, isLatestAssistantMessage: true })).toBe(true);
    expect(isAnswerToolbarPinned(base)).toBe(false);
  });

  it('pins every row on a touch screen', () => {
    expect(isAnswerToolbarPinned({ ...base, coarsePointer: true })).toBe(true);
    expect(isAnswerToolbarPinned({ ...base, isUser: true, coarsePointer: true })).toBe(true);
  });

  it('pins nothing with the patterns off', () => {
    expect(
      isAnswerToolbarPinned({
        ...base,
        family: false,
        isLatestAssistantMessage: true,
        coarsePointer: true
      })
    ).toBe(false);
  });
});

describe('ChatMessage with the iAssistant patterns', () => {
  it('names the answer with its header: app, AI-generated', () => {
    renderAnswer();
    const header = screen.getByTestId('answer-header');
    expect(header).toHaveTextContent('Chat Assistant');
    expect(header).toHaveTextContent('AI-generated');
    const group = screen.getByRole('group', { name: /Chat Assistant.*AI-generated/ });
    expect(group).toContainElement(header);
    // The header names the answer: no second hidden sender label.
    expect(screen.queryByTestId('message-sender-label')).not.toBeInTheDocument();
  });

  it('shows a toolbar that is pinned on the newest answer only', () => {
    const { unmount } = renderAnswer({ latest: true });
    const toolbar = screen.getByRole('toolbar', { name: 'Answer actions' });
    expect(toolbar).toHaveAttribute('data-pinned', 'true');
    expect(toolbar).toHaveClass('opacity-100');
    unmount();
    renderAnswer({ latest: false });
    expect(screen.getByRole('toolbar')).not.toHaveAttribute('data-pinned');
    expect(screen.getByRole('toolbar')).toHaveClass('opacity-0');
  });

  it("keeps an older answer's toolbar shown while the thumbs-down comment is open", () => {
    const { container } = renderAnswer({ latest: false });
    const message = container.firstChild;
    const toolbar = screen.getByRole('toolbar', { name: 'Answer actions' });
    fireEvent.mouseEnter(message);
    expect(toolbar).toHaveClass('opacity-100');
    fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
    expect(screen.getByLabelText('Optional comment')).toHaveFocus();
    fireEvent.mouseLeave(message);
    expect(toolbar).toHaveClass('opacity-100');
    expect(screen.getByRole('dialog', { name: 'What went wrong?' })).toBeInTheDocument();
  });

  it('is one Tab stop and moves with the arrow keys', () => {
    renderAnswer();
    const copy = screen.getByRole('button', { name: 'Copy answer' });
    const up = screen.getByRole('button', { name: 'Helpful' });
    expect(copy).toHaveAttribute('tabindex', '0');
    expect(up).toHaveAttribute('tabindex', '-1');
    act(() => copy.focus());
    fireEvent.keyDown(copy, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: 'More copy options' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: 'End' });
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: 'Home' });
    expect(copy).toHaveFocus();
  });

  it('keeps the recorded-state text out of the reading order before a thumb is recorded', () => {
    renderAnswer();
    expect(screen.queryByText('Recorded: not helpful')).not.toBeVisible();
  });

  it('records thumbs up as 5 at once, with the thumbs scale', async () => {
    renderAnswer();
    const up = screen.getByRole('button', { name: 'Helpful' });
    expect(up).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(up);
    await waitFor(() => expect(up).toHaveAttribute('aria-pressed', 'true'));
    expect(sendMessageFeedback).toHaveBeenCalledTimes(1);
    expect(sendMessageFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'msg-1', rating: 5, scale: 'thumbs', feedback: '' })
    );
  });

  it('records thumbs down as 1 with the comment on Send', async () => {
    renderAnswer();
    const down = screen.getByRole('button', { name: 'Not helpful' });
    fireEvent.click(down);
    const dialog = screen.getByRole('dialog', { name: 'What went wrong?' });
    const comment = screen.getByLabelText('Optional comment');
    expect(comment).toHaveFocus();
    expect(sendMessageFeedback).not.toHaveBeenCalled();
    fireEvent.change(comment, { target: { value: 'Wrong city' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(sendMessageFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ rating: 1, feedback: 'Wrong city', scale: 'thumbs' })
    );
    // It opens a dialog, so it is no toggle: the recorded state is its description.
    expect(down).not.toHaveAttribute('aria-pressed');
    expect(down).toHaveAccessibleDescription('Recorded: not helpful');
    // Read only as the thumb's description, never on its own.
    expect(screen.queryByText('Recorded: not helpful')).not.toBeVisible();
    expect(down).toHaveFocus();
    // Pressed again it sends nothing and opens nothing.
    fireEvent.click(down);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendMessageFeedback).toHaveBeenCalledTimes(1);
  });

  it('does not send a recorded thumb again, and remembers it when the answer is drawn anew', async () => {
    const message = { ...answer, id: 'msg-remembered' };
    const { unmount } = renderAnswer({ message });
    fireEvent.click(screen.getByRole('button', { name: 'Helpful' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Helpful' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Helpful' }));
    expect(sendMessageFeedback).toHaveBeenCalledTimes(1);
    unmount();
    renderAnswer({ message });
    expect(screen.getByRole('button', { name: 'Helpful' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows no header while the answer has no words yet', () => {
    renderAnswer({ message: { id: 'msg-wait', role: 'assistant', content: '', loading: true } });
    expect(screen.queryByTestId('answer-header')).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('closes the copy options with Escape, back on their button', () => {
    renderAnswer();
    const options = screen.getByRole('button', { name: 'More copy options' });
    fireEvent.click(options);
    expect(options).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(screen.getByRole('button', { name: 'as Markdown' }), { key: 'Escape' });
    expect(options).toHaveAttribute('aria-expanded', 'false');
    expect(options).toHaveFocus();
  });

  it('records nothing on Cancel or Escape and gives the focus back to the thumb', () => {
    renderAnswer();
    const down = screen.getByRole('button', { name: 'Not helpful' });
    fireEvent.click(down);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(down).toHaveFocus();

    fireEvent.click(down);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendMessageFeedback).not.toHaveBeenCalled();
    expect(down).not.toHaveAttribute('data-recorded');
  });

  it('shows a failed send inline and keeps the popover open', async () => {
    sendMessageFeedback.mockRejectedValue(new Error('offline'));
    renderAnswer();
    fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByTestId('feedback-popover-error')).toHaveTextContent(
      'Your feedback could not be sent. Try again.'
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Optional comment')).toHaveAccessibleDescription(
      'Your feedback could not be sent. Try again.'
    );
  });

  it('keeps the stars for an app that asks for them, inside the one Tab stop', () => {
    renderAnswer({ appConfig: { ...app, features: { feedbackStyle: 'stars' } } });
    expect(screen.getByTestId('star-rating')).toBeInTheDocument();
    expect(screen.queryByTestId('feedback-thumbs')).not.toBeInTheDocument();
    const star = screen.getByRole('button', { name: '1 star' });
    expect(star).toHaveAttribute('tabindex', '-1');
    act(() => screen.getByRole('button', { name: 'More copy options' }).focus());
    fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
    expect(star).toHaveFocus();
  });
});

describe('ChatMessage with the switch off', () => {
  it('renders today’s UI: stars, no header, no toolbar', () => {
    renderAnswer({ family: false, appConfig: { ...app, features: { feedbackStyle: 'thumbs' } } });
    expect(screen.getByTestId('star-rating')).toBeInTheDocument();
    expect(screen.queryByTestId('feedback-thumbs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('answer-header')).not.toBeInTheDocument();
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('message-sender-label')).toBeInTheDocument();
  });
});
