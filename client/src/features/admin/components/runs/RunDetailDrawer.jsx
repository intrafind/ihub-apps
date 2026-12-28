// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Drawer from '../../../../shared/components/Drawer';
import RunStateBadge from '../../../../shared/components/RunStateBadge';
import Badge from '../../../../shared/components/Badge';
import { formatDateTime } from '../../../tasks/utils/taskFormat';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { stepKindLabel } from '../../../workflows/steps/stepLabels';
import { UNSAVED_WORKFLOW_ID } from '../../../workflows/utils/workflowTest';
import CaseFileButton from '../CaseFileButton';
import { CALLOUT_CLASS, DANGER_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';
import {
  agentKindLabel,
  canStopSubAgent,
  elapsedMs,
  failureCategoryLabel,
  formatElapsed,
  isStoppable,
  principalLabel,
  processParts,
  runAgentLabel,
  runBadgeState,
  runEndReasonLabel,
  runKindLabel,
  runsAsLabel,
  subAgentReasonLabel,
  subAgentStateLabel,
  subAgentTone
} from './adminRunFormat';

function Section({ title, hint, children, headingRef }) {
  return (
    <section className="space-y-1">
      <h3
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-sm font-semibold text-admin-fg dark:text-admin-fg-dark focus:outline-hidden"
      >
        {title}
      </h3>
      {hint && (
        <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">{hint}</p>
      )}
      <dl
        className={
          'divide-y divide-gray-100 dark:divide-gray-700' /* palette-ok: row divider gray-100/700 as the other admin lists (ModelPickList); divide-admin-divider is gray-800 in dark */
        }
      >
        {children}
      </dl>
    </section>
  );
}

function Field({ label, children, testId }) {
  return (
    <div className="grid grid-cols-3 gap-3 py-1.5" data-testid={testId}>
      <dt className="text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">{label}</dt>
      <dd className="col-span-2 text-sm text-admin-fg dark:text-admin-fg-dark break-words">
        {children === null || children === undefined || children === '' ? '—' : children}
      </dd>
    </div>
  );
}

/** Tokens as a number in the reader's language, or the words for a sub-agent nobody counted. */
function tokensText(t, tokens, language) {
  return Number.isFinite(tokens)
    ? new Intl.NumberFormat(language).format(tokens)
    : t('admin.runs.subAgents.tokensUnknown', 'Not counted');
}

/**
 * One sub-agent of the run: where it stands, when it started and ended, why it ended and
 * what it used. Never its task, its report or a step: the server sends none of them.
 */
function SubAgentItem({ subAgent, number, language, onStop }) {
  const { t } = useTranslation();
  const reason = subAgentReasonLabel(t, subAgent.reason);
  return (
    <li
      data-testid="run-sub-agent"
      className={
        'rounded-lg border border-gray-200 p-3 dark:border-gray-700' /* palette-ok: fixed admin card border gray-200/700, as the other admin cards; no admin role for it */
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
            {t('admin.runs.subAgents.itemLabel', 'Sub-agent {{number}}', { number })}
          </span>
          <Badge tone={subAgentTone(subAgent.state)} size="sm" data-testid="run-sub-agent-state">
            {subAgentStateLabel(t, subAgent.state)}
          </Badge>
          {subAgent.background && (
            <Badge tone="neutral" variant="outline" size="sm">
              {t('admin.runs.subAgents.background', 'Works on after the answer')}
            </Badge>
          )}
        </div>
        {canStopSubAgent(subAgent) && (
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => onStop(subAgent)}
            aria-label={t('admin.runs.subAgents.stopLabel', 'Stop sub-agent {{number}}…', {
              number
            })}
            data-testid="run-sub-agent-stop"
          >
            {t('admin.runs.subAgents.stop', 'Stop sub-agent…')}
          </button>
        )}
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1 text-sm">
        <dt className="text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.runs.subAgents.started', 'Started')}
        </dt>
        <dd className="col-span-2 text-admin-fg dark:text-admin-fg-dark">
          {formatDateTime(subAgent.startedAt, language) || '—'}
        </dd>
        <dt className="text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.runs.subAgents.ended', 'Ended')}
        </dt>
        <dd className="col-span-2 text-admin-fg dark:text-admin-fg-dark">
          {formatDateTime(subAgent.endedAt, language) ||
            (subAgent.state === 'running'
              ? t('admin.runs.subAgents.notEnded', 'Not ended yet')
              : '—')}
        </dd>
        {reason && (
          <>
            <dt className="text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {t('admin.runs.subAgents.reason', 'Why it ended')}
            </dt>
            <dd
              className="col-span-2 text-admin-fg dark:text-admin-fg-dark"
              data-testid="run-sub-agent-reason"
            >
              {reason}
            </dd>
          </>
        )}
        <dt className="text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.runs.subAgents.tokens', 'Tokens')}
        </dt>
        <dd className="col-span-2 text-admin-fg dark:text-admin-fg-dark">
          {tokensText(t, subAgent.tokens, language)}
        </dd>
        <dt className="text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('admin.runs.subAgents.runId', 'Run ID')}
        </dt>
        <dd className="col-span-2 break-all font-mono text-xs text-admin-fg dark:text-admin-fg-dark">
          {subAgent.runId}
        </dd>
      </dl>
    </li>
  );
}

/**
 * Admin → Runs: the details of one run, opened from its row. It holds what the table leaves out,
 * in plain words: which server process picked the run up and when, until when the run is reserved
 * for it, how often it was started, whom it runs as and the model. Metadata only, as the list
 * sends it: no message and no tool argument.
 *
 * @param {Object} props
 * @param {Object|null} props.run - A row of `GET /api/admin/runs`; null when closed
 * @param {{paused?: boolean}|null} [props.pause] - `unattendedPause` of the list
 * @param {() => void} props.onClose
 * @param {(run: Object) => void} props.onStop - Asks to stop the run, or one of its sub-agents
 *   that works on after the answer (the page confirms)
 * @param {number} [props.now] - For the elapsed time (default: the time of the render)
 * @param {{ current: (HTMLElement|null) }} [props.focusAfterStopRef] - Set to the drawer's heading
 *   of the overview, which takes focus after a stop started here: the drawer stays open, and its
 *   Stop button goes away
 * @returns {JSX.Element}
 */
function RunDetailDrawer({ run, pause = null, onClose, onStop, now, focusAfterStopRef }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const process = processParts(run?.worker);
  const endReason = runEndReasonLabel(t, run?.endReason);
  const failure = failureCategoryLabel(t, run?.failureCategory);
  const failedStepKind = run?.failure?.stepKind ? stepKindLabel(t, run.failure.stepKind) : '';
  // Runs known from their summary only: no server process holds them as a job.
  const hasNoProcess = run?.kind === 'workflow' || run?.kind === 'subagent';
  const agentKind = agentKindLabel(t, run?.agentKind);
  const subAgents = Array.isArray(run?.subAgents) ? run.subAgents : [];
  const itself = run?.kind === 'subagent' ? run.subAgent || null : null;
  const itselfReason = subAgentReasonLabel(t, itself?.reason);
  // A sub-agent is stopped as a run of its own, of the same person as the run that started it.
  const stopSubAgent = subAgent =>
    onStop({
      runId: subAgent.runId,
      kind: 'subagent',
      createdAt: subAgent.startedAt,
      principal: run.principal,
      actsAs: run.actsAs,
      agentId: run.agentId,
      agentName: run.agentName,
      agentKind: run.agentKind
    });
  const claimAge = Number.isFinite(run?.claimAgeSeconds)
    ? formatElapsed(run.claimAgeSeconds * 1000)
    : '';

  return (
    <Drawer
      isOpen={Boolean(run)}
      onClose={onClose}
      size="md"
      bodyClassName="px-5 py-4"
      title={t('admin.runs.details.title', 'Run details')}
      description={run ? <span className="font-mono break-all">{run.runId}</span> : null}
      data-testid="run-detail-drawer"
      footer={
        run && isStoppable(run) ? (
          <div className="flex justify-end">
            <button type="button" className={DANGER_BUTTON_CLASS} onClick={() => onStop(run)}>
              {t('admin.runs.stop.action', 'Stop run…')}
            </button>
          </div>
        ) : null
      }
    >
      {run && (
        <div className="space-y-6">
          {run.integrity && (
            <p className={CALLOUT_CLASS.danger}>
              {t(
                'admin.runs.details.integrity',
                'The stored record of this run failed its check ({{record}}).',
                { record: run.integrity }
              )}
            </p>
          )}
          {run.cancelRequested && (
            <p className={CALLOUT_CLASS.info}>
              {t(
                'admin.runs.details.cancelRequested',
                'A stop was requested. Its server process ends the run at its next step.'
              )}
            </p>
          )}
          <Section
            title={t('admin.runs.details.overview', 'Overview')}
            headingRef={focusAfterStopRef}
          >
            <Field label={t('admin.runs.columns.state', 'State')}>
              <RunStateBadge state={runBadgeState(run, pause)} />
            </Field>
            {endReason && (
              <Field label={t('admin.runs.details.endReason', 'Why it ended')}>{endReason}</Field>
            )}
            {failure && (
              <Field
                label={t('admin.runs.details.whatWentWrong', 'What went wrong')}
                testId="run-detail-failure"
              >
                {failure}
              </Field>
            )}
            {failedStepKind && (
              <Field
                label={t('admin.runs.details.failedStep', 'Failed step')}
                testId="run-detail-failed-step"
              >
                {getLocalizedContent(run.failure.stepTitle, language) || failedStepKind}
                <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                  {failedStepKind}
                </span>
              </Field>
            )}
            {run.failureCode && (
              <Field
                label={t('admin.runs.details.errorCode', 'Error code')}
                testId="run-detail-error-code"
              >
                <span className="font-mono">{run.failureCode}</span>
              </Field>
            )}
            {run.failure?.requestId && (
              <Field
                label={t('admin.runs.details.requestId', 'Request ID')}
                testId="run-detail-request-id"
              >
                <span className="font-mono break-all">{run.failure.requestId}</span>
                <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                  {t('admin.runs.details.requestIdHint', 'Search the server log for this ID.')}
                </span>
              </Field>
            )}
            <Field label={t('admin.runs.columns.kind', 'Kind')}>{runKindLabel(t, run.kind)}</Field>
            {itself && (
              <Field
                label={t('admin.runs.subAgents.state', 'Sub-agent')}
                testId="run-detail-sub-agent"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone={subAgentTone(itself.state)} size="sm">
                    {subAgentStateLabel(t, itself.state)}
                  </Badge>
                  {itself.background && (
                    <Badge tone="neutral" variant="outline" size="sm">
                      {t('admin.runs.subAgents.background', 'Works on after the answer')}
                    </Badge>
                  )}
                </span>
                {itselfReason && <span className="mt-1 block">{itselfReason}</span>}
                {itself.state === 'running' && !itself.background && (
                  <span className="mt-1 block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                    {t(
                      'admin.runs.subAgents.stopHint',
                      'A sub-agent the answer waits for stops with the run that started it.'
                    )}
                  </span>
                )}
              </Field>
            )}
            {itself && (
              <Field label={t('admin.runs.subAgents.tokens', 'Tokens')}>
                {tokensText(t, itself.tokens, language)}
              </Field>
            )}
            {run.workflowId && (
              <Field
                label={t('admin.runs.details.workflow', 'Workflow')}
                testId="run-detail-workflow"
              >
                {run.planned ? (
                  // An agent wrote these steps as its plan: there is no workflow to open.
                  getLocalizedContent(run.workflowName, language) || run.workflowId
                ) : run.workflowId === UNSAVED_WORKFLOW_ID ? (
                  // A test of a workflow that was never saved: there is no page to open.
                  getLocalizedContent(run.workflowName, language) ||
                  t('workflows.test.label', 'Test')
                ) : (
                  <Link
                    to={`/admin/workflows/${encodeURIComponent(run.workflowId)}`}
                    className={
                      'text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
                    }
                  >
                    {getLocalizedContent(run.workflowName, language) || run.workflowId}
                  </Link>
                )}
              </Field>
            )}
            {run.agentId && (
              <Field label={t('admin.runs.columns.agent', 'Agent')} testId="run-detail-agent">
                {runAgentLabel(t, run)}
                {agentKind && (
                  <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                    {agentKind}
                  </span>
                )}
              </Field>
            )}
            <Field label={t('admin.runs.details.runsAs', 'Runs as')} testId="run-detail-runs-as">
              {runsAsLabel(t, run)}
              {run.actsAs === 'agent' && run.principal?.id && (
                <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                  {t('admin.runs.agent.setUpBy', 'Set up by {{user}}', {
                    user: principalLabel(t, run.principal)
                  })}
                </span>
              )}
            </Field>
            <Field label={t('admin.runs.details.model', 'Model')} testId="run-detail-model">
              {run.model}
            </Field>
            {run.appId !== run.agentId && (
              <Field label={t('admin.runs.details.app', 'App')}>{run.appId}</Field>
            )}
            {run.chatId && (
              <Field label={t('admin.runs.details.chat', 'Chat')}>
                <span className="font-mono text-xs break-all">{run.chatId}</span>
              </Field>
            )}
            {run.taskId && (
              <Field label={t('admin.runs.details.task', 'Scheduled task')}>
                <Link
                  to="/admin/scheduled-tasks"
                  className={
                    'font-mono text-xs break-all text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
                  }
                >
                  {run.taskId}
                </Link>
              </Field>
            )}
            {run.parentRunId && (
              <Field label={t('admin.runs.details.parentRun', 'Started by the run')}>
                <span className="font-mono text-xs break-all">{run.parentRunId}</span>
              </Field>
            )}
            <Field label={t('admin.runs.columns.started', 'Started')}>
              {formatDateTime(run.createdAt, language)}
            </Field>
            <Field label={t('admin.runs.columns.elapsed', 'Elapsed')}>
              {formatElapsed(elapsedMs(run, now))}
            </Field>
            <Field label={t('admin.runs.columns.lastActivity', 'Last activity')}>
              {formatDateTime(run.lastActivityAt, language)}
            </Field>
          </Section>
          {subAgents.length > 0 && (
            <section className="space-y-2" data-testid="run-detail-sub-agents">
              <h3 className="text-sm font-semibold text-admin-fg dark:text-admin-fg-dark">
                {t('admin.runs.subAgents.title', 'Sub-agents')}
              </h3>
              <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                {t(
                  'admin.runs.subAgents.hint',
                  'The sub-agents this run started, newest first. Only where each one stands is shown, never its task, its report or its steps.'
                )}
              </p>
              <ul className="space-y-2">
                {subAgents.map((subAgent, index) => (
                  <SubAgentItem
                    key={subAgent.runId}
                    subAgent={subAgent}
                    number={subAgents.length - index}
                    language={language}
                    onStop={stopSubAgent}
                  />
                ))}
              </ul>
              {run.subAgentCount > subAgents.length && (
                <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                  {t('admin.runs.subAgents.more', '{{shown}} of {{count}} sub-agents are shown.', {
                    shown: subAgents.length,
                    count: run.subAgentCount
                  })}
                </p>
              )}
            </section>
          )}
          {/* Keyed: what went wrong with one run is not shown at the next. */}
          <CaseFileButton key={run.runId} runId={run.runId} />

          {!hasNoProcess && (
            <Section
              title={t('admin.runs.details.processTitle', 'Server process')}
              hint={t(
                'admin.runs.details.processHint',
                'Each run is carried out by one server process at a time. If that process shows no sign of life for too long, another one takes the run over and the number of starts goes up.'
              )}
            >
              <Field
                label={t('admin.runs.details.pickedUpBy', 'Picked up by')}
                testId="run-detail-picked-up-by"
              >
                {process ? (
                  <>
                    {t(
                      'admin.runs.details.processName',
                      'Server process {{number}}, process ID {{pid}}',
                      { number: process.number, pid: process.pid }
                    )}
                    <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                      {t('admin.runs.details.processStart', 'Server start ID {{start}}', {
                        start: process.start
                      })}
                    </span>
                  </>
                ) : (
                  run.worker ||
                  t('admin.runs.details.notPickedUp', 'Not picked up yet: it waits to start.')
                )}
              </Field>
              {run.claimedAt && (
                <Field label={t('admin.runs.details.pickedUpAt', 'Picked up at')}>
                  {claimAge
                    ? t('admin.runs.details.pickedUpAtAge', '{{time}} ({{age}} ago)', {
                        time: formatDateTime(run.claimedAt, language),
                        age: claimAge
                      })
                    : formatDateTime(run.claimedAt, language)}
                </Field>
              )}
              <Field
                label={t('admin.runs.details.reservedUntil', 'Reserved until')}
                testId="run-detail-reserved-until"
              >
                {run.reservedUntil ? (
                  <>
                    {formatDateTime(run.reservedUntil, language)}
                    <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                      {t(
                        'admin.runs.details.reservedUntilHint',
                        'If its server process shows no sign of life until then, another one takes the run over.'
                      )}
                    </span>
                  </>
                ) : (
                  t('admin.runs.details.notReserved', 'Not reserved: the run is not running.')
                )}
              </Field>
              <Field
                label={t('admin.runs.details.timesStarted', 'Times started')}
                testId="run-detail-times-started"
              >
                {String(run.attempts ?? 0)}
              </Field>
            </Section>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default RunDetailDrawer;
