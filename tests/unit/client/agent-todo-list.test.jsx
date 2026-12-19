// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An agent's to-do list: the `todo/updated` frame the server sends for a
 * `todo_write` call folds into the run, and that call's row shows the list as
 * a checklist instead of its arguments. Nothing is read from the arguments.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { createStreamState, reduceRunEvents, getRun } from '../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../shared/run/toolActivity.js';
import ToolActivity from '../../../client/src/features/chat/components/ToolActivity';
import { withServerDecision } from './helpers/serverToolDecision.js';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, options = {}) =>
      options.total !== undefined ? `${key}:${options.done}/${options.total}` : key,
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

const ts = seq => `2026-12-19T10:00:${String(seq).padStart(2, '0')}.000Z`;
const env = (seq, type, data = {}) => ({
  v: 2,
  seq,
  runId: 'run-1',
  ts: ts(seq),
  type,
  data: withServerDecision(type, data)
});
const args = {
  items: [
    { text: 'From the arguments', status: 'pending' },
    { text: 'Never shown', status: 'pending' }
  ]
};
const todoCall = (seq, callId, items) => [
  env(seq, 'tool/started', {
    step: seq,
    callId,
    toolId: 'todo_write',
    name: 'todo_write',
    title: 'Update the to-do list',
    args,
    execution: 'server'
  }),
  env(seq + 1, 'tool/completed', {
    step: seq,
    callId,
    toolId: 'todo_write',
    name: 'todo_write',
    resultPreview: '{"saved":true}',
    durationMs: 3
  }),
  ...(items ? [env(seq + 2, 'todo/updated', { callId, step: seq, items })] : [])
];

function runFrom(envelopes) {
  return getRun(reduceRunEvents(createStreamState('chat-1'), envelopes), 'run-1');
}

const lists = [
  env(1, 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
  ...todoCall(2, 'call-a', [
    { text: 'Read the tickets', status: 'in_progress' },
    { text: 'Write the summary', status: 'pending' }
  ]),
  ...todoCall(5, 'call-b', [
    { text: 'Read the tickets', status: 'done' },
    { text: 'Write the summary', status: 'in_progress' }
  ]),
  env(8, 'run/ended', { status: 'completed', finishReason: 'stop' })
];

describe('todo/updated in the run', () => {
  test('each call keeps the list it set, by its id', () => {
    const run = runFrom(lists);
    expect(Object.keys(run.todoLists)).toEqual(['call-a', 'call-b']);
    const { items } = buildToolActivity(run);
    expect(items).toHaveLength(2);
    expect(items[0].todo[0]).toEqual({ text: 'Read the tickets', status: 'in_progress' });
    expect(items[1].todo[0].status).toBe('done');
    expect(items[0].details).toEqual([]);
  });

  test('a call the server sent no list for is a plain call', () => {
    const run = runFrom([
      env(1, 'run/started', { kind: 'chat', refs: { chatId: 'chat-1' } }),
      ...todoCall(2, 'call-a', null)
    ]);
    const { items } = buildToolActivity(run);
    expect(items[0].todo).toBeUndefined();
  });
});

describe('the checklist under the row', () => {
  test('shows each item with its state and how many are done', () => {
    render(<ToolActivity activity={buildToolActivity(runFrom(lists))} loading={false} />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    const checklists = screen.getAllByTestId('todo-checklist');
    expect(checklists).toHaveLength(2);
    const last = checklists[1];
    expect(last).toHaveTextContent('toolActivity.todo.summary:1/2');
    const entries = within(last).getAllByRole('listitem');
    expect(entries.map(entry => entry.dataset.status)).toEqual(['done', 'in_progress']);
    expect(within(entries[0]).getByText('Read the tickets').className).toMatch(/line-through/);
    expect(screen.queryByText('Never shown')).toBeNull();
  });
});
