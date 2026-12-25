// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAgentHealth } from '../../../../api';
import Badge from '../../../../shared/components/Badge';
import { DataTable } from '../data-table';
import { errorMessage, formatDateTime } from '../../../tasks/utils/taskFormat';
import { adminAgentPath } from '../../../agents/utils/agentRoutes';
import { causeText, problemTone, solverText } from './agentProblemFormat';

/**
 * Which agents need attention, above the list of all agents: what is wrong,
 * since when and who can solve it. The server decides all three, and the order.
 */
export default function AgentAttentionPanel() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchAgentHealth());
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('admin.agents.attention.loadError')));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns = [
    {
      key: 'agent',
      header: t('admin.agents.overview.columns.agent'),
      render: ({ agent }) => (
        <div className="min-w-0">
          <Link
            to={adminAgentPath(agent.id)}
            className="font-medium text-link underline hover:text-link-hover"
          >
            {agent.name}
          </Link>
          <span className="block text-xs text-fg-secondary">
            {t(`admin.agents.overview.kinds.${agent.kind}`)}
          </span>
        </div>
      )
    },
    {
      key: 'problem',
      header: t('admin.agents.attention.columns.problem'),
      render: problem => (
        <div className="min-w-0">
          <Badge tone={problemTone(problem)}>
            {t(`admin.agents.attention.kinds.${problem.kind}`)}
          </Badge>
          <span className="mt-1 block text-xs text-fg-secondary">{causeText(t, problem)}</span>
        </div>
      )
    },
    {
      key: 'since',
      header: t('admin.agents.attention.columns.since'),
      hideBelow: 'md',
      render: problem => formatDateTime(problem.since, language)
    },
    {
      key: 'solver',
      header: t('admin.agents.attention.columns.solver'),
      hideBelow: 'md',
      render: problem => solverText(t, problem)
    }
  ];

  const figures = data?.figures;
  return (
    <section className="mb-8" aria-labelledby="agents-attention" data-testid="agents-attention">
      <h2 id="agents-attention" className="text-lg font-semibold text-fg">
        {t('admin.agents.attention.title')}
      </h2>
      <p className="mb-3 mt-1 text-sm text-fg-secondary">
        {figures
          ? [
              t('admin.agents.attention.running', { count: figures.running }),
              t('admin.agents.attention.waiting', { count: figures.waiting }),
              figures.privateWithProblem > 0 &&
                t('admin.agents.attention.private', { count: figures.privateWithProblem })
            ]
              .filter(Boolean)
              .join(' · ')
          : '…'}
      </p>
      <DataTable
        columns={columns}
        data={data?.items || []}
        getRowId={({ agent, kind }) => `${agent.id}:${kind}`}
        loading={!data && !error}
        error={error}
        onRetry={load}
        errorTitle={t('admin.agents.attention.loadError')}
        empty={{ icon: 'check-circle', title: t('admin.agents.attention.empty') }}
      />
    </section>
  );
}
