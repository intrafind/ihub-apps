// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import RunStateBadge from '../../../shared/components/RunStateBadge';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { cancelScheduledTaskRun, sendHumanEvent } from '../../../api';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import {
  badgeStateOf,
  formatActivityTime,
  kindText,
  rowTitle,
  serverText,
  targetPath
} from '../activityFormat';

const SECONDARY =
  'inline-flex items-center justify-center gap-1.5 min-h-[2.25rem] rounded-md border border-gray-400 dark:border-gray-500 bg-surface px-3 py-1.5 text-sm font-medium text-fg-item hover:bg-surface-muted focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:opacity-50 focus-visible:ring-offset-bg'; // palette-ok: button border gray-400/500; border-line-control is gray-500/400 and no other token matches
const PRIMARY =
  'inline-flex items-center justify-center gap-1.5 min-h-[2.25rem] rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg';

const KIND_ICONS = { chat: 'chat', scheduled: 'calendar', workflow: 'workflow' };

/**
 * Send a row's stop where the server says it goes (`action.via`): the owner's
 * stop of the run, or the cancel of a scheduled task's run (a scheduled row's
 * id is its job's, which the run stop does not know).
 *
 * @param {Object} row
 * @param {Object|undefined} action - The row's `stop` action
 * @returns {Promise<Object>}
 */
function sendStop(row, action) {
  const via = action?.via;
  if (via?.type === 'task_run') return cancelScheduledTaskRun(via.taskId, via.taskRunId);
  return sendHumanEvent(via?.runId || row.runId, { kind: 'stop' });
}

/**
 * One row of the Notifications page: what kind of run, its title (a link to where
 * it is answered or followed), its state, why it needs the person and what
 * they can do, and the actions the server offers.
 *
 * The page never answers anything itself: the open action goes to the card in
 * the chat or task. Stop is the owner's stop of the run (`human-events`,
 * `stop`), or of a scheduled run the cancel of its task run, as the server's
 * `via` says; it asks first only when the run started other runs that a stop
 * also ends.
 *
 * @param {Object} props
 * @param {Object} props.row - One item of `GET /api/runs`
 * @param {Function} props.onRetry - Ask the server again
 * @param {Function} props.onStopped - Called with the run id once the stop was sent
 * @param {number} [props.now] - The current time (decides whether a date is shown)
 * @returns {JSX.Element}
 */
export default function ActivityRow({ row, onRetry, onStopped, now }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const title = rowTitle(t, row, i18n?.language);
  const path = targetPath(row.target);
  const kind = kindText(t, row);
  const reason = serverText(t, row.reason);
  const expected = serverText(t, row.expectedAction);
  const actions = Array.isArray(row.actions) ? row.actions : [];
  const language = i18n?.language;
  const lastActivity = formatActivityTime(row.lastActivityAt, language, now);
  const started = formatActivityTime(row.startedAt || row.createdAt, language, now);
  // The sub-agents of a chat answer that work now (`delegate`), listed under it.
  const subAgents = Array.isArray(row.subAgents) ? row.subAgents : [];
  const children = Math.max(
    Number.isInteger(row.childCount) ? row.childCount : 0,
    subAgents.length
  );

  async function stop() {
    setBusy(true);
    setError(null);
    try {
      await sendStop(
        row,
        actions.find(action => action.id === 'stop')
      );
      setConfirming(false);
      announce(t('activity.stopRequested', '{{title}} is being stopped.', { title }));
      onStopped?.(row.runId);
    } catch (err) {
      const message = apiErrorMessage(
        err,
        t,
        t('activity.stopFailed', 'The run could not be stopped. Try again.')
      );
      setError(message);
      // The page's one live region says it; the row and the dialog show it.
      announce(message);
    } finally {
      setBusy(false);
    }
  }

  // `stop` says its own failure on the row; this only keeps the promise handled.
  function stopNow() {
    stop().catch(err => console.warn('The stop could not be sent:', err?.message));
  }

  function onAction(action) {
    if (action.id === 'retry') {
      onRetry?.();
      return;
    }
    if (action.id === 'stop') {
      if (children > 0) setConfirming(true);
      else stopNow();
    }
  }

  const stateBadge = row.stopping ? (
    <span
      className="inline-flex items-center gap-1 text-xs font-medium text-fg-secondary"
      data-testid="activity-row-stopping"
    >
      <Icon name="stop-circle" size="xs" />
      {t('activity.stopping', 'Stopping…')}
    </span>
  ) : (
    <RunStateBadge
      state={badgeStateOf(row)}
      since={row.stalled ? lastActivity || undefined : undefined}
    />
  );

  return (
    <li
      className="py-4 first:pt-0 last:pb-0"
      data-testid="activity-row"
      data-run-id={row.runId}
      data-section={row.section}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-tertiary">
            <span className="inline-flex items-center gap-1">
              <Icon name={KIND_ICONS[row.kind] || 'chat'} size="xs" />
              {kind}
            </span>
            {stateBadge}
          </div>
          <h3 id={titleId} className="mt-1 text-base font-medium text-fg break-words">
            {path ? (
              <Link
                to={path}
                className={
                  'text-indigo-700 dark:text-indigo-300 underline-offset-2 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm' /* palette-ok: title link primary-700/300; text-primary-fg and text-link are primary-600/400 */
                }
              >
                {title}
              </Link>
            ) : (
              title
            )}
          </h3>
          {reason && (
            <p
              className="mt-1 text-sm text-fg-emphasis break-words"
              data-testid="activity-row-reason"
            >
              {reason}
            </p>
          )}
          {expected && (
            <p
              className="mt-1 text-sm text-fg-secondary break-words"
              data-testid="activity-row-expected"
            >
              <span className="font-medium">{t('activity.whatYouCanDo', 'What you can do:')}</span>{' '}
              {expected}
            </p>
          )}
          <p className="mt-1 text-xs text-fg-tertiary">
            {started && (
              <span>
                {t('activity.started', 'Started')}{' '}
                <time dateTime={row.startedAt || row.createdAt}>{started}</time>
              </span>
            )}
            {started && lastActivity && <span aria-hidden="true"> · </span>}
            {lastActivity && (
              <span>
                {t('activity.lastActivity', 'Last activity')}{' '}
                <time dateTime={row.lastActivityAt}>{lastActivity}</time>
              </span>
            )}
          </p>
          {subAgents.length > 0 && (
            <div className="mt-2" data-testid="activity-row-subagents">
              <p className="text-xs font-medium text-fg-secondary">
                {t('activity.subAgents', { count: subAgents.length })}
              </p>
              <ul className="mt-1 space-y-1 border-s border-line ps-3">
                {subAgents.map(child => (
                  <li
                    key={child.runId}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm"
                    data-testid="activity-row-subagent"
                  >
                    <Icon name="user-group" size="xs" className="shrink-0 text-fg-tertiary" />
                    <span className="min-w-0 break-words text-fg">{child.title}</span>
                    <RunStateBadge state={child.state === 'running' ? 'running' : child.state} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {error && !confirming && (
            <p
              className={
                'mt-2 text-sm text-red-700 dark:text-red-300' /* palette-ok: error text red-700/300; text-danger is red-600/400, text-danger-strong red-800/300 */
              }
              data-testid="activity-row-error"
            >
              {error}
            </p>
          )}
        </div>
        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2 sm:justify-end sm:shrink-0">
            {actions.map(action => {
              const label = serverText(t, action);
              if (action.id === 'open') {
                return path ? (
                  <Link
                    key={action.id}
                    to={path}
                    className={PRIMARY}
                    aria-describedby={titleId}
                    data-testid="activity-row-open"
                  >
                    {label}
                  </Link>
                ) : null;
              }
              return (
                <button
                  key={action.id}
                  type="button"
                  className={SECONDARY}
                  onClick={() => onAction(action)}
                  disabled={busy}
                  aria-describedby={titleId}
                  data-testid={`activity-row-${action.id}`}
                >
                  {action.id === 'stop' && <Icon name="stop-circle" size="sm" />}
                  {action.id === 'retry' && <Icon name="refresh" size="sm" />}
                  {children > 0 && action.id === 'stop'
                    ? t('activity.stopWithChildren', '{{label}}…', { label })
                    : label}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <ConfirmDialog
        isOpen={confirming}
        title={t('activity.stopConfirm.title', 'Stop "{{title}}" and the runs it started?', {
          title
        })}
        message={t(
          'activity.stopConfirm.message',
          'This also stops {{count}} runs it started. What they did so far stays.',
          { count: children }
        )}
        confirmLabel={t('activity.stopConfirm.confirm', 'Stop')}
        busy={busy}
        error={error}
        danger
        onConfirm={stopNow}
        onDeny={() => {
          setConfirming(false);
          setError(null);
        }}
      />
    </li>
  );
}
