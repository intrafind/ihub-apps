// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Icon from '../../../shared/components/Icon';
import { fetchScheduledTasksOfAgent } from '../../../api';
import { SCHEDULED_PATH, scheduledTaskPath } from '../../tasks/routes';

/**
 * The agent page's "Scheduled" tab: the viewer's scheduled tasks that run as
 * this agent, each with its schedule and how its last run ended.
 *
 * @param {Object} props
 * @param {string} props.agentId
 */
export default function AgentScheduledTasks({ agentId }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [state, setState] = useState({ loading: true, items: [], failed: false });

  // A failed load is said through the page's one live region.
  useEffect(() => {
    if (state.failed) announce(t('agents.scheduled.loadFailed'));
  }, [state.failed, announce, t]);

  useEffect(() => {
    let cancelled = false;
    fetchScheduledTasksOfAgent(agentId)
      .then(data => {
        if (!cancelled) setState({ loading: false, items: data?.items || [], failed: false });
      })
      .catch(() => !cancelled && setState({ loading: false, items: [], failed: true }));
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  if (state.loading) return <p className="text-sm text-fg-tertiary">{t('common.loading')}</p>;
  if (state.failed) {
    return <p className="text-sm text-danger">{t('agents.scheduled.loadFailed')}</p>;
  }
  if (state.items.length === 0) {
    return (
      <div className="text-sm text-fg-tertiary" data-testid="agent-scheduled-empty">
        <p>{t('agents.page.scheduledEmpty')}</p>
        <p className="mt-1">
          {t('agents.scheduled.howTo')}{' '}
          <Link to={SCHEDULED_PATH} className="text-primary-fg hover:underline">
            {t('agents.scheduled.openScheduled')}
          </Link>
        </p>
      </div>
    );
  }
  return (
    <ul className="space-y-3" data-testid="agent-scheduled-list">
      {state.items.map(task => (
        <li key={task.id} className="rounded-card border border-line bg-surface p-4">
          <Link
            to={scheduledTaskPath(task.id)}
            className="font-medium text-fg hover:text-primary-fg hover:underline"
          >
            {task.name}
          </Link>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
            <span className="inline-flex items-center gap-1">
              <Icon name="calendar" size="xs" />
              {task.scheduleDescription}
            </span>
            {task.status !== 'active' && (
              <span>{t(`scheduledTasks.status.${task.status}`, task.status)}</span>
            )}
            {task.lastRun?.agentEnd?.endState ? (
              <span>
                {t('agents.scheduled.lastRun', {
                  state: t(`agents.endState.${task.lastRun.agentEnd.endState}`)
                })}
              </span>
            ) : task.lastRun?.status ? (
              <span>
                {t('agents.scheduled.lastRun', {
                  state: t(`scheduledTasks.runStatus.${task.lastRun.status}`, task.lastRun.status)
                })}
              </span>
            ) : (
              !task.lastRun && <span>{t('agents.scheduled.notRunYet')}</span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
