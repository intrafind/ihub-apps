// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import Icon from '../../../shared/components/Icon';
import ForEachRunRow from './ForEachRunRow';
import { stepKindLabel } from '../steps/stepLabels';

/** Icon and colours per step status; the status is always written out too (a11y). */
const STEP_STATUS = {
  pending: { icon: 'clock', className: 'text-fg-muted' },
  running: { icon: 'arrow-path', className: 'text-info', animate: true },
  waiting: { icon: 'pause', className: 'text-warning' },
  completed: { icon: 'check-circle', className: 'text-success' },
  failed: { icon: 'x-circle', className: 'text-danger' },
  skipped: { icon: 'minus-circle', className: 'text-fg-muted' },
  unknown: { icon: 'exclamation-triangle', className: 'text-warning' }
};

/** How often the plan of a running run is read again, in milliseconds. */
const PLAN_REFRESH_MS = 4000;

const STATUS_FALLBACK = {
  pending: 'Not started',
  running: 'Running',
  waiting: 'Waiting',
  completed: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  unknown: 'Outcome unknown'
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
  // A For each counts its items without a new step: while the run runs, the
  // plan is read again now and then so its progress row moves.
  const [tick, setTick] = useState(0);
  const running = plan?.status === 'running';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setTick(value => value + 1), PLAN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [running]);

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
  }, [runId, version, language, tick]);

  if (failed && !plan) {
    return (
      <section className="bg-surface rounded-lg shadow-md p-4">
        <p className="text-sm text-fg-muted-strong">
          {t('workflows.plan.unavailable', 'The steps of this run cannot be shown.')}
        </p>
      </section>
    );
  }
  if (!plan) return null;

  const topLevel = plan.steps.filter(step => !step.parent);
  return (
    <section className="bg-surface rounded-lg shadow-md p-4" aria-labelledby="run-plan-heading">
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-3">
        <h2 id="run-plan-heading" className="text-base font-semibold text-fg">
          {t('workflows.plan.title', 'Steps')}
        </h2>
        <span
          className="text-xs text-fg-muted font-mono"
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
                <span className="w-6 text-right text-fg-subtle tabular-nums">{index + 1}.</span>
                <Icon
                  name={look.icon}
                  className={`w-4 h-4 shrink-0 ${look.className} ${look.animate ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="flex-1 min-w-0 truncate text-fg">
                  {step.title}
                  {step.kind && step.title !== stepKindLabel(t, step.kind) && (
                    <span className="ml-2 text-xs text-fg-muted">
                      {stepKindLabel(t, step.kind)}
                    </span>
                  )}
                </span>
                <span className={`text-xs ${look.className}`}>
                  {t(
                    `workflows.plan.status.${step.status}`,
                    STATUS_FALLBACK[step.status] || step.status
                  )}
                </span>
              </div>
              {step.progress && <ForEachRunRow step={step} />}
              {children.length > 0 && (
                <ul
                  className="ml-12 mt-1 space-y-1"
                  aria-label={t('workflows.outline.body', 'For every item')}
                >
                  {children.map(child => (
                    <li key={child.id} className="text-xs text-fg-muted-strong">
                      {child.title}
                      {child.kind && child.title !== stepKindLabel(t, child.kind) && (
                        <span className="ml-2 text-fg-muted">{stepKindLabel(t, child.kind)}</span>
                      )}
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
