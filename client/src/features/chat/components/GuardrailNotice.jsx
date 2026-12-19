// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/** "an API key and a listed word", in the person's language. */
function foundList(t, language, kinds) {
  const words = [...new Set(kinds || [])].map(kind =>
    t(`guardrails.kinds.${kind}`, t('guardrails.kinds.custom', 'content that matches a rule'))
  );
  if (words.length === 0) return '';
  try {
    return new Intl.ListFormat(language || 'en', { type: 'conjunction' }).format(words);
  } catch {
    return words.join(', ');
  }
}

/** The guardrails' names, quoted and listed. */
function nameList(language, guardrails) {
  const names = (guardrails || []).map(guardrail => `“${guardrail.name}”`).filter(Boolean);
  try {
    return new Intl.ListFormat(language || 'en', { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/**
 * The line that says why a content guardrail refused a message or withdrew an
 * answer: which guardrail, and what it found (as kinds, never the text).
 */
function blockedLine(t, language, notice) {
  const names = nameList(language, notice.guardrails);
  const found = foundList(t, language, notice.kinds);
  const input = notice.stage === 'input';
  if (names && found) {
    return t(
      input ? 'guardrails.notice.refusedBecause' : 'guardrails.notice.withdrawnBecause',
      input
        ? 'Not sent to the model: the content rule {{names}} found {{found}}.'
        : 'Withdrawn: the content rule {{names}} found {{found}}.',
      { names, found, count: notice.guardrails.length, interpolation: { escapeValue: false } }
    );
  }
  return input
    ? t(
        'guardrails.notice.refused',
        'Not sent to the model because of a content rule of your organization'
      )
    : t('guardrails.notice.withdrawn', 'Withdrawn by a content rule of your organization');
}

/**
 * What a content guardrail said about a message or an answer
 * (`guardrail/notice`, #4432).
 *
 * - `blocked`: the administrator's message replaced the answer (it is the
 *   answer's text); this line says which guardrail and what it found.
 * - `warning`: the answer is shown, with the administrator's message above it.
 *
 * The server decides both and sends the names and kinds; nothing here looks
 * at the answer. It is part of the message, so it needs no live region of its own.
 *
 * @param {{notices: Array<{kind: string, stage?: string, message: string,
 *   guardrails?: Array<{id: string, name: string}>, kinds?: string[]}>}} props
 */
export default function GuardrailNotice({ notices }) {
  const { t, i18n } = useTranslation();
  if (!Array.isArray(notices) || notices.length === 0) return null;
  const language = i18n?.language;
  const blocked = notices.find(notice => notice.kind === 'blocked');
  if (blocked) {
    return (
      <p
        data-testid="guardrail-notice-blocked"
        className="mb-2 flex items-start gap-1.5 text-xs text-fg-muted"
      >
        <Icon name="shield-exclamation" size="sm" className="mt-px shrink-0" />
        <span>{blockedLine(t, language, blocked)}</span>
      </p>
    );
  }
  const warnings = notices.filter(notice => notice.kind === 'warning');
  if (warnings.length === 0) return null;
  return (
    <div
      data-testid="guardrail-notice-warning"
      className="mb-2 flex items-start gap-2 rounded-md border border-warning bg-warning-subtle px-3 py-2 text-sm text-fg"
    >
      <Icon name="exclamation-triangle" size="sm" className="mt-0.5 shrink-0 text-warning" />
      <div>
        <span className="sr-only">
          {t('guardrails.notice.warningLabel', 'Content rule notice:')}{' '}
        </span>
        {[...new Set(warnings.map(notice => notice.message))].map(message => (
          <p key={message}>{message}</p>
        ))}
      </div>
    </div>
  );
}
