// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { foundCounts } from '../utils/guardrailText';

/** Longest reason the server keeps. */
const MAX_REASON_CHARS = 500;

/**
 * Asks the person what to do with a message a content guardrail warned about
 * or refused (#4432): `428 GUARDRAIL_WARNING` or `403 GUARDRAIL_BLOCKED` of a
 * chat turn.
 *
 * It names each guardrail, says what it found by kind and count (the server
 * sends no text) and shows the administrator's message. The person can edit
 * the message, or, where the administrator allows it, send it anyway, with a
 * reason when one is asked for. Sending anyway is recorded, and the dialog
 * says so. Escape and closing mean "Edit".
 *
 * @param {Object} props
 * @param {'GUARDRAIL_WARNING'|'GUARDRAIL_BLOCKED'} props.code
 * @param {Object} props.details - The refusal's `details`
 * @param {() => void} props.onEdit
 * @param {(reason: string) => void} props.onSendAnyway
 * @param {() => void} [props.onSendMasked] - Where the browser found it
 *   (`details.source: 'browser'`) and the guardrails allow it: send the text
 *   with placeholders instead of what was found
 */
export default function GuardrailWarningDialog({
  code,
  details,
  onEdit,
  onSendAnyway,
  onSendMasked
}) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const titleId = useId();
  const reasonId = useId();
  const reasonHintId = useId();
  const titleRef = useRef(null);
  const reasonRef = useRef(null);
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const blocked = code === 'GUARDRAIL_BLOCKED';
  const guardrails = Array.isArray(details?.guardrails) ? details.guardrails : [];
  // The server sends a confirmation with an overridable refusal; the browser
  // check has none (the server asks again, and the answer given here counts).
  const overridable =
    details?.overridable === true &&
    Boolean(details?.confirmation || details?.source === 'browser');
  const maskable =
    details?.maskable === true && !details?.inAttachments && typeof onSendMasked === 'function';
  const reasonRequired = overridable && details?.reasonRequired === true;

  const sendAnyway = () => {
    if (reasonRequired && !reason.trim()) {
      // The field says what is missing (`aria-describedby`) when it gets focus.
      setReasonMissing(true);
      reasonRef.current?.focus();
      return;
    }
    onSendAnyway(reason.trim());
  };

  return (
    <Modal
      isOpen
      onClose={onEdit}
      maxWidthClassName="max-w-lg"
      closeOnBackdropClick={false}
      initialFocusRef={titleRef}
      labelledBy={titleId}
    >
      <div data-testid="guardrail-warning-dialog" className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-3 px-6 pt-6">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${blocked ? 'bg-danger-subtle' : 'bg-warning-subtle'}`}
          >
            <Icon
              name={blocked ? 'shield-exclamation' : 'exclamation-triangle'}
              size="md"
              className={blocked ? 'text-danger' : 'text-warning'}
            />
          </div>
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            className="text-lg font-semibold text-balance text-fg focus:outline-hidden"
          >
            {blocked
              ? t('guardrails.dialog.blockedTitle', 'Your message was not sent')
              : t('guardrails.dialog.warningTitle', 'Check your message before you send it')}
          </h2>
        </div>

        <div className="min-h-0 overflow-y-auto px-6 py-4 text-sm leading-6 text-fg">
          <ul className="space-y-3">
            {guardrails.map(guardrail => {
              const found = foundCounts(t, language, guardrail.kinds);
              return (
                <li
                  key={guardrail.id}
                  data-testid="guardrail-warning-item"
                  className="rounded-md border border-line px-3 py-2"
                >
                  <p className="font-medium">
                    {t('guardrails.dialog.rule', 'Content rule “{{name}}”', {
                      name: guardrail.name || guardrail.id,
                      interpolation: { escapeValue: false }
                    })}
                  </p>
                  {guardrail.message && <p className="mt-1">{guardrail.message}</p>}
                  {found && (
                    <p className="mt-1 text-fg-muted">
                      {t('guardrails.dialog.found', 'Found: {{found}}', {
                        found,
                        interpolation: { escapeValue: false }
                      })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {details?.inAttachments && (
            <p className="mt-3 text-fg-muted">
              {t('guardrails.dialog.inAttachments', 'Some of it is in an attached file.')}
            </p>
          )}
          {maskable && (
            <p className="mt-3 text-fg-muted">
              {t(
                'guardrails.dialog.maskedHint',
                "“Send masked” replaces what was found with placeholders such as <pii type='iban' id='1'/>. The model and the chat get the placeholders."
              )}
            </p>
          )}
          {overridable ? (
            <>
              <p className="mt-3 text-fg-muted">
                {t(
                  'guardrails.dialog.recorded',
                  'If you send it anyway, this is recorded with the message and your administrator can see it.'
                )}
              </p>
              <label htmlFor={reasonId} className="mt-3 block font-medium">
                {reasonRequired
                  ? t('guardrails.dialog.reasonRequired', 'Why do you send it anyway? (required)')
                  : t('guardrails.dialog.reasonOptional', 'Why do you send it anyway? (optional)')}
              </label>
              <textarea
                id={reasonId}
                ref={reasonRef}
                data-testid="guardrail-reason"
                value={reason}
                maxLength={MAX_REASON_CHARS}
                rows={2}
                required={reasonRequired}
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
                  {t('guardrails.dialog.reasonMissing', 'Say why you send it anyway.')}
                </p>
              )}
            </>
          ) : maskable ? null : (
            <p className="mt-3 text-fg-muted">
              {t(
                'guardrails.dialog.editOnly',
                'Change the message and send it again. Your text is still in the message field.'
              )}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-line bg-surface-muted px-6 py-3 sm:flex-row sm:justify-end sm:gap-3">
          {overridable && (
            <Button
              type="button"
              variant={blocked ? 'danger' : 'secondary'}
              onClick={sendAnyway}
              data-testid="guardrail-send-anyway"
            >
              {t('guardrails.dialog.sendAnyway', 'Send anyway')}
            </Button>
          )}
          {maskable && (
            <Button
              type="button"
              variant="secondary"
              onClick={onSendMasked}
              data-testid="guardrail-send-masked"
            >
              {t('guardrails.dialog.sendMasked', 'Send masked')}
            </Button>
          )}
          <Button type="button" variant="primary" onClick={onEdit} data-testid="guardrail-edit">
            {t('guardrails.dialog.edit', 'Edit message')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
