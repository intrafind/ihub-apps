// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { fetchAgents } from '../../../api';
import { errorMessage, formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';
import AgentAvatar from '../components/AgentAvatar';
import { NEW_AGENT_PATH, agentPath } from '../utils/agentRoutes';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { newAgentFromTemplatePath, offeredTemplates } from '../utils/agentTemplates';

/**
 * `/agents` — the viewer's agents: what each is for, that it runs as them,
 * when it last worked and what it left open (feature `agents`). Agents other
 * people shared with the viewer follow under "Shared with you", each with
 * who shared it.
 */
export default function AgentsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [agents, setAgents] = useState([]);
  const [limit, setLimit] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const announce = useAnnounce();
  const features = useFeatureFlags();
  const templates = offeredTemplates(id => features.isEnabled(id, false));

  // A failed load is said through the page's one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetchAgents();
      setAgents(result.items);
      setLimit(result.limits.maxAgentsPerUser);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('agents.list.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  // Someone who only reads the chats of an agent's own identity finds it with the provided ones.
  const isProvided = agent => agent.access === 'provided' || agent.access === 'chatAccess';
  const own = agents.filter(agent => agent.access !== 'use' && !isProvided(agent));
  const shared = agents.filter(agent => agent.access === 'use');
  const provided = agents.filter(isProvided);
  const atLimit = limit > 0 && own.length >= limit;

  const card = agent => {
    const activity = agent.activity || {};
    const sharedWith = agent.shares?.length || 0;
    return (
      <li
        key={agent.id}
        className="relative bg-surface/60 border border-line rounded-xl p-4 flex gap-3 hover:border-primary-fg/40 focus-within:ring-2 focus-within:ring-focus"
      >
        <AgentAvatar agent={agent} />
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-fg break-words">
            <Link
              to={agentPath(agent.id)}
              className="focus:outline-hidden after:absolute after:inset-0 after:rounded-xl"
            >
              {agent.name}
            </Link>
          </h3>
          <p className="mt-1 text-sm text-fg-tertiary line-clamp-2 break-words">{agent.goal}</p>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-tertiary">
            {agent.access === 'use' && agent.owner?.name && (
              <>
                <span>{t('agents.sharing.sharedBy', { name: agent.owner.name })}</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            {isProvided(agent) && (
              <>
                <span className="inline-flex items-center gap-1 font-medium text-fg-secondary">
                  <Icon name="shield-check" size="xs" />
                  {t('agents.provided.label')}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>
              {agent.access === 'chatAccess'
                ? t('agents.identity.scheduledRunsAsItself')
                : t('agents.runsAsYou')}
            </span>
            {sharedWith > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Icon name="user-group" size="xs" />
                  {t('agents.sharing.sharedWithCount', { count: sharedWith })}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            {activity.lastActivityAt ? (
              <span title={formatDateTime(activity.lastActivityAt, language)}>
                {t('agents.list.lastActivity', {
                  when: formatRelative(activity.lastActivityAt, language)
                })}
              </span>
            ) : (
              <span>{t('agents.list.noActivity')}</span>
            )}
            {activity.openItems > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{t('agents.list.openItems', { count: activity.openItems })}</span>
              </>
            )}
          </p>
          {agent.paused && (
            <p
              className="mt-2 inline-flex items-center gap-1 rounded-full bg-warning-subtle text-warning px-2 py-0.5 text-xs font-medium"
              data-testid="agent-paused-badge"
            >
              <Icon name="pause" size="xs" />
              {t('agents.paused.badge')}
            </p>
          )}
          {agent.suspended && !agent.paused && (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-subtle text-fg-tertiary px-2 py-0.5 text-xs font-medium">
              <Icon name="pause" size="xs" />
              {t('agents.sharing.suspendedShort')}
            </p>
          )}
          {activity.needsYou > 0 && (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-warning-subtle text-warning px-2 py-0.5 text-xs font-medium">
              <Icon name="exclamation-circle" size="xs" />
              {t('agents.list.needsYou', { count: activity.needsYou })}
            </p>
          )}
        </div>
      </li>
    );
  };

  const newButton = className => (
    <Link
      to={NEW_AGENT_PATH}
      aria-disabled={atLimit || undefined}
      onClick={e => atLimit && e.preventDefault()}
      title={atLimit ? t('agents.list.limitReached', { limit }) : undefined}
      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white ${
        atLimit ? 'bg-primary/40 cursor-not-allowed' : 'bg-primary hover:bg-primary-hover'
      } ${className || ''}`}
    >
      <Icon name="plus" size="sm" />
      {t('agents.list.new')}
    </Link>
  );

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-5xl mx-auto">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-fg">{t('agents.list.title')}</h1>
            <p className="mt-1 text-sm text-fg-tertiary">{t('agents.list.subtitle')}</p>
          </div>
          {!loading && !error && agents.length > 0 && newButton()}
        </div>

        {atLimit && (
          <p className="mt-4 text-sm text-warning">{t('agents.list.limitReached', { limit })}</p>
        )}

        {error && (
          <div className="mt-6 rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong flex flex-wrap items-center gap-3">
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={load}
              className="underline font-medium hover:no-underline"
            >
              {t('common.retry')}
            </button>
          </div>
        )}

        {loading ? (
          <p className="mt-10 text-sm text-fg-muted">{t('agents.list.loading')}</p>
        ) : !error && agents.length === 0 ? (
          <div className="mt-10 rounded-xl border border-dashed border-line p-10 text-center">
            <Icon name="cpu-chip" size="xl" className="mx-auto text-fg-muted" />
            <h2 className="mt-3 text-base font-semibold text-fg">{t('agents.list.emptyTitle')}</h2>
            <p className="mt-1 text-sm text-fg-tertiary max-w-xl mx-auto">
              {t('agents.list.emptyText')}
            </p>
            {newButton('mt-4')}
            {!atLimit &&
              templates.map(template => (
                <p key={template.id} className="mt-3 text-sm">
                  <Link
                    to={newAgentFromTemplatePath(template.id)}
                    className="text-primary-fg underline hover:no-underline"
                  >
                    {t('agents.templates.startFrom', {
                      name: t(`agents.templates.${template.id}.name`)
                    })}
                  </Link>
                </p>
              ))}
          </div>
        ) : (
          <>
            {own.length > 0 && (
              <section aria-labelledby="agents-own-heading">
                <h2 id="agents-own-heading" className="sr-only">
                  {t('agents.list.yourAgents')}
                </h2>
                <ul className="mt-6 grid gap-4 sm:grid-cols-2" data-testid="agents-list">
                  {own.map(card)}
                </ul>
              </section>
            )}
            {provided.length > 0 && (
              <section className="mt-10" aria-labelledby="agents-provided-heading">
                <h2 id="agents-provided-heading" className="text-base font-semibold text-fg">
                  {t('agents.provided.heading')}
                </h2>
                <p className="mt-1 text-sm text-fg-tertiary">{t('agents.provided.hint')}</p>
                <ul className="mt-4 grid gap-4 sm:grid-cols-2" data-testid="agents-provided-list">
                  {provided.map(card)}
                </ul>
              </section>
            )}
            {shared.length > 0 && (
              <section className="mt-10" aria-labelledby="agents-shared-heading">
                <h2 id="agents-shared-heading" className="text-base font-semibold text-fg">
                  {t('agents.sharing.sharedWithYou')}
                </h2>
                <p className="mt-1 text-sm text-fg-tertiary">
                  {t('agents.sharing.sharedWithYouHint')}
                </p>
                <ul className="mt-4 grid gap-4 sm:grid-cols-2" data-testid="agents-shared-list">
                  {shared.map(card)}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
