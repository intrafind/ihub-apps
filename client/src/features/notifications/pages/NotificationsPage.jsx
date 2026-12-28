// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ActivityTabs from '../../activity/components/ActivityTabs';
import { useActivityAvailable, useMyActivity } from '../../activity/hooks/useMyActivity';
import { useGroupApprovals } from '../../activity/hooks/useGroupApprovals';
import { rowsOf } from '../../activity/activityFormat';
import { FAILURE_KINDS, groupByDay } from '../notificationFormat';
import {
  hideAnnouncementFor,
  loadMoreNotifications,
  markAllRead,
  useNotifications
} from '../hooks/useNotifications';
import { SectionHeading, useReadShownAnnouncements } from '../components/NotificationPanel';
import {
  AnnouncementRow,
  GroupQuestionRow,
  NotificationRow,
  WaitingRow
} from '../components/NotificationRows';

const FILTERS = ['all', 'unread', 'failures', 'announcements'];

/**
 * `/activity/notifications` — every notification of the person, kept for 30
 * days: what waits for them, the announcements, and what happened, today and
 * earlier. Filters for unread, failures and announcements; "Mark all as
 * read"; each row's menu marks it unread, removes it or mutes its source.
 *
 * @returns {JSX.Element}
 */
export default function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const waitingId = useId();
  const announcementsId = useId();
  const todayId = useId();
  const earlierId = useId();
  const [filter, setFilter] = useState('all');
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(null);
  const announce = useAnnounce();
  const { items, announcements, mutes, nextCursor, loaded, error, refresh, unread } =
    useNotifications({
      withList: true,
      language: i18n?.language
    });
  const activityAvailable = useActivityAvailable();
  const { items: activity } = useMyActivity({ enabled: activityAvailable });
  const groupApprovals = useGroupApprovals({ enabled: activityAvailable });
  const waiting = filter === 'all' ? rowsOf(activity, 'needs_you') : [];
  const approvals = filter === 'all' ? groupApprovals : [];
  const waitingCount = waiting.length + approvals.length;
  const shownAnnouncements =
    filter === 'all' || filter === 'announcements'
      ? announcements.filter(item => !item.hidden)
      : [];
  useReadShownAnnouncements(shownAnnouncements);

  let visible = items;
  if (filter === 'unread') visible = items.filter(item => !item.read);
  if (filter === 'failures') visible = items.filter(item => FAILURE_KINDS.has(item.kind));
  if (filter === 'announcements') visible = [];
  const { today, earlier } = groupByDay(visible);
  const unreadCount = items.filter(item => !item.read).length;

  const filterLabels = {
    all: t('notifications.filters.all', 'All'),
    unread: t('notifications.filters.unread', 'Unread'),
    failures: t('notifications.filters.failures', 'Failures'),
    announcements: t('notifications.filters.announcements', 'Announcements')
  };
  const empty =
    loaded &&
    !error &&
    waitingCount === 0 &&
    shownAnnouncements.length === 0 &&
    visible.length === 0;
  const rowProps = { mutes };

  const more = async () => {
    setLoadingMore(true);
    setMoreError(null);
    try {
      await loadMoreNotifications();
    } catch {
      // The rows and the cursor stay, so "Show more" tries again.
      const text = t('notifications.loadMoreError', 'More notifications could not be loaded.');
      setMoreError(text);
      announce(text);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-2xl font-semibold text-fg">
          {activityAvailable
            ? t('activity.title', 'Activity')
            : t('notifications.title', 'Notifications')}
        </h1>
        <p className="mt-1 text-sm text-fg-tertiary">
          {t('notifications.intro', 'What runs now, and what happened while you were away.')}
        </p>
        {activityAvailable && <ActivityTabs current="notifications" />}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('notifications.filter', 'Filter')}
            className="flex flex-wrap gap-1.5"
          >
            {FILTERS.map(id => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={`rounded-full border px-3 py-1 text-sm font-semibold focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
                  filter === id
                    ? 'border-fg bg-fg text-bg'
                    : 'border-line-control bg-bg text-fg hover:bg-sunken-hover'
                }`}
                data-testid={`notifications-filter-${id}`}
              >
                {filterLabels[id]}
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => markAllRead().catch(() => null)}
            // The count of every unread one, also those past the loaded rows.
            disabled={
              !(unread > 0) &&
              unreadCount === 0 &&
              !announcements.some(item => !item.read && !item.hidden)
            }
            className="min-h-[2rem] rounded-md px-2 text-sm font-semibold text-primary-fg hover:bg-sunken-hover disabled:opacity-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            data-testid="notifications-page-mark-all"
          >
            {t('notifications.markAllRead', 'Mark all as read')}
          </button>
        </div>

        <div className="mt-4 overflow-hidden rounded-lg border border-line bg-bg">
          {waitingCount > 0 && (
            <section aria-labelledby={waitingId}>
              <SectionHeading
                id={waitingId}
                label={t('notifications.sections.waiting', 'Waiting for you')}
                count={waitingCount}
                tone="waiting"
              />
              <ul>
                {waiting.map(row => (
                  <WaitingRow key={row.runId} row={row} />
                ))}
                {approvals.map(interaction => (
                  <GroupQuestionRow key={interaction.id} interaction={interaction} />
                ))}
              </ul>
            </section>
          )}
          {shownAnnouncements.length > 0 && (
            <section aria-labelledby={announcementsId}>
              <SectionHeading
                id={announcementsId}
                label={t('notifications.sections.announcements', 'Announcements')}
              />
              <ul>
                {shownAnnouncements.map(item => (
                  <AnnouncementRow
                    key={item.id}
                    item={item}
                    onHide={announcement => hideAnnouncementFor(announcement.id).catch(() => null)}
                  />
                ))}
              </ul>
            </section>
          )}
          {today.length > 0 && (
            <section aria-labelledby={todayId}>
              <SectionHeading id={todayId} label={t('notifications.sections.today', 'Today')} />
              <ul>
                {today.map(item => (
                  <NotificationRow key={item.id} item={item} {...rowProps} />
                ))}
              </ul>
            </section>
          )}
          {earlier.length > 0 && (
            <section aria-labelledby={earlierId}>
              <SectionHeading
                id={earlierId}
                label={t('notifications.sections.earlier', 'Earlier')}
              />
              <ul>
                {earlier.map(item => (
                  <NotificationRow key={item.id} item={item} {...rowProps} />
                ))}
              </ul>
            </section>
          )}
          {!loaded && (
            <p className="px-4 py-4 text-sm text-fg-tertiary" aria-busy="true">
              {t('notifications.loading', 'Loading notifications…')}
            </p>
          )}
          {loaded && error && (
            <div className="flex items-center gap-2 px-4 py-4 text-sm text-fg-secondary">
              <span className="flex-1">
                {t('notifications.error', 'Notifications could not be loaded.')}
              </span>
              <button
                type="button"
                onClick={refresh}
                className="rounded-md px-2 py-1 font-semibold text-primary-fg hover:bg-sunken-hover"
              >
                {t('notifications.retry', 'Try again')}
              </button>
            </div>
          )}
          {empty && (
            <p className="px-4 py-6 text-sm text-fg-tertiary" data-testid="notifications-empty">
              {filter === 'all'
                ? t(
                    'notifications.empty.all',
                    'Nothing new. When a task, workflow or chat finishes while you are away, you find it here.'
                  )
                : t('notifications.empty.filtered', 'No notifications match this filter.')}
            </p>
          )}
        </div>

        {nextCursor && filter !== 'announcements' && (
          <div className="mt-3 flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={more}
              disabled={loadingMore}
              className="rounded-md border border-line-control px-3 py-1.5 text-sm font-semibold text-fg hover:bg-sunken-hover disabled:opacity-50"
            >
              {t('notifications.showMore', 'Show more')}
            </button>
            {moreError && (
              <p className="text-sm text-danger-strong" data-testid="notifications-more-error">
                {moreError}
              </p>
            )}
          </div>
        )}
        <p className="mt-4 text-center text-sm text-fg-tertiary">
          {t('notifications.keptFor', 'Your latest 200 notifications are kept for up to 30 days.')}
        </p>
      </div>
    </div>
  );
}
