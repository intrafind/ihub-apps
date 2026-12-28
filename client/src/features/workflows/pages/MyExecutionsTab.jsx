// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useMyExecutions, useWorkflowList } from '../hooks';
import RunRow from '../components/RunRow';
import ActivityRow from '../../activity/components/ActivityRow';
import { useMyActivity } from '../../activity/hooks/useMyActivity';
import { useNotificationsAvailable } from '../../notifications/hooks/useNotifications';
import { groupRunsByDay } from '../utils/runRows';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import { apiClient } from '../../../api/client';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { executionDownload } from '../utils/executionDownload';

/**
 * My runs: what needs the person on top (the workflow runs of Activity's
 * "Needs you"), then their runs as rows grouped by the day they started. Each
 * row opens the run; Download, Archive and Delete are in its menu.
 *
 * @param {Object} props
 * @param {() => void} [props.onBrowseWorkflows] - Optional callback invoked when
 *   the user clicks the empty-state "Browse workflows" CTA. The parent decides
 *   how to navigate (typically by switching tabs).
 */
function MyExecutionsTab({ onBrowseWorkflows }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [statusFilter, setStatusFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [actionError, setActionError] = useState(null);

  const { executions, loading, error, refetch, runningCount } = useMyExecutions({
    status: statusFilter === 'all' ? undefined : statusFilter,
    includeArchived: showArchived
  });

  // Auto-refresh when there are running executions
  useEffect(() => {
    if (runningCount > 0) {
      const interval = setInterval(refetch, 5000);
      return () => clearInterval(interval);
    }
  }, [runningCount, refetch]);

  // The workflows the person can start, for the labels of the inputs a run shows.
  const { workflows } = useWorkflowList();
  const workflowsById = useMemo(
    () => new Map((workflows || []).map(workflow => [workflow.id, workflow])),
    [workflows]
  );

  // What needs the person, as the bell has it: shown on top with "Open the question".
  // Only runs the list below shows, so an archived run stays hidden while "Show
  // archived" is off. The run stays in its day too, where its menu archives or
  // deletes it.
  const notificationsOn = useNotificationsAvailable();
  const activity = useMyActivity({ enabled: notificationsOn });
  const needsYou = useMemo(() => {
    if (statusFilter !== 'all' && statusFilter !== 'paused') return [];
    const listed = new Set(executions.map(execution => execution.executionId));
    return (activity.items || []).filter(
      item => item.section === 'needs_you' && item.kind === 'workflow' && listed.has(item.runId)
    );
  }, [activity.items, statusFilter, executions]);
  // "Today" and "Yesterday" are read from the time of the last list.
  const { groups, now } = useMemo(() => {
    const listedAt = Date.now();
    return { now: listedAt, groups: groupRunsByDay(executions, { now: listedAt }) };
  }, [executions]);

  const dayHeading = group => {
    if (group.relative === 'today') return t('workflows.myRuns.today', 'Today');
    if (group.relative === 'yesterday') return t('workflows.myRuns.yesterday', 'Yesterday');
    if (group.day === null) return t('workflows.myRuns.noDate', 'Without a date');
    const date = new Date(group.day);
    // A day of another year says its year: "15 December" alone reads as this one.
    const otherYear = date.getFullYear() !== new Date(now).getFullYear();
    return date.toLocaleDateString(language, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      ...(otherYear ? { year: 'numeric' } : {})
    });
  };

  const handleDownload = useCallback(
    async execution => {
      setActionError(null);
      try {
        const response = await apiClient.get(`/workflows/executions/${execution.executionId}`);
        const state = response.data || {};
        const download = executionDownload(state);
        if (!download) {
          setActionError(
            t('workflows.errors.noResultToDownload', 'This run has no result to download yet.')
          );
          return;
        }
        const { content, extension } = download;

        const shortId =
          execution.executionId.replace(/^wf-exec-/, '').slice(0, 8) || execution.executionId;
        const workflowSlug = (execution.workflowId || 'workflow').replace(/[^a-zA-Z0-9._-]/g, '_');

        const filename = `${workflowSlug}-${shortId}.${extension}`;
        const mime = extension === 'json' ? 'application/json' : 'text/markdown';
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error('Failed to download execution result', err);
        setActionError(apiErrorMessage(err, t, 'Failed to download'));
      }
    },
    [t]
  );

  const handleArchive = useCallback(
    async (execution, nextArchived) => {
      setActionError(null);
      try {
        await apiClient.patch(`/workflows/executions/${execution.executionId}`, {
          archived: nextArchived
        });
        refetch();
      } catch (err) {
        console.error('Failed to update archive state', err);
        setActionError(apiErrorMessage(err, t, 'Failed to update'));
      }
    },
    [refetch, t]
  );

  const handleDelete = useCallback(execution => {
    setPendingDelete(execution);
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    const execution = pendingDelete;
    setPendingDelete(null);
    setActionError(null);
    try {
      await apiClient.delete(`/workflows/executions/${execution.executionId}`);
      refetch();
    } catch (err) {
      console.error('Failed to delete execution', err);
      if (err.response?.data?.code === 'EXECUTION_ACTIVE') {
        setActionError(
          t('workflows.errors.cannotDeleteRunning', 'Cancel the workflow before deleting it.')
        );
      } else {
        setActionError(apiErrorMessage(err, t, 'Failed to delete'));
      }
    }
  }, [pendingDelete, refetch, t]);

  const statusFilters = [
    { value: 'all', label: t('workflows.filter.all', 'All') },
    { value: 'running', label: t('workflows.filter.running', 'Running') },
    { value: 'paused', label: t('workflows.filter.paused', 'Waiting for you') },
    { value: 'completed', label: t('workflows.filter.completed', 'Done') },
    { value: 'failed', label: t('workflows.filter.failed', 'Failed') }
  ];

  if (loading) {
    return (
      <div className="flex justify-center items-center py-12">
        <LoadingSpinner message={t('workflows.loadingExecutions', 'Loading executions...')} />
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

  return (
    <div>
      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-2 mb-6">
        {statusFilters.map(filter => (
          <button
            key={filter.value}
            onClick={() => setStatusFilter(filter.value)}
            aria-pressed={statusFilter === filter.value}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-all focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 ${
              statusFilter === filter.value
                ? 'bg-indigo-600 text-white'
                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
            }`}
          >
            {filter.label}
            {filter.value === 'running' && runningCount > 0 && (
              <span
                className="ml-2 inline-flex items-center justify-center w-5 h-5 text-xs font-bold text-white bg-red-500 rounded-full"
                aria-label={`${runningCount} running`}
              >
                {runningCount}
              </span>
            )}
          </button>
        ))}

        {/* Show archived toggle */}
        <button
          type="button"
          onClick={() => setShowArchived(prev => !prev)}
          aria-pressed={showArchived}
          className={`ml-auto inline-flex items-center gap-2 px-3 py-2 rounded-full text-sm font-medium transition-all focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 ${
            showArchived
              ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-200'
              : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
          }`}
          title={t('workflows.showArchived', 'Show archived')}
        >
          <Icon name="archive-box" className="w-4 h-4" aria-hidden="true" />
          {t('workflows.showArchived', 'Show archived')}
        </button>

        {/* Refresh button */}
        <button
          onClick={refetch}
          className="px-3 py-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors focus:outline-hidden focus:ring-2 focus:ring-indigo-500 rounded-lg"
          title={t('common.refresh', 'Refresh')}
          aria-label={t('common.refresh', 'Refresh')}
        >
          <Icon name="arrow-path" className="w-5 h-5" aria-hidden="true" />
        </button>
      </div>

      {actionError && (
        <div
          role="alert"
          className="mb-4 px-4 py-3 rounded-lg bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm"
        >
          {actionError}
        </div>
      )}

      {needsYou.length > 0 && (
        <section
          aria-labelledby="my-runs-needs-you"
          className="mb-6"
          data-testid="my-runs-needs-you"
        >
          <h2 id="my-runs-needs-you" className="text-sm font-semibold text-fg">
            {t('workflows.myRuns.needsYou', 'Needs you')}
          </h2>
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-bg px-4 py-2">
            {needsYou.map(row => (
              <ActivityRow
                key={row.runId}
                row={row}
                onRetry={activity.refresh}
                onStopped={activity.refresh}
                now={now}
              />
            ))}
          </ul>
        </section>
      )}

      {executions.length === 0 && needsYou.length === 0 ? (
        <div className="text-center py-12">
          <Icon name="inbox" className="w-16 h-16 mx-auto text-fg-muted mb-4" aria-hidden="true" />
          <h3 className="text-lg font-medium text-fg mb-2">
            {statusFilter === 'all'
              ? t('workflows.emptyState.executions.title', "You haven't run a workflow yet")
              : t('workflows.emptyState.executions.filteredTitle', 'No runs match this filter')}
          </h3>
          <p className="text-fg-muted mb-4 max-w-md mx-auto">
            {statusFilter === 'all'
              ? t(
                  'workflows.emptyState.executions.body',
                  'Pick one from the Available tab to get started.'
                )
              : t('workflows.emptyState.executions.filteredBody', 'Try a different filter.')}
          </p>
          {statusFilter === 'all' && onBrowseWorkflows && (
            <button
              type="button"
              onClick={onBrowseWorkflows}
              className="inline-flex items-center gap-2 px-4 py-2 bg-action hover:bg-action-hover text-white rounded-lg font-medium transition-colors focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
            >
              <Icon name="squares-2x2" className="w-4 h-4" aria-hidden="true" />
              {t('workflows.emptyState.executions.cta', 'Browse workflows')}
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map(group => (
            <section
              key={group.key}
              aria-labelledby={`my-runs-day-${group.key}`}
              data-testid="my-runs-day"
            >
              <h2 id={`my-runs-day-${group.key}`} className="text-sm font-semibold text-fg">
                {dayHeading(group)}
              </h2>
              {/* No overflow-hidden: it would clip the run menu of the last rows. */}
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
                {group.runs.map(execution => (
                  <RunRow
                    key={execution.executionId}
                    execution={execution}
                    workflow={workflowsById.get(execution.workflowId) || null}
                    onDownload={handleDownload}
                    onDelete={handleDelete}
                    onArchive={handleArchive}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <ConfirmDialog
        isOpen={!!pendingDelete}
        title={t('workflows.confirmDelete.title', 'Delete this execution?')}
        message={t(
          'workflows.confirmDelete.message',
          "This permanently removes the run and its data. This can't be undone."
        )}
        confirmLabel={t('workflows.confirmDelete.confirm', 'Delete')}
        denyLabel={t('workflows.confirmDelete.deny', 'Keep it')}
        danger
        onConfirm={confirmDelete}
        onDeny={() => setPendingDelete(null)}
      />
    </div>
  );
}

export default MyExecutionsTab;
