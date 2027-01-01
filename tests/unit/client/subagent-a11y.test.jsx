// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  SubAgentGroup,
  useSubAgentAnnouncements
} from '../../../client/src/features/chat/components/SubAgentRow';
import WakeLine from '../../../client/src/features/chat/components/WakeLine';
import { fetchRunEvents } from '../../../client/src/api';

/**
 * What a screen reader gets from the sub-agents of an answer: a row named with
 * its state, a failed step said in words, and a sentence when sub-agents start,
 * when the last one ended and when the chat continues by itself.
 */

const mockAnnounce = jest.fn();

/** `key|count` for a counted string, the fallback for a worded one, else the key. */
function mockTranslate(key, fallback, values) {
  const vars = typeof fallback === 'object' && fallback ? fallback : values;
  if (typeof fallback === 'string') {
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars?.[name] ?? ''));
  }
  if (vars && 'count' in vars) return `${key}|${vars.count}`;
  return key;
}

jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({
    __esModule: true,
    useTranslation: () => ({ t: mockTranslate, i18n: { language: 'en' } })
  })
);
jest.mock('../../../client/src/utils/debugLog', () => ({ __esModule: true, debugLog: () => {} }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api', () => ({ __esModule: true, fetchRunEvents: jest.fn() }));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));

const row = (n, state) => ({
  id: `call-${n}`,
  kind: 'delegate',
  name: `Task ${n}`,
  durationMs: 20_000,
  child: { runId: `child-${n}`, title: `Task ${n}`, state }
});
/** The group as the activity list shows it: the announcements live outside the list. */
function Answer({ items, listOpen = true }) {
  useSubAgentAnnouncements(items);
  return listOpen ? (
    <ul>
      <SubAgentGroup items={items} />
    </ul>
  ) : null;
}
const group = (items, listOpen) => <Answer items={items} listOpen={listOpen} />;

beforeEach(() => {
  mockAnnounce.mockReset();
  fetchRunEvents.mockReset();
});

describe('the name of a row', () => {
  test('carries the state', () => {
    render(group([row(1, 'running'), row(2, 'failed')]));
    expect(screen.getByRole('button', { name: 'Task 1, Running' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Task 2, / })).toBeInTheDocument();
  });
});

describe('what is said', () => {
  test('when sub-agents start and when the last one ended', () => {
    const { rerender } = render(group([row(1, 'running'), row(2, 'running')]));
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce.mock.calls[0][0]).toContain('chat.subAgent.count.total|2');
    rerender(group([row(1, 'done'), row(2, 'running')]));
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    rerender(group([row(1, 'done'), row(2, 'failed')]));
    expect(mockAnnounce).toHaveBeenCalledTimes(2);
    expect(mockAnnounce.mock.calls[1][0]).toContain('chat.subAgent.count.failed|1');
  });

  test('the end with the list closed, and no second start when it opens again', () => {
    const { rerender } = render(group([row(1, 'running')]));
    rerender(group([row(1, 'running')], false));
    rerender(group([row(1, 'running')]));
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    rerender(group([row(1, 'running')], false));
    rerender(group([row(1, 'done')], false));
    expect(mockAnnounce).toHaveBeenCalledTimes(2);
  });

  test('a start after all had ended', () => {
    const { rerender } = render(group([row(1, 'running')]));
    rerender(group([row(1, 'done')]));
    rerender(group([row(1, 'done'), row(2, 'running')]));
    expect(mockAnnounce).toHaveBeenCalledTimes(3);
    expect(mockAnnounce.mock.calls[2][0]).toContain('chat.subAgent.count.total|2');
  });

  test('nothing for an answer that is read again', () => {
    render(group([row(1, 'done'), row(2, 'failed')]));
    expect(mockAnnounce).not.toHaveBeenCalled();
  });

  test('that the chat continues by itself, only while the answer is written', () => {
    const wake = { eventId: 'e1', type: 'delegate.report', reports: 1 };
    const { rerender } = render(<WakeLine wake={wake} />);
    expect(mockAnnounce).not.toHaveBeenCalled();
    rerender(<WakeLine wake={{ ...wake, eventId: 'e2' }} live />);
    rerender(<WakeLine wake={{ ...wake, eventId: 'e2' }} live />);
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith('The chat continues by itself.');
  });
});

describe('a failed step', () => {
  test('is said in words', async () => {
    const env = (seq, type, data) => ({
      v: 2,
      seq,
      runId: 'child-1',
      ts: `2026-12-14T10:00:0${seq}.000Z`,
      type,
      data
    });
    const call = { step: 0, callId: 'k1', toolId: 'lookup', name: 'Look up a record' };
    fetchRunEvents.mockResolvedValue({
      items: [
        env(1, 'run/started', { kind: 'subagent' }),
        env(2, 'tool/started', { ...call, args: {} }),
        env(3, 'tool/completed', { ...call, error: { code: 'TOOL_FAILED' } })
      ],
      nextCursor: null
    });
    render(group([row(1, 'failed')]));
    fireEvent.click(screen.getByRole('button', { name: /^Task 1/ }));
    await waitFor(() =>
      expect(screen.getByTestId('subagent-step-failed')).toHaveTextContent('Failed')
    );
  });
});
