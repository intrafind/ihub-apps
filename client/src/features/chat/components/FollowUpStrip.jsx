// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { followUpExactTime, followUpWhen } from '../utils/followUpFormat';

/** Chips shown before the rest fold behind "N follow-ups · Show all". */
export const FOLLOW_UP_MAX_ROWS = 2;

/**
 * One follow-up: a chip with its due time that opens a panel (not a dialog)
 * with the exact time, the prompt iHub wrote for itself, and what cancels it.
 * The cancel button is there only when the server offers `cancel` (the chat's
 * owner, while it waits).
 */
function FollowUpChip({ item, onCancel, t, language }) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const when = followUpWhen(t, item.dueAt, language);
  const mayCancel = Array.isArray(item.actions) && item.actions.includes('cancel');
  const cancelsOnMessage = Array.isArray(item.cancelOn) && item.cancelOn.includes('user_message');

  return (
    <li data-testid="follow-up-chip" className="min-w-0">
      <div className="flex min-w-0 items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-xs text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-100">
        <Icon name="clock" size="xs" aria-hidden="true" className="flex-none" />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(value => !value)}
          className="min-w-0 flex-1 truncate rounded text-left font-medium focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          {t('chat.followUp.chip', 'Follow-up {{when}}', { when })}
        </button>
        {mayCancel && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onCancel?.(item);
              } finally {
                setBusy(false);
              }
            }}
            aria-label={t('chat.followUp.cancelNamed', 'Cancel follow-up {{when}}', { when })}
            title={t('chat.followUp.cancelNamed', 'Cancel follow-up {{when}}', { when })}
            className="inline-flex h-6 w-6 flex-none items-center justify-center rounded text-indigo-800 hover:bg-white focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 dark:text-indigo-200 dark:hover:bg-gray-800"
          >
            <Icon name="x" size="xs" />
          </button>
        )}
      </div>
      {open && (
        <div
          id={panelId}
          data-testid="follow-up-panel"
          className="mt-1 rounded-md border border-gray-200 bg-white p-2 text-xs text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
        >
          <p className="font-medium">{followUpExactTime(item.dueAt, language)}</p>
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {t('chat.followUp.writtenBy', 'Written by $t(product.nameShort)')}
          </p>
          {/* The prompt as stored, as text: never markup. */}
          <p
            data-testid="follow-up-prompt"
            className="mt-1 whitespace-pre-wrap break-words rounded bg-gray-50 p-2 dark:bg-gray-800"
          >
            {item.text}
          </p>
          {cancelsOnMessage && (
            <p className="mt-2 text-gray-600 dark:text-gray-400">
              {t('chat.followUp.cancelsOnMessage', 'Cancels if you write first')}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * FollowUpStrip — the follow-ups that wait in a chat, above the composer.
 * After {@link FOLLOW_UP_MAX_ROWS} chips the rest fold behind a disclosure.
 *
 * @param {Object} props
 * @param {Array<{id: string, dueAt: string, text: string, cancelOn?: string[], actions?: string[]}>} props.items
 * @param {(item: Object) => Promise<unknown>} [props.onCancel]
 * @param {string} [props.className]
 * @returns {JSX.Element|null}
 */
export default function FollowUpStrip({ items, onCancel, className = '' }) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const list = Array.isArray(items) ? items.filter(item => item?.id) : [];
  if (list.length === 0) return null;
  const foldable = list.length > FOLLOW_UP_MAX_ROWS;
  const shown = foldable && !open ? list.slice(0, FOLLOW_UP_MAX_ROWS) : list;
  return (
    <div className={`mx-2 mt-2 min-w-0 ${className}`} data-testid="follow-up-strip">
      <ul
        id={listId}
        aria-label={t('chat.followUp.listLabel', 'Follow-ups in this chat')}
        className="flex flex-col gap-1"
      >
        {shown.map(item => (
          <FollowUpChip
            key={item.id}
            item={item}
            onCancel={onCancel}
            t={t}
            language={i18n.language}
          />
        ))}
      </ul>
      {foldable && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(value => !value)}
          className="mt-1 inline-flex min-h-6 items-center rounded px-1 text-xs font-medium text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300"
        >
          {open
            ? t('chat.followUp.showLess', 'Show less')
            : t('chat.followUp.showAll', '{{count}} follow-ups · Show all', { count: list.length })}
        </button>
      )}
    </div>
  );
}
