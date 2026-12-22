// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { answerModelName } from './AnswerBasis';

/**
 * The model was busy or down, and another one could answer (#4516, failover
 * mode `ask`): the chat offers it under the failed answer. The server chose the
 * model and checked that it may take the chat (cleared at least as high, and
 * internal when the person's model is); the client only names it.
 *
 * @param {Object} props
 * @param {string|null} [props.requestedModelId] - The model that could not answer
 * @param {string} props.offeredModelId - The model that can answer instead
 * @param {Array<Object>} [props.models] - Model list, for the display names
 * @param {(choice: {always: boolean}) => void} props.onAccept - Answer with the
 *   offered model; `always`: later failovers of this chat switch on their own
 * @param {(() => void)|null} [props.onRetry] - Try the same model again
 */
function FailoverOffer({
  requestedModelId = null,
  offeredModelId,
  models = [],
  onAccept,
  onRetry
}) {
  const { t, i18n } = useTranslation();
  const [always, setAlways] = useState(false);
  const alwaysId = useId();
  const offered = answerModelName(offeredModelId, models, i18n?.language);
  const requested = answerModelName(requestedModelId, models, i18n?.language);
  return (
    <div
      data-testid="failover-offer"
      className="mt-2 flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-subtle p-3 text-sm"
    >
      <p className="m-0 flex items-start gap-2 text-fg">
        <Icon name="exclamation-triangle" size="sm" className="mt-0.5 shrink-0 text-warning" />
        <span>
          {requested
            ? t('chatMessage.failover.offer', {
                requested,
                offered,
                defaultValue:
                  '{{requested}} is busy or not reachable right now. {{offered}} can answer instead.'
              })
            : t('chatMessage.failover.offerUnnamed', {
                offered,
                defaultValue:
                  'The model is busy or not reachable right now. {{offered}} can answer instead.'
              })}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onAccept({ always })}
          data-testid="failover-accept"
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-on-primary hover:bg-primary-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1"
        >
          {t('chatMessage.failover.accept', {
            offered,
            defaultValue: 'Answer with {{offered}}'
          })}
        </button>
        {typeof onRetry === 'function' && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="failover-retry"
            className="rounded-md border border-button-secondary-border bg-button-secondary px-3 py-1.5 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1"
          >
            {t('chatMessage.failover.retry', 'Try again')}
          </button>
        )}
      </div>
      <label htmlFor={alwaysId} className="flex items-start gap-2 text-fg-muted">
        <input
          id={alwaysId}
          type="checkbox"
          checked={always}
          onChange={event => setAlways(event.target.checked)}
          data-testid="failover-always"
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-border text-primary focus:ring-focus"
        />
        <span>
          {t(
            'chatMessage.failover.always',
            'Every time in this chat: switch to another model on its own when one is busy'
          )}
        </span>
      </label>
    </div>
  );
}

export default FailoverOffer;
