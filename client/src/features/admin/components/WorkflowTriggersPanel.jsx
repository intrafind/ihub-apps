// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import {
  fetchAdminWorkflowTriggers,
  pauseWorkflowTrigger,
  resumeWorkflowTrigger
} from '../../../api/endpoints/workflowTriggers';
import { DataTable } from './data-table';

const PAUSE_LABELS = Object.freeze({
  admin: 'Paused by an administrator',
  owner_inactive: 'Paused: the person it runs as is inactive',
  owner_no_access: 'Paused: the person it runs as lost access',
  not_allowed: 'Paused: the person it runs as may not use triggers',
  too_often: 'Paused: runs more often than allowed',
  changed_by_editor: 'Paused: steps changed by someone else'
});

const MAIL_PROBLEM_LABELS = Object.freeze({
  not_connected: 'Outlook Mail has to be connected again',
  no_access: 'No access to the mailbox',
  unavailable: 'The mailbox could not be reached last time'
});

const OUTCOME_LABELS = Object.freeze({
  started: 'Started',
  held: 'Held',
  paused: 'Not started: paused',
  skipped: 'Nothing to start',
  failed: 'Could not start'
});

/** A date and time in the reader's language, or a dash. */
function formatWhen(iso, language) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The row id of a trigger. */
const rowId = row => `${row.workflowId}/${row.triggerId}`;

/**
 * Every schedule, webhook and mailbox that starts a workflow without a person: of the
 * workflow files and of personal workflows. Shows whom each runs as, when it
 * runs next, what came of its last fire and whether it is paused and why, and
 * lets an admin pause and resume it.
 */
function WorkflowTriggersPanel() {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetchAdminWorkflowTriggers();
      setRows(Array.isArray(response?.items) ? response.items : []);
    } catch (err) {
      setError(
        err?.message || t('admin.workflowTriggers.loadError', 'Could not load the triggers')
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const setPaused = useCallback(
    async (row, pause) => {
      setBusy(rowId(row));
      setError(null);
      try {
        const next = pause
          ? await pauseWorkflowTrigger(row.workflowId, row.triggerId)
          : await resumeWorkflowTrigger(row.workflowId, row.triggerId);
        setRows(current => current.map(item => (rowId(item) === rowId(row) ? next : item)));
        announce(
          pause
            ? t('admin.workflowTriggers.pausedAnnounce', 'Trigger paused')
            : t('admin.workflowTriggers.resumedAnnounce', 'Trigger resumed')
        );
      } catch (err) {
        setError(err?.message || t('admin.workflowTriggers.actionError', 'The change failed'));
      } finally {
        setBusy(null);
      }
    },
    [announce, t]
  );

  const columns = [
    {
      key: 'workflow',
      header: t('admin.workflowTriggers.table.workflow', 'Workflow'),
      sortable: true,
      sortAccessor: row => getLocalizedContent(row.workflowName, i18n.language) || row.workflowId,
      render: row => (
        <div className="min-w-0">
          <div className="truncate font-medium text-fg">
            {getLocalizedContent(row.workflowName, i18n.language) || row.workflowId}
          </div>
          <div className="text-xs text-fg-muted">
            {row.personal
              ? t('admin.workflowTriggers.personal', 'Personal workflow')
              : t('admin.workflowTriggers.file', 'Workflow file')}
          </div>
        </div>
      )
    },
    {
      key: 'kind',
      header: t('admin.workflowTriggers.table.kind', 'Runs'),
      render: row =>
        row.kind === 'webhook' ? (
          <span>
            {t('admin.workflowTriggers.webhook', 'When another system calls it')}
            {!row.hasSecret && (
              <span className="block text-xs text-warning">
                {t('admin.workflowTriggers.noSecret', 'No secret: every call is refused')}
              </span>
            )}
          </span>
        ) : row.kind === 'mail' ? (
          <span>
            {t('admin.workflowTriggers.mail', 'When a new mail arrives')}
            <span className="block text-xs text-fg-muted">
              {row.mailbox === 'me'
                ? t('admin.workflowTriggers.ownMailbox', 'Own mailbox')
                : row.mailbox}
            </span>
            {row.mailProblem && (
              <span className="block text-xs text-warning">
                {t(
                  `admin.workflowTriggers.mailProblem.${row.mailProblem}`,
                  MAIL_PROBLEM_LABELS[row.mailProblem] || MAIL_PROBLEM_LABELS.unavailable
                )}
              </span>
            )}
          </span>
        ) : (
          <span>
            {t('admin.workflowTriggers.schedule', 'On a schedule')}
            <span className="block font-mono text-xs text-fg-muted">
              {row.cron} · {row.timezone}
            </span>
          </span>
        )
    },
    {
      key: 'owner',
      header: t('admin.workflowTriggers.table.owner', 'Runs as'),
      sortable: true,
      sortAccessor: row => row.owner?.name || row.owner?.id || '',
      hideBelow: 'md',
      render: row =>
        row.owner ? (
          row.owner.name || row.owner.id
        ) : (
          <span className="text-fg-muted">
            {t('admin.workflowTriggers.system', 'System (until the workflow is saved again)')}
          </span>
        )
    },
    {
      key: 'nextRun',
      header: t('admin.workflowTriggers.table.nextRun', 'Next run'),
      sortable: true,
      sortAccessor: row => row.nextRun || '',
      hideBelow: 'lg',
      render: row => formatWhen(row.nextRun, i18n.language)
    },
    {
      key: 'last',
      header: t('admin.workflowTriggers.table.last', 'Last time'),
      sortable: true,
      sortAccessor: row => row.lastFiredAt || '',
      hideBelow: 'md',
      render: row =>
        row.lastFiredAt ? (
          <span>
            {t(
              `admin.workflowTriggers.outcome.${row.lastOutcome}`,
              OUTCOME_LABELS[row.lastOutcome] || row.lastOutcome
            )}
            <span className="block text-xs text-fg-muted">
              {formatWhen(row.lastFiredAt, i18n.language)}
            </span>
          </span>
        ) : (
          <span className="text-fg-muted">{t('admin.workflowTriggers.never', 'Not yet')}</span>
        )
    },
    {
      key: 'status',
      header: t('admin.workflowTriggers.table.status', 'Status'),
      sortable: true,
      sortAccessor: row => (row.paused ? 0 : 1),
      render: row =>
        row.paused ? (
          <span
            className="inline-flex rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning"
            data-testid={`trigger-row-paused-${rowId(row)}`}
          >
            {t(
              `admin.workflowTriggers.paused.${row.paused.reason}`,
              PAUSE_LABELS[row.paused.reason] || PAUSE_LABELS.admin
            )}
          </span>
        ) : row.enabled === false ? (
          <span className="text-xs text-fg-muted">
            {t('admin.workflowTriggers.workflowDisabled', 'Workflow disabled')}
          </span>
        ) : (
          <span className="inline-flex rounded-full bg-success-subtle px-2 py-0.5 text-xs font-medium text-success">
            {t('admin.workflowTriggers.active', 'Active')}
          </span>
        )
    }
  ];

  const actions = [
    {
      id: 'pause',
      label: t('admin.workflowTriggers.pause', 'Pause'),
      icon: 'pause',
      priority: 'primary',
      hidden: row => row.paused?.reason === 'admin',
      disabled: row => busy === rowId(row),
      onClick: row => setPaused(row, true)
    },
    {
      id: 'resume',
      label: t('admin.workflowTriggers.resume', 'Resume'),
      icon: 'play',
      priority: 'primary',
      hidden: row => row.paused?.reason !== 'admin',
      disabled: row => busy === rowId(row),
      onClick: row => setPaused(row, false)
    }
  ];

  return (
    <section aria-labelledby="workflow-triggers-panel-heading" className="mt-10">
      <h2 id="workflow-triggers-panel-heading" className="text-lg font-semibold text-fg">
        {t('admin.workflowTriggers.title', 'Runs by themselves')}
      </h2>
      <p className="mt-1 mb-4 text-sm text-fg-muted">
        {t(
          'admin.workflowTriggers.subtitle',
          'Schedules, webhooks and mailboxes of all workflows, personal ones included. Each run acts as the person shown. A paused trigger starts nothing until you resume it.'
        )}
      </p>
      <div data-testid="workflow-triggers-panel">
        <DataTable
          columns={columns}
          data={rows}
          getRowId={rowId}
          actions={actions}
          loading={loading}
          error={error}
          onRetry={load}
          errorTitle={t('admin.workflowTriggers.loadError', 'Could not load the triggers')}
          empty={{
            icon: 'clock',
            title: t('admin.workflowTriggers.empty', 'No workflow runs by itself yet'),
            description: t(
              'admin.workflowTriggers.emptyDescription',
              'Add a schedule, a webhook or a mailbox under "When it runs" in the workflow editor.'
            )
          }}
        />
      </div>
    </section>
  );
}

export default WorkflowTriggersPanel;
