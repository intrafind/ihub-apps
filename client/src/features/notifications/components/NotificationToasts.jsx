// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useToasts } from '../../../shared/components/ToastHost';
import {
  FAILURE_KINDS,
  NOTIFICATIONS_PATH,
  notificationTitle,
  openLabel
} from '../notificationFormat';
import { markRead, onNotificationsArrived, useNotifications } from '../hooks/useNotifications';

/** Most toasts one look brings; the others are in the list. */
export const MAX_TOASTED = 3;

/** Kinds that get a toast when they arrive: failures and messages a task sent. */
const TOASTED = new Set([...FAILURE_KINDS, 'notice']);

/**
 * The echo of new notifications: a toast for a failure or a message a task
 * sent, when it arrives while iHub is open. Everything else only changes the
 * bell. Not on the notifications page, which lists them anyway. A notice is
 * read once it was toasted; a failure stays unread until it is opened.
 *
 * @returns {null}
 */
export default function NotificationToasts() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const { show } = useToasts();
  const { failures } = useNotifications({ language: i18n?.language });
  const pathRef = useRef(location.pathname);
  const failuresRef = useRef(failures);

  // An action the server refused: the list shows what is stored again; say so once.
  useEffect(() => {
    if (failures > failuresRef.current) {
      show({
        id: 'notification:action-failed',
        text: t('notifications.actionFailed', 'That did not work. Please try again.'),
        tone: 'danger',
        icon: 'exclamation-triangle',
        links: [],
        needsYou: false
      });
    }
    failuresRef.current = failures;
  }, [failures, show, t]);
  pathRef.current = location.pathname;

  useEffect(
    () =>
      onNotificationsArrived(items => {
        if (pathRef.current.startsWith(NOTIFICATIONS_PATH)) return;
        const shown = items.filter(item => TOASTED.has(item.kind)).slice(0, MAX_TOASTED);
        const notices = shown.filter(item => item.kind === 'notice').map(item => item.id);
        if (notices.length > 0) markRead(notices).catch(() => null);
        for (const item of shown) {
          const failed = FAILURE_KINDS.has(item.kind);
          const title = notificationTitle(t, item);
          const label = openLabel(t, item);
          show({
            id: `notification:${item.id}`,
            text: item.modelText ? `${title}: ${item.modelText}` : title,
            tone: failed ? 'danger' : 'info',
            icon: failed ? 'exclamation-triangle' : 'chat-bubble-left',
            // Opening what it is about reads it, as opening it from the list does.
            links:
              item.link && label
                ? [{ label, to: item.link, onOpen: () => markRead([item.id]).catch(() => null) }]
                : [],
            needsYou: false
          });
        }
      }),
    [show, t]
  );

  return null;
}
