// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ActionMenu from '../../../shared/components/ActionMenu';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Badge from '../../../shared/components/Badge';
import UsageText from '../../../shared/components/UsageText';
import StatusBadge from './StatusBadge';
import { runLabelOf } from '../utils/runRows';

const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled']);

/**
 * One run on My runs: the whole row opens the run; it names the workflow and
 * the value the run was started with, with its label (or, without one, the
 * time it started), what it used, its state, and a menu with Download, Archive and Delete.
 *
 * @param {Object} props
 * @param {Object} props.execution - An item of `GET /api/workflows/my-executions`
 * @param {Object|null} [props.workflow] - The workflow it ran, for the label of its input
 * @param {(execution: Object) => void} props.onDownload
 * @param {(execution: Object, archived: boolean) => void} props.onArchive
 * @param {(execution: Object) => void} props.onDelete
 * @returns {JSX.Element}
 */
function RunRow({ execution, workflow = null, onDownload, onArchive, onDelete }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const name = getLocalizedContent(execution.workflowName, language) || execution.workflowId;
  const label = runLabelOf(execution, workflow, language);
  const started = Date.parse(execution.startedAt || '');
  const time = Number.isFinite(started)
    ? new Date(started).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    : '';
  const archived = execution.archived === true;
  const running = execution.status === 'running';

  const items = [
    ...(TERMINAL_STATES.has(execution.status)
      ? [
          {
            id: 'download',
            label: t('workflows.myRuns.download', 'Download the result'),
            icon: 'download',
            onSelect: () => onDownload(execution)
          }
        ]
      : []),
    {
      id: 'archive',
      label: archived
        ? t('workflows.executionCard.unarchive', 'Unarchive')
        : t('workflows.executionCard.archive', 'Archive'),
      icon: 'archive-box',
      onSelect: () => onArchive(execution, !archived)
    },
    ...(running
      ? []
      : [
          {
            id: 'delete',
            label: t('workflows.myRuns.delete', 'Delete…'),
            icon: 'trash',
            danger: true,
            onSelect: () => onDelete(execution)
          }
        ])
  ];

  return (
    <li
      className={`relative flex items-center gap-3 px-4 py-3 first:rounded-t-lg last:rounded-b-lg hover:bg-surface-muted focus-within:bg-surface-muted ${
        archived ? 'opacity-70' : ''
      }`}
      data-testid="my-run-row"
    >
      <div className="min-w-0 flex-1">
        <Link
          to={`/workflows/runs/${encodeURIComponent(execution.executionId)}`}
          state={{ from: '/workflows/runs' }}
          className="block truncate font-medium text-fg focus:outline-hidden after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:rounded-md"
        >
          {name}
        </Link>
        <p className="truncate text-sm text-fg-secondary">
          {label
            ? t('workflows.myRuns.label', '{{label}}: {{value}}', label)
            : t('workflows.myRuns.startedAt', 'Started at {{time}}', { time })}
          {archived && ` · ${t('workflows.executionCard.archived', 'Archived')}`}
        </p>
        <UsageText
          usage={execution.usage}
          testId="my-run-usage"
          className="block text-xs text-fg-muted"
        />
      </div>
      {execution.source === 'test' && (
        <Badge tone="neutral" variant="outline" className="shrink-0">
          {t('workflows.test.label', 'Test')}
        </Badge>
      )}
      <StatusBadge status={execution.status} leftOut={execution.leftOut} className="shrink-0" />
      {label && time && (
        <time
          dateTime={execution.startedAt}
          className="hidden shrink-0 text-sm tabular-nums text-fg-muted sm:block"
        >
          {time}
        </time>
      )}
      <div className="relative z-10 shrink-0">
        <ActionMenu
          label={t('workflows.myRuns.more', 'More actions for this run of {{name}}', { name })}
          items={items}
          testId="my-run-menu"
        />
      </div>
    </li>
  );
}

export default RunRow;
