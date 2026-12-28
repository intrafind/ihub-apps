// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { stepKindLabel } from '../steps/stepLabels';
import { runFailureMessage } from '../utils/runFailure';

/**
 * How a run ended that failed: at which step, why in plain words, and what the
 * person can do now. The server's own English message is kept under a
 * disclosure, for the person who helps.
 *
 * @param {Object} props
 * @param {{step?: {id: string, kind: string, title?: Object, item?: number}|null, code?: string,
 *   category?: string}|null} [props.failure] - What the server says about the failure
 * @param {string|null} [props.message] - The server's own message
 * @param {(() => void)|null} [props.onResume] - Goes on from the failed step; null when it cannot
 * @param {boolean} [props.resuming]
 * @param {(() => void)|null} [props.onRunAgain] - Starts a new run with the same inputs
 * @param {boolean} [props.runningAgain]
 * @param {string|null} [props.error] - Why the last of these did not work
 * @returns {JSX.Element}
 */
function RunFailureCard({
  failure = null,
  message = null,
  onResume = null,
  resuming = false,
  onRunAgain = null,
  runningAgain = false,
  error = null
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  useEffect(() => {
    if (error) announce(error);
  }, [announce, error]);
  const failedStep = failure?.step;
  const step = failedStep
    ? getLocalizedContent(failedStep.title, i18n.language) || stepKindLabel(t, failedStep.kind)
    : '';
  const title = !step
    ? t('workflows.run.failed', 'The run stopped with an error.')
    : failedStep.item
      ? t('workflows.failure.titleItem', 'The run stopped at the step “{{step}}” (item {{item}})', {
          step,
          item: failedStep.item
        })
      : t('workflows.failure.title', 'The run stopped at the step “{{step}}”', { step });

  return (
    <section
      className="rounded-xl border border-line bg-danger-subtle p-4"
      data-testid="run-failed"
    >
      <h2 className="flex items-start gap-2 font-medium text-danger-strong">
        <Icon name="x-circle" className="mt-0.5 w-5 h-5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{title}</span>
      </h2>
      {failure && (
        <p className="mt-2 text-sm text-fg" data-testid="run-failed-reason">
          {runFailureMessage(failure, t)}
        </p>
      )}
      {(onResume || onRunAgain) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {onResume && (
            <Button
              variant="secondary"
              size="sm"
              loading={resuming}
              disabled={runningAgain}
              onClick={onResume}
            >
              <Icon name="play" className="w-4 h-4" aria-hidden="true" />
              {resuming
                ? t('workflows.resuming', 'Resuming…')
                : step
                  ? t('workflows.failure.resume', 'Resume from this step')
                  : t('workflows.resume', 'Resume from last step')}
            </Button>
          )}
          {onRunAgain && (
            <Button
              variant="secondary"
              size="sm"
              loading={runningAgain}
              disabled={resuming}
              onClick={onRunAgain}
            >
              <Icon name="arrow-path" className="w-4 h-4" aria-hidden="true" />
              {t('workflows.failure.runAgain', 'Run again with the same inputs')}
            </Button>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      {message && (
        <details className="mt-3 text-sm text-fg-secondary" data-testid="run-failed-details">
          <summary className="cursor-pointer">
            {t('workflows.failure.details', 'Message from the server')}
          </summary>
          <p className="mt-2 break-words">{message}</p>
          {failure?.code && (
            <p className="mt-1">
              {t('workflows.failure.code', 'Error code')}:{' '}
              <code className="font-mono text-xs">{failure.code}</code>
            </p>
          )}
        </details>
      )}
    </section>
  );
}

export default RunFailureCard;
