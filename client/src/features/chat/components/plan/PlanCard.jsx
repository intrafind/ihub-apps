// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { apiClient } from '../../../../api/client';
import { useOptionalAuth } from '../../../../shared/contexts/authContextValue';
import { useFeatureFlags } from '../../../../shared/hooks/useFeatureFlags';
import { useUserWorkflowSettings } from '../../../workflows/hooks/useUserWorkflows';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import Icon from '../../../../shared/components/Icon';
import UsageText from '../../../../shared/components/UsageText';
import StepActivity from './StepActivity';
import { numberedSteps, revisionText } from './planRevisionText';

/** How often the plan of a run that still works is read again, in milliseconds. */
const PLAN_REFRESH_MS = 2000;

/** Icon and colour per step status; the status is always written out too. */
const STEP_LOOK = {
  pending: { icon: 'clock', className: 'text-fg-muted' },
  running: { icon: 'arrow-path', className: 'text-info', animate: true },
  waiting: { icon: 'user', className: 'text-warning' },
  completed: { icon: 'check-circle', className: 'text-success' },
  failed: { icon: 'x-circle', className: 'text-danger' },
  skipped: { icon: 'minus-circle', className: 'text-fg-muted' },
  unknown: { icon: 'exclamation-triangle', className: 'text-warning' }
};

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
 * A run whose plan can still change: its card reads the plan again now and
 * then. A paused run waits for an answer and goes on when it gets one.
 */
function isActive(status) {
  return (
    status === 'running' || status === 'waiting' || status === 'pending' || status === 'paused'
  );
}

/**
 * The changes to a plan, oldest first: each says what it added, changed and
 * took out, and why (`GET /api/runs/{runId}/plan/revisions`).
 */
function PlanHistory({ runId, revision, language }) {
  const { t } = useTranslation();
  const [items, setItems] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    apiClient
      .get(`/runs/${encodeURIComponent(runId)}/plan/revisions`, { params: { lang: language } })
      .then(response => {
        if (!active) return;
        setItems(Array.isArray(response.data?.items) ? response.data.items : []);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [runId, revision, language]);

  if (failed && !items) {
    return (
      <p className="text-sm text-fg-muted-strong">
        {t('plan.history.unavailable', 'The changes to this plan cannot be shown.')}
      </p>
    );
  }
  if (!items) return null;
  return (
    <ol className="space-y-3" data-testid="plan-history">
      {items.map(item => {
        const text = revisionText(t, item);
        const at = item.createdAt ? new Date(item.createdAt) : null;
        return (
          <li key={item.revision} className="text-sm">
            <p className="font-medium text-fg">
              {text.heading}
              {at && !Number.isNaN(at.getTime()) && (
                <time dateTime={item.createdAt} className="ml-2 text-xs font-normal text-fg-muted">
                  {at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}
                </time>
              )}
            </p>
            {text.changes.map(line => (
              <p key={line} className="text-fg-muted-strong">
                {line}
              </p>
            ))}
            {text.why && (
              <p className="text-fg-muted-strong">
                <span className="text-fg-muted">{t('plan.history.why', 'Why:')}</span> {text.why}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * "Save as workflow": a finished plan becomes a personal workflow of the
 * person, which opens in the step list editor
 * (`POST /api/user-workflows/_from-plan`).
 *
 * @param {Object} props
 * @param {string} props.runId
 */
function SaveAsWorkflow({ runId }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const announce = useAnnounce();
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const response = await apiClient.post('/user-workflows/_from-plan', { runId });
      navigate(`/workflows/mine/${encodeURIComponent(response.data.id)}`);
    } catch (error_) {
      const message =
        error_?.response?.data?.detail ||
        t('plan.saveAsWorkflow.failed', 'The plan could not be saved as a workflow.');
      setError(message);
      announce(message);
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={save}
        disabled={saving}
        className="inline-flex items-center gap-2 text-sm text-fg-muted-strong hover:text-fg disabled:opacity-60"
        data-testid="plan-save-as-workflow"
      >
        <Icon name="document-duplicate" className="h-4 w-4" aria-hidden="true" />
        {saving
          ? t('plan.saveAsWorkflow.saving', 'Saving…')
          : t('plan.saveAsWorkflow.button', 'Save as workflow')}
      </button>
      {error && (
        <p className="text-sm text-danger" data-testid="plan-save-as-workflow-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * "Save as workflow" for a person the server lets create personal workflows
 * (`GET /api/user-workflows/settings` → `canCreate`), as the other create
 * entries decide it.
 *
 * @param {Object} props
 * @param {string} props.runId
 */
function SaveAsWorkflowIfAllowed({ runId }) {
  const { settings } = useUserWorkflowSettings();
  if (settings?.canCreate !== true) return null;
  return <SaveAsWorkflow runId={runId} />;
}

/**
 * The plan of a planned agent's run, as one card in the answer: its steps with
 * the status of each, and the changes the agent made to it while it worked.
 * The same card shows a running plan and the plan of a finished answer after
 * a reload: both read the run's plan from the server
 * (`GET /api/runs/{runId}/plan`), so they cannot differ. The plan is read
 * only; approving it is the question card of the run.
 *
 * @param {Object} props
 * @param {string} props.runId - The run that writes its own plan (`refs.planned`).
 * @param {boolean} [props.loading] - The answer is still streaming.
 * @param {string} [props.version] - Changes when a step of the run starts, ends or waits,
 *   to read the plan again at once.
 */
function PlanCard({ runId, loading = false, version = '' }) {
  const { t, i18n } = useTranslation();
  const language = (i18n.language || 'en').slice(0, 2);
  const [plan, setPlan] = useState(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const stepsId = useId();
  const historyId = useId();
  const auth = useOptionalAuth();
  const featureFlags = useFeatureFlags();
  const inRouter = useInRouterContext();
  // A finished plan of this person's own run can be kept as a personal workflow.
  const canSave =
    inRouter &&
    auth?.isAuthenticated === true &&
    featureFlags.isEnabled('workflows', true) &&
    featureFlags.isEnabled('userWorkflows', false);

  // The status the last read found, so a failed read keeps polling a running plan.
  const statusRef = useRef(null);

  // A read is under way; a step that changes meanwhile asks for one more read
  // after it, so status changes faster than the answers never discard them.
  const inFlightRef = useRef(false);
  const queuedRef = useRef(false);
  const versionRef = useRef(version);
  useEffect(() => {
    if (versionRef.current === version) return;
    versionRef.current = version;
    if (inFlightRef.current) queuedRef.current = true;
    else setTick(value => value + 1);
  }, [version]);

  // The next read is planned once this one has settled, so a slow answer is
  // never thrown away by the read after it.
  useEffect(() => {
    let current = true;
    let timer = null;
    inFlightRef.current = true;
    queuedRef.current = false;
    const again = () => {
      inFlightRef.current = false;
      if (!current) return;
      if (queuedRef.current) {
        queuedRef.current = false;
        setTick(value => value + 1);
      } else if (loading || isActive(statusRef.current)) {
        timer = setTimeout(() => setTick(value => value + 1), PLAN_REFRESH_MS);
      }
    };
    apiClient
      .get(`/runs/${encodeURIComponent(runId)}/plan`, { params: { lang: language } })
      .then(response => {
        if (!current) return;
        statusRef.current = response.data?.status ?? null;
        setPlan(response.data);
        setFailed(false);
        again();
      })
      .catch(error => {
        if (!current) return;
        // The run or its plan is gone (no longer kept: 404, or its definition was removed): the card says so
        // instead of showing the last plan it read. Other failures keep it.
        const gone =
          error?.response?.status === 404 ||
          error?.response?.data?.code === 'WORKFLOW_DEFINITION_MISSING';
        if (gone) {
          statusRef.current = null;
          setPlan(null);
        }
        setFailed(true);
        again();
      });
    return () => {
      current = false;
      inFlightRef.current = false;
      clearTimeout(timer);
    };
  }, [runId, language, tick, loading]);

  if (failed && !plan) {
    return (
      <section className="rounded-lg border border-line bg-surface p-3" data-testid="plan-card">
        <p className="text-sm text-fg-muted-strong">
          {t(
            'plan.unavailable',
            'The plan of this answer cannot be shown. It may no longer be kept.'
          )}
        </p>
      </section>
    );
  }
  if (!plan) return null;

  const rows = numberedSteps(plan.steps);
  const topLevel = rows.filter(row => row.depth === 0);
  const total = topLevel.length;
  const stepsDone = topLevel.filter(row => row.step.status === 'completed').length;
  const changes = Math.max(0, (plan.revision || 1) - 1);
  return (
    <section
      className="rounded-lg border border-line bg-surface p-3"
      aria-label={t('plan.title', 'Plan')}
      data-testid="plan-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-fg">
          <button
            type="button"
            onClick={() => setOpen(value => !value)}
            aria-expanded={open}
            aria-controls={stepsId}
            className="inline-flex items-center gap-2 text-left"
          >
            <Icon
              name="chevron-down"
              className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
            {t('plan.title', 'Plan')}
          </button>
        </h3>
        <span className="text-sm text-fg-muted" data-testid="plan-summary">
          {t('plan.stepsDone', '{{done}} of {{total}} steps done', {
            done: stepsDone,
            total
          })}
        </span>
        <UsageText usage={plan.usage} testId="plan-usage" className="text-sm text-fg-muted" />
        {changes > 0 && (
          <span className="text-sm text-fg-muted">
            {t('plan.changedTimes', 'Changed {{count}} times', { count: changes })}
          </span>
        )}
      </div>
      <div id={stepsId} hidden={!open} className="mt-2">
        <ol className="space-y-1" data-testid="plan-steps">
          {rows.map(({ step, number, depth }) => {
            const look = STEP_LOOK[step.status] || STEP_LOOK.pending;
            return (
              <li key={step.id} className={`text-sm ${depth > 0 ? 'ml-8' : ''}`}>
                <div className="flex flex-wrap items-center gap-x-2 sm:flex-nowrap">
                  <span className="w-8 shrink-0 text-right tabular-nums text-fg-subtle">
                    {number}
                  </span>
                  <Icon
                    name={look.icon}
                    className={`h-4 w-4 shrink-0 ${look.className} ${look.animate ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 break-words text-fg">{step.title}</span>
                  <UsageText
                    usage={step.usage}
                    testId={`step-usage-${step.id}`}
                    className="w-full pl-16 text-xs text-fg-muted order-last sm:order-none sm:w-auto sm:shrink-0 sm:pl-0"
                  />
                  <span className={`shrink-0 text-xs ${look.className}`}>
                    {t(`plan.status.${step.status}`, STATUS_FALLBACK[step.status] || step.status)}
                  </span>
                </div>
                <StepActivity step={step} className="ml-10 mt-1" />
              </li>
            );
          })}
        </ol>
        <div className="mt-3 border-t border-line pt-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen(value => !value)}
              aria-expanded={historyOpen}
              aria-controls={historyId}
              className="inline-flex items-center gap-2 text-sm text-fg-muted-strong hover:text-fg"
            >
              <Icon
                name="chevron-down"
                className={`h-4 w-4 transition-transform ${historyOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
              {t('plan.history.title', 'History of the plan')}
            </button>
            {canSave && plan.status === 'completed' && plan.locked === false && (
              <SaveAsWorkflowIfAllowed runId={runId} />
            )}
          </div>
          <div id={historyId} hidden={!historyOpen} className="mt-2">
            {historyOpen && (
              <PlanHistory runId={runId} revision={plan.revision} language={language} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export default PlanCard;
