// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import RunStateBadge, { runStateLabel } from '../../../shared/components/RunStateBadge';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import useOverlayPanel from '../../../shared/hooks/useOverlayPanel';
import { buildAppHref } from '../../../utils/runtimeBasePath';
import NeedsAttentionCard from '../../chat/components/NeedsAttentionCard';
import useWorkflowExecution from '../hooks/useWorkflowExecution';
import { stepTitle } from '../steps/stepLabels';
import { runResultsOf, workflowRunState } from '../utils/runResults';
import { missingFieldsOf, startDataOf, startFieldsOf, startValuesOf } from '../utils/workflowStart';
import { withOriginals } from '../utils/workflowOriginals';
import { stepsThatAct, testedShapeOf } from '../utils/workflowTest';
import HumanCheckpoint from './HumanCheckpoint';
import RunPlan from './RunPlan';
import RunResult from './RunResult';
import { FormField } from './StartWorkflowModal';

const ACTIVE = new Set(['running', 'paused']);

/** What a test may do outside iHub, before it starts: which steps ask, and which do not. */
function EffectsNotice({ workflow }) {
  const { t, i18n } = useTranslation();
  const { asking, unasked } = stepsThatAct(workflow);
  const namesOf = steps =>
    steps
      .map(step =>
        t('workflows.test.stepName', '“{{name}}”', { name: stepTitle(t, step, i18n.language) })
      )
      .join(', ');
  return (
    <div className="mb-4 rounded-lg border border-line bg-surface-muted p-3 text-sm text-fg-secondary">
      <p>
        {t(
          'workflows.test.realRun',
          'A test is a real run with your rights. It uses your unsaved changes and saves nothing to the workflow.'
        )}
      </p>
      {asking.length > 0 && (
        <p className="mt-2" data-testid="test-steps-asking">
          {t(
            'workflows.test.asksFirst',
            'You are asked before these steps change anything in a connected system: {{steps}}.',
            { steps: namesOf(asking) }
          )}
        </p>
      )}
      {unasked.length > 0 && (
        <p
          className="mt-2 flex items-start gap-1.5 font-medium text-warning"
          data-testid="test-steps-unasked"
        >
          <Icon
            name="exclamation-triangle"
            className="mt-0.5 h-4 w-4 shrink-0"
            aria-hidden="true"
          />
          <span>
            {t(
              'workflows.test.actsUnasked',
              'These steps can use tools of connected systems without asking you: {{steps}}. If a tool can change data, the test really changes it.',
              { steps: namesOf(unasked) }
            )}
          </span>
        </p>
      )}
    </div>
  );
}

/** How much of an error the conversation is told: a message holds 2,000 characters. */
const ERROR_MAX = 1400;

/** What the conversation is told of a failed test: the step it stopped at, and the error. */
function failureInWords(t, language, steps, error) {
  const id = error.itemStepId || error.stepId;
  const step = (steps || []).find(entry => entry.id === id);
  const said = String(error.message || error).slice(0, ERROR_MAX);
  return step
    ? t(
        'workflows.conversation.fixTestStep',
        'The test stopped at the step “{{step}}” with this error: {{error}}\nPlease change the workflow so that it works.',
        { step: stepTitle(t, step, language).slice(0, 200), error: said }
      )
    : t(
        'workflows.conversation.fixTest',
        'The test stopped with this error: {{error}}\nPlease change the workflow so that it works.',
        { error: said }
      );
}

/** The run of the test: its state, a question it asks, its result and its steps with their values. */
function TestRun({ executionId, steps, outdated, onAgain, onFix, fixing }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const { state, loading, error, respondToCheckpoint, cancelExecution, refetch } =
    useWorkflowExecution(executionId);
  const [cancelling, setCancelling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const [leftOut, setLeftOut] = useState(null);
  const askedForWaitingRef = useRef(null);
  const announcedRef = useRef(null);

  const checkpoint = state?.pendingCheckpoint || null;
  const shownState = state
    ? checkpoint && state.status === 'running'
      ? 'waiting'
      : workflowRunState(state)
    : null;
  useEffect(() => {
    if (!shownState || announcedRef.current === shownState) return;
    if (announcedRef.current !== null) announce(runStateLabel(t, shownState));
    announcedRef.current = shownState;
  }, [shownState, announce, t]);

  if (!state) {
    return (
      <div className="p-4">
        {loading || !error ? (
          <LoadingSpinner message={t('workflows.loadingExecution', 'Loading run…')} />
        ) : (
          <p className="text-sm text-danger">{error}</p>
        )}
      </div>
    );
  }

  const active = ACTIVE.has(state.status);
  const results = active ? [] : runResultsOf(state);
  const lastError = state.errors?.[state.errors.length - 1];

  const cancelFailedText = t(
    'workflows.test.cancelFailed',
    'The test could not be cancelled. Please try again.'
  );
  const cancel = async () => {
    setCancelling(true);
    setCancelFailed(false);
    try {
      await cancelExecution();
    } catch {
      setCancelFailed(true);
      announce(cancelFailedText);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4" data-testid="workflow-test-run">
      <div className="flex flex-wrap items-center gap-3">
        <RunStateBadge state={shownState} size="md" />
        <div className="ml-auto flex items-center gap-2">
          {active ? (
            <Button variant="secondary" size="sm" loading={cancelling} onClick={cancel}>
              {t('workflows.test.cancel', 'Cancel test')}
            </Button>
          ) : (
            <Button size="sm" onClick={onAgain}>
              <Icon name="refresh" className="h-4 w-4" aria-hidden="true" />
              {t('workflows.test.again', 'Test again')}
            </Button>
          )}
        </div>
      </div>
      {cancelFailed && <p className="text-sm text-danger">{cancelFailedText}</p>}
      {outdated && (
        <p className="flex items-start gap-1.5 text-xs text-fg-secondary">
          <Icon name="information-circle" className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t(
            'workflows.test.outdated',
            'You changed the workflow after this test started. Test again to see the change.'
          )}
        </p>
      )}
      {checkpoint && (
        <HumanCheckpoint
          key={checkpoint.id}
          checkpoint={checkpoint}
          onRespond={respondToCheckpoint}
          displayData={checkpoint.displayData}
        />
      )}
      {state.needsAttention && (
        <NeedsAttentionCard
          runId={executionId}
          headingLevel={3}
          onRunAgain={refetch}
          revision={`${state.status}:${state.updatedAt || ''}`}
        />
      )}
      {state.status === 'failed' && !state.needsAttention && (
        <div className="rounded-xl border border-line bg-danger-subtle p-3 text-sm">
          <p className="font-medium text-danger-strong">
            {t('workflows.run.failed', 'The run stopped with an error.')}
          </p>
          {lastError && (
            <p className="mt-1 wrap-anywhere text-fg-secondary">
              {lastError.message || String(lastError)}
            </p>
          )}
          {lastError && onFix && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              // Not `disabled`: pressing it starts the change, and it must keep the focus.
              aria-disabled={fixing ? 'true' : undefined}
              onClick={() => {
                if (!fixing) onFix(failureInWords(t, i18n.language, steps, lastError));
              }}
              data-testid="workflow-test-fix"
            >
              {t('workflows.test.fix', 'Fix it in the conversation')}
            </Button>
          )}
        </div>
      )}
      {results.length > 0 && (
        <RunResult
          entries={results}
          executionId={executionId}
          fileBase={`test-${executionId.replace(/^wf-exec-/, '').slice(0, 8)}`}
          partial={state.status === 'cancelled'}
          leftOut={leftOut}
        />
      )}
      <RunPlan
        runId={executionId}
        showValues
        version={`${state.status}:${state.updatedAt || ''}:${(state.completedNodes || []).length}`}
        onPlan={plan => {
          setLeftOut(plan?.leftOut ?? null);
          // A question asked before the stream was connected: read the run again, once per step.
          const waiting = (plan?.steps || [])
            .filter(step => step.status === 'waiting')
            .map(step => step.id)
            .join(',');
          if (waiting && !checkpoint && askedForWaitingRef.current !== waiting) {
            askedForWaitingRef.current = waiting;
            void refetch();
          }
        }}
      />
    </div>
  );
}

/**
 * Tests the workflow of an editor beside its steps, as `AppTestPanel` does for
 * an app: the start form of the workflow as it stands there, unsaved changes
 * included, then the run with what each step read and returned.
 *
 * On narrow screens the panel covers the editor and is a dialog there (see
 * `useOverlayPanel`). Closing it leaves a running test running; it is listed
 * under My runs.
 *
 * @param {Object} props
 * @param {Object} props.workflow - The version 2 workflow as the editor holds it.
 * @param {string|null} [props.workflowId] - The id of the saved workflow, if there is one.
 * @param {(request: {workflow: Object, initialData: Object, language: string}) =>
 *   Promise<{executionId: string}>} props.onTest - Starts the test run.
 * @param {(error: Error) => string} props.errorMessage - Why the test did not start.
 * @param {(error: Error|null) => void} [props.onProblems] - Shows what the server said about
 *   the steps; null when a new test starts.
 * @param {boolean} [props.disabled=false] - The workflow is being changed right now.
 * @param {(text: string) => void} [props.onFix] - Has the conversation change the workflow after a
 *   failed test. Where the panel covers the page it closes, so that the answer is seen.
 * @param {() => void} props.onClose
 */
function WorkflowTestPanel({
  workflow,
  workflowId = null,
  onTest,
  errorMessage,
  onProblems,
  disabled = false,
  onFix = null,
  onClose
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const acknowledgement = useAiAcknowledgement();
  const { panelRef, closeRef, overlay, dialogProps } = useOverlayPanel({ onClose });
  const [entered, setEntered] = useState({});
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(null);
  const [showMissing, setShowMissing] = useState(false);
  // The test that runs or ran, with the workflow it tested; null shows the start form.
  const [test, setTest] = useState(null);
  const fieldElementsRef = useRef({});

  const fields = useMemo(() => startFieldsOf(workflow), [workflow]);
  // The fields follow the draft: a value of an input that is gone is not sent.
  const values = useMemo(() => {
    const seeded = startValuesOf(workflow);
    return Object.fromEntries(
      fields.map(({ name }) => [name, name in entered ? entered[name] : seeded[name]])
    );
  }, [workflow, fields, entered]);
  const data = useMemo(() => startDataOf(workflow, values), [workflow, values]);
  const missing = useMemo(() => missingFieldsOf(fields, data), [fields, data]);
  const shape = useMemo(() => testedShapeOf(workflow), [workflow]);

  const change = (name, value) => {
    setEntered(current => ({ ...current, [name]: value }));
    setError(null);
  };

  const start = async () => {
    if (disabled) return;
    if (missing.length > 0) {
      setShowMissing(true);
      const node = fieldElementsRef.current[missing[0].name];
      node?.scrollIntoView?.({ block: 'center' });
      node?.querySelector('input, select, textarea, button')?.focus();
      return;
    }
    setStarting(true);
    setError(null);
    onProblems?.(null);
    try {
      const initialData = await withOriginals(workflow, data);
      const request = () => onTest({ workflow, initialData, language: i18n.language });
      // The AI-use notice has to be confirmed before an LLM run starts (#3326).
      const run = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(request)
        : await request();
      if (run) setTest({ executionId: run.executionId, shape });
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      announce(message);
      onProblems?.(err);
    } finally {
      setStarting(false);
    }
  };

  const title = t('workflows.test.title', 'Test workflow');
  const iconButton =
    'p-1.5 rounded-md text-fg-muted hover:text-fg hover:bg-control-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';

  return (
    <aside
      ref={panelRef}
      aria-label={title}
      tabIndex={-1}
      {...dialogProps}
      data-testid="workflow-test-panel"
      className="fixed inset-0 z-40 flex flex-col bg-bg focus:outline-hidden lg:static lg:z-auto lg:h-full lg:w-[45%] lg:min-w-[26rem] lg:max-w-3xl lg:shrink-0 lg:border-l lg:border-line"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-4 py-3">
        <Icon name="beaker" className="h-5 w-5 shrink-0 text-primary-fg" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-fg">{title}</h2>
          <p className="truncate text-xs text-fg-muted">
            {t('workflows.test.subtitle', 'Runs the steps as they stand in the editor')}
          </p>
        </div>
        {test && (
          <a
            href={buildAppHref(`/workflows/runs/${encodeURIComponent(test.executionId)}`)}
            target="_blank"
            rel="noopener noreferrer"
            className={iconButton}
            title={t('workflows.test.openRun', 'Open the run in a new tab')}
            aria-label={t('workflows.test.openRun', 'Open the run in a new tab')}
          >
            <Icon name="external-link" className="h-4 w-4" aria-hidden="true" />
          </a>
        )}
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className={iconButton}
          title={t('workflows.test.close', 'Close test panel')}
          aria-label={t('workflows.test.close', 'Close test panel')}
        >
          <Icon name="x-mark" className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {test ? (
        <TestRun
          key={test.executionId}
          executionId={test.executionId}
          steps={workflow.steps}
          outdated={test.shape !== shape}
          onAgain={() => setTest(null)}
          onFix={
            onFix
              ? text => {
                  if (overlay) onClose();
                  onFix(text);
                }
              : null
          }
          fixing={disabled}
        />
      ) : (
        // No <form>: the file and search pickers of the fields open inside this
        // element, and a button of theirs would submit it and start a test.
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          <EffectsNotice workflow={workflow} />
          {fields.length === 0 && (
            <p className="mb-4 text-sm text-fg-muted">
              {t('workflows.test.noInputs', 'The Start step asks for nothing.')}
            </p>
          )}
          {fields.map(field => (
            <FormField
              key={field.name}
              variable={field}
              value={values[field.name]}
              onChange={change}
              disabled={starting}
              language={i18n.language}
              workflowId={workflowId}
              error={
                showMissing && missing.includes(field)
                  ? t('workflows.startModal.fieldRequired', 'This field is required')
                  : undefined
              }
              fieldRef={node => {
                fieldElementsRef.current[field.name] = node;
              }}
            />
          ))}
          {error && (
            <p className="mb-4 text-sm text-danger" data-testid="test-start-error">
              {error}
            </p>
          )}
          <Button type="button" loading={starting} disabled={disabled} onClick={() => void start()}>
            <Icon name="play" className="h-4 w-4" aria-hidden="true" />
            {t('workflows.test.start', 'Start test')}
          </Button>
        </div>
      )}
    </aside>
  );
}

export default WorkflowTestPanel;
