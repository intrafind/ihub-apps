// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Work until done (feature `goalRuns`): the `goal/checked` frames fold into
 * the run and become a row per check in the answer's activity, and the
 * headline says where the goal stands, all as the server decided it. The
 * composer of an agent chat offers the goal and sends it with the message.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';
import { createStreamState, reduceRunEvents, getRun } from '../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../shared/run/toolActivity.js';
import ToolActivity from '../../../client/src/features/chat/components/ToolActivity';
import { headlineOf } from '../../../client/src/features/chat/activityHeadline.js';
import GoalComposerControl from '../../../client/src/features/agents/components/GoalComposerControl';
import { newAgentChatPath } from '../../../client/src/features/agents/utils/agentRoutes';
import { withServerDecision } from './helpers/serverToolDecision.js';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultOrOptions, maybeOptions) => {
      const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
      if (options.count !== undefined) return `${key}:${options.count}`;
      if (options.check !== undefined) return `${key}#${options.check}`;
      return key;
    },
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name, className }) => (
    <span data-testid="icon" data-name={name} className={className} />
  )
}));

afterEach(cleanup);

const t = (key, options = {}) => {
  if (options.count !== undefined) return `${key}:${options.count}`;
  if (options.check !== undefined) return `${key}#${options.check}`;
  return key;
};
const ts = seq => `2026-12-19T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, type, data = {}) => ({
  v: 2,
  seq,
  runId: 'run-1',
  ts: ts(seq),
  type,
  data: withServerDecision(type, data)
});
const started = env(1, 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } });
const search = (seq, callId) => [
  env(seq, 'tool/started', {
    step: seq,
    callId,
    toolId: 'braveSearch',
    name: 'braveSearch',
    args: { query: callId },
    execution: 'server'
  }),
  env(seq + 1, 'tool/completed', {
    step: seq,
    callId,
    toolId: 'braveSearch',
    name: 'braveSearch',
    resultPreview: '{}',
    durationMs: 10
  })
];
const goal = (seq, check, status, extra = {}) =>
  env(seq, 'goal/checked', { checkId: `goal-${check}`, check, step: seq, status, ...extra });
const ended = seq => env(seq, 'run/ended', { status: 'completed', finishReason: 'stop' });

function runFrom(envelopes) {
  return getRun(reduceRunEvents(createStreamState('chat-1'), envelopes), 'run-1');
}

const twoChecks = [
  started,
  ...search(2, 'a'),
  goal(4, 1, 'running'),
  goal(5, 1, 'completed', {
    verdict: 'not_met',
    reason: 'Only one supplier is named.',
    outcome: 'continue'
  }),
  ...search(6, 'b'),
  goal(8, 2, 'running'),
  goal(9, 2, 'completed', { verdict: 'met', reason: 'All three, with sources.', outcome: 'met' }),
  ended(10)
];

describe('goal/checked in the run', () => {
  test('each check is one row, placed by time among the calls', () => {
    const run = runFrom(twoChecks);
    expect(run.goalChecks).toHaveLength(2);
    expect(run.goalChecks[0]).toMatchObject({
      status: 'completed',
      outcome: 'continue',
      at: ts(4)
    });
    const { items } = buildToolActivity(run);
    expect(items.map(item => item.kind)).toEqual(['search', 'goal_check', 'search', 'goal_check']);
    expect(items[3]).toMatchObject({
      id: 'goal-2',
      status: 'completed',
      verdict: 'met',
      outcome: 'met',
      reason: 'All three, with sources.'
    });
  });

  test('a check the run ended during shows as stopped', () => {
    const run = runFrom([
      started,
      ...search(2, 'a'),
      goal(4, 1, 'running'),
      env(5, 'run/ended', { status: 'aborted', finishReason: 'cancelled' })
    ]);
    expect(buildToolActivity(run).items[1].status).toBe('stopped');
  });
});

describe('the goal rows and the headline', () => {
  test('while a check runs, the headline says so', () => {
    const activity = buildToolActivity(
      runFrom([started, ...search(2, 'a'), goal(4, 1, 'running')])
    );
    expect(headlineOf(t, activity, true).label).toBe('toolActivity.goal.running#1');
  });

  test('a met goal: the headline names it with the number of checks, the rows give the reasons', () => {
    const activity = buildToolActivity(runFrom(twoChecks));
    render(<ToolActivity activity={activity} loading={false} />);
    const toggle = screen.getAllByRole('button')[0];
    expect(toggle).toHaveTextContent('toolActivity.goal.headline.met');
    expect(toggle).toHaveTextContent('toolActivity.goal.checks:2');
    fireEvent.click(toggle);
    const rows = screen.getAllByTestId('goal-check-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('toolActivity.goal.outcome.continue#1');
    expect(rows[0]).toHaveTextContent('Only one supplier is named.');
    expect(rows[1]).toHaveTextContent('toolActivity.goal.outcome.met#2');
  });

  test('a goal that ended open reads in the attention colour', () => {
    const activity = buildToolActivity(
      runFrom([
        started,
        ...search(2, 'a'),
        goal(4, 1, 'completed', {
          verdict: 'impossible',
          reason: 'No access to the supplier system.',
          outcome: 'impossible'
        }),
        ended(5)
      ])
    );
    render(<ToolActivity activity={activity} loading={false} />);
    const toggle = screen.getAllByRole('button')[0];
    expect(toggle).toHaveTextContent('toolActivity.goal.headline.impossible');
    fireEvent.click(toggle);
    const label = screen.getByText('toolActivity.goal.outcome.impossible#1');
    expect(label.className).toMatch(/amber/);
  });
});

describe('the composer control', () => {
  function Harness() {
    const [active, setActive] = useState(false);
    const [doneWhen, setDoneWhen] = useState('');
    return (
      <GoalComposerControl
        active={active}
        onActiveChange={setActive}
        doneWhen={doneWhen}
        onDoneWhenChange={setDoneWhen}
      />
    );
  }

  test('a toggle that, when on, explains itself and asks when the goal is done', () => {
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: /agents.goal.toggle/ });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByLabelText('agents.goal.doneWhen')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const field = screen.getByLabelText('agents.goal.doneWhen');
    expect(field).toHaveAttribute('maxLength', '2000');
    expect(field).toHaveAccessibleDescription('agents.goal.hint');
    fireEvent.change(field, { target: { value: 'each has a source' } });
    expect(field).toHaveValue('each has a source');
  });

  test('a task from the agent page asks for the goal in the address', () => {
    expect(newAgentChatPath('agt_1', 'Do it', { goal: true })).toBe(
      '/agents/agt_1/chats/new?prefill=Do+it&send=true&goal=1'
    );
    expect(newAgentChatPath('agt_1', 'Do it')).toBe(
      '/agents/agt_1/chats/new?prefill=Do+it&send=true'
    );
  });
});
