// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import Icon from '../../../shared/components/Icon';
import ForEachRunRow from './ForEachRunRow';
import { stepKindLabel } from '../steps/stepLabels';

/** Icon and colours per step status; the status is always written out too (a11y). */
const STEP_STATUS = {
  pending: { icon: 'clock', className: 'text-fg-muted' },
  running: { icon: 'arrow-path', className: 'text-info', animate: true },
  waiting: { icon: 'user', className: 'text-warning' },
  completed: { icon: 'check-circle', className: 'text-success' },
  failed: { icon: 'x-circle', className: 'text-danger' },
  skipped: { icon: 'minus-circle', className: 'text-fg-muted' },
  unknown: { icon: 'exclamation-triangle', className: 'text-warning' }
};

/**
 * What a plan says in one line: how many top-level steps are done, and how many
 * items of its For each steps failed.
 *
 * @param {{steps: Array<{parent?: string, status?: string, progress?: {failed?: number}}>}} plan
 * @returns {{stepsDone: number, itemsFailed: number, itemsTotal: number}}
 */
export function planSummaryOf(plan) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  const topLevel = steps.filter(step => !step.parent);
  return {
    stepsDone: topLevel.filter(step => step.status === 'completed').length,
    itemsFailed: topLevel.reduce((sum, step) => sum + (step.progress?.failed || 0), 0),
    itemsTotal: topLevel.reduce((sum, step) => sum + (step.progress?.total || 0), 0)
  };
}

/** How often the plan of a running run is read again, in milliseconds. */
const PLAN_REFRESH_MS = 4000;

const STATUS_FALLBACK = {
  pending: 'Not started',
  running: 'Running',
  waiting: 'Waiting for an answer',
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
 * @param {boolean} [props.folded=false] - Starts as one line ("3 steps done"), for a run that is over
 *   and whose result the page shows first; the person opens it.
 * @param {Function} [props.onPlan] - Called with each plan read, for what the page says about it.
 */
function RunPlan({ runId, version, folded = false, onPlan }) {
  const { t, i18n } = useTranslation();
  const [plan, setPlan] = useState(null);
  const [open, setOpen] = useState(!folded);
  // The page's callback, kept in a ref: a new function is no reason to read the plan again.
  const onPlanRef = useRef(onPlan);
  useEffect(() => {
    onPlanRef.current = onPlan;
  }, [onPlan]);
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
        onPlanRef.current?.(response.data);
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
  const { stepsDone, itemsFailed } = planSummaryOf(plan);
  const summary = [
    t('workflows.plan.stepsDone', '{{done}} of {{total}} steps done', {
      done: stepsDone,
      total: topLevel.length
    }),
    itemsFailed > 0 &&
      t('workflows.plan.itemsFailed', '{{count}} items failed', { count: itemsFailed })
  ]
    .filter(Boolean)
    .join(' · ');
  const hash = String(plan.definitionHash || '')
    .replace(/^sha256:/, '')
    .slice(0, 12);
  return (
    <section
      className="bg-surface rounded-xl border border-line p-4"
      aria-labelledby="run-plan-heading"
      data-testid="run-plan"
    >
      <div className={`flex items-baseline justify-between gap-2 flex-wrap ${open ? 'mb-3' : ''}`}>
        <h2 id="run-plan-heading" className="text-base font-semibold text-fg">
          <button
            type="button"
            onClick={() => setOpen(value => !value)}
            aria-expanded={open}
            aria-controls="run-plan-steps"
            className="inline-flex items-center gap-2 text-left"
          >
            <Icon
              name="chevron-down"
              className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
            {t('workflows.plan.title', 'Steps')}
          </button>
          <span
            className={`ml-2 text-sm font-normal ${itemsFailed > 0 ? 'text-warning' : 'text-fg-muted'}`}
            data-testid="run-plan-summary"
          >
            {summary}
          </span>
        </h2>
        <span
          className="text-xs text-fg-muted font-mono"
          title={t(
            'workflows.plan.definitionHint',
            'The version of the workflow this run started with. Changes to the workflow apply to new runs only.'
          )}
        >
          {t('workflows.plan.definition', 'Version {{hash}}', { hash })}
        </span>
      </div>
      <ol id="run-plan-steps" className="space-y-2" hidden={!open}>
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
              {step.note && (
                <p className="ml-12 mt-1 text-xs text-fg-muted-strong" data-testid="run-plan-note">
                  {step.note}
                </p>
              )}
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
