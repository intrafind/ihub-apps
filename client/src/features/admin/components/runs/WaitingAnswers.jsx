// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { answerInteraction, fetchPendingInteractions } from '../../../../api';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import Drawer from '../../../../shared/components/Drawer';
import LoadingSpinner from '../../../../shared/components/LoadingSpinner';
import { interactionToCheckpoint } from '../../../../shared/run/interactionToCheckpoint';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { formatDateTime, formatRelative } from '../../../tasks/utils/taskFormat';
import HumanCheckpoint from '../../../workflows/components/HumanCheckpoint';
import { DataTable } from '../data-table';
import { CALLOUT_CLASS } from '../formStyles';
import { principalLabel } from './adminRunFormat';

/** The workflow a row waits in, or the run when its workflow is not known. */
function workflowLabel(row, language) {
  return getLocalizedContent(row.workflow?.name, language) || row.workflow?.id || row.runId;
}

/** Whom the run runs as: a visitor has no id, and a run of no person says so. */
function runsAs(t, row) {
  if (row.principal?.type === 'anonymous') {
    return t('admin.runs.waiting.visitor', 'Anonymous visitor');
  }
  if (row.waitsFor?.type === 'admins') return t('admin.runs.waiting.noPerson', 'No person');
  return principalLabel(t, row.principal);
}

/** Who can answer, in words. */
function waitsForLabel(t, row) {
  switch (row.waitsFor?.type) {
    case 'groups':
      return t('admin.runs.waiting.forGroups', 'Members of {{groups}}', {
        groups: row.waitsFor.groups.map(group => group.name || group.id).join(', ')
      });
    case 'admins':
      return t('admin.runs.waiting.forAdmins', 'An admin');
    default:
      return t('admin.runs.waiting.forOwner', 'The person who started the run');
  }
}

/**
 * The question of one row with its answer form. The list holds no question, so it is read when
 * the drawer opens, and the server records that read.
 */
function AnswerDrawer({ row, onClose, onAnswered }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState({ interaction: null, error: null });
  const id = row?.id ?? null;
  const announce = useAnnounce();

  useEffect(() => {
    if (!id) return undefined;
    let current = true;
    fetchPendingInteractions()
      .then(body => {
        if (!current) return;
        const interaction = body?.items?.find(item => item.id === id) || null;
        setState({
          interaction,
          error: interaction
            ? null
            : t('admin.runs.waiting.gone', 'This question was answered or its run ended.')
        });
      })
      .catch(err => {
        if (current) setState({ interaction: null, error: getAdminApiErrorMessage(err) });
      });
    return () => {
      current = false;
    };
  }, [id, t]);

  const { interaction, error } = state;
  // Said through the page's one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);
  return (
    <Drawer
      isOpen={Boolean(row)}
      onClose={onClose}
      size="md"
      bodyClassName="px-5 py-4"
      title={t('admin.runs.waiting.answerTitle', 'Answer the question')}
      description={row ? workflowLabel(row, i18n.language) : null}
      data-testid="waiting-answer-drawer"
    >
      {row && (
        <div className="space-y-4">
          <p className={CALLOUT_CLASS.info}>
            {row.waitsFor?.type === 'admins'
              ? t(
                  'admin.runs.waiting.answerHintNoPerson',
                  'This run belongs to no person. It continues with your answer. The audit log records that you read the question.'
                )
              : t(
                  'admin.runs.waiting.answerHint',
                  'You answer for the group. The run continues with the rights of {{user}}. If you are not a member of the group, the audit log records that you read the question.',
                  { user: runsAs(t, row) }
                )}
          </p>
          {error && (
            <p className={CALLOUT_CLASS.danger} data-testid="waiting-answer-error">
              {error}
            </p>
          )}
          {!interaction && !error && <LoadingSpinner size="sm" />}
          {interaction && (
            <HumanCheckpoint
              key={interaction.id}
              checkpoint={interactionToCheckpoint(interaction)}
              onRespond={async ({ response, data, skipped }) => {
                await answerInteraction(
                  interaction.runId,
                  interaction.id,
                  skipped ? { skipped: true } : { value: response, ...(data ? { data } : {}) },
                  { channel: 'queue' }
                );
                onAnswered(row);
              }}
            />
          )}
        </div>
      )}
    </Drawer>
  );
}

/**
 * Admin → Runs → Waiting for an answer: every question and approval that holds up a workflow
 * run, with who can answer it (`GET /api/admin/pending-interactions`). An admin answers those of
 * an approver group and of a run of no person; for the others only the owner can, and an admin
 * can stop the run. The Notifications page shows people their own and their groups' questions.
 *
 * @param {Object} props
 * @param {Object[]} props.items - The rows
 * @param {boolean} props.hasMore - More wait than are listed
 * @param {boolean} props.loading
 * @param {string|null} props.error
 * @param {() => void} props.onReload
 * @param {(row: Object) => void} props.onStop - Asks to stop the run of a row
 * @param {() => void} props.onAnswered - An answer was accepted
 * @param {number} props.now - For how long each one waits
 * @returns {JSX.Element}
 */
function WaitingAnswers({ items, hasMore, loading, error, onReload, onStop, onAnswered, now }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [answering, setAnswering] = useState(null);
  const close = useCallback(() => setAnswering(null), []);

  const columns = [
    {
      key: 'workflow',
      header: t('admin.runs.waiting.columns.workflow', 'Workflow'),
      sortable: true,
      sortAccessor: row => workflowLabel(row, language),
      maxWidth: 'sm',
      render: row => (
        <div className="min-w-0">
          <span className="block truncate">{workflowLabel(row, language)}</span>
          {row.stepTitle && (
            <span className="block truncate text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {t('admin.runs.waiting.step', 'Step: {{title}}', { title: row.stepTitle })}
            </span>
          )}
        </div>
      )
    },
    {
      key: 'waitsFor',
      header: t('admin.runs.waiting.columns.waitsFor', 'Who can answer'),
      sortable: true,
      sortAccessor: row => waitsForLabel(t, row),
      maxWidth: 'sm',
      render: row => waitsForLabel(t, row)
    },
    {
      key: 'principal',
      header: t('admin.runs.waiting.columns.runsAs', 'Runs as'),
      sortable: true,
      sortAccessor: row => runsAs(t, row),
      maxWidth: 'sm',
      truncate: true,
      hideBelow: 'md',
      render: row => <span title={row.principal?.id ?? undefined}>{runsAs(t, row)}</span>
    },
    {
      key: 'createdAt',
      header: t('admin.runs.waiting.columns.since', 'Waiting since'),
      sortable: true,
      render: row => (
        <time
          dateTime={row.createdAt || undefined}
          title={formatDateTime(row.createdAt, language)}
          className="whitespace-nowrap"
        >
          {formatRelative(row.createdAt, language, now) || '—'}
        </time>
      )
    }
  ];

  const actions = [
    {
      id: 'answer',
      label: t('admin.runs.waiting.answer', 'Answer…'),
      icon: 'chat-bubble-left-right',
      priority: 'primary',
      hidden: row => !row.mayAnswer,
      onClick: row => setAnswering(row)
    },
    {
      id: 'stop',
      label: t('admin.runs.stop.action', 'Stop run…'),
      icon: 'stop-circle',
      destructive: true,
      onClick: onStop
    }
  ];

  return (
    <div role="tabpanel" id="tabpanel-waiting" aria-labelledby="tab-waiting">
      <p className="mb-4 max-w-3xl text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
        {t(
          'admin.runs.waiting.intro',
          'Workflow runs that wait for a person. You can answer for a group and for a run that belongs to no person. Any other question only the person who started the run can answer: tell them, or stop the run.'
        )}
      </p>
      <DataTable
        columns={columns}
        data={items}
        getRowId={row => row.id}
        defaultSort={{ column: 'createdAt', direction: 'asc' }}
        actions={actions}
        loading={loading && items.length === 0}
        error={error}
        onRetry={onReload}
        errorTitle={t('admin.runs.waiting.loadError', 'The list could not be loaded')}
        empty={{
          icon: 'inbox',
          title: t('admin.runs.waiting.empty', 'No workflow run waits for an answer.')
        }}
      />
      {hasMore && (
        <p className="mt-2 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.runs.waiting.more', 'Only the {{count}} oldest are listed.', {
            count: items.length
          })}
        </p>
      )}
      {/* Keyed: a question is read once, for the row it was opened from. */}
      <AnswerDrawer
        key={answering?.id ?? 'closed'}
        row={answering}
        onClose={close}
        onAnswered={row => {
          // The answer can arrive after another question was opened: that one stays open.
          setAnswering(open => (open?.id === row.id ? null : open));
          onAnswered(row);
        }}
      />
    </div>
  );
}

export default WaitingAnswers;
