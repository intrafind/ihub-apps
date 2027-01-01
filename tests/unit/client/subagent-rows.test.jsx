// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createStreamState, getRun, reduceRunEvents } from '../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../shared/run/toolActivity.js';
import ToolActivity from '../../../client/src/features/chat/components/ToolActivity';
import {
  SubAgentGroup,
  SubAgentRow,
  subAgentTotals
} from '../../../client/src/features/chat/components/SubAgentRow';
import {
  activeSubAgentCount,
  subAgentStateOf,
  withWaitingSubAgents
} from '../../../client/src/features/chat/subAgentState';
import { finishedHeadline } from '../../../client/src/features/chat/activityHeadline';
import ArtifactViewerContext from '../../../client/src/features/chat/contexts/ArtifactViewerContext';
import ActivityRow from '../../../client/src/features/activity/components/ActivityRow';
import { fetchRunEvents } from '../../../client/src/api';

/**
 * The sub-agents of an answer in its activity list: one headline for all of
 * them, a row each named by its task and the state the server sent, its steps
 * loaded when the row is opened, its report opened in the workspace pane, and
 * the Activity page listing the ones that work under their answer.
 */

/** `key|count` for a counted string, the fallback for a worded one, else the key. */
function mockTranslate(key, fallback, values) {
  const vars = typeof fallback === 'object' && fallback ? fallback : values;
  if (typeof fallback === 'string') {
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars?.[name] ?? ''));
  }
  if (vars && 'count' in vars) return `${key}|${vars.count}`;
  if (vars && 'title' in vars) return `${key}|${vars.title}`;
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
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchRunEvents: jest.fn(),
  sendHumanEvent: jest.fn(async () => ({})),
  cancelTaskRun: jest.fn(async () => ({}))
}));

const ts = seq => `2026-12-14T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, type, data = {}, runId = 'run-1') => ({
  v: 2,
  seq,
  runId,
  ts: ts(seq),
  type,
  data
});

const started = (seq, callId, title) =>
  env(seq, 'tool/started', {
    step: 0,
    callId,
    toolId: 'delegate',
    name: 'delegate',
    title: 'Sub-agent',
    activityKind: 'delegate',
    args: { task: title },
    child: { runId: `sub-${callId}`, title, state: 'running' }
  });

const completed = (seq, callId, title, child) =>
  env(seq, 'tool/completed', {
    step: 0,
    callId,
    toolId: 'delegate',
    name: 'delegate',
    resultPreview: 'report',
    durationMs: 65_000,
    child: { runId: `sub-${callId}`, title, ...child }
  });

/** An answer that started three sub-agents: one done with a report, one running, one refused. */
function answerRun({ finished = false, refusalReason = null } = {}) {
  const events = [
    env(1, 'run/started', { kind: 'chat' }),
    started(2, 'c1', 'Find the 2025 travel policy'),
    started(3, 'c2', 'Compare the hotel limits'),
    started(4, 'c3', 'x'),
    completed(5, 'c1', 'Find the 2025 travel policy', {
      state: 'completed',
      report: { id: 'artifact-1', name: 'Sub-agent report', mimeType: 'text/markdown' },
      openQuestions: 2,
      unanswered: 1
    }),
    completed(6, 'c3', 'x', {
      state: 'refused',
      refusal: {
        code: 'DELEGATION_BRIEF_REJECTED',
        title: 'The task was too short.',
        ...(refusalReason ? { reason: refusalReason } : {})
      }
    })
  ];
  if (finished) {
    events.push(
      completed(7, 'c2', 'Compare the hotel limits', { state: 'time', reason: 'time' }),
      env(8, 'run/ended', { status: 'completed' })
    );
  }
  return getRun(reduceRunEvents(createStreamState('chat-1'), events), 'run-1');
}

describe('the run reducer and the activity rows', () => {
  it('fold the sub-agent the server named, and its end, into a delegate row', () => {
    const activity = buildToolActivity(answerRun());
    const rows = activity.items.filter(item => item.kind === 'delegate');
    expect(rows.map(row => row.child.state)).toEqual(['completed', 'running', 'refused']);
    expect(rows[0].child.report).toEqual({
      id: 'artifact-1',
      name: 'Sub-agent report',
      mimeType: 'text/markdown'
    });
    expect(rows[0].child.openQuestions).toBe(2);
    expect(rows[0].child.unanswered).toBe(1);
    expect(rows[2].child.refusal.code).toBe('DELEGATION_BRIEF_REJECTED');
  });

  it('map the server states onto badge states, and count the ones a stop stops', () => {
    expect(subAgentStateOf({ state: 'completed' })).toBe('done');
    expect(subAgentStateOf({ state: 'time' })).toBe('stopped');
    expect(subAgentStateOf({ state: 'refused' })).toBe('blocked');
    expect(subAgentStateOf({ state: 'running', waiting: true })).toBe('waiting');
    expect(activeSubAgentCount(buildToolActivity(answerRun()))).toBe(1);
    expect(activeSubAgentCount(buildToolActivity(answerRun({ finished: true })))).toBe(0);
  });

  it('mark a sub-agent whose run is paused as waiting', () => {
    const activity = buildToolActivity(answerRun());
    const marked = withWaitingSubAgents(activity, [{ runId: 'sub-c2', status: 'paused' }]);
    const row = marked.items.find(item => item.child?.runId === 'sub-c2');
    expect(row.child.waiting).toBe(true);
    expect(withWaitingSubAgents(activity, [])).toBe(activity);
  });

  it('say what the sub-agents came to in the headline', () => {
    const text = finishedHeadline(mockTranslate, buildToolActivity(answerRun()).items);
    expect(text).toContain('chat.subAgent.count.total|3');
    expect(text).toContain('chat.subAgent.count.done|1');
    expect(text).toContain('chat.subAgent.count.running|1');
    expect(text).toContain('chat.subAgent.count.refused|1');
  });
});

describe('the sub-agent rows', () => {
  beforeEach(() => fetchRunEvents.mockReset());

  function renderRows({
    viewer = { openArtifact: jest.fn() },
    finished = false,
    refusalReason = null
  } = {}) {
    render(
      <ArtifactViewerContext.Provider value={viewer}>
        <ToolActivity
          activity={buildToolActivity(answerRun({ finished, refusalReason }))}
          loading={!finished}
        />
      </ArtifactViewerContext.Provider>
    );
    return viewer;
  }

  it('shows one group with a row per sub-agent, in its state', () => {
    renderRows();
    const group = screen.getByTestId('subagent-group');
    const rows = within(group).getAllByTestId('subagent-row');
    expect(rows.map(row => row.getAttribute('data-state'))).toEqual(['done', 'running', 'blocked']);
    expect(within(group).getByText('chat.subAgent.count.total|3')).toBeInTheDocument();
    // The refused call says why, by its code, with the server's title as fallback.
    expect(within(rows[2]).getByText('The task was too short.')).toBeInTheDocument();
    expect(within(rows[0]).getByText('chat.subAgent.openQuestions|2')).toBeInTheDocument();
    // A question the person did not answer in time is said on the row.
    expect(within(rows[0]).getByTestId('subagent-unanswered')).toBeInTheDocument();
    expect(within(rows[1]).queryByTestId('subagent-unanswered')).not.toBeInTheDocument();
  });

  it("says why a sub-agent did not start, in the server's word", () => {
    renderRows({ refusalReason: 'per_user' });
    const rows = screen.getAllByTestId('subagent-row');
    expect(within(rows[2]).getByText('chat.subAgent.refusal.per_user')).toBeInTheDocument();
  });

  it("says why a sub-agent ended early, in the server's word", () => {
    renderRows({ finished: true });
    // A finished answer folds its activity: open it.
    fireEvent.click(screen.getAllByRole('button')[0]);
    const rows = screen.getAllByTestId('subagent-row');
    expect(rows[1].getAttribute('data-state')).toBe('stopped');
    expect(within(rows[1]).getByTestId('subagent-reason')).toHaveTextContent(
      'chat.subAgent.reason.time'
    );
    // A finished one has no reason.
    expect(within(rows[0]).queryByTestId('subagent-reason')).toBeNull();
  });

  it('opens the report in the workspace pane', () => {
    const viewer = renderRows();
    fireEvent.click(
      screen.getByRole('button', { name: 'chat.subAgent.openReportOf|Find the 2025 travel policy' })
    );
    expect(viewer.openArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'artifact-1', mimeType: 'text/markdown', stored: true })
    );
  });

  it('says that a sub-agent continues in the background, without a running badge', () => {
    const run = getRun(
      reduceRunEvents(createStreamState('chat-1'), [
        env(1, 'run/started', { kind: 'chat' }),
        started(2, 'c1', 'Read every supplier contract'),
        completed(3, 'c1', 'Read every supplier contract', { state: 'background' })
      ]),
      'run-1'
    );
    render(
      <ArtifactViewerContext.Provider value={{ openArtifact: jest.fn() }}>
        <ToolActivity activity={buildToolActivity(run)} loading />
      </ArtifactViewerContext.Provider>
    );
    const row = screen.getByTestId('subagent-row');
    expect(row.getAttribute('data-state')).toBe('scheduled');
    expect(within(row).getByTestId('subagent-background')).toBeInTheDocument();
  });

  it('says when the automatic review let the sub-agent start without a card', () => {
    const reviewed = started(2, 'c1', 'Read every supplier contract');
    reviewed.data = { ...reviewed.data, approvedBy: 'review' };
    const run = getRun(
      reduceRunEvents(createStreamState('chat-1'), [
        env(1, 'run/started', { kind: 'chat' }),
        reviewed,
        completed(3, 'c1', 'Read every supplier contract', { state: 'completed' })
      ]),
      'run-1'
    );
    render(<ToolActivity activity={buildToolActivity(run)} loading />);
    const row = screen.getByTestId('subagent-row');
    expect(within(row).getByTestId('subagent-reviewed')).toHaveTextContent(
      'approved by the automatic review'
    );
  });

  it('has no report link where there is no pane', () => {
    renderRows({ viewer: null });
    expect(screen.queryByRole('button', { name: /openReportOf/ })).toBeNull();
  });

  it('loads the steps of a sub-agent when its row is opened', async () => {
    fetchRunEvents.mockResolvedValueOnce({
      items: [
        env(1, 'run/started', { kind: 'subagent' }, 'sub-c1'),
        env(
          2,
          'tool/started',
          { step: 0, callId: 'k1', toolId: 'lookup', name: 'Look up a record', args: {} },
          'sub-c1'
        ),
        env(
          3,
          'tool/completed',
          { step: 0, callId: 'k1', toolId: 'lookup', name: 'Look up a record' },
          'sub-c1'
        )
      ],
      nextCursor: null
    });
    renderRows();
    const button = screen.getByRole('button', { name: /^Find the 2025 travel policy, / });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Loading steps…')).toBeInTheDocument();
    expect(await screen.findByText('Look up a record')).toBeInTheDocument();
    expect(fetchRunEvents).toHaveBeenCalledWith('sub-c1', { view: 'sse' });
  });

  it('says when the steps could not be loaded, and tries again', async () => {
    fetchRunEvents.mockRejectedValueOnce(new Error('down'));
    fetchRunEvents.mockResolvedValueOnce({ items: [], nextCursor: null });
    renderRows();
    fireEvent.click(screen.getByRole('button', { name: /^Find the 2025 travel policy, / }));
    expect(await screen.findByText('The steps could not be loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('chat.subAgent.steps.none')).toBeInTheDocument();
  });

  it('says when the steps are no longer kept', async () => {
    fetchRunEvents.mockRejectedValueOnce(
      Object.assign(new Error('gone'), { code: 'JOURNAL_NOT_KEPT' })
    );
    renderRows();
    fireEvent.click(screen.getByRole('button', { name: /^Find the 2025 travel policy, / }));
    await waitFor(() => expect(screen.getByText('chat.subAgent.steps.gone')).toBeInTheDocument());
  });

  it('says the same once the run log deleted the sub-agent run', async () => {
    fetchRunEvents.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'NOT_FOUND' }));
    renderRows();
    fireEvent.click(screen.getByRole('button', { name: /^Find the 2025 travel policy, / }));
    await waitFor(() => expect(screen.getByText('chat.subAgent.steps.gone')).toBeInTheDocument());
  });

  it('does not open a row of a shared chat, which keeps no run of the sub-agent', () => {
    render(
      <ul>
        <SubAgentRow
          item={{ id: 'c1', kind: 'delegate', child: { title: 'Shared task', state: 'completed' } }}
        />
      </ul>
    );
    expect(screen.getByText('Shared task')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Shared task' })).toBeNull();
  });

  it('reads the steps again when the sub-agent ends while its row is open', async () => {
    const step = {
      items: [
        env(1, 'run/started', { kind: 'subagent' }, 'sub-c9'),
        env(
          2,
          'tool/completed',
          { step: 0, callId: 'k1', toolId: 'lookup', name: 'Look up a record' },
          'sub-c9'
        )
      ],
      nextCursor: null
    };
    fetchRunEvents.mockResolvedValueOnce({ items: [], nextCursor: null });
    fetchRunEvents.mockResolvedValueOnce(step);
    const row = state => (
      <ul>
        <SubAgentRow
          item={{ id: 'c9', kind: 'delegate', child: { runId: 'sub-c9', title: 'Task', state } }}
        />
      </ul>
    );
    const { rerender } = render(row('running'));
    fireEvent.click(screen.getByRole('button', { name: /^Task, / }));
    expect(await screen.findByText('chat.subAgent.steps.empty')).toBeInTheDocument();
    rerender(row('completed'));
    expect(await screen.findByText('Look up a record')).toBeInTheDocument();
    expect(screen.queryByText('chat.subAgent.steps.none')).toBeNull();
    expect(fetchRunEvents).toHaveBeenCalledTimes(2);
  });

  it('follows the cursor past an empty page of events', async () => {
    fetchRunEvents.mockResolvedValueOnce({ items: [], nextCursor: 'c1' });
    fetchRunEvents.mockResolvedValueOnce({
      items: [
        env(
          3,
          'tool/completed',
          { step: 0, callId: 'k1', toolId: 'lookup', name: 'Look up a record' },
          'sub-c1'
        )
      ],
      nextCursor: null
    });
    renderRows();
    fireEvent.click(screen.getByRole('button', { name: /^Find the 2025 travel policy, / }));
    expect(await screen.findByText('Look up a record')).toBeInTheDocument();
    expect(fetchRunEvents).toHaveBeenLastCalledWith('sub-c1', { view: 'sse', cursor: 'c1' });
  });
});

describe('many sub-agents under one answer', () => {
  const row = (n, state, extra = {}) => ({
    id: `call-${n}`,
    kind: 'delegate',
    name: `Task ${n}`,
    durationMs: 20_000,
    child: {
      runId: `child-${n}`,
      title: `Task ${n}`,
      state,
      startedAt: `2026-12-14T10:00:${String(n).padStart(2, '0')}.000Z`,
      tokens: { inputTokens: 1000, outputTokens: 500 },
      ...extra
    }
  });
  const group = items =>
    render(
      <ul>
        <SubAgentGroup items={items} />
      </ul>
    );
  const titles = () =>
    screen.getAllByTestId('subagent-row').map(el => el.textContent.match(/Task \d+/)[0]);

  it('says the count once: not again under a line that already counts', () => {
    const items = [row(1, 'done'), row(2, 'done')];
    const { unmount } = group(items);
    expect(screen.getByText('chat.subAgent.count.total|2')).toBeInTheDocument();
    unmount();
    render(
      <ul>
        <SubAgentGroup items={items} counted />
      </ul>
    );
    expect(screen.queryByText('chat.subAgent.count.total|2')).not.toBeInTheDocument();
    expect(screen.getByTestId('subagent-total-time')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-total-tokens')).toBeInTheDocument();
  });

  it('keeps its count while the turn runs, whatever the line above says', () => {
    const activity = buildToolActivity(answerRun({ finished: true }));
    const count = () => within(screen.getByTestId('subagent-group')).queryByText(/count\.total\|3/);
    // Between two steps the line above counts too: the list keeps its own
    // count, so its line does not change with every step.
    const { rerender } = render(<ToolActivity activity={activity} loading />);
    expect(count()).toBeInTheDocument();
    rerender(<ToolActivity activity={{ ...activity, answering: true }} loading />);
    expect(count()).toBeInTheDocument();
    // The turn ended: the line above says it, once.
    rerender(<ToolActivity activity={activity} loading={false} />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(screen.getByTestId('subagent-group')).toBeInTheDocument();
    expect(count()).not.toBeInTheDocument();
  });

  it('puts the rows that wait or failed first and folds the done ones', () => {
    group([
      row(1, 'completed'),
      row(2, 'completed'),
      row(3, 'running'),
      row(4, 'failed'),
      row(5, 'completed'),
      row(6, 'running', { waiting: true })
    ]);
    expect(titles()).toEqual(['Task 4', 'Task 6', 'Task 3']);
    const toggle = screen.getByTestId('subagent-done-toggle');
    expect(toggle).toHaveTextContent('Show 3 done');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(titles()).toEqual(['Task 4', 'Task 6', 'Task 3', 'Task 1', 'Task 2', 'Task 5']);
    // While one works, the headline has no totals.
    expect(screen.queryByTestId('subagent-total-time')).not.toBeInTheDocument();
  });

  it('folds nothing with a few sub-agents', () => {
    group([row(1, 'completed'), row(2, 'completed'), row(3, 'failed')]);
    expect(titles()).toEqual(['Task 3', 'Task 1', 'Task 2']);
    expect(screen.queryByTestId('subagent-done-toggle')).not.toBeInTheDocument();
  });

  it('says how long they took together and what they used, once none works', () => {
    const items = [row(1, 'completed'), row(2, 'completed'), row(11, 'failed')];
    // Side by side: from the first start to the last end, not the sum.
    expect(subAgentTotals(items)).toEqual({ elapsedMs: 30_000, tokens: 4500 });
    group(items);
    expect(screen.getByTestId('subagent-total-time')).toHaveTextContent(
      'chat.subAgent.elapsedSeconds|30'
    );
    expect(screen.getByTestId('subagent-total-tokens')).toHaveTextContent('chat.subAgent.tokens');
    expect(subAgentTotals([...items, row(4, 'running')])).toBeNull();
  });
});

describe('the Activity page', () => {
  it('lists the sub-agents that work under their answer', () => {
    render(
      <ActivityRow
        row={{
          runId: 'r-1',
          section: 'running',
          kind: 'chat',
          kindLabelKey: 'activity.kinds.chat',
          kindLabel: 'Chat answer',
          title: 'Travel question',
          state: 'running',
          actions: [],
          childCount: 0,
          subAgents: [
            { runId: 's-1', title: 'Find the policy', state: 'running', startedAt: ts(1) },
            { runId: 's-2', title: 'Compare the limits', state: 'running', startedAt: ts(2) }
          ]
        }}
        now={Date.parse(ts(30))}
      />
    );
    const list = screen.getByTestId('activity-row-subagents');
    expect(within(list).getByText('activity.subAgents|2')).toBeInTheDocument();
    expect(within(list).getAllByTestId('activity-row-subagent')).toHaveLength(2);
    expect(within(list).getByText('Find the policy')).toBeInTheDocument();
  });
});
