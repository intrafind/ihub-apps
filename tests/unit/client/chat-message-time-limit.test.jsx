// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    // i18next's plural defaults: `defaultValue_one` for a count of 1, else `_other`.
    t: (key, options) => {
      if (typeof options === 'string') return options;
      const plural =
        options?.count === undefined
          ? undefined
          : options.count === 1
            ? options.defaultValue_one
            : options.defaultValue_other;
      return (plural ?? options?.defaultValue ?? key).replace(
        /\{\{(\w+)\}\}/g,
        (_, name) => options?.[name]
      );
    },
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

/**
 * The notice under an answer stopped at its time limit (#3781): the server
 * stops an answer a person waits for at `platform.runs.interactive.maxWallClockMinutes`
 * and names the limit with the cause (`run/ended.cause`, and the stored
 * message's `error.cause`). The bubble keeps what was written and says, in
 * words, why it stopped, and offers "Continue" (#3777).
 */

const TIME_LIMIT = {
  kind: 'time_limit',
  message: 'Reached the time limit for an answer',
  actor: { type: 'system' },
  limit: { key: 'runs.interactive.maxWallClockMinutes', value: 60, unit: 'minutes' }
};

function renderAnswer(message, props = {}) {
  const onResend = jest.fn();
  render(
    <ChatMessage
      message={{ id: 'msg-1', role: 'assistant', content: 'Partial answer', ...message }}
      appId="chat"
      chatId="chat-1"
      modelId="m"
      onResend={onResend}
      {...props}
    />
  );
  return { onResend };
}

const withLimit = value => ({ ...TIME_LIMIT, limit: { ...TIME_LIMIT.limit, value } });

describe('ChatMessage time limit notice', () => {
  it('names the limit under a live answer the server stopped, and keeps the answer', () => {
    renderAnswer({ finishReason: 'connection_closed', abortCause: TIME_LIMIT });
    expect(screen.getByTestId('answer-time-limit')).toHaveTextContent(
      'Stopped: this answer reached the time limit of 60 minutes. What it wrote so far is kept.'
    );
    expect(screen.getByTestId('content')).toHaveTextContent('Partial answer');
  });

  it('names it under a stored answer too', () => {
    renderAnswer({ fromServer: true, cancelled: true, abortCause: TIME_LIMIT });
    expect(screen.getByTestId('answer-time-limit')).toHaveTextContent('60 minutes');
    expect(screen.getByTestId('content')).toHaveTextContent('Partial answer');
  });

  it('says nothing for an answer stopped another way', () => {
    renderAnswer({
      finishReason: 'connection_closed',
      abortCause: { kind: 'user_stop', message: 'Stopped from the chat', actor: { type: 'user' } }
    });
    expect(screen.queryByTestId('answer-time-limit')).toBeNull();
  });

  it('says nothing while the answer is still loading', () => {
    renderAnswer({ loading: true, abortCause: TIME_LIMIT });
    expect(screen.queryByTestId('answer-time-limit')).toBeNull();
  });

  it('says "1 minute" for a limit of one minute', () => {
    renderAnswer({ finishReason: 'connection_closed', abortCause: withLimit(1) });
    expect(screen.getByTestId('answer-time-limit')).toHaveTextContent(
      'the time limit of 1 minute.'
    );
  });

  it('offers Continue under the latest answer, which sends a normal message', () => {
    const host = { sendMessage: jest.fn(), isProcessing: false };
    const { onResend } = renderAnswer(
      { finishReason: 'connection_closed', abortCause: TIME_LIMIT },
      { mcpAppHost: host, isLatestAssistantMessage: true }
    );
    // Neutral: no red Retry beside it, a stop at the limit is not a failure.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(host.sendMessage).toHaveBeenCalledWith('Continue');
    expect(onResend).not.toHaveBeenCalled();
  });

  it('disables Continue while the chat is busy', () => {
    const host = { sendMessage: jest.fn(), isProcessing: true };
    renderAnswer(
      { finishReason: 'connection_closed', abortCause: TIME_LIMIT },
      { mcpAppHost: host, isLatestAssistantMessage: true }
    );
    const button = screen.getByRole('button', { name: 'Continue' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(host.sendMessage).not.toHaveBeenCalled();
  });

  it('offers no Continue on an older answer, in a shared transcript or without a composer', () => {
    const host = { sendMessage: jest.fn(), isProcessing: false };
    for (const props of [
      { mcpAppHost: host, isLatestAssistantMessage: false },
      { mcpAppHost: host, isLatestAssistantMessage: true, readOnly: true },
      { isLatestAssistantMessage: true }
    ]) {
      const { unmount } = render(
        <ChatMessage
          message={{
            id: 'msg-1',
            role: 'assistant',
            content: 'Partial answer',
            finishReason: 'connection_closed',
            abortCause: TIME_LIMIT
          }}
          appId="chat"
          chatId="chat-1"
          modelId="m"
          {...props}
        />
      );
      expect(screen.getByTestId('answer-time-limit')).toBeInTheDocument();
      expect(screen.queryByTestId('answer-time-limit-continue')).toBeNull();
      unmount();
    }
  });

  it('keeps Retry for an answer that closed for another reason', () => {
    renderAnswer({ finishReason: 'connection_closed' });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
