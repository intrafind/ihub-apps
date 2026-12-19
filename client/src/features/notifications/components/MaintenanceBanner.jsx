// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Icon from '../../../shared/components/Icon';
import { isExternal, localized } from '../notificationFormat';
import { hideAnnouncementFor, useNotifications } from '../hooks/useNotifications';

const LINK =
  'font-semibold underline underline-offset-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm';

/**
 * The banner above the page for a maintenance announcement: one at a time,
 * the one that starts first, until the person hides it or it ends. Info
 * announcements only show in the notifications list.
 *
 * @returns {JSX.Element|null}
 */
export default function MaintenanceBanner() {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const { announcements } = useNotifications({ language });
  // The banner says itself when hiding failed: the toasts are not on every page.
  const [hideFailed, setHideFailed] = useState(false);
  const announce = useAnnounce();
  // The clock, once a minute: a banner goes when its announcement ends.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const item = announcements
    .filter(
      entry =>
        entry.level === 'maintenance' &&
        !entry.hidden &&
        !(entry.endsAt && Date.parse(entry.endsAt) <= now)
    )
    .reduce(
      (first, entry) =>
        !first || Date.parse(entry.startsAt) < Date.parse(first.startsAt) ? entry : first,
      null
    );
  if (!item) return null;
  const title = localized(item.title, language);
  const text = localized(item.text, language);
  const label = item.link?.label ? localized(item.link.label, language) : null;
  return (
    <div
      role="region"
      aria-label={t('notifications.banner.label', 'Maintenance announcement')}
      className="mx-4 mt-4 sm:mx-6 flex items-start gap-3 rounded-lg border border-warning bg-warning-subtle px-3.5 py-3 text-sm text-fg"
      data-testid="maintenance-banner"
    >
      <Icon name="wrench" size="md" className="mt-0.5 flex-none text-warning" />
      <div className="min-w-0 flex-1 leading-relaxed">
        {title && <strong className="font-semibold">{title} </strong>}
        <span className="whitespace-pre-line">{text}</span>
        {item.link?.url && (
          <>
            {' '}
            {isExternal(item.link.url) ? (
              <a href={item.link.url} target="_blank" rel="noopener noreferrer" className={LINK}>
                {label || t('notifications.learnMore', 'Learn more')}
              </a>
            ) : (
              <Link to={item.link.url} className={LINK}>
                {label || t('notifications.learnMore', 'Learn more')}
              </Link>
            )}
          </>
        )}
        {hideFailed && (
          <span className="block mt-1 font-semibold" data-testid="maintenance-banner-failed">
            {t(
              'notifications.banner.hideFailed',
              'The announcement could not be hidden. Please try again.'
            )}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={() => {
          setHideFailed(false);
          hideAnnouncementFor(item.id).catch(() => {
            setHideFailed(true);
            announce(
              t(
                'notifications.banner.hideFailed',
                'The announcement could not be hidden. Please try again.'
              )
            );
          });
        }}
        aria-label={t('notifications.banner.hide', 'Hide this announcement')}
        className="min-h-[2rem] flex-none rounded-md px-2 font-semibold text-fg-secondary hover:bg-sunken-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        {t('notifications.hide', 'Hide')}
      </button>
    </div>
  );
}
