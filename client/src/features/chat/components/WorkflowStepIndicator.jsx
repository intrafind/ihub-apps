// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * Unified workflow progress component for chat messages.
 *
 * While running: shows a compact bar with spinner + current step name + step count,
 *   expandable to full step timeline.
 * On completion: shows an attribution line ("Generated via workflowName"),
 *   expandable to full step timeline.
 * On failure: shows a failure attribution line, expandable to see where it failed.
 *
 * Shows the steps the server marks as visible: it sends `chatVisible: false`
 * for the steps a chat does not show (the Start of a workflow, the start and
 * end of an old one, a step its admin hid). The kind of a step decides nothing here.
 *
 * @param {Object} props
 * @param {Array}  props.steps       - Full step history array
 * @param {Object} [props.currentStep] - Currently running step (null when done)
 * @param {Object} [props.result]    - Completion result (null while running)
 * @param {boolean} props.loading    - Whether workflow is still in progress
 */
function WorkflowStepIndicator({ steps = [], currentStep, result, loading }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  // The server decides what shows (`chatVisible`), never the step's type.
  const visibleSteps = steps.filter(s => s.chatVisible !== false);

  // Nothing to show
  if (visibleSteps.length === 0 && !loading && !result) return null;

  // A stored answer can carry the workflow's localized name ({ en, de }).
  const workflowName =
    getLocalizedContent(
      result?.workflowName || currentStep?.workflowName || visibleSteps[0]?.workflowName,
      i18n.language
    ) || '';

  // Determine the latest running step for the compact view
  const latestStep = visibleSteps.length > 0 ? visibleSteps.at(-1) : null;
  // -- RUNNING STATE --
  if (loading) {
    return (
      <div className="mb-2 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2 text-xs text-gray-600 dark:text-gray-400">
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 w-full text-left"
        >
          <div className="animate-spin rounded-full h-3.5 w-3.5 border-2 border-blue-400 border-t-transparent shrink-0" />
          <span className="font-medium text-blue-600 dark:text-blue-400 truncate flex-1">
            {latestStep?.nodeName || t('workflow.running', 'Running workflow...')}
          </span>
          {visibleSteps.length > 0 && (
            <span className="text-gray-500 dark:text-gray-400 shrink-0">
              {t('workflow.stepCount', '{{count}} steps', { count: visibleSteps.length })}
            </span>
          )}
          {visibleSteps.length > 0 && (
            <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size="xs" className="shrink-0" />
          )}
        </button>
        {expanded && visibleSteps.length > 0 && (
          <div className="mt-1.5 space-y-0.5 border-t border-blue-100 dark:border-blue-900 pt-1.5">
            {visibleSteps.map((step, i) => (
              <div key={i} className="flex items-center gap-1.5">
                {step.status === 'completed' && (
                  <Icon name="check" size="xs" className="text-green-500 shrink-0" />
                )}
                {step.status === 'running' && (
                  <div className="animate-spin rounded-full h-2.5 w-2.5 border-2 border-blue-400 border-t-transparent shrink-0" />
                )}
                {step.status === 'error' && (
                  <Icon name="exclamation-circle" size="xs" className="text-red-500 shrink-0" />
                )}
                {!['completed', 'running', 'error'].includes(step.status) && (
                  <div className="h-2.5 w-2.5 rounded-full bg-gray-300 dark:bg-gray-600 shrink-0" />
                )}
                <span
                  className={
                    step.status === 'running' ? 'font-medium text-blue-600 dark:text-blue-400' : ''
                  }
                >
                  {step.nodeName || t('workflow.unknownStep', 'Step')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // -- COMPLETED / FAILED / CANCELLED STATE --
  if (result) {
    const isFailed = result.status === 'failed';
    const isCancelled = result.status === 'cancelled';
    // A workflow stopped at a human checkpoint while this chat's connection to
    // it was lost: it is continued from its execution page.
    const isPaused = result.status === 'paused';

    // Determine icon, color, and message based on status
    let iconName = 'cog';
    let iconColor = '';
    let statusText = t('workflow.generated', 'Generated');

    if (isFailed) {
      iconName = 'exclamation-circle';
      iconColor = 'text-red-500';
      statusText = t('workflow.failed', 'Failed');
    } else if (isCancelled) {
      iconName = 'x-circle';
      iconColor = 'text-orange-500';
      statusText = t('workflow.cancelled', 'Cancelled');
    } else if (isPaused) {
      iconName = 'hand-raised';
      iconColor = 'text-amber-500';
      statusText = t('workflow.waitingForInput', 'Waiting for your input');
    }

    return (
      <div className="mt-2 border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-1.5 w-full text-left"
        >
          <Icon name={iconName} size="xs" className={`shrink-0 ${iconColor}`} />
          <span className="font-medium">
            {t('workflow.statusVia', '{{status}} via', { status: statusText })}{' '}
            <span className="text-gray-700 dark:text-gray-300">
              {workflowName || t('workflow.fallbackName', 'workflow')}
            </span>
          </span>
          {visibleSteps.length > 0 && (
            <Icon
              name={expanded ? 'chevron-up' : 'chevron-down'}
              size="xs"
              className="ml-auto shrink-0"
            />
          )}
        </button>
        {/* The execution keeps every step and its results: the audit trail
            behind this answer, one click away — also for a failed run. */}
        {result.executionId && (
          <Link
            to={`/workflows/executions/${result.executionId}`}
            className="mt-1 inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            {t('workflow.viewExecution', 'View execution details')}
            <Icon name="external-link" size="xs" />
          </Link>
        )}
        {expanded && visibleSteps.length > 0 && (
          <div className="mt-1.5 space-y-0.5 border-t border-gray-100 dark:border-gray-700 pt-1.5">
            {visibleSteps.map((step, i) => (
              <div key={i} className="flex items-center gap-1.5">
                {step.status === 'completed' && (
                  <Icon name="check" size="xs" className="text-green-500 shrink-0" />
                )}
                {step.status === 'error' && (
                  <Icon name="exclamation-circle" size="xs" className="text-red-500 shrink-0" />
                )}
                {!['completed', 'error'].includes(step.status) && (
                  <div className="h-2.5 w-2.5 rounded-full bg-gray-300 dark:bg-gray-600 shrink-0" />
                )}
                <span>{step.nodeName || t('workflow.unknownStep', 'Step')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Fallback: steps exist but no result and not loading (edge case)
  return null;
}

export default WorkflowStepIndicator;
