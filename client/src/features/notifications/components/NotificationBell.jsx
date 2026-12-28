// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useActivityAvailable, useMyActivity } from '../../activity/hooks/useMyActivity';
import { useGroupApprovals } from '../../activity/hooks/useGroupApprovals';
import { useNotifications } from '../hooks/useNotifications';

const NotificationPanel = lazy(() => import('./NotificationPanel'));

/**
 * The bell of the sidebar: the count of what waits for the person or a group
 * of theirs (amber, as on Activity) and a dot for unread notifications. It
 * stands for the Activity pages too, so it looks active there. It opens the panel beside
 * the sidebar; a new page closes it.
 *
 * @param {Object} props
 * @param {'header'|'rail'} [props.variant='header']
 * @param {() => void} [props.onNavigate] - Called when the panel opens a page (closes the phone drawer)
 */
export default function NotificationBell({ variant = 'header', onNavigate }) {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const buttonRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(0);
  const { unread } = useNotifications({ language: i18n?.language });
  const activityEnabled = useActivityAvailable();
  const { counts } = useMyActivity({ enabled: activityEnabled });
  const approvals = useGroupApprovals({ enabled: activityEnabled });
  const waiting = (counts?.needsYou ?? 0) + approvals.length;
  const running = counts?.running ?? 0;
  const isOnActivity = location.pathname.startsWith('/activity');
  const unreadCount = unread ?? 0;

  // The focus goes back to the bell once the panel is gone: on a phone the
  // panel makes the page inert, and an inert bell cannot take the focus.
  const refocusRef = useRef(false);
  const close = useCallback(() => {
    refocusRef.current = true;
    setOpen(false);
  }, []);
  useEffect(() => {
    if (open || !refocusRef.current) return;
    refocusRef.current = false;
    buttonRef.current?.focus();
  }, [open]);

  // A new page closes the panel; the focus stays where the page puts it.
  const pathRef = useRef(location.pathname);
  useEffect(() => {
    if (pathRef.current === location.pathname) return;
    pathRef.current = location.pathname;
    setOpen(false);
  }, [location.pathname]);

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const sidebar = buttonRef.current?.closest('[data-f6-region="sidebar"]');
    setLeft(Math.round(sidebar?.getBoundingClientRect().right ?? 0));
    setOpen(true);
  };

  const parts = [t('notifications.title', 'Notifications')];
  if (waiting > 0) {
    parts.push(t('notifications.bell.waiting', '{{count}} waiting for you', { count: waiting }));
  }
  if (unreadCount > 0) {
    parts.push(t('notifications.bell.unread', '{{count}} unread', { count: unreadCount }));
  }
  if (running > 0) {
    parts.push(t('activity.badge.running', '{{count}} running', { count: running }));
  }
  const name = parts.join(', ');
  const rail = variant === 'rail';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={name}
        title={name}
        className={`relative flex flex-none items-center justify-center transition-colors focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
          rail ? 'h-10 w-10 rounded-xl' : 'h-8 w-8 rounded-lg'
        } ${open || isOnActivity ? 'bg-nav-active text-nav-active-primary-strong' : 'text-fg-secondary hover:bg-sunken-hover'}`}
        data-testid={rail ? 'notification-bell-rail' : 'notification-bell'}
      >
        <Icon name="bell" size={rail ? 'md' : 'sm'} />
        {waiting > 0 && (
          <span
            className={
              'absolute -top-1 -right-1 min-w-[1.125rem] h-[1.125rem] px-1 flex items-center justify-center rounded-full bg-amber-700 text-white text-xs font-semibold ring-2 ring-sunken' /* palette-ok: needs-you count badge amber-700 fill with white text in both modes, as on Activity */
            }
            aria-hidden="true"
            data-testid="notification-bell-count"
          >
            {waiting > 99 ? '99+' : waiting}
          </span>
        )}
        {unreadCount > 0 && (
          // With the waiting count in the top right corner, the dot takes the top left one.
          <span
            className={`absolute top-1 ${waiting > 0 ? 'left-1' : 'right-1'} h-2 w-2 rounded-full bg-primary ring-2 ring-sunken`}
            aria-hidden="true"
            data-testid="notification-bell-dot"
          />
        )}
      </button>
      {open && (
        <Suspense fallback={null}>
          <NotificationPanel
            left={left}
            onClose={close}
            onNavigate={() => {
              setOpen(false);
              onNavigate?.();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
