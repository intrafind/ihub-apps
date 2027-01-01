// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Sub-agents in the background (#3196): the chip per sub-agent that works on
 * after its answer, with how long it has worked and the owner's Stop; the
 * line above an answer their reports started; the row of the answer that
 * started one.
 */

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChatBackgroundSubAgents: jest.fn(),
  stopChatSubAgent: jest.fn()
}));
jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const plural =
      typeof options?.count === 'number'
        ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
        : null;
    const found = plural || lookup(key);
    const text = typeof found === 'string' ? found : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));

import BackgroundSubAgentStrip, {
  minutesSince
} from '../../../client/src/features/chat/components/BackgroundSubAgentStrip';
import WakeLine from '../../../client/src/features/chat/components/WakeLine';
import ArtifactViewerContext from '../../../client/src/features/chat/contexts/ArtifactViewerContext';
import { subAgentStateOf } from '../../../client/src/features/chat/subAgentState';
import { subAgentSegment } from '../../../client/src/features/chat/activityHeadline';
import useChatBackgroundSubAgents from '../../../client/src/features/chat/hooks/useChatBackgroundSubAgents';
import { fetchChatBackgroundSubAgents } from '../../../client/src/api';

const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();

const subAgent = (runId, extra = {}) => ({
  runId,
  title: `Read the supplier contracts ${runId}`,
  state: 'running',
  background: true,
  startedAt: minutesAgo(4),
  actions: ['cancel'],
  ...extra
});

describe('BackgroundSubAgentStrip', () => {
  test('shows each sub-agent with its task and how long it has worked', () => {
    render(<BackgroundSubAgentStrip items={[subAgent('a')]} onStop={jest.fn()} />);
    const chip = screen.getByTestId('background-sub-agent-chip');
    expect(chip).toHaveTextContent('Sub-agent: Read the supplier contracts a');
    expect(chip).toHaveTextContent('running 4 min');
  });

  test('Stop stops it, and only the owner gets Stop', async () => {
    const onStop = jest.fn().mockResolvedValue(true);
    const item = subAgent('a');
    const { rerender } = render(<BackgroundSubAgentStrip items={[item]} onStop={onStop} />);
    await userEvent.click(
      screen.getByRole('button', { name: 'Stop sub-agent Read the supplier contracts a' })
    );
    expect(onStop).toHaveBeenCalledWith(item);

    rerender(<BackgroundSubAgentStrip items={[subAgent('a', { actions: [] })]} onStop={onStop} />);
    expect(screen.queryByRole('button', { name: /Stop sub-agent/ })).toBeNull();
  });

  test('folds after two chips', async () => {
    render(
      <BackgroundSubAgentStrip
        items={[subAgent('a'), subAgent('b'), subAgent('c')]}
        onStop={jest.fn()}
      />
    );
    expect(screen.getAllByTestId('background-sub-agent-chip')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: '3 sub-agents · Show all' }));
    const list = screen.getByRole('list', { name: 'Sub-agents working in the background' });
    expect(within(list).getAllByTestId('background-sub-agent-chip')).toHaveLength(3);
  });

  test('shows nothing without sub-agents', () => {
    const { container } = render(<BackgroundSubAgentStrip items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('counts whole minutes, never below zero', () => {
    const now = Date.parse('2026-12-15T10:00:00.000Z');
    expect(minutesSince('2026-12-15T09:55:30.000Z', now)).toBe(4);
    expect(minutesSince('2026-12-15T10:01:00.000Z', now)).toBe(0);
    expect(minutesSince('not a time', now)).toBeNull();
  });
});

describe('the wake line of reports', () => {
  test('says that a sub-agent finished', () => {
    render(<WakeLine wake={{ type: 'delegate.report', origin: 'child_report', reports: 1 }} />);
    expect(screen.getByTestId('wake-line')).toHaveTextContent(
      'Started because a sub-agent finished'
    );
  });

  test('counts the sub-agents whose reports came together', () => {
    render(<WakeLine wake={{ type: 'delegate.report', origin: 'child_report', reports: 3 }} />);
    expect(screen.getByTestId('wake-line')).toHaveTextContent(
      'Started because 3 sub-agents finished'
    );
  });
});

describe('the wake line names the sub-agents that reported', () => {
  const wake = {
    type: 'delegate.report',
    origin: 'child_report',
    reports: 2,
    subAgents: [
      { runId: 'child-1', title: 'Supplier contracts', state: 'completed', reportId: 'art-1' },
      { runId: 'child-2', title: 'Travel policy', state: 'failed' }
    ]
  };

  test('links a stored report and names a sub-agent without one', () => {
    const openArtifact = jest.fn();
    render(
      <ArtifactViewerContext.Provider value={{ openArtifact }}>
        <WakeLine wake={wake} />
      </ArtifactViewerContext.Provider>
    );
    const names = screen.getAllByTestId('wake-sub-agent');
    expect(names.map(el => el.textContent)).toEqual(['Supplier contracts,', 'Travel policy']);
    expect(within(names[1]).queryByRole('button')).not.toBeInTheDocument();
    fireEvent.click(within(names[0]).getByRole('button'));
    expect(openArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'art-1', name: 'Supplier contracts', stored: true })
    );
  });

  test('names them without links where there is no pane', () => {
    render(<WakeLine wake={wake} />);
    expect(screen.getByTestId('wake-line')).toHaveTextContent('Supplier contracts');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('the row of a sub-agent that went to the background', () => {
  test('is not running in the answer', () => {
    expect(subAgentStateOf({ state: 'background' })).toBe('scheduled');
  });

  test('is counted in the headline', () => {
    const t = (key, values) => `${key}|${values?.count}`;
    const segment = subAgentSegment(t, [
      { child: { state: 'background' } },
      { child: { state: 'background' } },
      { child: { state: 'done' } }
    ]);
    expect(segment.facts.map(fact => fact.text)).toEqual([
      'chat.subAgent.count.done|1',
      'chat.subAgent.count.background|2'
    ]);
  });
});

describe('the list of background sub-agents', () => {
  test('is read while the answer that started them is still written', async () => {
    fetchChatBackgroundSubAgents.mockReset();
    fetchChatBackgroundSubAgents.mockResolvedValue([{ runId: 'r1', title: 'Task' }]);
    const { result, rerender } = renderHook(props => useChatBackgroundSubAgents(props), {
      initialProps: { chatId: 'c1', enabled: true, processing: true, started: 0 }
    });
    expect(fetchChatBackgroundSubAgents).not.toHaveBeenCalled();
    rerender({ chatId: 'c1', enabled: true, processing: true, started: 2 });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(fetchChatBackgroundSubAgents).toHaveBeenCalledTimes(1);
  });
});
