// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tokens a chat used: the ring below the chat input with its panel, the row
 * of a sub-agent and the "About this answer" popover.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ContextUsageButton from '../../../client/src/features/chat/context/ContextUsageButton';
import AnswerBasis from '../../../client/src/features/chat/components/AnswerBasis';
import { SubAgentRow } from '../../../client/src/features/chat/components/SubAgentRow';
import { usageOfMessages } from '../../../client/src/features/chat/context/chatTokens';
import { fetchChatUsage } from '../../../client/src/api';

const mockEn = require('../../../shared/i18n/en.json');
/** The English texts, with plural keys and {{interpolation}}. */
const mockT = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions;
  const lookup = path => path.split('.').reduce((node, part) => node?.[part], mockEn);
  const plural = options?.count === undefined ? '' : options.count === 1 ? '_one' : '_other';
  const text = String(lookup(`${key}${plural}`) ?? lookup(key) ?? key);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } })
}));
jest.mock('../../../client/src/utils/debugLog', () => ({ __esModule: true, debugLog: () => {} }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api', () => ({ __esModule: true, fetchChatUsage: jest.fn() }));

const child = (runId, title, tokens, state = 'completed') => ({
  id: `call-${runId}`,
  kind: 'delegate',
  name: 'delegate',
  status: 'done',
  child: { runId, title, state, ...(tokens ? { tokens } : {}) }
});
const pair = (inputTokens, outputTokens) => ({ inputTokens, outputTokens });
const answer = {
  id: 'm2',
  role: 'assistant',
  content: 'Done',
  usage: { promptTokens: 1200, completionTokens: 300 },
  toolActivity: {
    items: [
      child('run-a', 'Read the policy', pair(20000, 900)),
      child('run-b', 'Compare prices', null, 'background'),
      child('run-c', 'Refused task', null, 'refused')
    ]
  }
};
const messages = [{ id: 'm1', role: 'user', content: 'Go' }, answer];
const chatUsage = {
  ...pair(61300, 2260),
  answers: pair(1200, 300),
  helpers: pair(100, 10),
  subAgents: {
    ...pair(60000, 1950),
    count: 2,
    items: [
      { runId: 'run-b', title: 'Compare prices', ...pair(40000, 1050) },
      { runId: 'run-a', title: 'Read the policy', ...pair(20000, 900) }
    ]
  }
};

beforeEach(() => fetchChatUsage.mockReset());

describe('chatTokens', () => {
  it('adds up the messages of a chat that is not stored', () => {
    expect(usageOfMessages(messages)).toMatchObject({
      ...pair(21200, 1200),
      answers: pair(1200, 300),
      subAgents: { ...pair(20000, 900), count: 2 }
    });
  });
});

describe('ContextUsageButton', () => {
  const openPanel = props => {
    render(<ContextUsageButton usage={null} breakdown={null} messages={messages} {...props} />);
    fireEvent.click(screen.getByTestId('context-usage-button'));
    return screen.getByTestId('context-usage-panel');
  };

  it('shows the total of the chat with its sub-agents apart, without a known window too', async () => {
    fetchChatUsage.mockResolvedValue(chatUsage);
    const panel = openPanel({ chatId: 'chat-1' });
    await waitFor(() =>
      expect(within(panel).getByTestId('chat-tokens-total')).toHaveTextContent('Total61,3002,260')
    );
    expect(within(panel).getByTestId('chat-tokens-subagents')).toHaveTextContent(
      '2 sub-agents60,0001,950'
    );
    expect(within(panel).getByTestId('chat-tokens-helpers')).toHaveTextContent('100');
    expect(within(panel).queryByTestId('context-usage-figure')).toBeNull();
    expect(fetchChatUsage).toHaveBeenCalledWith('chat-1');
  });

  it('falls back to the messages when the chat is not stored', async () => {
    fetchChatUsage.mockRejectedValue(new Error('404'));
    const panel = openPanel({ chatId: 'chat-1' });
    await waitFor(() =>
      expect(within(panel).getByTestId('chat-tokens-total')).toHaveTextContent('Total21,2001,200')
    );
  });

  it('asks nothing for a chat that has not started', () => {
    const panel = openPanel({ chatId: 'chat-1', messages: [] });
    expect(within(panel).queryByTestId('chat-tokens-total')).toBeNull();
    expect(fetchChatUsage).not.toHaveBeenCalled();
  });

  it('names on the button how much of the room for the conversation is used', () => {
    render(
      <ContextUsageButton
        usage={{
          inputTokens: 250,
          contextWindow: 1000,
          maxOutputTokens: 100,
          remaining: 650,
          usedRatio: 0.25
        }}
        breakdown={{ detailed: false, parts: { instructions: 50, conversation: 200 } }}
      />
    );
    expect(screen.getByTestId('context-usage-button')).toHaveAccessibleName(
      'Token usage: context 28% full'
    );
    fireEvent.click(screen.getByTestId('context-usage-button'));
    expect(screen.getByTestId('context-usage-figure')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('context-usage-panel')).toBeNull();
    expect(screen.getByTestId('context-usage-button')).toHaveFocus();
  });
});

describe('the tokens under an answer', () => {
  const openAbout = props => {
    render(
      <MemoryRouter>
        <AnswerBasis answerBasis={[{ kind: 'model' }]} {...props} />
      </MemoryRouter>
    );
    expect(fetchChatUsage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('answer-basis-chip'));
  };

  it('is one line with the total of the chat, however many sub-agents it has', async () => {
    fetchChatUsage.mockResolvedValue(chatUsage);
    openAbout({ chatId: 'chat-1' });
    await waitFor(() =>
      expect(screen.getByTestId('answer-basis-tokens')).toHaveTextContent(
        'TokensUsed in this chat61,300 in · 2,260 out'
      )
    );
    expect(screen.getByTestId('answer-basis-tokens')).not.toHaveTextContent('Read the policy');
  });

  it('is left out when the usage of the chat cannot be read', async () => {
    fetchChatUsage.mockRejectedValue(new Error('404'));
    openAbout({ chatId: 'chat-1' });
    await waitFor(() => expect(screen.queryByTestId('answer-basis-tokens')).toBeNull());
  });

  it('is left out without a chat', () => {
    openAbout({});
    expect(screen.queryByTestId('answer-basis-tokens')).toBeNull();
    expect(fetchChatUsage).not.toHaveBeenCalled();
  });

  it('names the tokens in the row of a sub-agent', () => {
    render(
      <ul>
        <SubAgentRow item={answer.toolActivity.items[0]} />
        <SubAgentRow item={answer.toolActivity.items[1]} />
      </ul>
    );
    expect(screen.getAllByTestId('subagent-tokens').map(el => el.textContent)).toEqual([
      '20,900 tokens'
    ]);
  });
});
