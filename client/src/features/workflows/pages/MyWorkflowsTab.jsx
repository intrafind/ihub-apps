// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import { deleteUserWorkflow, duplicateUserWorkflow, fetchUserWorkflow } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import Icon from '../../../shared/components/Icon';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useUserWorkflowList } from '../hooks';
import StartWorkflowModal from '../components/StartWorkflowModal';
import UserWorkflowCard from '../components/UserWorkflowCard';
import UserWorkflowShareDialog from '../components/UserWorkflowShareDialog';
import { userWorkflowErrorMessage } from '../utils/userWorkflowErrors';

const SCOPES = ['all', 'mine', 'shared'];

/**
 * The "My workflows" tab: the personal workflows the user built and those
 * others shared with them, with Run, Edit, Share, Make a copy and Delete as
 * the server's `permissions` allow.
 *
 * @param {Object} props
 * @param {{canCreate?: boolean}} props.settings - From `/api/user-workflows/settings`.
 */
function MyWorkflowsTab({ settings }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const { workflows, loading, error, refetch } = useUserWorkflowList(t);
  const [scope, setScope] = useState('all');
  const [running, setRunning] = useState(null);
  const [sharing, setSharing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);

  const nameOf = workflow => getLocalizedContent(workflow.name, i18n.language) || workflow.id;
  const visible = scope === 'all' ? workflows : workflows.filter(w => w.scope === scope);

  const handleRun = async workflow => {
    setActionError(null);
    try {
      const detail = await fetchUserWorkflow(workflow.id);
      setRunning({ ...detail.workflow, id: workflow.id });
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
    }
  };

  const handleDuplicate = async workflow => {
    setActionError(null);
    try {
      const copy = await duplicateUserWorkflow(workflow.id);
      announce(
        t('workflows.personal.copied', 'Copied as {{name}}', { name: nameOf(copy || workflow) })
      );
      await refetch();
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await deleteUserWorkflow(deleting.id);
      announce(t('workflows.personal.deleted', 'Deleted {{name}}', { name: nameOf(deleting) }));
      setDeleting(null);
      await refetch();
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  const newButton = settings?.canCreate && (
    <Link
      to="/workflows/mine/new"
      className="inline-flex items-center gap-2 rounded-control bg-action px-4 py-2 font-medium text-white hover:bg-action-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
    >
      <Icon name="plus" className="w-5 h-5" aria-hidden="true" />
      {t('workflows.personal.new', 'New workflow')}
    </Link>
  );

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
        <p className="text-danger mb-4">{error}</p>
        <button
          type="button"
          onClick={refetch}
          className="rounded-control bg-action px-4 py-2 text-white hover:bg-action-hover"
        >
          {t('common.retry', 'Retry')}
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <fieldset className="inline-flex rounded-control border border-line-control bg-control p-0.5">
          <legend className="sr-only">{t('workflows.personal.scope.label', 'Show')}</legend>
          {SCOPES.map(value => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              onClick={() => setScope(value)}
              className={`rounded-control px-3 py-1 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
                scope === value
                  ? 'bg-surface font-medium text-fg shadow-sm'
                  : 'text-fg-secondary hover:text-fg'
              }`}
            >
              {t(`workflows.personal.scope.${value}`)}
            </button>
          ))}
        </fieldset>
        {newButton}
      </div>

      {actionError && <p className="mb-4 text-sm text-danger">{actionError}</p>}

      {visible.length === 0 ? (
        <div className="text-center py-12">
          <Icon
            name="inbox"
            className="w-16 h-16 mx-auto text-fg-muted mb-4 opacity-50"
            aria-hidden="true"
          />
          <h2 className="text-lg font-medium text-fg mb-2">
            {scope === 'shared'
              ? t('workflows.personal.empty.sharedTitle', 'Nothing shared with you yet')
              : t('workflows.personal.empty.title', 'No workflows of your own yet')}
          </h2>
          <p className="text-fg-muted max-w-md mx-auto">
            {scope === 'shared'
              ? t(
                  'workflows.personal.empty.sharedBody',
                  'When someone shares a workflow with you, it shows up here.'
                )
              : t(
                  'workflows.personal.empty.body',
                  'Write down the steps of a task you repeat, such as "find the documents, summarise each one, write a report", and run it whenever you need it.'
                )}
          </p>
        </div>
      ) : (
        <div className="grid gap-6 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map(workflow => (
            <UserWorkflowCard
              key={workflow.id}
              workflow={workflow}
              onRun={handleRun}
              onEdit={w => navigate(`/workflows/mine/${encodeURIComponent(w.id)}`)}
              onShare={setSharing}
              onDuplicate={handleDuplicate}
              onDelete={setDeleting}
            />
          ))}
        </div>
      )}

      <StartWorkflowModal
        workflow={running}
        isOpen={Boolean(running)}
        onClose={() => setRunning(null)}
        startRequest={initialData =>
          apiClient.post(`/user-workflows/${encodeURIComponent(running.id)}/executions`, {
            initialData
          })
        }
        onStarted={data => {
          setRunning(null);
          navigate(`/workflows/runs/${data.executionId}`, { state: { from: '/workflows/mine' } });
        }}
      />

      {sharing && (
        <UserWorkflowShareDialog
          workflow={sharing}
          onClose={() => setSharing(null)}
          onSaved={() => {
            setSharing(null);
            void refetch();
          }}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        danger
        irreversible
        busy={busy}
        title={t('workflows.personal.confirmDelete', 'Delete workflow "{{name}}"?', {
          name: deleting ? nameOf(deleting) : ''
        })}
        message={t(
          'workflows.personal.confirmDeleteBody',
          'The workflow and its saved versions are removed. People it is shared with lose it too. Past runs stay.'
        )}
        confirmLabel={t('workflows.personal.actions.delete', 'Delete')}
        onConfirm={handleDelete}
        onDeny={() => setDeleting(null)}
      />
    </>
  );
}

export default MyWorkflowsTab;
