// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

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
 * @param {() => void} props.onAccept - Answer with the offered model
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
  const offered = answerModelName(offeredModelId, models, i18n?.language);
  const requested = answerModelName(requestedModelId, models, i18n?.language);
  return (
    <div
      data-testid="failover-offer"
      className="mt-2 flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-900/30"
    >
      <p className="m-0 flex items-start gap-2 text-gray-800 dark:text-gray-200">
        <Icon name="exclamation-triangle" size="sm" className="mt-0.5 shrink-0 text-amber-500" />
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
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onAccept}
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
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            {t('chatMessage.failover.retry', 'Try again')}
          </button>
        )}
      </div>
    </div>
  );
}

export default FailoverOffer;
