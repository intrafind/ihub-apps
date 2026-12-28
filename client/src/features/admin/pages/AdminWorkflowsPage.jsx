// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useFilterState } from '../hooks/useFilterState';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import { useAuth } from '../../../shared/contexts/AuthContext';
import {
  createAdminWorkflow,
  deleteAdminWorkflow,
  fetchWorkflowDependants,
  fetchAdminGroups,
  fetchAdminWorkflows,
  getAdminApiErrorMessage,
  makeAdminApiCall,
  toggleAdminWorkflow
} from '../../../api/adminApi';
import { DataTable, SearchInput, FilterSelect } from '../components/data-table';
import UploadConfigButton from '../components/UploadConfigButton';
import AdminLoadError from '../components/AdminLoadError';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { deleteConfirmText } from '../utils/confirmText';
import { workflowDeleteConsequences } from '../utils/deleteDependants';
import { groupsGrantingWorkflow } from '../utils/workflowVisibility';
import { copyId } from '../utils/copyId';
import LegacyWorkflowsNotice from '../components/LegacyWorkflowsNotice';
import LegacyChip from '../../workflows/components/LegacyChip';
import WorkflowUsePanel from '../components/WorkflowUsePanel';
import WorkflowTriggersPanel from '../components/WorkflowTriggersPanel';
import { failureCategoryLabel, formatElapsed } from '../components/runs/adminRunFormat';

/**
 * How a workflow did in the last 30 days (`GET /api/admin/workflow-health`): its runs, how many
 * failed, the median duration and what went wrong last, with a link to its runs on Admin → Runs.
 * `health` undefined: not loaded (or it could not be); null: no runs in that time.
 */
export function WorkflowHealthCell({ workflow, health, t }) {
  if (workflow.legacy || health === undefined) {
    return (
      <span className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">—</span>
    );
  }
  if (!health) {
    return (
      <span className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
        {t('admin.workflows.health.none', 'No runs')}
      </span>
    );
  }
  const percent = Math.round(health.failedShare * 100);
  const duration = Number.isFinite(health.medianDurationSeconds)
    ? formatElapsed(health.medianDurationSeconds * 1000)
    : '';
  const lastFailure = failureCategoryLabel(t, health.lastFailure?.category);
  return (
    <div className="flex flex-col min-w-0 text-xs" data-testid={`workflow-health-${workflow.id}`}>
      <Link
        to={`/admin/runs?kind=workflow&workflow=${encodeURIComponent(workflow.id)}`}
        className={
          'text-sm text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
        }
      >
        {t('admin.workflows.health.runs', {
          count: health.runs,
          defaultValue_one: '{{count}} run',
          defaultValue_other: '{{count}} runs'
        })}
      </Link>
      <span
        className={
          health.failed > 0
            ? 'font-medium text-danger'
            : 'text-admin-fg-secondary dark:text-admin-fg-secondary-dark'
        }
      >
        {t('admin.workflows.health.failed', '{{count}} failed ({{percent}} %)', {
          count: health.failed,
          percent
        })}
        {duration &&
          ` · ${t('admin.workflows.health.median', 'median {{duration}}', { duration })}`}
      </span>
      {lastFailure && (
        <span
          className="truncate text-admin-fg-secondary dark:text-admin-fg-secondary-dark"
          title={lastFailure}
        >
          {t('admin.workflows.health.lastFailure', 'Last: {{reason}}', { reason: lastFailure })}
        </span>
      )}
    </div>
  );
}

/** How many steps a workflow has; a workflow of the old engine kept them under another name. */
function stepCountOf(workflow) {
  const steps = workflow.steps ?? workflow.nodes;
  return Array.isArray(steps) ? steps.length : null;
}

function WorkflowNameCell({ workflow, currentLanguage, t }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="flex items-center gap-2 min-w-0">
        <span className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
          {getLocalizedContent(workflow.name, currentLanguage)}
        </span>
        {workflow.legacy && <LegacyChip t={t} />}
      </span>
      <span className="text-xs text-gray-500 dark:text-gray-400 truncate">{workflow.id}</span>
    </div>
  );
}

/**
 * The groups that can run the workflow, computed from the groups' workflow
 * permissions (the rule the server enforces). Without such a group only
 * admins can run it. `null` groups: they could not be loaded.
 */
function VisibleToCell({ workflow, groups, t }) {
  if (!groups) {
    return <span className="text-gray-500 text-xs">—</span>;
  }
  const granting = groupsGrantingWorkflow(workflow.id, groups);
  if (granting.length === 0) {
    return (
      <span className="text-xs text-gray-600 dark:text-gray-300">
        {t('admin.workflows.table.adminsOnly', 'Admins only')}
      </span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {granting.slice(0, 3).map(g => (
        <span
          key={g}
          className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200"
        >
          {g}
        </span>
      ))}
      {granting.length > 3 && (
        <span className="text-xs text-gray-500 dark:text-gray-400">+{granting.length - 3}</span>
      )}
    </div>
  );
}

function AdminWorkflowsPage() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const navigate = useNavigate();
  const { user } = useAuth();
  // The executions of every user stay with full admins; content admins edit workflows.
  const isContentAdminOnly = Boolean(
    user?.permissions?.contentAdmin && !user?.permissions?.adminAccess && !user?.isAdmin
  );
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchTerm, setSearchTerm] = useFilterState('q', '');
  const [filterEnabled, setFilterEnabled] = useFilterState('enabled', 'all');
  const [uploading, setUploading] = useState(false);
  // A failed row action (clone) — shown inline above the list, not in alert().
  const [actionError, setActionError] = useState(null);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();
  // Groups by id, for the "Visible to" column; null until loaded or when they
  // cannot be read (the column then shows a dash rather than a wrong answer).
  const [groups, setGroups] = useState(null);
  // The health of each workflow by id; null until loaded or when it cannot be read (the column
  // then shows a dash).
  const [health, setHealth] = useState(null);
  // How much workflows are used in all, and the days it covers; null until loaded.
  const [use, setUse] = useState(null);

  useEffect(() => {
    void loadWorkflows();
    fetchAdminGroups()
      .then(result => setGroups(result?.groups || {}))
      .catch(() => setGroups(null));
    makeAdminApiCall('/admin/workflow-health')
      .then(response => {
        const { items = [], use: counted = null, days } = response.data || {};
        setHealth(Object.fromEntries(items.map(item => [item.workflowId, item])));
        setUse(counted ? { ...counted, days } : null);
      })
      .catch(() => setHealth(null));
  }, []);

  const loadWorkflows = async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await fetchAdminWorkflows();
      setWorkflows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
      setWorkflows([]);
    } finally {
      setLoading(false);
    }
  };

  const handleToggleWorkflow = async workflowId => {
    try {
      await toggleAdminWorkflow(workflowId);
      await loadWorkflows();
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  };

  /**
   * Opens the delete dialog once the server said what names the workflow
   * (apps, agents, groups, its own triggers), so the dialog can list it. A
   * failed check still opens the dialog, which says so.
   */
  const handleDeleteWorkflow = async workflow => {
    const dependants = await fetchWorkflowDependants(workflow.id).catch(() => null);
    requestConfirm({
      ...deleteConfirmText({
        typeKey: 'workflow',
        typeFallback: 'workflow',
        name: getLocalizedContent(workflow.name, currentLanguage) || workflow.id,
        t
      }),
      consequences: workflowDeleteConsequences(dependants, { t, language: currentLanguage }),
      action: async () => {
        await deleteAdminWorkflow(workflow.id);
        await loadWorkflows();
      }
    });
  };

  const handleCloneWorkflow = async workflow => {
    setActionError(null);
    // `<id>-copy`, or the next free `<id>-copy-<n>`.
    const cloneId = copyId(
      workflow.id,
      workflows.map(w => w.id)
    );
    try {
      // Like a cloned model or prompt, the copy keeps the name: only the ID tells
      // the two apart (and an untranslated " (Copy)" suffix read wrong in German).
      // `legacy` is a label of the list, not part of the definition.
      // eslint-disable-next-line no-unused-vars
      const { legacy, ...definition } = workflow;
      await createAdminWorkflow({ ...definition, id: cloneId });
      await loadWorkflows();
    } catch (err) {
      if (getAdminApiErrorMessage(err).includes('already exists')) {
        setActionError(
          t(
            'admin.workflows.cloneExists',
            'A workflow with ID "{{id}}" already exists. Please rename it before cloning.',
            { id: cloneId }
          )
        );
      } else {
        setActionError(getAdminApiErrorMessage(err));
      }
    }
  };

  const downloadWorkflowConfig = async workflowId => {
    try {
      const response = await makeAdminApiCall(`/workflows/${workflowId}`);
      const workflow = response.data;
      const configData = JSON.stringify(workflow, null, 2);
      const blob = new Blob([configData], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `workflow-${workflowId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(t('admin.workflows.downloadError', { error: getAdminApiErrorMessage(err) }));
    }
  };

  const handleUploadConfig = async event => {
    const file = event.target.files[0];
    if (!file) return;
    if (!file.name.endsWith('.json')) {
      setError(t('admin.common.selectJsonFile', 'Please select a JSON file'));
      return;
    }
    setUploading(true);
    let workflowConfig;
    try {
      const fileContent = await file.text();
      workflowConfig = JSON.parse(fileContent);
      // A workflow of steps (schemaVersion 2) or a legacy one with nodes; the
      // server refuses a legacy one that adds old nodes and says why.
      const hasBody =
        workflowConfig.schemaVersion === 2
          ? Array.isArray(workflowConfig.steps)
          : Array.isArray(workflowConfig.nodes);
      if (!workflowConfig.id || !workflowConfig.name || !hasBody) {
        throw new Error('Invalid workflow config: missing required fields (id, name, steps)');
      }
      await createAdminWorkflow(workflowConfig);
      await loadWorkflows();
      event.target.value = '';
    } catch (err) {
      if (getAdminApiErrorMessage(err).includes('already exists')) {
        setError(t('admin.workflows.uploadExists', { id: workflowConfig?.id || 'unknown' }));
      } else if (err instanceof SyntaxError) {
        setError(t('admin.common.invalidJsonFile', 'Invalid JSON file format'));
      } else {
        setError(t('admin.workflows.uploadError', { error: getAdminApiErrorMessage(err) }));
      }
    } finally {
      setUploading(false);
    }
  };

  const filteredWorkflows = workflows.filter(workflow => {
    const matchesSearch =
      searchTerm === '' ||
      getLocalizedContent(workflow.name, currentLanguage)
        .toLowerCase()
        .includes(searchTerm.toLowerCase()) ||
      (workflow.description &&
        getLocalizedContent(workflow.description, currentLanguage)
          .toLowerCase()
          .includes(searchTerm.toLowerCase())) ||
      workflow.id.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesFilter =
      filterEnabled === 'all' ||
      (filterEnabled === 'enabled' && workflow.enabled !== false) ||
      (filterEnabled === 'disabled' && workflow.enabled === false);

    return matchesSearch && matchesFilter;
  });

  const columns = [
    {
      key: 'name',
      header: t('admin.workflows.table.name', 'Name'),
      sortable: true,
      sortAccessor: w => getLocalizedContent(w.name, currentLanguage),
      render: w => <WorkflowNameCell workflow={w} currentLanguage={currentLanguage} t={t} />
    },
    {
      key: 'version',
      header: t('admin.workflows.table.version', 'Version'),
      sortable: true,
      hideBelow: 'md',
      render: w => (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200">
          {w.version || '1'}
        </span>
      )
    },
    {
      key: 'nodes',
      header: t('admin.workflows.table.nodes', 'Steps'),
      sortable: true,
      sortAccessor: w => stepCountOf(w) ?? 0,
      hideBelow: 'md',
      align: 'right',
      render: w => stepCountOf(w) ?? '—'
    },
    {
      key: 'groups',
      header: t('admin.workflows.table.visibleTo', 'Visible to'),
      hideBelow: 'lg',
      render: w => <VisibleToCell workflow={w} groups={groups} t={t} />
    },
    {
      key: 'health',
      header: t('admin.workflows.table.health', 'Last 30 days'),
      sortable: true,
      sortAccessor: w => health?.[w.id]?.failedShare ?? -1,
      hideBelow: 'md',
      render: w => (
        <WorkflowHealthCell
          workflow={w}
          health={health ? (health[w.id] ?? null) : undefined}
          t={t}
        />
      )
    },
    {
      key: 'status',
      header: t('admin.workflows.table.status', 'Status'),
      sortable: true,
      sortAccessor: w => (w.enabled !== false ? 1 : 0),
      render: w => (
        <span
          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
            w.enabled !== false
              ? 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300'
              : 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-300'
          }`}
        >
          {w.enabled !== false
            ? t('admin.workflows.enabled', 'Enabled')
            : t('admin.workflows.disabled', 'Disabled')}
        </span>
      )
    }
  ];

  const actions = [
    {
      id: 'edit',
      label: t('admin.workflows.edit', 'Edit'),
      icon: 'pencil',
      priority: 'primary',
      onClick: w => navigate(`/admin/workflows/${w.id}`)
    },
    {
      id: 'visual',
      label: t('admin.workflows.openStepEditor', 'Edit the steps'),
      icon: 'share',
      priority: 'primary',
      hidden: w => w.legacy,
      onClick: w => navigate(`/admin/workflows/${w.id}/edit`)
    },
    {
      // A legacy workflow opens as a draft of steps, with what is left to do.
      id: 'convert',
      label: t('admin.workflows.convert', 'Convert to steps'),
      icon: 'arrows-right-left',
      hidden: w => !w.legacy,
      onClick: w => navigate(`/admin/workflows/new/edit?convert=${encodeURIComponent(w.id)}`)
    },
    {
      id: 'toggle',
      label: t('admin.workflows.toggle', 'Toggle enabled'),
      icon: 'eye',
      onClick: w => handleToggleWorkflow(w.id)
    },
    {
      id: 'clone',
      label: t('admin.workflows.clone', 'Clone'),
      icon: 'copy',
      onClick: w => handleCloneWorkflow(w)
    },
    {
      id: 'download',
      label: t('admin.workflows.download', 'Download Config'),
      icon: 'download',
      onClick: w => downloadWorkflowConfig(w.id)
    },
    {
      id: 'delete',
      label: t('admin.workflows.delete', 'Delete'),
      icon: 'trash',
      destructive: true,
      onClick: w => handleDeleteWorkflow(w)
    }
  ];

  if (error) {
    return (
      <AdminLoadError
        title={t('admin.workflows.loadError', 'Error loading workflows')}
        message={error}
      />
    );
  }

  return (
    <div>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="sm:flex sm:items-center">
          <div className="sm:flex-auto">
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {t('admin.workflows.title', 'Workflows')}
            </h1>
            <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
              {t(
                'admin.workflows.subtitle',
                'Create, edit, and manage agentic workflows for your $t(product.name)'
              )}
            </p>
          </div>
          <div className="mt-4 sm:mt-0 sm:ml-16 sm:flex-none">
            <div className="flex flex-wrap gap-2">
              {!isContentAdminOnly && (
                <button
                  onClick={() => navigate('/admin/workflows/executions')}
                  className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 sm:w-auto"
                >
                  <Icon name="list" className="h-4 w-4 mr-2" />
                  {t('admin.workflows.viewExecutions', 'Show runs')}
                </button>
              )}
              <button
                onClick={() => navigate('/admin/workflows/new')}
                className="inline-flex items-center justify-center rounded-md border border-transparent bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 sm:w-auto"
              >
                <Icon name="plus" className="h-4 w-4 mr-2" />
                {t('admin.workflows.createNew', 'Create New Workflow')}
              </button>
              <UploadConfigButton
                onChange={handleUploadConfig}
                uploading={uploading}
                title={t('admin.workflows.uploadConfigTitle', 'Upload Workflow Config')}
                uploadingLabel={t('admin.workflows.uploading', 'Uploading...')}
                label={t('admin.workflows.uploadConfig', 'Upload Config')}
              />
            </div>
          </div>
        </div>

        {actionError && (
          <AdminLoadError
            message={actionError}
            framed={false}
            className="mt-4"
            action={{ label: t('common.dismiss', 'Dismiss'), onClick: () => setActionError(null) }}
          />
        )}

        <LegacyWorkflowsNotice legacyCount={workflows.filter(w => w.legacy).length} />

        <WorkflowUsePanel use={use} days={use?.days} />

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <SearchInput
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder={t('admin.workflows.searchPlaceholder', 'Search workflows...')}
          />
          <FilterSelect
            label={t('admin.workflows.statusLabel', 'Status')}
            value={filterEnabled}
            onChange={setFilterEnabled}
            options={[
              { value: 'all', label: t('admin.workflows.filterAll', 'All Workflows') },
              { value: 'enabled', label: t('admin.workflows.filterEnabled', 'Enabled Only') },
              { value: 'disabled', label: t('admin.workflows.filterDisabled', 'Disabled Only') }
            ]}
          />
        </div>

        <div className="mt-6">
          <DataTable
            columns={columns}
            data={filteredWorkflows}
            getRowId={w => w.id}
            persistKey="admin.workflows"
            actions={actions}
            loading={loading}
            empty={{
              icon: 'share',
              title: t('admin.workflows.noWorkflows', 'No workflows found'),
              description: t(
                'admin.workflows.noWorkflowsDescription',
                'Get started by creating a new workflow.'
              )
            }}
          />
        </div>

        <WorkflowTriggersPanel />
      </div>
      <ConfirmDialog {...confirmDialogProps} />
    </div>
  );
}

export default AdminWorkflowsPage;
