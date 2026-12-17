// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/** Chips shown before the rest fold behind "N sub-agents · Show all". */
export const BACKGROUND_SUB_AGENT_MAX_ROWS = 2;

/** Whole minutes since `startedAt`, at least 0; null when it cannot be read. */
export function minutesSince(startedAt, now = Date.now()) {
  const started = Date.parse(startedAt || '');
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.floor((now - started) / 60_000));
}

/**
 * One sub-agent in the background: its task, how long it has worked, and Stop
 * for the chat's owner (`actions` of the server's list).
 */
function BackgroundChip({ item, onStop, t }) {
  const [busy, setBusy] = useState(false);
  const title = item.title || t('chat.subAgent.untitled', 'Sub-agent');
  const minutes = minutesSince(item.startedAt);
  const mayStop = Array.isArray(item.actions) && item.actions.includes('cancel');
  return (
    <li data-testid="background-sub-agent-chip" className="min-w-0">
      <div className="flex min-w-0 items-center gap-1 rounded-md bg-primary-subtle px-2 py-1 text-xs text-fg">
        <Icon name="users" size="xs" aria-hidden="true" className="flex-none" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">
            {t('chat.subAgent.backgroundChip', 'Sub-agent: {{title}}', { title })}
          </span>
          {minutes !== null && (
            <span className="text-fg-tertiary">
              {' · '}
              {t('chat.subAgent.backgroundRunning', {
                count: minutes,
                defaultValue: 'running {{count}} min'
              })}
            </span>
          )}
        </span>
        {mayStop && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onStop?.(item);
              } finally {
                setBusy(false);
              }
            }}
            aria-label={t('chat.subAgent.stopNamed', 'Stop sub-agent {{title}}', { title })}
            className="inline-flex min-h-6 flex-none items-center rounded px-1.5 font-medium text-fg-secondary hover:bg-control-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
          >
            {t('chat.subAgent.stop', 'Stop')}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * BackgroundSubAgentStrip — the sub-agents that work in the background in a
 * chat, above the composer. Their reports come back to the chat by themselves.
 *
 * @param {Object} props
 * @param {Array<{runId: string, title: string, startedAt: string, actions?: string[]}>} props.items
 * @param {(item: Object) => Promise<unknown>} [props.onStop]
 * @param {string} [props.className]
 * @returns {JSX.Element|null}
 */
export default function BackgroundSubAgentStrip({ items, onStop, className = '' }) {
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const list = Array.isArray(items) ? items.filter(item => item?.runId) : [];
  if (list.length === 0) return null;
  const foldable = list.length > BACKGROUND_SUB_AGENT_MAX_ROWS;
  const shown = foldable && !open ? list.slice(0, BACKGROUND_SUB_AGENT_MAX_ROWS) : list;
  return (
    <div className={`mx-2 mt-2 min-w-0 ${className}`} data-testid="background-sub-agent-strip">
      <ul
        id={listId}
        aria-label={t('chat.subAgent.backgroundList', 'Sub-agents working in the background')}
        className="flex flex-col gap-1"
      >
        {shown.map(item => (
          <BackgroundChip key={item.runId} item={item} onStop={onStop} t={t} />
        ))}
      </ul>
      {foldable && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(value => !value)}
          className="mt-1 inline-flex min-h-6 items-center rounded px-1 text-xs font-medium text-link hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        >
          {open
            ? t('chat.followUp.showLess', 'Show less')
            : t('chat.subAgent.backgroundShowAll', '{{count}} sub-agents · Show all', {
                count: list.length
              })}
        </button>
      )}
    </div>
  );
}
