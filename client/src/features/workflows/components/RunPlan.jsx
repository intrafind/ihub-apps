// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import Icon from '../../../shared/components/Icon';

/** Icon and colours per step status; the status is always written out too (a11y). */
const STEP_STATUS = {
  pending: { icon: 'clock', className: 'text-gray-500 dark:text-gray-400' },
  running: { icon: 'arrow-path', className: 'text-blue-700 dark:text-blue-300', animate: true },
  waiting: { icon: 'pause', className: 'text-yellow-700 dark:text-yellow-300' },
  completed: { icon: 'check-circle', className: 'text-green-700 dark:text-green-300' },
  failed: { icon: 'x-circle', className: 'text-red-700 dark:text-red-300' },
  skipped: { icon: 'minus-circle', className: 'text-gray-500 dark:text-gray-400' }
};

const STATUS_FALLBACK = {
  pending: 'Not started',
  running: 'Running',
  waiting: 'Waiting',
  completed: 'Done',
  failed: 'Failed',
  skipped: 'Skipped'
};

/**
 * The plan of a version 2 workflow run: its steps, in the order of the
 * definition the run started with, with the status of each and the short
 * hash of that definition. The server sends the titles in the reader's
 * language (`GET /api/runs/{runId}/plan`).
 *
 * @param {Object} props
 * @param {string} props.runId - The execution id (the run id).
 * @param {string} [props.version] - Changes whenever the run's state changes, to read the plan again.
 */
function RunPlan({ runId, version }) {
  const { t, i18n } = useTranslation();
  const [plan, setPlan] = useState(null);
  const [failed, setFailed] = useState(false);
  const language = (i18n.language || 'en').slice(0, 2);

  useEffect(() => {
    let active = true;
    apiClient
      .get(`/runs/${encodeURIComponent(runId)}/plan`, { params: { lang: language } })
      .then(response => {
        if (!active) return;
        setPlan(response.data);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [runId, version, language]);

  if (failed && !plan) {
    return (
      <section className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          {t('workflows.plan.unavailable', 'The steps of this run cannot be shown.')}
        </p>
      </section>
    );
  }
  if (!plan) return null;

  const topLevel = plan.steps.filter(step => !step.parent);
  return (
    <section
      className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-4"
      aria-labelledby="run-plan-heading"
    >
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-3">
        <h2
          id="run-plan-heading"
          className="text-base font-semibold text-gray-900 dark:text-gray-100"
        >
          {t('workflows.plan.title', 'Steps')}
        </h2>
        <span
          className="text-xs text-gray-500 dark:text-gray-400 font-mono"
          title={t(
            'workflows.plan.definitionHint',
            'The version of the workflow this run started with. Changes to the workflow apply to new runs only.'
          )}
        >
          {t('workflows.plan.definition', 'Version {{hash}}', {
            hash: String(plan.definitionHash || '')
              .replace(/^sha256:/, '')
              .slice(0, 12)
          })}
        </span>
      </div>
      <ol className="space-y-2">
        {topLevel.map((step, index) => {
          const look = STEP_STATUS[step.status] || STEP_STATUS.pending;
          const children = plan.steps.filter(child => child.parent === step.id);
          return (
            <li key={step.id} className="text-sm">
              <div className="flex items-center gap-3">
                <span className="w-6 text-right text-gray-400 dark:text-gray-500 tabular-nums">
                  {index + 1}.
                </span>
                <Icon
                  name={look.icon}
                  className={`w-4 h-4 shrink-0 ${look.className} ${look.animate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="flex-1 min-w-0 truncate text-gray-900 dark:text-gray-100">
                  {step.title}
                </span>
                <span className={`text-xs ${look.className}`}>
                  {t(
                    `workflows.plan.status.${step.status}`,
                    STATUS_FALLBACK[step.status] || step.status
                  )}
                </span>
              </div>
              {children.length > 0 && (
                <ul className="ml-12 mt-1 space-y-1">
                  {children.map(child => (
                    <li key={child.id} className="text-xs text-gray-600 dark:text-gray-300">
                      {child.title}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default RunPlan;
