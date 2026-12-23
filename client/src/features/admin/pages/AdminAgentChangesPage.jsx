// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import Badge from '../../../shared/components/Badge';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AgentChangesPanel from '../components/agents/AgentChangesPanel';
import { PROVIDED_AGENTS_PATH } from '../../agents/utils/agentRoutes';

/**
 * Admin → Agents → What it changed (`/admin/agents/:agentId/changes`): the
 * lasting record of one agent's actions in connected systems. It opens for a
 * deleted agent too, as long as the record is kept.
 */
export default function AdminAgentChangesPage() {
  const { t } = useTranslation();
  const { agentId } = useParams();
  const [agent, setAgent] = useState(null);
  const title = agent?.name
    ? t('admin.agentChanges.title', { name: agent.name })
    : t('admin.agentChanges.titleUnnamed');

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <AdminBreadcrumb
        crumbs={[
          { label: t('admin.agents.title'), href: PROVIDED_AGENTS_PATH },
          { label: t('admin.agentChanges.open') }
        ]}
      />
      <div className="mb-6 max-w-3xl">
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold text-fg">
          {title}
          {agent?.deleted && <Badge tone="neutral">{t('admin.agentChanges.deleted')}</Badge>}
        </h1>
        <p className="mt-2 text-sm text-fg-secondary">{t('admin.agentChanges.intro')}</p>
        <p className="mt-1 text-sm">
          <Link
            to={`/admin/runs?${new URLSearchParams({ agentId })}`}
            className="font-medium text-link underline hover:text-link-hover"
          >
            {t('admin.agentChanges.runs')}
          </Link>
        </p>
      </div>
      <AgentChangesPanel agentId={agentId} onAgent={setAgent} />
    </div>
  );
}
