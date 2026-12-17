// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';

/**
 * "Use in app…" in an answer's "More actions" menu: it hands the answer to the
 * page, which opens the app picker and then a new chat of the picked app with
 * the answer attached as a file. Offered on a finished answer with text, and
 * only where the page passes the handler (a stored chat or a share, not an
 * embedded chat).
 */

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

function renderAnswer({ onUseAnswerInApp = jest.fn(), ...message } = {}) {
  const view = render(
    <ChatMessage
      message={{ id: 'msg-1', role: 'assistant', content: 'The supplier is late.', ...message }}
      appId="chat"
      chatId="chat-1"
      modelId="m"
      onUseAnswerInApp={onUseAnswerInApp}
    />
  );
  return { onUseAnswerInApp, ...view };
}

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
}

describe('ChatMessage "Use in app…"', () => {
  it('hands the answer to the page', () => {
    const { onUseAnswerInApp } = renderAnswer();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use in app…' }));
    expect(onUseAnswerInApp).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'msg-1', content: 'The supplier is late.' })
    );
  });

  it('is not offered on an answer still written, an error, or without the handler', () => {
    for (const props of [{ loading: true }, { error: true }, { onUseAnswerInApp: null }]) {
      const { unmount } = renderAnswer(props);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: 'Use in app…' })).not.toBeInTheDocument();
      unmount();
    }
  });
});
