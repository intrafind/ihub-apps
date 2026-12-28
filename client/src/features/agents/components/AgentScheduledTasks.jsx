// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Icon from '../../../shared/components/Icon';
import { fetchScheduledTasksOfAgent } from '../../../api';
import { newAgentTaskPath, scheduledTaskPath } from '../../tasks/routes';
import {
  useCanCreateScheduledTasks,
  useScheduledTasksAvailable
} from '../../tasks/hooks/useScheduledTasks';
import { canScheduleAgent, useViewerIsAdmin } from '../../tasks/hooks/useSchedulableAgents';

/**
 * The agent page's "Scheduled" tab: schedule the agent, and the viewer's
 * schedules of it, each with when it runs and how its last run ended.
 *
 * @param {Object} props
 * @param {Object} props.agent - As the agents API returns it.
 */
export default function AgentScheduledTasks({ agent }) {
  const { t } = useTranslation();
  const agentId = agent.id;
  const isAdmin = useViewerIsAdmin();
  const available = useScheduledTasksAvailable();
  const canCreate = useCanCreateScheduledTasks();
  const offered = available && canCreate && canScheduleAgent(agent, isAdmin);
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
  const scheduleLink = offered && (
    <Link
      to={newAgentTaskPath(agentId)}
      data-testid="schedule-agent"
      className="inline-flex items-center gap-2 rounded-lg border border-button-secondary-border bg-button-secondary px-3 py-2 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover"
    >
      <Icon name="calendar" size="sm" />
      {t('agents.scheduled.schedule')}
    </Link>
  );
  if (state.items.length === 0) {
    return (
      <div className="text-sm text-fg-tertiary" data-testid="agent-scheduled-empty">
        <p>{t('agents.page.scheduledEmpty')}</p>
        {agent.mode === 'fixed' && <p className="mt-1">{t('agents.scheduled.fixed')}</p>}
        {scheduleLink && (
          <>
            <p className="mt-1 mb-3">{t('agents.scheduled.howTo')}</p>
            {scheduleLink}
          </>
        )}
      </div>
    );
  }
  return (
    <>
      {scheduleLink && <div className="mb-3 flex justify-end">{scheduleLink}</div>}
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
    </>
  );
}
