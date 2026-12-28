// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

/**
 * The notification center: the bell says what waits and what is unread, the panel lists what
 * waits, the announcements and the notifications by day, "Mark all as read" and each row's
 * actions change the list at once and tell the server, a maintenance announcement is a banner
 * until it is hidden, and a failure that arrives while iHub is open is echoed as a toast.
 */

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
  fetchNotifications: jest.fn(),
  fetchNotificationSummary: jest.fn(),
  fetchNotificationMutes: jest.fn(),
  fetchAnnouncements: jest.fn(),
  markNotificationsRead: jest.fn(),
  markNotificationUnread: jest.fn(),
  removeNotification: jest.fn(),
  setNotificationMute: jest.fn(),
  markAnnouncementRead: jest.fn(),
  hideAnnouncement: jest.fn(),
  fetchMyActivity: jest.fn(),
  fetchPendingInteractions: jest.fn(),
  fetchUpcomingRuns: jest.fn()
};
jest.mock('../../../client/src/api', () => {
  const api = {};
  for (const name of [
    'fetchNotifications',
    'fetchNotificationSummary',
    'fetchNotificationMutes',
    'fetchAnnouncements',
    'markNotificationsRead',
    'markNotificationUnread',
    'removeNotification',
    'setNotificationMute',
    'markAnnouncementRead',
    'hideAnnouncement',
    'fetchMyActivity',
    'fetchPendingInteractions',
    'fetchUpcomingRuns'
  ]) {
    api[name] = (...args) => mockApi[name](...args);
  }
  return { __esModule: true, ...api };
});

const mockViewer = { isAuthenticated: true, isLoading: false, user: { id: 'ada' } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useOptionalAuth: () => mockViewer
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: {}, isLoading: false })
}));
const mockFlags = { notifications: true };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (flag, fallback = false) => mockFlags[flag] ?? fallback })
}));
const mockEmbed = { value: false };
jest.mock('../../../client/src/utils/embedMode', () => ({
  __esModule: true,
  isEmbedMode: () => mockEmbed.value
}));
const mockToasts = { show: jest.fn() };
jest.mock('../../../client/src/shared/components/ToastHost', () => ({
  __esModule: true,
  useToasts: () => mockToasts
}));

const format = require('../../../client/src/features/notifications/notificationFormat');
const store = require('../../../client/src/features/notifications/hooks/useNotifications');
const {
  resetMyActivityStore
} = require('../../../client/src/features/activity/hooks/useMyActivity');
const {
  resetGroupApprovalsStore,
  settleGroupApproval
} = require('../../../client/src/features/activity/hooks/useGroupApprovals');
const NotificationBell =
  require('../../../client/src/features/notifications/components/NotificationBell').default;
const NotificationPanel =
  require('../../../client/src/features/notifications/components/NotificationPanel').default;
const NotificationsPage =
  require('../../../client/src/features/notifications/pages/NotificationsPage').default;
const MaintenanceBanner =
  require('../../../client/src/features/notifications/components/MaintenanceBanner').default;
const NotificationToasts =
  require('../../../client/src/features/notifications/components/NotificationToasts').default;

// A fixed noon, so "5 minutes ago" is today whenever the suite runs (also just
// after midnight). Only the clock is faked; timers and promises run as usual.
const noon = new Date();
noon.setHours(12, 0, 0, 0);
jest.useFakeTimers({
  now: noon,
  doNotFake: [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'setImmediate',
    'clearImmediate',
    'queueMicrotask',
    'nextTick',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'performance',
    'hrtime'
  ]
});
afterAll(() => jest.useRealTimers());

const now = new Date();
const minutesAgo = minutes => new Date(now.getTime() - minutes * 60_000).toISOString();

const failed = {
  id: 'n2',
  kind: 'run.failed',
  textKey: 'notifications.taskRun.failed',
  params: { taskName: 'Press summary' },
  text: '"Press summary" failed',
  link: '/scheduled/t1',
  source: { type: 'task', id: 't1' },
  createdAt: minutesAgo(5),
  read: false
};
const answered = {
  id: 'n1',
  kind: 'chat.answered',
  textKey: 'notifications.chat.answered',
  params: { chatTitle: 'Budget' },
  text: '"Budget" has an answer',
  link: '/apps/a/c/c1',
  source: { type: 'chat', id: 'c1' },
  createdAt: '2026-01-02T08:00:00.000Z',
  read: true
};
const maintenance = {
  id: 'a1',
  source: 'ihub',
  level: 'maintenance',
  title: { en: 'Maintenance on Saturday' },
  text: { en: 'iHub is not available from 8 to 10.' },
  link: null,
  startsAt: minutesAgo(60),
  endsAt: null,
  read: false,
  hidden: false
};
const fromIFinder = {
  id: 'ifinder:9',
  source: 'ifinder',
  level: 'info',
  title: { en: 'Smart collections' },
  text: { en: 'Group documents once.' },
  link: null,
  read: true,
  hidden: false
};
const waitingRow = {
  runId: 'r1',
  section: 'needs_you',
  kind: 'chat',
  title: 'Quarterly report',
  reason: { text: 'Wants to send an email.' },
  target: { type: 'chat', appId: 'a', chatId: 'c9' },
  actions: [{ id: 'open', text: 'Review' }],
  createdAt: minutesAgo(10)
};

const runningRow = n => ({
  runId: `run-${n}`,
  section: 'running',
  kind: 'scheduled',
  kindLabel: 'Scheduled task',
  title: `Digest ${n}`,
  target: { type: 'task', taskId: `t${n}` }
});
const groupQuestion = {
  id: 'int-1',
  runId: 'wf-exec-1',
  kind: 'question',
  createdAt: minutesAgo(3),
  prompt: { title: 'Approve the offer', message: 'Send the offer to ACME?' },
  policy: { approverGroups: ['legal'] },
  workflow: { id: 'offers', name: { en: 'Offers' } }
};

function serve({ items = [failed, answered], announcements = [maintenance, fromIFinder] } = {}) {
  mockApi.fetchNotifications.mockResolvedValue({ items, nextCursor: null });
  mockApi.fetchNotificationSummary.mockResolvedValue({
    unread: items.filter(i => !i.read).length + announcements.filter(a => !a.read).length,
    latestId: items[0]?.id ?? null
  });
  mockApi.fetchNotificationMutes.mockResolvedValue({ items: [] });
  mockApi.fetchAnnouncements.mockResolvedValue({ items: announcements });
  mockApi.fetchMyActivity.mockResolvedValue({
    items: [waitingRow],
    counts: { needsYou: 1, running: 0 }
  });
  mockApi.fetchPendingInteractions.mockResolvedValue({ items: [] });
  for (const name of [
    'markNotificationsRead',
    'markNotificationUnread',
    'removeNotification',
    'setNotificationMute',
    'markAnnouncementRead',
    'hideAnnouncement'
  ]) {
    mockApi[name].mockResolvedValue(null);
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  store.resetNotificationsStore();
  resetMyActivityStore();
  resetGroupApprovalsStore();
  mockFlags.activity = true;
  serve();
});

const inRouter = ui => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('notificationFormat', () => {
  it('titles a notification from its key, and falls back to its text', () => {
    const t = (key, options) => (key === 'known' ? 'Known' : options.defaultValue);
    expect(format.notificationTitle(t, { textKey: 'known', text: 'x' })).toBe('Known');
    expect(format.notificationTitle(t, { textKey: 'other', text: 'Fallback' })).toBe('Fallback');
  });

  it('gives failures the danger tone and an unknown kind the bell', () => {
    expect(format.kindLook('run.failed').tone).toBe('danger');
    expect(format.kindLook('nope')).toEqual({ icon: 'bell', tone: 'neutral' });
  });

  it('splits the list into today and earlier', () => {
    const { today, earlier } = format.groupByDay([failed, answered], now.getTime());
    expect(today.map(i => i.id)).toEqual(['n2']);
    expect(earlier.map(i => i.id)).toEqual(['n1']);
  });

  it('reads the reader language, then English, then any', () => {
    expect(format.localized({ en: 'Hi', de: 'Hallo' }, 'de-DE')).toBe('Hallo');
    expect(format.localized({ en: 'Hi' }, 'de')).toBe('Hi');
    expect(format.localized({ de: 'Hallo' }, 'en')).toBe('Hallo');
    expect(format.localized(null, 'en')).toBe('');
  });

  it('lets a task, chat or project be muted, not a share or a workflow run', () => {
    expect(format.mutableSource(failed)).toEqual({ type: 'task', id: 't1' });
    expect(format.mutableSource({ source: { type: 'share', id: 's' } })).toBeNull();
    expect(format.mutableSource({ source: { type: 'workflow-run', id: 'w' } })).toBeNull();
  });
});

describe('the bell', () => {
  it('names what waits and what is unread, and shows the waiting count', async () => {
    inRouter(<NotificationBell />);
    const bell = await screen.findByRole('button', {
      name: 'Notifications, 1 waiting for you, 2 unread'
    });
    expect(within(bell).getByTestId('notification-bell-count')).toHaveTextContent('1');
    // The unread dot shows beside the waiting count, not instead of it.
    expect(within(bell).getByTestId('notification-bell-dot')).toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('what waits and runs, behind the bell', () => {
  beforeEach(() => {
    mockApi.fetchMyActivity.mockResolvedValue({
      items: [waitingRow, ...[1, 2, 3, 4].map(runningRow)],
      counts: { needsYou: 1, running: 4 }
    });
    mockApi.fetchPendingInteractions.mockResolvedValue({ items: [groupQuestion] });
  });

  it('counts the questions for a group too, until they are answered', async () => {
    inRouter(<NotificationBell />);
    await screen.findByRole('button', {
      name: 'Notifications, 2 waiting for you, 2 unread, 4 running'
    });
    expect(mockApi.fetchPendingInteractions).toHaveBeenCalledWith({ role: 'approver' });

    mockApi.fetchPendingInteractions.mockResolvedValue({ items: [] });
    await act(async () => settleGroupApproval('int-1'));
    expect(screen.getByTestId('notification-bell-count')).toHaveTextContent('1');
  });

  it('lists them with a way to answer, and what runs now', async () => {
    const onNavigate = jest.fn();
    inRouter(<NotificationPanel onClose={() => {}} onNavigate={onNavigate} left={0} />);
    const row = await screen.findByTestId('notification-group-question');
    expect(screen.getByRole('heading', { name: 'Waiting for you · 2' })).toBeInTheDocument();
    expect(row).toHaveTextContent('Send the offer to ACME?');
    expect(row).toHaveTextContent('Workflow: Offers');
    const answer = within(row).getByRole('link', { name: 'Answer' });
    expect(answer).toHaveAttribute('href', '/notifications');
    fireEvent.click(answer);
    expect(onNavigate).toHaveBeenCalled();

    // The count is of all; the rows are the first three.
    expect(screen.getByRole('heading', { name: 'Running · 4' })).toBeInTheDocument();
    expect(screen.getAllByTestId('notification-running-row')).toHaveLength(3);
    expect(screen.getByRole('link', { name: 'Digest 1' })).toHaveAttribute('href', '/scheduled/t1');
    expect(screen.getByRole('link', { name: 'Show all notifications' })).toHaveAttribute(
      'href',
      '/notifications'
    );
  });
});

describe('the page', () => {
  it('lists what waits, runs and is scheduled first, then what happened', async () => {
    mockApi.fetchMyActivity.mockResolvedValue({
      items: [waitingRow, runningRow(1)],
      counts: { needsYou: 1, running: 1 }
    });
    mockApi.fetchUpcomingRuns.mockResolvedValue({
      items: [{ id: 'u1', kind: 'task', taskId: 't9', title: 'Digest', dueAt: now.toISOString() }]
    });
    inRouter(<NotificationsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument();
    await screen.findByTestId('activity-scheduled');
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(2));
    expect(
      screen
        .getAllByRole('heading', { name: /^(?!Quarterly|Digest)/ })
        .map(heading => heading.textContent)
    ).toEqual([
      'Notifications',
      'Waiting for you1',
      'Running1',
      'Scheduled1',
      'What happened',
      'Announcements',
      'Today',
      'Earlier'
    ]);
  });

  it('filters what happened and keeps what waits', async () => {
    inRouter(<NotificationsPage />);
    await screen.findByTestId('activity-needs-you');
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(2));
    fireEvent.click(screen.getByTestId('notifications-filter-failures'));
    expect(screen.getAllByTestId('notification-row')).toHaveLength(1);
    expect(screen.getByTestId('activity-needs-you')).toBeInTheDocument();
  });
});

describe('where the bell is offered', () => {
  function Probe() {
    return (
      <span data-testid="probe">
        {`${store.useNotificationsAvailable()}:${store.useNotificationsRouteState()}`}
      </span>
    );
  }
  afterEach(() => {
    mockFlags.notifications = true;
    mockViewer.isAuthenticated = true;
    mockViewer.isLoading = false;
    mockEmbed.value = false;
  });

  it('to a signed-in person with the feature on', () => {
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true:ready');
  });

  it.each([
    ['the feature is off', () => (mockFlags.notifications = false)],
    ['the visitor is anonymous', () => (mockViewer.isAuthenticated = false)],
    ['the page is embedded', () => (mockEmbed.value = true)]
  ])('not when %s', (_label, arrange) => {
    arrange();
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('false:unavailable');
  });

  it('waits for the sign-in status before deciding', () => {
    mockViewer.isLoading = true;
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent(':loading');
  });
});

describe('the panel', () => {
  it('lists what waits, the announcements and the notifications by day', async () => {
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    const panel = await screen.findByRole('dialog', { name: 'Notifications' });
    await waitFor(() => expect(within(panel).getAllByTestId('notification-row')).toHaveLength(2));
    expect(within(panel).getByRole('heading', { name: 'Waiting for you · 1' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Review' })).toHaveAttribute(
      'href',
      '/apps/a/c/c9'
    );
    expect(within(panel).getByText('Smart collections')).toBeInTheDocument();
    expect(within(panel).getByText('iFinder')).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Today' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Earlier' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: '"Press summary" failed' })).toHaveAttribute(
      'href',
      '/scheduled/t1'
    );
    // Showing an unread announcement reads it.
    await waitFor(() => expect(mockApi.markAnnouncementRead).toHaveBeenCalledWith('a1'));
  });

  it('does not try a failed announcement read again while the list stays open', async () => {
    mockApi.markAnnouncementRead.mockRejectedValue(new Error('refused'));
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    await screen.findByRole('dialog', { name: 'Notifications' });
    await waitFor(() => expect(mockApi.markAnnouncementRead).toHaveBeenCalledWith('a1'));
    // The failure reads the list again, which still shows a1 unread.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(mockApi.markAnnouncementRead).toHaveBeenCalledTimes(1);
  });

  it('filters to unread ones', async () => {
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Unread · 1' }));
    expect(screen.getAllByTestId('notification-row')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Unread · 1' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('marks everything read at once and tells the server', async () => {
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    for (const row of screen.getAllByTestId('notification-row')) {
      expect(row).toHaveAttribute('data-read', 'true');
    }
    expect(mockApi.markNotificationsRead).toHaveBeenCalledWith(
      expect.objectContaining({ upTo: expect.any(String) })
    );
  });

  it('can mark all read while only an older, not loaded one is unread', async () => {
    const read = { ...failed, read: true };
    serve({ items: [read], announcements: [] });
    mockApi.fetchNotificationSummary.mockResolvedValue({ unread: 1, latestId: read.id });
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeEnabled()
    );
  });

  it('opening a row reads it', async () => {
    const onClose = jest.fn();
    inRouter(<NotificationPanel onClose={onClose} left={0} />);
    const link = await screen.findByRole('link', { name: '"Press summary" failed' });
    fireEvent.click(link);
    expect(mockApi.markNotificationsRead).toHaveBeenCalledWith({ ids: ['n2'] });
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape', async () => {
    const onClose = jest.fn();
    inRouter(<NotificationPanel onClose={onClose} left={0} />);
    await screen.findByRole('dialog', { name: 'Notifications' });
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('mutes a task from the row menu', async () => {
    inRouter(<NotificationPanel onClose={() => {}} left={0} />);
    const more = await screen.findByRole('button', {
      name: 'More actions for "Press summary" failed'
    });
    await userEvent.click(more);
    await userEvent.click(
      screen.getByRole('menuitemcheckbox', { name: 'Only failures from this task' })
    );
    expect(mockApi.setNotificationMute).toHaveBeenCalledWith(
      { type: 'task', id: 't1' },
      'failures'
    );
  });
});

describe('the maintenance banner', () => {
  it('shows the one that starts first, and none that ended', async () => {
    const later = {
      ...maintenance,
      id: 'a9',
      title: { en: 'Later work' },
      startsAt: minutesAgo(1)
    };
    const ended = {
      ...maintenance,
      id: 'a8',
      title: { en: 'Old work' },
      startsAt: minutesAgo(120),
      endsAt: minutesAgo(2)
    };
    serve({ announcements: [later, ended, maintenance] });
    inRouter(<MaintenanceBanner />);
    const banner = await screen.findByRole('region', { name: 'Maintenance announcement' });
    expect(banner).toHaveTextContent('Maintenance on Saturday');
  });

  it('shows until it is hidden', async () => {
    inRouter(<MaintenanceBanner />);
    const banner = await screen.findByRole('region', { name: 'Maintenance announcement' });
    expect(banner).toHaveTextContent('Maintenance on Saturday');
    await userEvent.click(within(banner).getByRole('button', { name: 'Hide this announcement' }));
    expect(mockApi.hideAnnouncement).toHaveBeenCalledWith('a1');
    expect(screen.queryByRole('region', { name: 'Maintenance announcement' })).toBeNull();
  });

  it('says so itself when hiding failed, also when reading the list again fails', async () => {
    mockApi.hideAnnouncement.mockRejectedValue(new Error('offline'));
    inRouter(<MaintenanceBanner />);
    const banner = await screen.findByRole('region', { name: 'Maintenance announcement' });
    mockApi.fetchNotifications.mockRejectedValue(new Error('offline'));
    await userEvent.click(within(banner).getByRole('button', { name: 'Hide this announcement' }));
    expect(await screen.findByTestId('maintenance-banner-failed')).toHaveTextContent(
      'The announcement could not be hidden. Please try again.'
    );
  });
});

describe('the actions', () => {
  it('send one request at a time, in the order they were made', async () => {
    inRouter(<NotificationBell />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    let release;
    mockApi.markNotificationsRead.mockReturnValue(
      new Promise(resolve => {
        release = resolve;
      })
    );
    let read;
    let unread;
    act(() => {
      read = store.markRead(['n2']);
      unread = store.markUnread('n2');
    });
    expect(mockApi.markNotificationsRead).toHaveBeenCalledTimes(1);
    expect(mockApi.markNotificationUnread).not.toHaveBeenCalled();
    await act(async () => {
      release(null);
      await read;
      await unread;
    });
    expect(mockApi.markNotificationUnread).toHaveBeenCalledWith('n2');
  });

  it('do not send an action that waited while the account changed', async () => {
    const view = inRouter(<NotificationBell />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    let release;
    mockApi.markNotificationsRead.mockReturnValue(
      new Promise(resolve => {
        release = resolve;
      })
    );
    let read;
    let unread;
    act(() => {
      read = store.markRead(['n2']);
      unread = store.markUnread('n2').catch(error => error);
    });
    mockViewer.user = { id: 'bea' };
    try {
      view.rerender(
        <MemoryRouter>
          <NotificationBell />
        </MemoryRouter>
      );
      await act(async () => {
        release(null);
        await read;
        await unread;
      });
      expect(mockApi.markNotificationUnread).not.toHaveBeenCalled();
    } finally {
      mockViewer.user = { id: 'ada' };
    }
  });

  it('wait for every request of "mark all read" before the next action', async () => {
    inRouter(<NotificationBell />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    let release;
    mockApi.markNotificationsRead.mockReturnValue(
      new Promise(resolve => {
        release = resolve;
      })
    );
    mockApi.markAnnouncementRead.mockRejectedValue(new Error('offline'));
    let all;
    let unread;
    act(() => {
      all = store.markAllRead().catch(error => error);
      unread = store.markUnread('n2');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockApi.markNotificationUnread).not.toHaveBeenCalled();
    await act(async () => {
      release(null);
      await all;
      await unread;
    });
    expect(mockApi.markNotificationUnread).toHaveBeenCalledWith('n2');
  });
});

describe('the toasts', () => {
  it('say when the server refused an action, and read the list again', async () => {
    inRouter(<NotificationToasts />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    const reads = mockApi.fetchNotifications.mock.calls.length;
    mockApi.removeNotification.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await store.remove('n2').catch(() => null);
    });
    expect(mockToasts.show).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'notification:action-failed', tone: 'danger' })
    );
    await waitFor(() =>
      expect(mockApi.fetchNotifications.mock.calls.length).toBeGreaterThan(reads)
    );
  });

  it('echo a failure that arrives, not what was there before', async () => {
    serve({ items: [answered], announcements: [] });
    inRouter(<NotificationToasts />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    await act(async () => {
      await store.refreshNotifications();
    });
    expect(mockToasts.show).not.toHaveBeenCalled();

    serve({ items: [failed, answered], announcements: [] });
    await act(async () => {
      await store.refreshNotifications();
    });
    expect(mockToasts.show).toHaveBeenCalledTimes(1);
    expect(mockToasts.show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'notification:n2',
        text: '"Press summary" failed',
        tone: 'danger',
        links: [expect.objectContaining({ label: 'Open task', to: '/scheduled/t1' })]
      })
    );
    // Opening the task from the toast reads the failure.
    mockToasts.show.mock.calls[0][0].links[0].onOpen();
    expect(mockApi.markNotificationsRead).toHaveBeenCalledWith({ ids: ['n2'] });
  });

  it('do not echo what was there already when the first read failed', async () => {
    serve({ items: [failed, answered], announcements: [] });
    mockApi.fetchNotifications.mockRejectedValueOnce(new Error('offline'));
    inRouter(<NotificationToasts />);
    await waitFor(() => expect(mockApi.fetchNotifications).toHaveBeenCalled());
    await act(async () => {
      await store.refreshNotifications();
    });
    expect(mockToasts.show).not.toHaveBeenCalled();
    expect(mockApi.markNotificationsRead).not.toHaveBeenCalled();
  });
});
