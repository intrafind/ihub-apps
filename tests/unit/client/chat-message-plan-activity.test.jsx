// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, within } from '@testing-library/react';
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

jest.mock('../../../client/src/features/chat/components/plan/PlanCard', () => ({
  __esModule: true,
  default: ({ runId }) => <div data-testid="plan-card">{runId}</div>
}));

/**
 * An answer whose agent runs a plan: its own activity line is over once the
 * plan runs, because the plan card says what goes on. It read "Searching
 * earlier chats" for as long as the plan ran.
 */

const search = status => ({
  items: [
    { id: 'c1', kind: 'tool', label: 'Search earlier chats', toolId: 'search_chats', status }
  ],
  reading: null
});

const renderAnswer = message =>
  render(
    <ChatMessage
      message={{ id: 'msg-1', role: 'assistant', content: '', loading: true, ...message }}
      appId="agt_1"
      chatId="chat-1"
      modelId="m"
    />
  );

const lineOf = container => container.querySelector('[aria-live="off"]');

describe('the activity line of an answer whose plan runs', () => {
  it('is closed while the plan runs, and the plan card shows', () => {
    const { container } = renderAnswer({ toolActivity: search('completed'), planRunId: 'plan-1' });
    expect(screen.getByTestId('plan-card')).toHaveTextContent('plan-1');
    expect(within(lineOf(container)).getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open without a plan', () => {
    const { container } = renderAnswer({ toolActivity: search('completed') });
    expect(within(lineOf(container)).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
  });
});
