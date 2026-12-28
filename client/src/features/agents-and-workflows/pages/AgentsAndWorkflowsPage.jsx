// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../shared/contexts/AuthContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import ActionMenu from '../../../shared/components/ActionMenu';
import { buttonClassName } from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { useAgentsAvailable } from '../../agents/hooks/useAgentsAvailable';
import useAgentList from '../../agents/hooks/useAgentList';
import { NEW_AGENT_PATH } from '../../agents/utils/agentRoutes';
import { useMyExecutions, useUserWorkflowSettings } from '../../workflows/hooks';
import MyExecutionsTab from '../../workflows/pages/MyExecutionsTab';
import CatalogList from '../components/CatalogList';

export const WORKFLOWS_PATH = '/workflows';
export const RUNS_PATH = '/workflows/runs';
const NEW_PERSONAL_WORKFLOW_PATH = '/workflows/mine/new';
const NEW_WORKFLOW_PATH = '/admin/workflows/new/edit';

/**
 * The one page for agents and workflows. `/workflows` lists both, `/agents`
 * the agents only (the filter on the page changes that), `/workflows/runs` the
 * runs of the viewer's workflows. With one of the two features off, the page
 * is about the other one alone.
 */
export default function AgentsAndWorkflowsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth() || {};
  const isAdmin = user?.permissions?.adminAccess === true;
  const agentsOn = useAgentsAvailable();
  const workflowsOn = useFeatureFlags().isEnabled('workflows', true);
  const agentList = useAgentList(agentsOn);
  const personal = useUserWorkflowSettings();
  const { runningCount } = useMyExecutions();

  const showsRuns = workflowsOn && location.pathname.replace(/\/+$/, '') === RUNS_PATH;
  const both = agentsOn && workflowsOn;

  const own = agentList.agents.filter(
    agent => !['use', 'provided', 'chatAccess'].includes(agent.access)
  );
  const atAgentLimit = agentList.limit > 0 && own.length >= agentList.limit;

  const creatable = [
    agentsOn && {
      id: 'agent',
      label: t('agents.list.new'),
      icon: 'cpu-chip',
      to: NEW_AGENT_PATH,
      disabled: atAgentLimit
    },
    personal.settings?.canCreate && {
      id: 'workflow',
      label: t('workflows.personal.new', 'New workflow'),
      icon: 'workflow',
      to: NEW_PERSONAL_WORKFLOW_PATH
    },
    workflowsOn &&
      isAdmin && {
        id: 'provided-workflow',
        // Beside a personal workflow the name has to say who gets this one.
        label: personal.settings?.canCreate
          ? t('agentsAndWorkflows.newProvidedWorkflow', 'New workflow for your organization')
          : t('workflows.newWorkflow', 'New Workflow'),
        icon: 'workflow',
        to: NEW_WORKFLOW_PATH
      }
  ].filter(Boolean);

  let title = t('agentsAndWorkflows.title', 'Agents and workflows');
  let subtitle = t(
    'agentsAndWorkflows.subtitle',
    'An agent works towards a goal and decides how. A workflow runs the same steps every time.'
  );
  if (!workflowsOn) {
    title = t('agents.list.title');
    subtitle = t('agents.list.subtitle');
  } else if (!agentsOn) {
    title = t('workflows.title', 'Workflows');
    subtitle = t(
      'agentsAndWorkflows.workflowsSubtitle',
      'A workflow runs the same steps every time.'
    );
  }

  const tab = (to, active, label, testId, count) => (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      className={`-mb-px inline-flex items-center gap-2 border-b-2 px-1 py-2 text-sm font-medium ${
        active
          ? 'border-primary text-fg'
          : 'border-transparent text-fg-muted hover:border-line-control hover:text-fg'
      }`}
    >
      {label}
      {count > 0 && (
        <span className="rounded-full bg-subtle-strong px-2 text-xs text-fg-secondary">
          {count}
        </span>
      )}
    </Link>
  );

  return (
    <div className="min-h-full px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center justify-between gap-4">
          <h1 className="min-w-0 flex-1 text-2xl font-semibold text-fg">{title}</h1>
          {creatable.length === 1 &&
            (creatable[0].disabled ? (
              <button type="button" disabled className={buttonClassName()}>
                <Icon name="plus" size="sm" />
                {creatable[0].label}
              </button>
            ) : (
              <Link to={creatable[0].to} className={buttonClassName()}>
                <Icon name="plus" size="sm" />
                {creatable[0].label}
              </Link>
            ))}
          {creatable.length > 1 && (
            <ActionMenu
              label={t('agentsAndWorkflows.new', 'New')}
              testId="new-agent-or-workflow"
              buttonClassName={buttonClassName()}
              buttonContent={
                <>
                  <Icon name="plus" size="sm" />
                  {t('agentsAndWorkflows.new', 'New')}
                </>
              }
              items={creatable.map(entry => ({ ...entry, onSelect: () => navigate(entry.to) }))}
            />
          )}
        </div>
        <p className="mt-1 text-sm text-fg-tertiary">{subtitle}</p>

        {workflowsOn && (
          <nav
            className="mt-6 flex gap-6 border-b border-line"
            aria-label={t('agentsAndWorkflows.views', 'Views')}
          >
            {tab(
              WORKFLOWS_PATH,
              !showsRuns,
              t('agentsAndWorkflows.tabs.list', 'Overview'),
              'workflows-tab-list'
            )}
            {tab(
              RUNS_PATH,
              showsRuns,
              t('agentsAndWorkflows.tabs.runs', 'Workflow runs'),
              'workflows-tab-runs',
              runningCount
            )}
          </nav>
        )}

        <div className="mt-6">
          {showsRuns ? (
            <MyExecutionsTab onBrowseWorkflows={() => navigate(WORKFLOWS_PATH)} />
          ) : (
            <CatalogList
              both={both}
              agentsOn={agentsOn}
              agentList={agentList}
              atAgentLimit={atAgentLimit}
              personalSettings={personal.settings}
              personalLoading={workflowsOn && personal.loading}
              isAdmin={isAdmin}
            />
          )}
        </div>
      </div>
    </div>
  );
}
