// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { useMyExecutions, useUserWorkflowSettings } from '../hooks';
import WorkflowListTab from './WorkflowListTab';
import MyWorkflowsTab from './MyWorkflowsTab';
import MyExecutionsTab from './MyExecutionsTab';
import Icon from '../../../shared/components/Icon';

/** Each tab is an address, so a tab can be bookmarked and Back returns to it. */
const TAB_PATHS = {
  available: '/workflows',
  mine: '/workflows/mine',
  'my-executions': '/workflows/runs'
};

/** The tab an address shows. */
export function tabForPath(pathname) {
  const path = pathname.replace(/\/+$/, '');
  if (path === TAB_PATHS.mine) return 'mine';
  if (path === TAB_PATHS['my-executions']) return 'my-executions';
  return 'available';
}

/**
 * Main workflows page with tabs for available workflows and user's executions.
 */
function WorkflowsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.permissions?.adminAccess === true;
  const location = useLocation();
  const navigate = useNavigate();
  const activeTab = tabForPath(location.pathname);
  // Personal workflows: shown when the server says this user may hold them
  const { settings: personalSettings, loading: personalLoading } = useUserWorkflowSettings();

  // Get running count for badge
  const { runningCount } = useMyExecutions();

  const tabs = [
    {
      id: 'available',
      label: t('workflows.tabs.available', 'Available Workflows'),
      icon: 'squares-2x2'
    },
    personalSettings && {
      id: 'mine',
      label: t('workflows.tabs.mine', 'My workflows'),
      icon: 'user'
    },
    {
      id: 'my-executions',
      label: t('workflows.tabs.myExecutions', 'My Executions'),
      icon: 'queue-list',
      badge: runningCount > 0 ? runningCount : null
    }
  ].filter(Boolean);

  // My workflows is only there for a user who may hold personal workflows.
  if (activeTab === 'mine' && !personalLoading && !personalSettings) {
    return <Navigate to={TAB_PATHS.available} replace />;
  }

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Header */}
      <div className="text-center mb-8">
        <h1 className="text-3xl font-bold mb-2 flex items-center justify-center">
          <Icon name="workflow" className="text-indigo-600 w-10 h-10 mr-3" />
          {t('workflows.title', 'Workflows')}
        </h1>
        <p className="text-gray-600 dark:text-gray-400">
          {t('workflows.subtitle', 'Manage and run automated workflows')}
        </p>
        {/* On My workflows the tab's own New workflow makes a personal one */}
        {isAdmin && activeTab !== 'mine' && (
          <Link
            to="/admin/workflows/new/edit"
            className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
          >
            <Icon name="plus" className="w-5 h-5" />
            {t('workflows.newWorkflow', 'New Workflow')}
          </Link>
        )}
      </div>

      {/* Tabs */}
      <div className="flex justify-center mb-8">
        <div className="inline-flex bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
          {tabs.map(tab => (
            <Link
              key={tab.id}
              to={TAB_PATHS[tab.id]}
              aria-current={activeTab === tab.id ? 'page' : undefined}
              data-testid={`workflows-tab-${tab.id}`}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all ${
                activeTab === tab.id
                  ? 'bg-white dark:bg-gray-700 text-indigo-600 dark:text-indigo-300 shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              }`}
            >
              <Icon name={tab.icon} className="w-5 h-5" />
              {tab.label}
              {tab.badge && (
                <span className="inline-flex items-center justify-center w-5 h-5 text-xs font-bold text-white bg-red-500 rounded-full">
                  {tab.badge}
                </span>
              )}
            </Link>
          ))}
        </div>
      </div>

      {/* Tab content */}
      <div className="max-w-5xl mx-auto">
        {activeTab === 'available' && <WorkflowListTab />}
        {activeTab === 'mine' && personalSettings && <MyWorkflowsTab settings={personalSettings} />}
        {activeTab === 'my-executions' && (
          <MyExecutionsTab onBrowseWorkflows={() => navigate(TAB_PATHS.available)} />
        )}
      </div>
    </div>
  );
}

export default WorkflowsPage;
