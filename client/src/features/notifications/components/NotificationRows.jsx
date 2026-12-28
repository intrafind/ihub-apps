// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ActionMenu from '../../../shared/components/ActionMenu';
import {
  formatActivityTime,
  kindText,
  rowTitle,
  serverText,
  targetPath
} from '../../activity/activityFormat';
import { askingWorkflow } from '../../activity/hooks/useGroupApprovals';
import { getLocalizedContent } from '../../../utils/localizeContent';
import {
  NOTIFICATIONS_PATH,
  TONE_CLASSES,
  isExternal,
  kindLook,
  localized,
  mutableSource,
  notificationTitle,
  openLabel,
  shortTime
} from '../notificationFormat';
import { markRead, markUnread, mute, remove } from '../hooks/useNotifications';

const ACTION =
  'inline-flex items-center min-h-[2rem] rounded-md px-3 text-sm font-semibold focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';
const ACTION_SECONDARY = `${ACTION} bg-sunken text-fg hover:bg-sunken-hover`;
const ACTION_PRIMARY = `${ACTION} bg-primary text-white hover:bg-primary-hover`;
const TITLE_LINK =
  'text-fg hover:underline underline-offset-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm';

/** The square with the kind's icon. */
function KindIcon({ icon, tone }) {
  return (
    <span
      className={`flex h-8 w-8 flex-none items-center justify-center rounded-lg ${TONE_CLASSES[tone] || TONE_CLASSES.neutral}`}
      aria-hidden="true"
    >
      <Icon name={icon} size="sm" />
    </span>
  );
}

/**
 * The menu items that choose what a task, chat or project still sends.
 *
 * @param {Function} t
 * @param {{type: string, id: string}} source
 * @param {string|undefined} mode - The current mute, none for "everything"
 */
function muteItems(t, source, mode) {
  const current = mode || 'all';
  const nouns = {
    task: t('notifications.mute.fromTask', 'from this task'),
    chat: t('notifications.mute.fromChat', 'from this chat'),
    project: t('notifications.mute.fromProject', 'from this project')
  };
  const from = nouns[source.type];
  const options = [
    { mode: 'all', label: t('notifications.mute.all', 'Tell me everything {{from}}', { from }) }
  ];
  if (source.type === 'task') {
    options.push({
      mode: 'failures',
      label: t('notifications.mute.failures', 'Only failures {{from}}', { from })
    });
  }
  options.push({
    mode: 'never',
    label: t('notifications.mute.never', 'Nothing {{from}}', { from })
  });
  return options.map(option => ({
    id: `mute-${option.mode}`,
    label: option.label,
    checked: current === option.mode,
    onSelect: () => mute(source, option.mode).catch(() => null)
  }));
}

/**
 * One notification: its kind's icon, title (a link to what it is about),
 * time, an unread dot, the open button and a menu (read/unread, remove, what
 * the source still sends).
 *
 * @param {Object} props
 * @param {Object} props.item - One item of `GET /api/notifications`
 * @param {Object<string,string>} props.mutes - `type:id` → mode
 * @param {(item: Object) => void} [props.onOpen] - Called when the person opens it
 * @param {number} [props.now]
 */
export function NotificationRow({ item, mutes, onOpen, now }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const { icon, tone } = kindLook(item.kind);
  const title = notificationTitle(t, item);
  const action = openLabel(t, item);
  const source = mutableSource(item);
  const open = () => {
    if (!item.read) markRead([item.id]).catch(() => null);
    onOpen?.(item);
  };
  const menu = [
    item.read
      ? {
          id: 'unread',
          label: t('notifications.markUnread', 'Mark as unread'),
          icon: 'eye-slash',
          onSelect: () => markUnread(item.id).catch(() => null)
        }
      : {
          id: 'read',
          label: t('notifications.markRead', 'Mark as read'),
          icon: 'check',
          onSelect: () => markRead([item.id]).catch(() => null)
        },
    ...(source ? muteItems(t, source, mutes?.[`${source.type}:${source.id}`]) : []),
    {
      id: 'remove',
      label: t('notifications.remove', 'Remove'),
      icon: 'trash',
      danger: true,
      onSelect: () => remove(item.id).catch(() => null)
    }
  ];

  return (
    <li
      className="flex gap-3 px-4 py-2.5 border-t border-line first:border-t-0"
      data-testid="notification-row"
      data-kind={item.kind}
      data-read={item.read ? 'true' : 'false'}
    >
      <KindIcon icon={icon} tone={tone} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span
            id={titleId}
            className={`min-w-0 flex-1 break-words text-sm ${item.read ? 'font-normal' : 'font-semibold'}`}
          >
            {item.link ? (
              <Link to={item.link} onClick={open} className={TITLE_LINK}>
                {title}
              </Link>
            ) : (
              title
            )}
            {!item.read && <span className="sr-only">{t('notifications.unread', 'Unread')}</span>}
          </span>
          <time dateTime={item.createdAt} className="flex-none text-xs text-fg-tertiary">
            {shortTime(t, item.createdAt, i18n?.language, now)}
          </time>
          <span
            className={`h-2 w-2 flex-none rounded-full ${item.read ? 'bg-transparent' : 'bg-primary'}`}
            aria-hidden="true"
            data-testid="notification-unread-dot"
          />
        </div>
        {item.modelText && (
          <p className="mt-0.5 text-sm italic text-fg-secondary break-words line-clamp-3">
            {item.modelText}
          </p>
        )}
        <div className="mt-2 flex items-center gap-1.5">
          {action && (
            <Link
              to={item.link}
              onClick={open}
              className={ACTION_SECONDARY}
              aria-describedby={titleId}
            >
              {action}
            </Link>
          )}
          <ActionMenu
            label={t('notifications.moreFor', 'More actions for {{title}}', { title })}
            items={menu}
            align="start"
            testId="notification-menu"
            buttonClassName="h-8 w-8 inline-flex items-center justify-center rounded-md text-fg-tertiary hover:bg-sunken-hover"
          />
        </div>
      </div>
    </li>
  );
}

/**
 * One row of "Waiting for you": a run of the person's that needs the
 * person, with the server's reason and its open action.
 *
 * @param {Object} props
 * @param {Object} props.row - One `needs_you` item of `GET /api/runs`
 * @param {(row: Object) => void} [props.onOpen]
 * @param {number} [props.now]
 */
export function WaitingRow({ row, onOpen, now }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const path = targetPath(row.target);
  const title = rowTitle(t, row, i18n?.language);
  const reason = serverText(t, row.reason);
  const openAction = (Array.isArray(row.actions) ? row.actions : []).find(a => a.id === 'open');
  const since = formatActivityTime(row.lastActivityAt || row.createdAt, i18n?.language, now);
  return (
    <li
      className={
        'flex gap-3 px-4 py-2.5 bg-amber-50 dark:bg-amber-900/20 border-t border-amber-200 dark:border-amber-800 first:border-t-0' /* palette-ok: waiting-for-you rows amber like the needs-you badge */
      }
      data-testid="notification-waiting-row"
    >
      <KindIcon icon="hand-raised" tone="waiting" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span id={titleId} className="min-w-0 flex-1 break-words text-sm font-semibold">
            {path ? (
              <Link to={path} onClick={() => onOpen?.(row)} className={TITLE_LINK}>
                {title}
              </Link>
            ) : (
              title
            )}
          </span>
          {since && (
            <time
              dateTime={row.lastActivityAt || row.createdAt}
              className="flex-none text-xs text-fg-tertiary"
            >
              {since}
            </time>
          )}
        </div>
        {reason && <p className="mt-0.5 text-sm text-fg-secondary break-words">{reason}</p>}
        {path && (
          <div className="mt-2">
            <Link
              to={path}
              onClick={() => onOpen?.(row)}
              className={ACTION_PRIMARY}
              aria-describedby={titleId}
            >
              {openAction ? serverText(t, openAction) : t('notifications.open.default', 'Open')}
            </Link>
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * One question a workflow asks a group of the person: the question, the
 * workflow, and the way to the Notifications page, where it is answered (the person
 * may not open the run).
 *
 * @param {Object} props
 * @param {Object} props.interaction - One item of the approvals queue
 * @param {() => void} [props.onOpen]
 * @param {number} [props.now]
 */
export function GroupQuestionRow({ interaction, onOpen, now }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const language = i18n?.language;
  const message = getLocalizedContent(interaction.prompt?.message, language);
  const title = getLocalizedContent(interaction.prompt?.title, language) || message;
  const workflow = askingWorkflow(interaction, language);
  const since = formatActivityTime(interaction.createdAt, language, now);
  return (
    <li
      className={
        'flex gap-3 px-4 py-2.5 bg-amber-50 dark:bg-amber-900/20 border-t border-amber-200 dark:border-amber-800 first:border-t-0' /* palette-ok: waiting-for-you rows amber like the needs-you badge */
      }
      data-testid="notification-group-question"
    >
      <KindIcon icon="user-group" tone="waiting" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span id={titleId} className="min-w-0 flex-1 break-words text-sm font-semibold">
            <Link to={NOTIFICATIONS_PATH} onClick={onOpen} className={TITLE_LINK}>
              {title}
            </Link>
          </span>
          {since && (
            <time dateTime={interaction.createdAt} className="flex-none text-xs text-fg-tertiary">
              {since}
            </time>
          )}
        </div>
        {message && message !== title && (
          <p className="mt-0.5 text-sm text-fg-secondary break-words line-clamp-3">{message}</p>
        )}
        {workflow && (
          <p className="mt-0.5 text-xs text-fg-secondary break-words">
            {t('activity.approvalWorkflow', 'Workflow: {{name}}', { name: workflow })}
          </p>
        )}
        <div className="mt-2">
          <Link
            to={NOTIFICATIONS_PATH}
            onClick={onOpen}
            className={ACTION_PRIMARY}
            aria-describedby={titleId}
          >
            {t('notifications.answer', 'Answer')}
          </Link>
        </div>
      </div>
    </li>
  );
}

const RUNNING_ICONS = { chat: 'chat', scheduled: 'calendar', workflow: 'workflow' };

/**
 * One row of "Running": what runs now, on one line, with a link to it. It is
 * stopped on the Notifications page.
 *
 * @param {Object} props
 * @param {Object} props.row - One `running` item of `GET /api/runs`
 * @param {(row: Object) => void} [props.onOpen]
 */
export function RunningRow({ row, onOpen }) {
  const { t, i18n } = useTranslation();
  const path = targetPath(row.target);
  const title = rowTitle(t, row, i18n?.language);
  return (
    <li
      className="flex items-center gap-3 px-4 py-2 border-t border-line first:border-t-0"
      data-testid="notification-running-row"
    >
      <KindIcon icon={RUNNING_ICONS[row.kind] || 'chat'} tone="neutral" />
      <span className="min-w-0 flex-1 truncate text-sm">
        {path ? (
          <Link to={path} onClick={() => onOpen?.(row)} className={TITLE_LINK}>
            {title}
          </Link>
        ) : (
          title
        )}
      </span>
      <span className="flex-none text-xs text-fg-tertiary">
        {row.stopping ? t('activity.stopping', 'Stopping…') : kindText(t, row)}
      </span>
    </li>
  );
}

/**
 * One announcement in the list: its title and text, a tag when it comes from
 * iFinder, its link. Reading the list marks it read; the menu hides it.
 *
 * @param {Object} props
 * @param {Object} props.item - One item of `GET /api/announcements`
 * @param {(item: Object) => void} props.onHide
 */
export function AnnouncementRow({ item, onHide }) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const title = localized(item.title, language);
  const text = localized(item.text, language);
  const maintenance = item.level === 'maintenance';
  const label = item.link?.label ? localized(item.link.label, language) : null;
  return (
    <li
      className="flex gap-3 px-4 py-2.5 border-t border-line first:border-t-0"
      data-testid="announcement-row"
      data-source={item.source}
    >
      <KindIcon
        icon={maintenance ? 'wrench' : 'megaphone'}
        tone={maintenance ? 'maintenance' : 'success'}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className={`min-w-0 flex-1 break-words text-sm ${item.read ? 'font-normal' : 'font-semibold'}`}
          >
            {title || text}
          </span>
          {item.source === 'ifinder' && (
            <span className="flex-none rounded bg-sunken-hover px-1.5 py-0.5 text-xs font-semibold text-fg-secondary">
              {t('notifications.fromIFinder', 'iFinder')}
            </span>
          )}
        </div>
        {title && text && (
          <p className="mt-0.5 text-sm text-fg-secondary break-words whitespace-pre-line">{text}</p>
        )}
        <div className="mt-2 flex items-center gap-1.5">
          {item.link?.url &&
            (isExternal(item.link.url) ? (
              <a
                href={item.link.url}
                target="_blank"
                rel="noopener noreferrer"
                className={ACTION_SECONDARY}
              >
                {label || t('notifications.learnMore', 'Learn more')}
                <Icon name="external-link" size="xs" className="ms-1" />
              </a>
            ) : (
              <Link to={item.link.url} className={ACTION_SECONDARY}>
                {label || t('notifications.learnMore', 'Learn more')}
              </Link>
            ))}
          <button type="button" onClick={() => onHide(item)} className={ACTION_SECONDARY}>
            {t('notifications.hide', 'Hide')}
          </button>
        </div>
      </div>
    </li>
  );
}
