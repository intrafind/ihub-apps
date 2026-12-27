// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sendMessageFeedback } from '../../../client/src/api';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';
import {
  BrowserMaskScopeContext,
  maskForChat,
  resetBrowserMasks
} from '../../../client/src/features/chat/utils/browserMasks';

/**
 * "Send masked" (#4434 Q5): the values the browser replaced with placeholders
 * stay in the tab, and the answer shows them again. The user's own message
 * shows what was sent.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'en' } })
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

const IBAN = 'DE89 3704 0044 0532 0130 00';

beforeEach(() => {
  window.sessionStorage.clear();
  resetBrowserMasks();
  maskForChat(`Pay ${IBAN}`, [{ kind: 'iban', start: 4, end: 4 + IBAN.length }], 'chat-1');
});

function show(message, scope) {
  return render(
    <BrowserMaskScopeContext value={scope}>
      <ChatMessage
        message={message}
        appId="chat"
        chatId="chat-1"
        modelId="m"
        app={{ id: 'chat', name: { en: 'Chat' } }}
        isLatestAssistantMessage
      />
    </BrowserMaskScopeContext>
  );
}

test('the answer shows the value the browser masked in this chat', () => {
  show({ id: 'a1', role: 'assistant', content: "I paid <pii type='iban' id='1'/>." }, 'chat-1');
  expect(screen.getByTestId('content')).toHaveTextContent(`I paid ${IBAN}.`);
});

test('the user message shows what was sent, and another chat shows the placeholder', () => {
  show({ id: 'u1', role: 'user', content: "Pay <pii type='iban' id='1'/>" }, 'chat-1');
  expect(screen.queryByText(IBAN, { exact: false })).not.toBeInTheDocument();
  show({ id: 'a2', role: 'assistant', content: "I paid <pii type='iban' id='1'/>." }, 'chat-2');
  expect(screen.getAllByTestId('content').at(-1)).toHaveTextContent(
    "I paid <pii type='iban' id='1'/>."
  );
});

test('thumbs feedback sends the answer with the placeholder, never the value', async () => {
  sendMessageFeedback.mockResolvedValue({});
  show({ id: 'a3', role: 'assistant', content: "I paid <pii type='iban' id='1'/>." }, 'chat-1');
  const up = screen.getByRole('button', { name: 'Helpful' });
  fireEvent.click(up);
  await waitFor(() => expect(sendMessageFeedback).toHaveBeenCalledTimes(1));
  expect(sendMessageFeedback.mock.calls[0][0].messageContent).toBe(
    "I paid <pii type='iban' id='1'/>."
  );
});

test('an image in the answer never loads with the value', () => {
  show(
    {
      id: 'a4',
      role: 'assistant',
      content:
        "See ![x](</img/a)b?e=%3Cpii%20type%3D%27iban%27%20id%3D%271%27%2F%3E>) for <pii type='iban' id='1'/>."
    },
    'chat-1'
  );
  const shown = screen.getByTestId('content').textContent;
  expect(shown).toContain('?e=%3Cpii%20type%3D%27iban%27%20id%3D%271%27%2F%3E');
  expect(shown).toContain(`for ${IBAN}.`);
});

test('a comparison keeps its own values: they show in its answers, never in the chat', () => {
  // The comparison's composer masks under the comparison's scope.
  const CARD = '4111 1111 1111 1111';
  maskForChat(
    `Card ${CARD}`,
    [{ kind: 'creditCard', start: 5, end: 5 + CARD.length }],
    'compare-1'
  );
  const answer = { id: 'a2', role: 'assistant', content: "Card <pii type='card' id='1'/>." };
  const { unmount } = show(answer, 'compare-1');
  expect(screen.getByTestId('content')).toHaveTextContent(`Card ${CARD}.`);
  unmount();
  show(answer, 'chat-1');
  expect(screen.getByTestId('content')).toHaveTextContent("Card <pii type='card' id='1'/>.");
});
