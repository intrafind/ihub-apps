// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import AppCard from '../../../shared/components/AppCard';
import Icon from '../../../shared/components/Icon';
import { formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';
import { agentPath } from '../../agents/utils/agentRoutes';

const MARK = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium';

/**
 * The card of an agent: the shared app card with its goal, whom it runs as,
 * when it last worked and what it left open. The whole card opens the agent.
 *
 * @param {Object} props
 * @param {Object} props.agent - From `/api/agents`.
 * @param {() => void} [props.onOpen] - Called when the agent is opened.
 * @param {boolean} [props.isFavorite=false]
 * @param {(event: Event, id: string) => void} [props.onToggleFavorite]
 * @param {boolean} [props.showKind=false] - Says "Agent", for a list that also holds workflows.
 */
export default function AgentCard({
  agent,
  onOpen,
  isFavorite = false,
  onToggleFavorite,
  showKind = false
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const activity = agent.activity || {};
  const sharedWith = agent.shares?.length || 0;

  const facts = [
    showKind && t('agentsAndWorkflows.kind.agent', 'Agent'),
    ['provided', 'chatAccess'].includes(agent.access) && t('agents.provided.label'),
    agent.access === 'use' &&
      agent.owner?.name &&
      t('agents.sharing.sharedBy', { name: agent.owner.name }),
    agent.access === 'chatAccess'
      ? t('agents.identity.scheduledRunsAsItself')
      : t('agents.runsAsYou'),
    sharedWith > 0 && t('agents.sharing.sharedWithCount', { count: sharedWith }),
    activity.lastActivityAt
      ? t('agents.list.lastActivity', { when: formatRelative(activity.lastActivityAt, language) })
      : t('agents.list.noActivity'),
    activity.openItems > 0 && t('agents.list.openItems', { count: activity.openItems })
  ].filter(Boolean);

  return (
    <div data-testid="agent-card" data-agent-id={agent.id} className="h-full">
      <AppCard
        app={{
          id: agent.id,
          name: agent.name,
          description: agent.goal,
          icon: agent.icon || 'cpu-chip',
          color: agent.color
        }}
        to={agentPath(agent.id)}
        onSelect={onOpen}
        isFavorite={isFavorite}
        onToggleFavorite={onToggleFavorite}
        className="h-full"
        kindLabel={
          <>
            <span
              title={
                activity.lastActivityAt
                  ? formatDateTime(activity.lastActivityAt, language)
                  : undefined
              }
            >
              {facts.join(' · ')}
            </span>
            {(agent.paused || agent.suspended || activity.needsYou > 0) && (
              <span className="mt-2 flex flex-wrap gap-1">
                {agent.paused && (
                  <span
                    className={`${MARK} bg-warning-subtle text-warning`}
                    data-testid="agent-paused-badge"
                  >
                    <Icon name="pause" size="xs" />
                    {t('agents.paused.badge')}
                  </span>
                )}
                {agent.suspended && !agent.paused && (
                  <span className={`${MARK} bg-subtle text-fg-tertiary`}>
                    <Icon name="pause" size="xs" />
                    {t('agents.sharing.suspendedShort')}
                  </span>
                )}
                {activity.needsYou > 0 && (
                  <span className={`${MARK} bg-warning-subtle text-warning`}>
                    <Icon name="exclamation-circle" size="xs" />
                    {t('agents.list.needsYou', { count: activity.needsYou })}
                  </span>
                )}
              </span>
            )}
          </>
        }
      />
    </div>
  );
}
