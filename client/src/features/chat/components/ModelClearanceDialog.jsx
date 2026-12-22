// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { levelName, levelReasonSentence, routerOf } from '../utils/routingReason';

/** Longest reason the server keeps. */
const MAX_REASON_CHARS = 500;

/** At most this many approved models are offered as buttons. */
const MAX_OFFERED_MODELS = 4;

/**
 * Asks the person what to do when the model they picked is not approved for
 * how sensitive the chat is (`409 ROUTING_MODEL_NOT_CLEARED`, enforce mode of
 * automatic model routing). Nothing was sent.
 *
 * It says why the chat has its level (closed reasons and detector kinds from
 * the server, never the text) and offers what the server allows: another,
 * approved model; the message with placeholders instead of what was found; an
 * expert's "Send anyway"; "The classification is wrong" for soft rules; or a
 * confirmation under `warn`. The choices that send to the model anyway are
 * recorded, and the dialog says so. Escape and closing mean "Edit".
 *
 * @param {Object} props
 * @param {Object} props.details - The refusal's `details`
 * @param {Array<Object>} [props.models] - The model list, for names and the router's levels
 * @param {(answer: Object) => void} props.onAnswer - `{ choice: 'edit' }`,
 *   `{ choice: 'useModel', modelId }`, `{ choice: 'sendMasked' }` or
 *   `{ choice: 'override', kind: 'expert'|'dismiss'|'confirm', reason }`
 */
export default function ModelClearanceDialog({ details, models: givenModels, onAnswer }) {
  // Some chat surfaces pass no model list: the dialog then names models by id.
  const models = Array.isArray(givenModels) ? givenModels : [];
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const titleId = useId();
  const reasonId = useId();
  const reasonHintId = useId();
  const titleRef = useRef(null);
  const reasonRef = useRef(null);
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const router = routerOf(models);
  const nameOf = id => {
    const model = models.find(entry => entry?.id === id);
    return (model && getLocalizedContent(model.name, language)) || id;
  };
  const offered = (Array.isArray(details?.clearedModels) ? details.clearedModels : []).slice(
    0,
    MAX_OFFERED_MODELS
  );
  const maskKinds = Array.isArray(details?.maskKinds) ? details.maskKinds : [];
  const canOverride = details?.canOverride === true;
  const canDismiss = details?.canDismiss === true;
  const canConfirm = details?.canConfirm === true;
  const asksReason = canOverride || canDismiss;
  const level = levelName(router, details?.level, language);
  const because = levelReasonSentence(details, router, t, language);

  const withReason = (kind, required) => {
    if (required && !reason.trim()) {
      setReasonMissing(true);
      reasonRef.current?.focus();
      return;
    }
    onAnswer({ choice: 'override', kind, reason: reason.trim() });
  };

  return (
    <Modal
      isOpen
      onClose={() => onAnswer({ choice: 'edit' })}
      maxWidthClassName="max-w-lg"
      closeOnBackdropClick={false}
      initialFocusRef={titleRef}
      labelledBy={titleId}
    >
      <div data-testid="model-clearance-dialog" className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-3 px-6 pt-6">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-warning-subtle">
            <Icon name="lock-closed" size="md" className="text-warning" />
          </div>
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            className="text-lg font-semibold text-balance text-fg focus:outline-hidden"
          >
            {t('modelRouting.clearance.title', 'This model is not approved for this chat')}
          </h2>
        </div>

        <div className="min-h-0 overflow-y-auto px-6 py-4 text-sm leading-6 text-fg">
          <p>
            {t(
              'modelRouting.clearance.intro',
              '{{model}} is not approved for {{level}} content. Nothing was sent.',
              {
                model: nameOf(details?.modelId),
                level,
                interpolation: { escapeValue: false }
              }
            )}
          </p>
          {because && <p className="mt-1 text-fg-muted">{because}</p>}

          {offered.length > 0 && (
            <div className="mt-4">
              <p className="font-medium">
                {t('modelRouting.clearance.useModel', 'Answer with an approved model')}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {offered.map(id => (
                  <Button
                    key={id}
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="model-clearance-use-model"
                    onClick={() => onAnswer({ choice: 'useModel', modelId: id })}
                  >
                    {nameOf(id)}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {maskKinds.length > 0 && (
            <p className="mt-4 text-fg-muted">
              {t(
                'modelRouting.clearance.maskHint',
                '“Mask and edit” puts your message back with placeholders such as [IBAN_1] instead of {{kinds}}. Check it and send it again.',
                {
                  kinds: maskKinds.map(kind => t(`guardrails.kinds.${kind}`, kind)).join(', '),
                  interpolation: { escapeValue: false }
                }
              )}
            </p>
          )}

          {asksReason && (
            <>
              <p className="mt-4 text-fg-muted">
                {canOverride
                  ? t(
                      'modelRouting.clearance.expertHint',
                      'You may send it to this model anyway. This is recorded with the message and your administrator can see it.'
                    )
                  : t(
                      'modelRouting.clearance.dismissHint',
                      'If the classification is wrong, say why and send it anyway. This is recorded with the message and your administrator can see it.'
                    )}
              </p>
              <label htmlFor={reasonId} className="mt-3 block font-medium">
                {t('modelRouting.clearance.reason', 'Why do you send it anyway?')}
              </label>
              <textarea
                id={reasonId}
                ref={reasonRef}
                data-testid="model-clearance-reason"
                value={reason}
                maxLength={MAX_REASON_CHARS}
                rows={2}
                aria-invalid={reasonMissing || undefined}
                aria-describedby={reasonMissing ? reasonHintId : undefined}
                onChange={event => {
                  setReason(event.target.value);
                  if (reasonMissing) setReasonMissing(false);
                }}
                className="mt-1 w-full rounded-control border border-line-control bg-surface px-3 py-2 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
              />
              {reasonMissing && (
                <p id={reasonHintId} className="mt-1 text-danger">
                  {t('modelRouting.clearance.reasonMissing', 'Say why you send it anyway.')}
                </p>
              )}
            </>
          )}
          {canConfirm && !asksReason && (
            <p className="mt-4 text-fg-muted">
              {t(
                'modelRouting.clearance.confirmHint',
                'You may send it to this model anyway. This is recorded with the message.'
              )}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-line bg-surface-muted px-6 py-3 sm:flex-row sm:flex-wrap sm:justify-end sm:gap-3">
          {canOverride && (
            <Button
              type="button"
              variant="danger"
              data-testid="model-clearance-send-anyway"
              onClick={() => withReason('expert', details?.reasonRequired !== false)}
            >
              {t('modelRouting.clearance.sendAnyway', 'Send anyway')}
            </Button>
          )}
          {canDismiss && (
            <Button
              type="button"
              variant="secondary"
              data-testid="model-clearance-dismiss"
              onClick={() => withReason('dismiss', true)}
            >
              {t('modelRouting.clearance.dismiss', 'The classification is wrong')}
            </Button>
          )}
          {!canOverride && canConfirm && (
            <Button
              type="button"
              variant="secondary"
              data-testid="model-clearance-confirm"
              onClick={() => onAnswer({ choice: 'override', kind: 'confirm', reason: '' })}
            >
              {t('modelRouting.clearance.confirm', 'Send anyway')}
            </Button>
          )}
          {maskKinds.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              data-testid="model-clearance-mask"
              onClick={() => onAnswer({ choice: 'sendMasked' })}
            >
              {t('modelRouting.clearance.mask', 'Mask and edit')}
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            data-testid="model-clearance-edit"
            onClick={() => onAnswer({ choice: 'edit' })}
          >
            {t('modelRouting.clearance.edit', 'Edit message')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
