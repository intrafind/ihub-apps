// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

/**
 * Follow-ups in a chat (#3197): the chip per waiting follow-up with its panel
 * (exact time, the prompt as text, what cancels it) and the owner's cancel;
 * the line above an answer a follow-up started; the section "Scheduled" of
 * the Activity page.
 */

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const found = lookup(key);
    const text = typeof found === 'string' ? found : key;
    return text
      .replace('$t(product.nameShort)', 'iHub')
      .replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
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

const mockApi = { fetchUpcomingRuns: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchUpcomingRuns: (...args) => mockApi.fetchUpcomingRuns(...args)
}));

import FollowUpStrip from '../../../client/src/features/chat/components/FollowUpStrip';
import WakeLine from '../../../client/src/features/chat/components/WakeLine';
import ScheduledSection from '../../../client/src/features/activity/components/ScheduledSection';
import { transformStoredMessage } from '../../../client/src/features/chat/hooks/useChatMessages';

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

const followUp = (id, extra = {}) => ({
  id,
  type: 'followup',
  state: 'pending',
  dueAt: inAnHour(),
  text: '<b>Check</b> the ticket',
  cancelOn: ['user_message'],
  actions: ['cancel'],
  ...extra
});

describe('FollowUpStrip', () => {
  test('a chip opens its panel with the prompt as text and what cancels it', async () => {
    render(<FollowUpStrip items={[followUp('f1')]} onCancel={jest.fn()} />);
    const chip = screen.getByRole('button', { name: /^Follow-up / });
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByTestId('follow-up-panel');
    expect(within(panel).getByText('Written by iHub')).toBeInTheDocument();
    // Never markup: the tags are shown as typed.
    expect(screen.getByTestId('follow-up-prompt')).toHaveTextContent('<b>Check</b> the ticket');
    expect(panel.querySelector('b')).toBeNull();
    expect(within(panel).getByText('Cancels if you write first')).toBeInTheDocument();
  });

  test('the owner cancels by keyboard; a reader without the action gets no button', async () => {
    const onCancel = jest.fn().mockResolvedValue(true);
    const { rerender } = render(<FollowUpStrip items={[followUp('f1')]} onCancel={onCancel} />);
    const cancel = screen.getByRole('button', { name: /^Cancel follow-up / });
    cancel.focus();
    await userEvent.keyboard('{Enter}');
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1' }));
    rerender(<FollowUpStrip items={[followUp('f1', { actions: [] })]} onCancel={onCancel} />);
    expect(screen.queryByRole('button', { name: /^Cancel follow-up / })).toBeNull();
  });

  test('folds after two chips and shows nothing without follow-ups', async () => {
    const { rerender } = render(
      <FollowUpStrip items={[followUp('a'), followUp('b'), followUp('c')]} />
    );
    expect(screen.getAllByTestId('follow-up-chip')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: '3 follow-ups · Show all' }));
    expect(screen.getAllByTestId('follow-up-chip')).toHaveLength(3);
    rerender(<FollowUpStrip items={[]} />);
    expect(screen.queryByTestId('follow-up-strip')).toBeNull();
  });
});

describe('WakeLine', () => {
  test('says that a goal went on in a new run', () => {
    render(
      <WakeLine
        wake={{
          type: 'goal.continue',
          origin: 'followup',
          scheduledAt: '2026-12-19T09:00:00.000Z',
          continuation: 1
        }}
      />
    );
    expect(screen.getByTestId('wake-line')).toHaveTextContent(
      'Continued in a new run: the run before reached a limit'
    );
  });

  test('says when the person asked for the follow-up', () => {
    const scheduledAt = new Date();
    scheduledAt.setHours(12, 30, 0, 0);
    render(
      <WakeLine
        wake={{ type: 'followup', origin: 'followup', scheduledAt: scheduledAt.toISOString() }}
      />
    );
    expect(screen.getByTestId('wake-line')).toHaveTextContent('Follow-up you asked for at 12:30');
  });

  test('comes from the stored answer', () => {
    const wake = {
      eventId: 'e1',
      type: 'followup',
      origin: 'followup',
      scheduledAt: '2026-12-14T11:30:00.000Z'
    };
    expect(
      transformStoredMessage({ id: 'm1', role: 'assistant', content: 'x', wake }).wake
    ).toEqual(wake);
    expect(
      transformStoredMessage({ id: 'm2', role: 'assistant', content: 'x' }).wake
    ).toBeUndefined();
  });
});

describe('the section Scheduled of the Activity page', () => {
  test('lists follow-ups and task runs with links, and a link to all tasks', async () => {
    mockApi.fetchUpcomingRuns.mockResolvedValue({
      items: [
        { kind: 'task', id: 't1', taskId: 't1', title: 'Morning digest', dueAt: inAnHour() },
        { kind: 'followup', id: 'f1', chatId: 'c1', appId: 'helper', title: '', dueAt: inAnHour() }
      ]
    });
    render(
      <MemoryRouter>
        <ScheduledSection showTasksLink />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getAllByTestId('activity-scheduled-item')).toHaveLength(2));
    expect(screen.getByRole('heading', { name: /Scheduled/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Morning digest' })).toHaveAttribute(
      'href',
      '/scheduled/t1'
    );
    expect(screen.getByRole('link', { name: 'Untitled chat' })).toHaveAttribute(
      'href',
      '/apps/helper/c/c1'
    );
    expect(screen.getByRole('link', { name: 'All scheduled tasks' })).toHaveAttribute(
      'href',
      '/scheduled'
    );
  });

  test('is left out while nothing is scheduled for a viewer without tasks', async () => {
    mockApi.fetchUpcomingRuns.mockResolvedValue({ items: [] });
    render(
      <MemoryRouter>
        <ScheduledSection />
      </MemoryRouter>
    );
    await waitFor(() => expect(mockApi.fetchUpcomingRuns).toHaveBeenCalled());
    expect(screen.queryByTestId('activity-scheduled')).toBeNull();
  });
});
