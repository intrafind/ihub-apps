// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { fetchUpcomingRuns } from '../../../api';
import { followUpWhen } from '../../chat/utils/followUpFormat';
import { runChatLink } from '../../tasks/utils/taskFormat';
import { SCHEDULED_PATH, scheduledTaskPath } from '../../tasks/routes';

/** How often the section asks while the page is open. */
export const SCHEDULED_POLL_MS = 60_000;

/** Where an item opens: the chat of a follow-up, the task of a run. */
function linkOf(item) {
  if (item.kind === 'followup') return runChatLink(item.appId, item.chatId);
  if (item.kind === 'task' && item.taskId) return scheduledTaskPath(item.taskId);
  return null;
}

/**
 * The section "Scheduled" of the Activity page: the follow-ups that wait and
 * the next run of each active scheduled task within a day
 * (`GET /api/upcoming-runs`), with a link to all scheduled tasks. Left out
 * while nothing is scheduled and the list could not be read.
 *
 * @param {Object} props
 * @param {boolean} [props.showTasksLink] - the viewer may use scheduled tasks
 * @returns {JSX.Element|null}
 */
export default function ScheduledSection({ showTasksLink = false }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const body = await fetchUpcomingRuns();
      setItems(Array.isArray(body?.items) ? body.items : []);
    } catch {
      // What is listed stays; the next read corrects it.
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load();
    }, SCHEDULED_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!loaded || (items.length === 0 && !showTasksLink)) return null;

  return (
    <section aria-labelledby={headingId} className="mt-8" data-testid="activity-scheduled">
      <h2 id={headingId} className="flex items-center gap-2 text-lg font-semibold text-fg">
        <span>{t('activity.sections.scheduled', 'Scheduled')}</span>
        <span
          className="inline-flex min-w-[1.5rem] justify-center rounded-full bg-sunken-hover px-2 py-0.5 text-sm font-medium text-fg-emphasis"
          data-testid="activity-scheduled-count"
        >
          {items.length}
        </span>
      </h2>
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-fg-tertiary">
          {t('activity.empty.scheduled', 'Nothing is scheduled for the next 24 hours.')}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-bg px-4 py-2">
          {items.map(item => {
            const link = linkOf(item);
            const kind =
              item.kind === 'followup'
                ? t('activity.kinds.followUp', 'Follow-up')
                : t('activity.kinds.scheduled', 'Scheduled task');
            const untitled =
              item.kind === 'followup'
                ? t('activity.untitled.chat', 'Untitled chat')
                : t('activity.untitled.scheduled', 'Untitled task');
            const title = item.title || untitled;
            return (
              <li
                key={`${item.kind}:${item.id}`}
                className="flex min-w-0 items-center gap-3 py-2 text-sm"
                data-testid="activity-scheduled-item"
              >
                <Icon
                  name={item.kind === 'followup' ? 'clock' : 'calendar'}
                  size="sm"
                  className="flex-none text-fg-muted"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs text-fg-tertiary">{kind}</span>
                  {link ? (
                    <Link
                      to={link}
                      className="block truncate font-medium text-fg hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                    >
                      {title}
                    </Link>
                  ) : (
                    <span className="block truncate font-medium text-fg">{title}</span>
                  )}
                </span>
                <span className="flex-none text-xs text-fg-tertiary">
                  {followUpWhen(t, item.dueAt, i18n.language)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {showTasksLink && (
        <Link
          to={SCHEDULED_PATH}
          className="mt-2 inline-flex text-sm font-medium text-link hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        >
          {t('activity.allScheduled', 'All scheduled tasks')}
        </Link>
      )}
    </section>
  );
}
