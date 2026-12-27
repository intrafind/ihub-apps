// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { testGuardrail } from '../../../../api/guardrailsAdminApi';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { INPUT_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';
import { ActionBadge, toTestable } from './guardrailUi';

/** The text cut at the findings: `[{ text, finding? }]`, overlapping findings skipped. */
export function segmentsOf(text, findings) {
  const ordered = [...(findings || [])].sort((a, b) => a.start - b.start || b.end - a.end);
  const segments = [];
  let at = 0;
  for (const finding of ordered) {
    if (finding.start < at) continue;
    if (finding.start > at) segments.push({ text: text.slice(at, finding.start) });
    segments.push({ text: text.slice(finding.start, finding.end), finding });
    at = finding.end;
  }
  if (at < text.length) segments.push({ text: text.slice(at) });
  return segments;
}

/**
 * Try it: runs the guardrail as it is in the form (saved or not) over a
 * sample text and marks each hit with what it found. The sample is not stored
 * anywhere, not even in the audit log.
 */
export default function GuardrailTryIt({ guardrail }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  // A check service that failed says why, with its closed code.
  const failureText = ({ failure, serviceError }) =>
    serviceError?.startsWith('MODEL_CHECK_')
      ? t(`admin.guardrails.tryIt.modelCheckError.${serviceError}`, {
          code: serviceError,
          defaultValue: 'The model check failed ({{code}}).'
        })
      : serviceError
        ? t('admin.guardrails.tryIt.serviceError', {
            code: serviceError,
            defaultValue: 'The check service failed ({{code}}).'
          })
        : t(`admin.guardrails.tryIt.failure.${failure}`, {
            defaultValue:
              failure === 'timeout' ? 'A custom pattern ran out of time.' : 'A detector failed.'
          });
  const id = useId();
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [tested, setTested] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await testGuardrail(toTestable(guardrail), text);
      setResult(outcome);
      setTested(text);
      const found = outcome.findings.length;
      const count =
        found === 0
          ? t('admin.guardrails.tryIt.nothing', 'Nothing found.')
          : t('admin.guardrails.tryIt.found', {
              count: found,
              defaultValue: '{{count}} findings'
            });
      // A failed check is said first, and "Nothing found" only after a check
      // that worked: on a failure it would sound like a pass.
      if (!outcome.failure) announce(count);
      else announce(found ? `${failureText(outcome)} ${count}` : failureText(outcome));
    } catch (err) {
      const message = getAdminApiErrorMessage(err);
      setResult(null);
      setError(message);
      announce(message);
    } finally {
      setBusy(false);
    }
  };

  const kindLabel = finding =>
    finding.label
      ? `${t(`guardrails.kinds.${finding.kind}`, finding.kind)} (${finding.label})`
      : t(`guardrails.kinds.${finding.kind}`, finding.kind);

  // A model check judges the whole text: its verdict line says it, there is no passage to mark.
  const marked = (result?.findings || []).filter(finding => finding.detector !== 'modelCheck');

  return (
    <div className="space-y-3" data-testid="guardrail-try-it">
      <label htmlFor={`${id}-sample`} className="block text-sm font-medium text-fg">
        {t('admin.guardrails.tryIt.sample', 'Sample text')}
      </label>
      <textarea
        id={`${id}-sample`}
        rows={4}
        maxLength={20000}
        className={INPUT_CLASS}
        value={text}
        onChange={event => setText(event.target.value)}
        placeholder={t(
          'admin.guardrails.tryIt.placeholder',
          'Paste a message as a user would write it. It is checked and then forgotten.'
        )}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={run}
          disabled={busy || !text.trim()}
        >
          <Icon name="play" size="sm" />
          {busy
            ? t('admin.guardrails.tryIt.running', 'Testing…')
            : t('admin.guardrails.tryIt.run', 'Test')}
        </button>
        <span className="text-xs text-fg-muted">
          {t(
            'admin.guardrails.tryIt.privacy',
            'The sample is not saved and not written to any log.'
          )}
        </span>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      <div>
        {result && (
          <div className="space-y-3 rounded-md border border-line bg-surface-muted p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg">
              <span className="font-medium">{t('admin.guardrails.tryIt.verdict', 'Result:')}</span>
              {/* A failed check that let the message through is no clean pass:
                  the failure takes the place of "Nothing found". */}
              {result.failure && result.findings.length === 0 ? (
                <span className="text-warning">{failureText(result)}</span>
              ) : (
                <>
                  <ActionBadge action={result.verdict} />
                  <span className="text-fg-muted">
                    {result.findings.length === 0
                      ? t('admin.guardrails.tryIt.nothing', 'Nothing found.')
                      : t('admin.guardrails.tryIt.found', {
                          count: result.findings.length,
                          defaultValue: '{{count}} findings'
                        })}
                  </span>
                  {result.failure && <span className="text-warning">{failureText(result)}</span>}
                </>
              )}
              <span className="text-xs text-fg-muted">
                {t('admin.guardrails.tryIt.duration', '{{ms}} ms', {
                  ms: Math.round(result.durationMs * 10) / 10
                })}
              </span>
            </div>
            {result.modelCheck && (
              <p className="text-sm text-fg" data-testid="guardrail-try-it-model-check">
                {result.modelCheck.verdict === 'flag'
                  ? t('admin.guardrails.tryIt.modelCheckFlag', {
                      categories: result.modelCheck.categories.join(', '),
                      confidence: Math.round(result.modelCheck.confidence * 100),
                      defaultValue: 'The model flags it: {{categories}}, {{confidence}} % sure.'
                    })
                  : t('admin.guardrails.tryIt.modelCheckAllow', {
                      confidence: Math.round(result.modelCheck.confidence * 100),
                      defaultValue: 'The model allows it, {{confidence}} % sure.'
                    })}{' '}
                <span className="text-xs text-fg-muted">
                  {t('admin.guardrails.tryIt.modelCheckMeta', {
                    ms: result.modelCheck.latencyMs,
                    defaultValue: 'Answered in {{ms}} ms.'
                  })}
                  {result.modelCheck.structured === 'prompted' &&
                    ` ${t(
                      'admin.guardrails.tryIt.modelCheckPrompted',
                      'JSON by instruction: this model does not enforce a schema.'
                    )}`}
                  {result.modelCheck.truncated &&
                    ` ${t(
                      'admin.guardrails.tryIt.modelCheckTruncated',
                      'The text was too long: the model read its start and end.'
                    )}`}
                </span>
              </p>
            )}
            {marked.length > 0 && (
              <p
                className="whitespace-pre-wrap break-words text-sm text-fg"
                data-testid="guardrail-try-it-text"
              >
                {segmentsOf(tested, marked).map((segment, index) =>
                  segment.finding ? (
                    <mark
                      // eslint-disable-next-line @eslint-react/no-array-index-key -- segments have no id
                      key={index}
                      className="rounded bg-warning-subtle px-0.5 text-fg ring-1 ring-warning"
                      title={kindLabel(segment.finding)}
                    >
                      {segment.text}
                      <span className="ml-1 rounded bg-surface px-1 text-xs font-medium text-warning">
                        {kindLabel(segment.finding)}
                      </span>
                    </mark>
                  ) : (
                    // eslint-disable-next-line @eslint-react/no-array-index-key -- segments have no id
                    <span key={index}>{segment.text}</span>
                  )
                )}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
