// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import {
  PAGE_POLL_MS,
  useActivityAvailable,
  useMyActivity
} from '../../activity/hooks/useMyActivity';
import { APPROVALS_POLL_MS, useGroupApprovals } from '../../activity/hooks/useGroupApprovals';
import { rowsOf } from '../../activity/activityFormat';
import { NOTIFICATIONS_PATH, groupByDay } from '../notificationFormat';
import {
  hideAnnouncementFor,
  markAllRead,
  readAnnouncement,
  useNotifications
} from '../hooks/useNotifications';
import {
  AnnouncementRow,
  GroupQuestionRow,
  NotificationRow,
  RunningRow,
  WaitingRow
} from './NotificationRows';

/** How many running rows the panel shows; the Activity page has them all. */
const RUNNING_SHOWN = 3;

const FOOTER_LINK =
  'block flex-auto p-3.5 text-center text-sm font-semibold text-primary-fg hover:bg-sunken-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';

/** A section heading of the panel and the page: small capitals, with a count. */
export function SectionHeading({ id, label, count, tone = 'muted' }) {
  return (
    <h3
      id={id}
      className={`px-4 pt-4 pb-1.5 text-xs font-bold uppercase tracking-wide ${
        tone === 'waiting'
          ? 'text-amber-800 dark:text-amber-300' /* palette-ok: waiting-for-you heading amber like the needs-you badge */
          : 'text-fg-tertiary'
      }`}
    >
      {label}
      {count != null && <span> · {count}</span>}
    </h3>
  );
}

/**
 * Marks the announcements shown as read, once each, while they are shown.
 *
 * @param {Object[]} shown
 */
export function useReadShownAnnouncements(shown) {
  const pendingRef = useRef(new Set());
  // One that failed is tried again only the next time the list opens: a mark
  // that keeps failing must not turn the refresh after it into a loop.
  const failedRef = useRef(new Set());
  useEffect(() => {
    for (const item of shown) {
      const { id } = item;
      if (item.read || pendingRef.current.has(id) || failedRef.current.has(id)) continue;
      pendingRef.current.add(id);
      readAnnouncement(id)
        .catch(() => failedRef.current.add(id))
        .finally(() => pendingRef.current.delete(id));
    }
  }, [shown]);
}

/** Below `md` the panel covers the page and acts as a modal dialog. */
const PHONE_QUERY = '(max-width: 767.98px)';
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const phoneQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY)
    : null;

function usePhone() {
  const [phone, setPhone] = useState(() => Boolean(phoneQuery()?.matches));
  useEffect(() => {
    const query = phoneQuery();
    if (!query) return undefined;
    const onChange = () => setPhone(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);
  return phone;
}

/**
 * The notifications panel: a non-modal dialog beside the sidebar (on a phone a
 * modal dialog over the page, with Tab kept inside) with what waits for the
 * person or a group of theirs, what runs now, the announcements, and today's
 * and earlier notifications. It links to the Activity page. Escape or the close button closes it and the
 * focus goes back to the bell.
 *
 * @param {Object} props
 * @param {() => void} props.onClose
 * @param {() => void} [props.onNavigate] - Called when a row or link opens a page
 * @param {number} props.left - Where the panel starts on a wide screen, in px
 */
export default function NotificationPanel({ onClose, onNavigate, left }) {
  const navigated = onNavigate || onClose;
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const waitingId = useId();
  const runningId = useId();
  const announcementsId = useId();
  const todayId = useId();
  const earlierId = useId();
  const panelRef = useRef(null);
  const [filter, setFilter] = useState('all');
  const { items, announcements, mutes, loaded, error, refresh, unread } = useNotifications({
    withList: true,
    language: i18n?.language
  });
  const phone = usePhone();
  const activityEnabled = useActivityAvailable();
  const { items: activity } = useMyActivity({
    enabled: activityEnabled,
    pollMs: PAGE_POLL_MS
  });
  const approvals = useGroupApprovals({ enabled: activityEnabled, pollMs: APPROVALS_POLL_MS });
  const waiting = rowsOf(activity, 'needs_you');
  const waitingCount = waiting.length + approvals.length;
  const running = filter === 'all' ? rowsOf(activity, 'running') : [];
  const shownAnnouncements = announcements.filter(item => !item.hidden);
  useReadShownAnnouncements(shownAnnouncements);

  const unreadCount = items.filter(item => !item.read).length;
  const visible = filter === 'unread' ? items.filter(item => !item.read) : items;
  const { today, earlier } = groupByDay(visible);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
      // On a phone the panel covers the page: Tab stays inside it.
      if (event.key === 'Tab' && phone && panelRef.current) {
        const focusable = [...panelRef.current.querySelectorAll(FOCUSABLE)];
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const inside = panelRef.current.contains(document.activeElement);
        if (event.shiftKey && (!inside || document.activeElement === first)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, phone]);

  // On a phone the page behind is out of reach for assistive technology too.
  useEffect(() => {
    if (!phone) return undefined;
    const behind = document.getElementById('root');
    if (!behind || behind.contains(panelRef.current)) return undefined;
    behind.setAttribute('inert', '');
    return () => behind.removeAttribute('inert');
  }, [phone]);

  const chip = active =>
    `rounded-full border px-3 py-1 text-sm font-semibold focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
      active ? 'border-fg bg-fg text-bg' : 'border-line-control bg-bg text-fg hover:bg-sunken-hover'
    }`;

  const rowProps = { mutes, onOpen: navigated };
  const nothing = loaded && !error && items.length === 0 && shownAnnouncements.length === 0;

  return createPortal(
    <section
      ref={panelRef}
      role="dialog"
      aria-modal={phone ? 'true' : 'false'}
      aria-labelledby={titleId}
      tabIndex={-1}
      style={{ '--np-left': `${left}px` }}
      className="fixed inset-0 z-45 flex flex-col bg-bg text-fg shadow-xl focus:outline-hidden md:inset-y-0 md:right-auto md:left-(--np-left) md:w-[400px] md:border-r md:border-line"
      data-testid="notification-panel"
    >
      <div className="flex items-center gap-1.5 px-4 pt-4 pb-2.5">
        <h2 id={titleId} className="flex-1 text-lg font-bold">
          {t('notifications.title', 'Notifications')}
        </h2>
        <button
          type="button"
          onClick={() => markAllRead().catch(() => null)}
          // The count of every unread one, also those past the loaded rows.
          disabled={
            !(unread > 0) && unreadCount === 0 && !shownAnnouncements.some(item => !item.read)
          }
          className="min-h-[2rem] rounded-md px-2 text-sm font-semibold text-primary-fg hover:bg-sunken-hover disabled:opacity-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          data-testid="notifications-mark-all"
        >
          {t('notifications.markAllRead', 'Mark all as read')}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('notifications.close', 'Close notifications')}
          className="flex h-8 w-8 items-center justify-center rounded-md text-fg-secondary hover:bg-sunken-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon name="x" size="sm" />
        </button>
      </div>
      <div
        role="group"
        aria-label={t('notifications.filter', 'Filter')}
        className="flex gap-1.5 border-b border-line px-4 pb-3"
      >
        <button
          type="button"
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
          className={chip(filter === 'all')}
        >
          {t('notifications.filters.all', 'All')}
        </button>
        <button
          type="button"
          aria-pressed={filter === 'unread'}
          onClick={() => setFilter('unread')}
          className={chip(filter === 'unread')}
          data-testid="notifications-filter-unread"
        >
          {t('notifications.filters.unreadCount', 'Unread · {{count}}', { count: unreadCount })}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto pb-2">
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
                <WaitingRow key={row.runId} row={row} onOpen={navigated} />
              ))}
              {approvals.map(interaction => (
                <GroupQuestionRow
                  key={interaction.id}
                  interaction={interaction}
                  onOpen={navigated}
                />
              ))}
            </ul>
          </section>
        )}

        {running.length > 0 && (
          <section aria-labelledby={runningId}>
            <SectionHeading
              id={runningId}
              label={t('activity.sections.running', 'Running')}
              count={running.length}
            />
            <ul>
              {running.slice(0, RUNNING_SHOWN).map(row => (
                <RunningRow key={row.runId} row={row} onOpen={navigated} />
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

        {!loaded && (
          <p className="px-4 py-3 text-sm text-fg-tertiary" aria-busy="true">
            {t('notifications.loading', 'Loading notifications…')}
          </p>
        )}
        {loaded && error && (
          <div className="flex items-center gap-2 px-4 py-3 text-sm text-fg-secondary">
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
            <SectionHeading id={earlierId} label={t('notifications.sections.earlier', 'Earlier')} />
            <ul>
              {earlier.map(item => (
                <NotificationRow key={item.id} item={item} {...rowProps} />
              ))}
            </ul>
          </section>
        )}
        {loaded && !error && filter === 'unread' && visible.length === 0 && items.length > 0 && (
          <p className="px-4 py-3 text-sm text-fg-tertiary">
            {t('notifications.empty.unread', 'No unread notifications.')}
          </p>
        )}
        {nothing && waitingCount === 0 && running.length === 0 && (
          <p className="px-4 py-6 text-sm text-fg-tertiary" data-testid="notifications-empty">
            {t(
              'notifications.empty.all',
              'Nothing new. When a task, workflow or chat finishes while you are away, you find it here.'
            )}
          </p>
        )}
      </div>
      <div className="flex divide-x divide-line border-t border-line">
        {activityEnabled && (
          <Link
            to="/activity"
            onClick={navigated}
            className={FOOTER_LINK}
            data-testid="notifications-open-activity"
          >
            {t('notifications.openActivity', 'Open Activity')}
          </Link>
        )}
        <Link to={NOTIFICATIONS_PATH} onClick={navigated} className={FOOTER_LINK}>
          {t('notifications.showAll', 'Show all notifications')}
        </Link>
      </div>
    </section>,
    document.body
  );
}
