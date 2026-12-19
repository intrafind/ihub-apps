// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { fetchAgents } from '../../../api';
import { errorMessage, formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';
import AgentAvatar from '../components/AgentAvatar';
import { NEW_AGENT_PATH, agentPath } from '../utils/agentRoutes';

/**
 * `/agents` — the viewer's agents: what each is for, that it runs as them,
 * when it last worked and what it left open (feature `agents`).
 */
export default function AgentsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [agents, setAgents] = useState([]);
  const [limit, setLimit] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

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

  const atLimit = limit > 0 && agents.length >= limit;

  const newButton = className => (
    <Link
      to={NEW_AGENT_PATH}
      aria-disabled={atLimit || undefined}
      onClick={e => atLimit && e.preventDefault()}
      title={atLimit ? t('agents.list.limitReached', { limit }) : undefined}
      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white ${
        atLimit ? 'bg-indigo-300 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700'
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
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {t('agents.list.title')}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {t('agents.list.subtitle')}
            </p>
          </div>
          {!loading && !error && agents.length > 0 && newButton()}
        </div>

        {atLimit && (
          <p className="mt-4 text-sm text-amber-700 dark:text-amber-400">
            {t('agents.list.limitReached', { limit })}
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="mt-6 rounded-lg border border-red-200 bg-red-50 dark:bg-red-900/20 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex flex-wrap items-center gap-3"
          >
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
          <p className="mt-10 text-sm text-gray-500" role="status">
            {t('agents.list.loading')}
          </p>
        ) : !error && agents.length === 0 ? (
          <div className="mt-10 rounded-xl border border-dashed border-gray-300 dark:border-gray-700 p-10 text-center">
            <Icon name="cpu-chip" size="xl" className="mx-auto text-gray-500" />
            <h2 className="mt-3 text-base font-semibold text-gray-900 dark:text-gray-100">
              {t('agents.list.emptyTitle')}
            </h2>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400 max-w-xl mx-auto">
              {t('agents.list.emptyText')}
            </p>
            {newButton('mt-4')}
          </div>
        ) : (
          <ul className="mt-6 grid gap-4 sm:grid-cols-2" data-testid="agents-list">
            {agents.map(agent => {
              const activity = agent.activity || {};
              return (
                <li
                  key={agent.id}
                  className="relative bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl p-4 flex gap-3 hover:border-indigo-300 dark:hover:border-indigo-700 focus-within:ring-2 focus-within:ring-indigo-500"
                >
                  <AgentAvatar agent={agent} />
                  <div className="min-w-0 flex-1">
                    <h2 className="font-medium text-gray-900 dark:text-gray-100 break-words">
                      <Link
                        to={agentPath(agent.id)}
                        className="focus:outline-hidden after:absolute after:inset-0 after:rounded-xl"
                      >
                        {agent.name}
                      </Link>
                    </h2>
                    <p className="mt-1 text-sm text-gray-600 dark:text-gray-400 line-clamp-2 break-words">
                      {agent.goal}
                    </p>
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
                      <span>{t('agents.runsAsYou')}</span>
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
                    {activity.needsYou > 0 && (
                      <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 px-2 py-0.5 text-xs font-medium">
                        <Icon name="exclamation-circle" size="xs" />
                        {t('agents.list.needsYou', { count: activity.needsYou })}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
