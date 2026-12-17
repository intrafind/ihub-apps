// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { useWorkflowList } from '../hooks';
import { WorkflowCard, StartWorkflowModal } from '../components';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import Icon from '../../../shared/components/Icon';
import useFavorites from '../../../shared/hooks/useFavorites';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import {
  FAVORITE_WORKFLOWS_KEY,
  getRecentWorkflowIds,
  recordWorkflowUsage,
  subscribeRecentWorkflows,
  workflowGroups
} from '../utils/workflowCatalog';

/** From this many workflows on, the tab offers a search. */
const SEARCH_FROM = 4;

/**
 * Tab content showing available workflow definitions that the user can start.
 */
function WorkflowListTab() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const announce = useAnnounce();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.permissions?.adminAccess === true;
  const { workflows, loading, error, refetch } = useWorkflowList();

  const [selectedWorkflow, setSelectedWorkflow] = useState(null);
  const [showStartModal, setShowStartModal] = useState(false);
  const [query, setQuery] = useState('');
  const { favorites, isFavorite, toggleFavorite } = useFavorites(FAVORITE_WORKFLOWS_KEY);
  const [recentIds, setRecentIds] = useState(() => getRecentWorkflowIds());

  useEffect(() => subscribeRecentWorkflows(() => setRecentIds(getRecentWorkflowIds())), []);

  const groups = useMemo(
    () => workflowGroups(workflows, { favorites, recentIds, query, language }),
    [workflows, favorites, recentIds, query, language]
  );
  const matchCount = query.trim() ? groups[0]?.workflows.length || 0 : null;

  // Say how many workflows match once the typing settles.
  useEffect(() => {
    if (matchCount === null) return undefined;
    const timer = setTimeout(() => {
      announce(
        t('workflows.list.matches', '{{count}} workflows found', {
          count: matchCount
        })
      );
    }, 600);
    return () => clearTimeout(timer);
  }, [matchCount, announce, t]);

  const handleStartClick = workflow => {
    setSelectedWorkflow(workflow);
    setShowStartModal(true);
  };

  const handleEditClick = workflow => {
    navigate(`/admin/workflows/${workflow.id}/edit`);
  };

  const handleModalClose = () => {
    setShowStartModal(false);
    setSelectedWorkflow(null);
  };

  const handleWorkflowStarted = executionData => {
    if (selectedWorkflow) recordWorkflowUsage(selectedWorkflow.id);
    setShowStartModal(false);
    setSelectedWorkflow(null);
    // Navigate to the execution page
    navigate(`/workflows/runs/${executionData.executionId}`, { state: { from: '/workflows' } });
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-12">
        <LoadingSpinner message={t('workflows.loading', 'Loading workflows...')} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-12">
        <div className="text-red-500 mb-4">{error}</div>
        <button
          onClick={refetch}
          className="bg-indigo-600 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 transition-colors"
        >
          {t('common.retry', 'Retry')}
        </button>
      </div>
    );
  }

  if (workflows.length === 0) {
    return (
      <div className="text-center py-12">
        <Icon
          name="inbox"
          className="w-16 h-16 mx-auto text-gray-300 dark:text-gray-600 mb-4"
          aria-hidden="true"
        />
        <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
          {t('workflows.emptyState.available.title', 'No workflows available yet')}
        </h3>
        <p className="text-gray-500 dark:text-gray-400 mb-4 max-w-md mx-auto">
          {isAdmin
            ? t(
                'workflows.emptyState.available.bodyAdmin',
                'No workflows have been published yet. Create your first workflow to get started.'
              )
            : t(
                'workflows.emptyState.available.bodyUser',
                "Ask an administrator to publish a workflow that's available to your group."
              )}
        </p>
        {isAdmin && (
          <Link
            to="/admin/workflows/new/edit"
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium transition-colors focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
          >
            <Icon name="plus" className="w-4 h-4" aria-hidden="true" />
            {t('workflows.newWorkflow', 'New Workflow')}
          </Link>
        )}
      </div>
    );
  }

  return (
    <>
      {workflows.length >= SEARCH_FROM && (
        // Centered under the heading, the width of the Apps page's search.
        <div className="relative mx-auto mb-6 w-full sm:w-2/3 lg:w-1/3">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-muted">
            <Icon name="search" className="h-5 w-5" aria-hidden="true" />
          </span>
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('workflows.list.searchPlaceholder', 'Search workflows')}
            aria-label={t('workflows.list.search', 'Search workflows')}
            className="block w-full rounded-xl border border-line-control bg-surface py-3 pl-12 pr-10 text-sm text-fg placeholder:text-fg-muted focus:outline-hidden focus:ring-2 focus:ring-focus [&::-webkit-search-cancel-button]:hidden"
            autoComplete="off"
            data-testid="workflows-search"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute inset-y-0 right-0 flex items-center pr-4 text-fg-muted hover:text-fg"
              aria-label={t('common.clearSearch', 'Clear search')}
            >
              <Icon name="x" className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {groups.map(group => (
        <section
          key={group.id}
          aria-labelledby={`workflows-group-${group.id}`}
          className="mb-8 last:mb-0"
          data-testid={`workflows-group-${group.id}`}
        >
          <h2
            id={`workflows-group-${group.id}`}
            className="mb-3 text-sm font-semibold text-fg-muted"
          >
            {group.id === 'favorites' && t('workflows.list.favorites', 'Favorites')}
            {group.id === 'recent' && t('workflows.list.recent', 'Recently used')}
            {group.id === 'all' && t('workflows.list.all', 'All workflows')}
            {group.id === 'matches' &&
              t('workflows.list.matches', '{{count}} workflows found', {
                count: group.workflows.length
              })}
          </h2>
          {group.workflows.length > 0 ? (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.workflows.map(workflow => (
                <li key={workflow.id}>
                  <WorkflowCard
                    workflow={workflow}
                    onStart={handleStartClick}
                    onEdit={isAdmin ? handleEditClick : undefined}
                    isFavorite={isFavorite(workflow.id)}
                    onToggleFavorite={(_event, id) => toggleFavorite(id)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-muted">
              {t('workflows.list.noMatches', 'No workflow matches your search.')}
            </p>
          )}
        </section>
      ))}

      <StartWorkflowModal
        workflow={selectedWorkflow}
        isOpen={showStartModal}
        onClose={handleModalClose}
        onStarted={handleWorkflowStarted}
      />
    </>
  );
}

export default WorkflowListTab;
