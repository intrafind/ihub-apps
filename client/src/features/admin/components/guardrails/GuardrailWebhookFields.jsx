// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { CredentialRefSelect } from '../OpenApiToolEditor';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** The bounds of a check service's time, as the server checks them (ms). */
export const WEBHOOK_TIMEOUT = Object.freeze({ default: 2000, min: 100, max: 10000 });

/** Whether an address is one iHub sends texts to: https, or http to this machine. */
export function isSecureWebhookUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * One check service of a guardrail (#4434 slice 3): its address, how iHub
 * signs in and signs the request, its time limit, and whether the person's
 * id goes with the text.
 *
 * @param {Object} props
 * @param {Object} props.detector - `{ type: 'webhook', url, credentialRef?, signingCredentialRef?, timeoutMs?, includeUser? }`
 * @param {(changes: Object) => void} props.onChange
 * @param {() => void} props.onRemove
 */
export default function GuardrailWebhookFields({ detector, onChange, onRemove }) {
  const { t } = useTranslation();
  const id = useId();
  const url = detector.url || '';
  const urlInvalid = url.trim() !== '' && !isSecureWebhookUrl(url.trim());
  return (
    <div
      className="space-y-3 rounded-md border border-line p-3"
      data-testid="guardrail-webhook-detector"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={LABEL_CLASS}>{t('admin.guardrails.edit.webhook', 'Check service')}</p>
          <p className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.webhookHelp',
              'iHub sends the text to your service, for example a DLP system, and it answers allow or flag. A flag counts as a finding: the action below decides what happens.'
            )}
          </p>
        </div>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={onRemove}
          aria-label={t('admin.guardrails.edit.removeWebhook', 'Remove this check service')}
        >
          <Icon name="trash" size="sm" />
        </button>
      </div>
      <div>
        <label htmlFor={`${id}-url`} className={LABEL_CLASS}>
          {t('admin.guardrails.edit.webhookUrl', 'Address')}
        </label>
        <input
          id={`${id}-url`}
          type="url"
          className={MONO_INPUT_CLASS}
          value={url}
          placeholder="https://dlp.example.internal/ihub/check"
          required
          aria-invalid={urlInvalid ? 'true' : undefined}
          aria-describedby={`${id}-url-help`}
          onChange={event => onChange({ url: event.target.value })}
        />
        <p id={`${id}-url-help`} className={urlInvalid ? 'mt-1 text-xs text-danger' : HELP_CLASS}>
          {urlInvalid
            ? t(
                'admin.guardrails.edit.webhookUrlInvalid',
                'Use an https address. Plain http works only for this machine (localhost).'
              )
            : t(
                'admin.guardrails.edit.webhookUrlHelp',
                'A self-signed certificate works when the host is on the SSL whitelist of the platform settings.'
              )}
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <CredentialRefSelect
          id={`${id}-credential`}
          value={detector.credentialRef || ''}
          onChange={ref => onChange({ credentialRef: ref || undefined })}
          types={['bearer', 'basic', 'apiKeyHeader', 'secret']}
          label={t('admin.guardrails.edit.webhookCredential', 'Sign in with')}
          emptyLabel={t('admin.guardrails.edit.webhookNoCredential', 'No sign-in')}
          help={t(
            'admin.guardrails.edit.webhookCredentialHelp',
            'Sent as the Authorization header, or as the API key header of the credential.'
          )}
        />
        <CredentialRefSelect
          id={`${id}-signing`}
          value={detector.signingCredentialRef || ''}
          onChange={ref => onChange({ signingCredentialRef: ref || undefined })}
          types={['secret']}
          label={t('admin.guardrails.edit.webhookSigning', 'Sign requests with')}
          emptyLabel={t('admin.guardrails.edit.webhookNoSigning', 'Do not sign')}
          help={t(
            'admin.guardrails.edit.webhookSigningHelp',
            'Adds X-iHub-Signature (HMAC-SHA256 of the timestamp and the body), as tool hooks do, so your service can tell the request came from iHub.'
          )}
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-timeout`} className={LABEL_CLASS}>
            {t('admin.guardrails.edit.webhookTimeout', 'Wait at most (ms)')}
          </label>
          <input
            id={`${id}-timeout`}
            type="number"
            className={INPUT_CLASS}
            min={WEBHOOK_TIMEOUT.min}
            max={WEBHOOK_TIMEOUT.max}
            step={100}
            placeholder={String(WEBHOOK_TIMEOUT.default)}
            value={Number.isInteger(detector.timeoutMs) ? detector.timeoutMs : ''}
            aria-describedby={`${id}-timeout-help`}
            onChange={event => {
              const next = Number.parseInt(event.target.value, 10);
              onChange({ timeoutMs: Number.isInteger(next) ? next : undefined });
            }}
          />
          <p id={`${id}-timeout-help`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.webhookTimeoutHelp',
              'Between 100 and 10,000 ms; 2,000 when empty. A late answer counts as a failed check. After 5 failures in a minute, the service is skipped for 30 seconds.'
            )}
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm text-fg sm:pt-6">
          <input
            type="checkbox"
            className={`${CHECKBOX_CLASS} mt-0.5`}
            checked={detector.includeUser === true}
            onChange={event => onChange({ includeUser: event.target.checked || undefined })}
          />
          <span>
            {t('admin.guardrails.edit.webhookIncludeUser', "Send the person's user id")}
            <span className={`block ${HELP_CLASS}`}>
              {t(
                'admin.guardrails.edit.webhookIncludeUserHelp',
                'Off: the service gets the text, the app, the model and the tool, but not who sent it.'
              )}
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}
