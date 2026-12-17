// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';

/**
 * Activity (#3782): the page shows the viewer's own runs of `GET /api/runs` in two sections,
 * 'Needs you' and 'Running', each an `<h2>` with its count. Every needs-you row says why and what
 * the person can do, and opens the card where it is answered; the page answers nothing itself.
 * Stop works by keyboard and asks first only when the server reports runs the stop also ends; a
 * stalled row offers to check again and to stop. The list is asked for every 10 s while the tab
 * is visible and not while it is hidden.
 */

// `t` reads the real English strings, so a key the page uses but en.json lacks shows as the key.
// With a `count` it reads the `_one` or `_other` form, as i18next does for English.
jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const plural =
      typeof options?.count === 'number'
        ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
        : undefined;
    const found = plural ?? lookup(key);
    const text = typeof found === 'string' ? found : (options?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const mockApi = {
  fetchMyActivity: jest.fn(),
  sendHumanEvent: jest.fn(),
  cancelScheduledTaskRun: jest.fn(),
  fetchUpcomingRuns: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchMyActivity: (...args) => mockApi.fetchMyActivity(...args),
  sendHumanEvent: (...args) => mockApi.sendHumanEvent(...args),
  cancelScheduledTaskRun: (...args) => mockApi.cancelScheduledTaskRun(...args),
  fetchUpcomingRuns: (...args) => mockApi.fetchUpcomingRuns(...args)
}));

const mockViewer = { isAuthenticated: true, isLoading: false, user: { id: 'ada' } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useOptionalAuth: () => mockViewer
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: mockPlatformConfig.value, isLoading: false })
}));
const mockPlatformConfig = { value: {} };
const mockFlags = { activity: true };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (flag, fallback = false) => mockFlags[flag] ?? fallback })
}));
const mockEmbed = { value: false };
jest.mock('../../../client/src/utils/embedMode', () => ({
  __esModule: true,
  isEmbedMode: () => mockEmbed.value
}));

const ActivityPage = require('../../../client/src/features/activity/pages/ActivityPage').default;
const {
  PAGE_POLL_MS,
  refreshMyActivity,
  resetMyActivityStore,
  useActivityAvailable,
  useActivityRouteState
} = require('../../../client/src/features/activity/hooks/useMyActivity');
const {
  badgeStateOf,
  formatActivityTime,
  rowTitle,
  serverText,
  targetPath
} = require('../../../client/src/features/activity/activityFormat');

const NOW = Date.now();
const at = minutes => new Date(NOW + minutes * 60_000).toISOString();

const stop = {
  id: 'stop',
  labelKey: 'activity.actions.stop',
  text: 'Stop',
  via: { type: 'run', runId: 'run-running' }
};
const retry = { id: 'retry', labelKey: 'activity.actions.retry', text: 'Check again' };

const approvalRow = {
  runId: 'run-approval',
  section: 'needs_you',
  kind: 'chat',
  kindLabelKey: 'activity.kinds.chat',
  kindLabel: 'Chat',
  title: 'Quarterly report',
  chatId: 'chat-1',
  target: { type: 'chat', appId: 'writer', chatId: 'chat-1', runId: 'run-approval' },
  state: 'waiting',
  stalled: false,
  startedAt: at(-10),
  lastActivityAt: at(-2),
  reason: {
    code: 'APPROVAL',
    labelKey: 'activity.reasons.approval',
    params: { count: 1 },
    text: 'Waits for your approval before it runs an action.'
  },
  expectedAction: {
    labelKey: 'activity.expected.approval',
    text: 'Open it to approve or decline the action.'
  },
  actions: [{ id: 'open', labelKey: 'activity.actions.openApproval', text: 'Open the approval' }],
  childCount: 0
};

const runningRow = {
  runId: 'run-running',
  section: 'running',
  kind: 'chat',
  kindLabelKey: 'activity.kinds.chat',
  kindLabel: 'Chat',
  title: 'Market summary',
  chatId: 'chat-2',
  target: { type: 'chat', appId: 'writer', chatId: 'chat-2', runId: 'run-running' },
  state: 'running',
  stalled: false,
  startedAt: at(-5),
  lastActivityAt: at(-1),
  reason: null,
  expectedAction: null,
  actions: [stop],
  childCount: 0
};

const parentRow = {
  ...runningRow,
  runId: 'run-parent',
  title: 'Research with helpers',
  target: { type: 'chat', appId: 'writer', chatId: 'chat-3', runId: 'run-parent' },
  actions: [{ ...stop, via: { type: 'run', runId: 'run-parent' } }],
  childCount: 2
};

const scheduledRow = {
  ...runningRow,
  runId: 'st-1.r1',
  kind: 'scheduled',
  kindLabelKey: 'activity.kinds.scheduled',
  title: 'Morning digest',
  taskId: 'st-1',
  target: { type: 'task', taskId: 'st-1' },
  actions: [{ ...stop, via: { type: 'task_run', taskId: 'st-1', taskRunId: 'r1' } }]
};

// An approval whose chat is not stored: nothing to open, and the server says so.
const unreachableRow = {
  ...approvalRow,
  runId: 'run-unreachable',
  title: null,
  target: null,
  expectedAction: {
    labelKey: 'activity.expected.noTarget',
    text: 'Its chat is no longer available, so it cannot be answered here. Stop it if it should not go on.'
  },
  actions: [{ ...stop, via: { type: 'run', runId: 'run-unreachable' } }]
};

const stalledRow = {
  ...runningRow,
  runId: 'run-stalled',
  title: 'Stuck answer',
  stalled: true,
  reason: {
    code: 'STALLED',
    labelKey: 'activity.reasons.stalled',
    params: {},
    text: 'The server process that runs it shows no progress. Another one takes it over by itself, or you can stop it.'
  },
  actions: [retry, stop]
};

const answer = items => ({
  items,
  nextCursor: null,
  counts: {
    needsYou: items.filter(item => item.section === 'needs_you').length,
    running: items.filter(item => item.section === 'running').length
  }
});

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.hash}`}</span>;
}

function renderPage() {
  return render(
    <AnnouncerProvider>
      <MemoryRouter initialEntries={['/activity']}>
        <Routes>
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </AnnouncerProvider>
  );
}

function setVisibility(value) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
}

beforeEach(() => {
  resetMyActivityStore();
  mockApi.fetchMyActivity.mockReset();
  mockApi.sendHumanEvent.mockReset();
  mockApi.cancelScheduledTaskRun.mockReset();
  mockViewer.isAuthenticated = true;
  mockViewer.isLoading = false;
  mockViewer.user = { id: 'ada' };
  mockFlags.activity = true;
  mockEmbed.value = false;
  mockPlatformConfig.value = {};
  mockApi.fetchUpcomingRuns.mockReset();
  mockApi.fetchUpcomingRuns.mockResolvedValue({ items: [] });
  setVisibility('visible');
});

afterEach(() => {
  resetMyActivityStore();
  jest.useRealTimers();
});

describe('Activity page', () => {
  test('offers the scheduled tasks only where they are switched on and the viewer may create them', async () => {
    mockApi.fetchMyActivity.mockResolvedValue({ items: [] });
    mockViewer.user = { id: 'ada', permissions: { scheduledTasks: true } };
    const { unmount } = renderPage();
    await screen.findByTestId('activity-empty');
    await waitFor(() => expect(mockApi.fetchUpcomingRuns).toHaveBeenCalled());
    expect(screen.queryByTestId('activity-scheduled')).toBeNull();
    unmount();

    resetMyActivityStore();
    mockPlatformConfig.value = { scheduledTasks: { enabled: true } };
    renderPage();
    expect(await screen.findByTestId('activity-scheduled')).toBeInTheDocument();
  });

  test('lists the sections with their counts', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([approvalRow, runningRow]));
    renderPage();

    const needsYou = await screen.findByRole('heading', { level: 2, name: /Needs you/ });
    expect(within(needsYou).getByTestId('activity-needs-you-count')).toHaveTextContent('1');
    const running = screen.getByRole('heading', { level: 2, name: /Running/ });
    expect(within(running).getByTestId('activity-running-count')).toHaveTextContent('1');
    expect(screen.getAllByTestId('activity-row')).toHaveLength(2);
    expect(mockApi.fetchMyActivity).toHaveBeenCalledWith({ limit: 200 });
  });

  test('keeps the Running heading with its count when nothing runs', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([approvalRow]));
    renderPage();

    const running = await screen.findByRole('heading', { level: 2, name: /Running/ });
    expect(within(running).getByTestId('activity-running-count')).toHaveTextContent('0');
    expect(screen.getByTestId('activity-running-empty')).toHaveTextContent('Nothing is running.');
  });

  test('with nothing at all, says that nothing needs the person and nothing runs', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([]));
    renderPage();

    expect(await screen.findByTestId('activity-empty')).toHaveTextContent('Nothing is running.');
    expect(screen.getByText('Nothing needs you.')).toBeInTheDocument();
    expect(screen.getByTestId('activity-needs-you-count')).toHaveTextContent('0');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(screen.getByTestId('activity-running-count')).toHaveTextContent('0');
  });

  test('a needs-you row says why and what to do, and opens the card in its chat', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([approvalRow]));
    renderPage();

    const row = (await screen.findAllByTestId('activity-row'))[0];
    expect(within(row).getByTestId('activity-row-reason')).toHaveTextContent(
      'Waits for your approval before it runs an action.'
    );
    expect(within(row).getByTestId('activity-row-expected')).toHaveTextContent(
      'Open it to approve or decline the action.'
    );
    // The page answers nothing: no allow or decline button, only a link to the card.
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    const open = within(row).getByTestId('activity-row-open');
    expect(open).toHaveTextContent('Open the approval');
    expect(open).toHaveAttribute('href', '/apps/writer/c/chat-1#run-run-approval');

    await userEvent.click(open);
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/apps/writer/c/chat-1#run-run-approval'
    );
  });

  test('Stop works by keyboard, without a dialog when the run started nothing', async () => {
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(answer([runningRow]))
      .mockResolvedValue(answer([{ ...runningRow, stopping: false }]));
    mockApi.sendHumanEvent.mockResolvedValue({});
    renderPage();

    const button = await screen.findByTestId('activity-row-stop');
    expect(button).toHaveAccessibleName('Stop');
    expect(button).toHaveAccessibleDescription('Market summary');
    button.focus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() =>
      expect(mockApi.sendHumanEvent).toHaveBeenCalledWith('run-running', { kind: 'stop' })
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // It asks the server again for how the run stands.
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2));
  });

  test('marks the row as stopping until the server answers again', async () => {
    let resolveSecond;
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(answer([runningRow]))
      .mockImplementation(() => new Promise(resolve => (resolveSecond = resolve)));
    mockApi.sendHumanEvent.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByTestId('activity-row-stop'));
    expect(await screen.findByTestId('activity-row-stopping')).toHaveTextContent('Stopping…');
    expect(screen.queryByTestId('activity-row-stop')).not.toBeInTheDocument();
    await act(async () => resolveSecond(answer([])));
    expect(await screen.findByTestId('activity-empty')).toBeInTheDocument();
  });

  test('a stop does not come back when a request asked before it answers late', async () => {
    let resolvePoll;
    let resolveAfterStop;
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(answer([runningRow]))
      .mockImplementationOnce(() => new Promise(resolve => (resolvePoll = resolve)))
      .mockImplementationOnce(() => new Promise(resolve => (resolveAfterStop = resolve)));
    mockApi.sendHumanEvent.mockResolvedValue({});
    renderPage();
    const button = await screen.findByTestId('activity-row-stop');

    // A poll goes out before the stop and answers after it, with the run still running.
    let poll;
    act(() => {
      poll = refreshMyActivity();
    });
    await userEvent.click(button);
    expect(await screen.findByTestId('activity-row-stopping')).toBeInTheDocument();
    // The page asked anew after the stop instead of waiting for the poll.
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(3));
    await act(async () => {
      resolvePoll(answer([runningRow]));
      await poll;
    });
    expect(screen.getByTestId('activity-row-stopping')).toBeInTheDocument();
    expect(screen.queryByTestId('activity-row-stop')).not.toBeInTheDocument();

    await act(async () => resolveAfterStop(answer([])));
    expect(await screen.findByTestId('activity-empty')).toBeInTheDocument();
  });

  test('Stop of a scheduled run cancels its task run, not the job id', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([scheduledRow]));
    mockApi.cancelScheduledTaskRun.mockResolvedValue({ id: 'r1', status: 'cancelled' });
    renderPage();

    await userEvent.click(await screen.findByTestId('activity-row-stop'));
    await waitFor(() => expect(mockApi.cancelScheduledTaskRun).toHaveBeenCalledWith('st-1', 'r1'));
    expect(mockApi.sendHumanEvent).not.toHaveBeenCalled();
    expect(screen.getByTestId('announcer')).toHaveTextContent('Morning digest is being stopped.');
  });

  test('a needs-you row with nothing to open says so and offers Stop', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([unreachableRow]));
    mockApi.sendHumanEvent.mockResolvedValue({});
    renderPage();

    const row = (await screen.findAllByTestId('activity-row'))[0];
    expect(within(row).getByTestId('activity-row-expected')).toHaveTextContent(
      'Its chat is no longer available'
    );
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(within(row).getByTestId('activity-row-stop'));
    await waitFor(() =>
      expect(mockApi.sendHumanEvent).toHaveBeenCalledWith('run-unreachable', { kind: 'stop' })
    );
  });

  test('asks first when the server reports runs the stop also ends', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([parentRow]));
    mockApi.sendHumanEvent.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByTestId('activity-row-stop'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('This also stops the 2 runs it started.');
    expect(mockApi.sendHumanEvent).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(mockApi.sendHumanEvent).toHaveBeenCalledWith('run-parent', { kind: 'stop' })
    );
  });

  test('a stop the server refuses is said on the row', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([runningRow]));
    mockApi.sendHumanEvent.mockRejectedValue(new Error('Stopping is not allowed here.'));
    renderPage();

    await userEvent.click(await screen.findByTestId('activity-row-stop'));
    expect(await screen.findByTestId('activity-row-error')).toHaveTextContent(
      'Stopping is not allowed here.'
    );
    expect(screen.getByTestId('announcer')).toHaveTextContent('Stopping is not allowed here.');
  });

  test('a stalled row says so and offers Check again and Stop', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer([stalledRow]));
    renderPage();

    const row = (await screen.findAllByTestId('activity-row'))[0];
    expect(row).toHaveAttribute('data-section', 'running');
    expect(within(row).getByTestId('activity-row-reason')).toHaveTextContent('shows no progress');
    expect(within(row).getByTestId('activity-row-retry')).toHaveTextContent('Check again');
    expect(within(row).getByTestId('activity-row-stop')).toBeInTheDocument();

    await userEvent.click(within(row).getByTestId('activity-row-retry'));
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2));
  });

  test('a failed request shows an error with a way to try again', async () => {
    mockApi.fetchMyActivity
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(answer([runningRow]));
    renderPage();

    const alert = await screen.findByTestId('activity-error');
    expect(screen.getByTestId('announcer')).toHaveTextContent('Activity could not be loaded.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('activity-row')).toBeInTheDocument();
  });

  test('asks every 10 s while visible and not while the tab is hidden', async () => {
    jest.useFakeTimers();
    mockApi.fetchMyActivity.mockResolvedValue(answer([runningRow]));
    renderPage();
    await act(async () => {});
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(PAGE_POLL_MS);
    });
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await act(async () => {
      jest.advanceTimersByTime(PAGE_POLL_MS * 3);
    });
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(3);
  });
});

describe('where Activity is offered', () => {
  function Probe() {
    return (
      <span data-testid="probe">{`${useActivityAvailable()}:${useActivityRouteState()}`}</span>
    );
  }

  test('to a signed-in person with the feature on', () => {
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true:ready');
  });

  test.each([
    ['the feature is off', () => (mockFlags.activity = false)],
    ['the visitor is anonymous', () => (mockViewer.isAuthenticated = false)],
    ['the page is embedded', () => (mockEmbed.value = true)]
  ])('not when %s', (_label, arrange) => {
    arrange();
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('false:unavailable');
  });

  test('waits for the sign-in status before deciding', () => {
    mockViewer.isLoading = true;
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent(':loading');
  });
});

describe('activity format', () => {
  const t = (key, options) => options?.defaultValue ?? key;

  test('links a row to the card in its chat, its task or its workflow run', () => {
    expect(targetPath({ type: 'chat', appId: 'a b', chatId: 'c', runId: 'r/1' })).toBe(
      '/apps/a%20b/c/c#run-r%2F1'
    );
    expect(targetPath({ type: 'task', taskId: 't1' })).toBe('/scheduled/t1');
    expect(targetPath({ type: 'workflow', executionId: 'w1' })).toBe('/workflows/executions/w1');
    expect(targetPath({ type: 'chat', chatId: 'c' })).toBeNull();
    expect(targetPath(null)).toBeNull();
  });

  test('reads server-worded text with its parameters and English fallback', () => {
    expect(serverText(t, { labelKey: 'x.y', text: 'Fallback' })).toBe('Fallback');
    expect(serverText(t, { text: 'Only text' })).toBe('Only text');
    expect(serverText(t, null)).toBe('');
  });

  test('names an untitled row by its kind and shows a stalled run as stalled', () => {
    expect(rowTitle(t, { kind: 'scheduled', title: ' ' })).toBe('activity.untitled.scheduled');
    expect(rowTitle(t, { kind: 'chat', title: ' Report ' })).toBe('Report');
    expect(badgeStateOf({ state: 'running', stalled: true })).toBe('stalled');
    expect(badgeStateOf({ state: 'waiting' })).toBe('waiting');
  });

  test('shows a time of today without the date and leaves out what is not a time', () => {
    const today = new Date(NOW).toISOString();
    expect(formatActivityTime(today, 'en', NOW)).not.toMatch(/\//);
    expect(formatActivityTime('not a time', 'en', NOW)).toBe('');
  });
});
