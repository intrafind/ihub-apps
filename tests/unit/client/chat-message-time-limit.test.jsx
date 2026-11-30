// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, options) =>
      typeof options === 'string'
        ? options
        : (options?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => options?.[name]),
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
 * words, why it stopped and how to go on.
 */

const TIME_LIMIT = {
  kind: 'time_limit',
  message: 'Reached the time limit for an answer',
  actor: { type: 'system' },
  limit: { key: 'runs.interactive.maxWallClockMinutes', value: 60, unit: 'minutes' }
};

function renderAnswer(message) {
  render(
    <ChatMessage
      message={{ id: 'msg-1', role: 'assistant', content: 'Partial answer', ...message }}
      appId="chat"
      chatId="chat-1"
      modelId="m"
      onResend={jest.fn()}
    />
  );
}

describe('ChatMessage time limit notice', () => {
  it('names the limit under a live answer the server stopped, and keeps the answer', () => {
    renderAnswer({ finishReason: 'connection_closed', abortCause: TIME_LIMIT });
    expect(screen.getByTestId('answer-time-limit')).toHaveTextContent(
      'This answer stopped at the time limit of 60 minutes. What it wrote so far is kept; to go on, ask it to continue in a new message.'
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
});
