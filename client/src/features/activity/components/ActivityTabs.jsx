// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useActivityAvailable, useMyActivity } from '../hooks/useMyActivity';
import { useNotifications } from '../../notifications/hooks/useNotifications';

const TAB =
  'inline-flex items-center gap-1.5 border-b-2 px-1 pb-2.5 pt-1 text-sm font-semibold focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-t-sm';

/**
 * The two views of Activity: what runs now, and the notifications. Links,
 * not tabs: each view has its own address.
 *
 * @param {Object} props
 * @param {'now'|'notifications'} props.current
 */
export default function ActivityTabs({ current }) {
  const { t, i18n } = useTranslation();
  const { counts } = useMyActivity({ enabled: useActivityAvailable() });
  const { unread } = useNotifications({ language: i18n?.language });
  const running = counts?.running ?? 0;
  const tab = active =>
    `${TAB} ${active ? 'border-primary text-fg' : 'border-transparent text-fg-secondary hover:text-fg'}`;
  return (
    <nav
      aria-label={t('activity.views', 'Activity views')}
      className="mt-5 flex gap-6 border-b border-line"
      data-testid="activity-tabs"
    >
      <Link
        to="/activity"
        aria-current={current === 'now' ? 'page' : undefined}
        className={tab(current === 'now')}
      >
        {t('activity.tabs.now', 'Now')}
        {running > 0 && (
          <span className="font-normal text-fg-tertiary">
            · {t('activity.badge.running', '{{count}} running', { count: running })}
          </span>
        )}
      </Link>
      <Link
        to="/activity/notifications"
        aria-current={current === 'notifications' ? 'page' : undefined}
        className={tab(current === 'notifications')}
        data-testid="activity-tab-notifications"
      >
        {t('notifications.title', 'Notifications')}
        {(unread ?? 0) > 0 && (
          <span className="font-normal text-fg-tertiary">
            · {t('notifications.bell.unread', '{{count}} unread', { count: unread })}
          </span>
        )}
      </Link>
    </nav>
  );
}
