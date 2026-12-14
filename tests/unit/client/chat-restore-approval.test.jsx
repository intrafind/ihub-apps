// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { renderHook, act } from '@testing-library/react';

/**
 * Putting a waiting tool approval back on screen when a chat is opened from
 * the Activity page's link to its run.
 *
 * A turn that wrote text before the tool call ("I'll look that up…") stored
 * that text as the run's answer. The card must join that message: a second,
 * empty bubble for the same run would hold the card below the text, where the
 * link's scroll target (the run's first `data-run-id`) never reaches it.
 */

jest.mock('uuid', () => ({
  __esModule: true,
  v4: () => `id-${Math.random().toString(36).slice(2)}`
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t: (key, def) => def || key })
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`
}));

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  sendAppChatMessage: jest.fn().mockResolvedValue({}),
  stopAppChatStream: jest.fn().mockResolvedValue({}),
  checkAppChatStatus: jest.fn().mockResolvedValue({ active: false, processing: false }),
  fetchRunInteractions: jest.fn()
}));

const useAppChat = require('../../../client/src/features/chat/hooks/useAppChat').default;
const { fetchRunInteractions } = require('../../../client/src/api');

const RUN_ID = 'chat-run-paused';
const CHAT_ID = 'chat-abc';

const approval = {
  id: 'int-1',
  runId: RUN_ID,
  kind: 'approval',
  origin: 'tool',
  status: 'pending',
  prompt: { displayData: { toolId: 'web_search', toolName: 'Web search' } },
  source: { chatId: CHAT_ID, toolId: 'web_search' }
};

beforeEach(() => {
  sessionStorage.clear();
  fetchRunInteractions.mockReset().mockResolvedValue({ items: [approval] });
});

test('joins the card to the answer the paused run already stored', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: CHAT_ID }));
  act(() => {
    const id = result.current.addAssistantMessage();
    result.current.updateAssistantMessage(id, 'I’ll look that up…', false, { runId: RUN_ID });
  });

  let restored;
  await act(async () => {
    restored = await result.current.restorePendingApproval(RUN_ID);
  });

  expect(restored).toBe(true);
  const ofRun = result.current.messages.filter(m => m.role === 'assistant' && m.runId === RUN_ID);
  expect(ofRun).toHaveLength(1);
  expect(ofRun[0].content).toBe('I’ll look that up…');
  expect(ofRun[0].toolApproval?.interactionId).toBe('int-1');
  expect(ofRun[0].awaitingInput).toBe(true);
});

test('draws the card as its own message when the run stored no answer', async () => {
  const { result } = renderHook(() => useAppChat({ appId: 'acme', chatId: CHAT_ID }));

  await act(async () => {
    await result.current.restorePendingApproval(RUN_ID);
  });

  const ofRun = result.current.messages.filter(m => m.role === 'assistant' && m.runId === RUN_ID);
  expect(ofRun).toHaveLength(1);
  expect(ofRun[0].toolApproval?.interactionId).toBe('int-1');
});
