// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatElapsed } from './runs/adminRunFormat';

/** One number with its name and, below, what it is a part of. */
function UseFigure({ label, value, detail, testId }) {
  return (
    <div
      className="rounded-lg bg-admin-surface px-4 py-3 shadow-xs dark:bg-admin-surface-dark"
      data-testid={testId}
    >
      <dt className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-admin-fg dark:text-admin-fg-dark">
        {value ?? '—'}
        {detail && (
          <span className="mt-0.5 block text-xs font-normal text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
            {detail}
          </span>
        )}
      </dd>
    </div>
  );
}

/**
 * Whether workflows are used: four numbers above the list of Admin → Workflows, counted by the
 * server from the runs of the last days (`GET /api/admin/workflow-health`, `use`).
 *
 * @param {Object} props
 * @param {Object|null} props.use - `{ workflows, people, runs, ended, finished, finishedShare,
 *   medianWaitSeconds }`; null: not loaded, or it could not be, and nothing is shown.
 * @param {number} props.days - The days the numbers cover.
 */
export default function WorkflowUsePanel({ use, days }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  if (!use) return null;
  const number = value => new Intl.NumberFormat(i18n.language).format(value ?? 0);
  return (
    <section aria-labelledby={headingId} className="mt-6" data-testid="workflow-use">
      <h2 id={headingId} className="text-sm font-semibold text-admin-fg dark:text-admin-fg-dark">
        {t('admin.workflows.use.title', 'Use in the last {{days}} days', { days })}
      </h2>
      <dl className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <UseFigure
          testId="workflow-use-workflows"
          label={t('admin.workflows.use.workflows', 'Workflows that ran')}
          value={number(use.workflows)}
          detail={t('admin.workflows.use.runs', {
            count: use.runs,
            runs: number(use.runs),
            defaultValue_one: '{{runs}} run',
            defaultValue_other: '{{runs}} runs'
          })}
        />
        <UseFigure
          testId="workflow-use-people"
          label={t('admin.workflows.use.people', 'People who ran one')}
          value={number(use.people)}
          detail={t('admin.workflows.use.peopleDetail', 'without scheduled runs')}
        />
        <UseFigure
          testId="workflow-use-finished"
          label={t('admin.workflows.use.finished', 'Runs that finished')}
          value={
            Number.isFinite(use.finishedShare)
              ? new Intl.NumberFormat(i18n.language, { style: 'percent' }).format(use.finishedShare)
              : null
          }
          detail={
            use.ended > 0
              ? t('admin.workflows.use.finishedDetail', '{{finished}} of {{ended}} ended runs', {
                  finished: number(use.finished),
                  ended: number(use.ended)
                })
              : t('admin.workflows.use.noneEnded', 'No run has ended yet')
          }
        />
        <UseFigure
          testId="workflow-use-wait"
          label={t('admin.workflows.use.wait', 'Wait for an answer')}
          value={
            Number.isFinite(use.medianWaitSeconds)
              ? formatElapsed(use.medianWaitSeconds * 1000)
              : null
          }
          detail={
            Number.isFinite(use.medianWaitSeconds)
              ? t('admin.workflows.use.waitDetail', 'median')
              : t('admin.workflows.use.noWait', 'No run waited for a person')
          }
        />
      </dl>
    </section>
  );
}
