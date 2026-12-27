// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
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
  // A model check (#4435) read the message beside the answer, or the answer
  // itself: what it named are the admin's categories.
  if (notice.checkedBy === 'modelCheck') {
    const categories = Array.isArray(notice.categories) ? notice.categories.join(', ') : '';
    const options = {
      names,
      categories,
      count: notice.guardrails?.length || 1,
      interpolation: { escapeValue: false }
    };
    if (notice.stage === 'input') {
      return categories
        ? t(
            'guardrails.notice.modelCheckMessage',
            'Answer stopped: a safety check of {{names}} flagged the message ({{categories}}).',
            options
          )
        : t(
            'guardrails.notice.modelCheckMessagePlain',
            'Answer stopped by a safety check of your organization.',
            options
          );
    }
    return categories
      ? t(
          'guardrails.notice.modelCheckAnswer',
          'Withdrawn: a safety check of {{names}} flagged the answer ({{categories}}).',
          options
        )
      : t('guardrails.notice.withdrawn', 'Withdrawn by a content rule of your organization');
  }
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
 * The line of a tool call that a content guardrail stopped, or of a tool
 * result it withheld (#4434). The answer goes on: the model was told.
 */
function toolLine(t, language, notice) {
  const names = nameList(language, notice.guardrails);
  const found = foundList(t, language, notice.kinds);
  const withheld = notice.kind === 'toolWithheld';
  if (names && found) {
    return t(
      withheld ? 'guardrails.notice.toolWithheldBecause' : 'guardrails.notice.toolBlockedBecause',
      withheld
        ? 'A tool result was kept from the model: the content rule {{names}} found {{found}}.'
        : 'A tool was not run: the content rule {{names}} found {{found}} in what it would have received.',
      { names, found, count: notice.guardrails.length, interpolation: { escapeValue: false } }
    );
  }
  return withheld
    ? t(
        'guardrails.notice.toolWithheld',
        'A tool result was kept from the model by a content rule of your organization'
      )
    : t(
        'guardrails.notice.toolBlocked',
        'A tool was not run because of a content rule of your organization'
      );
}

/** English defaults of `guardrails.kindNames.*`. */
const KIND_NAMES = {
  email: 'email addresses',
  phone: 'phone numbers',
  iban: 'IBANs',
  creditCard: 'credit card numbers',
  deTaxId: 'German tax IDs',
  deSocialSecurity: 'German social security numbers',
  deHealthInsurance: 'German health insurance numbers',
  deVatId: 'German VAT IDs',
  deIdCard: 'German ID card and passport numbers',
  deTaxNumber: 'German tax numbers',
  deLicensePlate: 'German number plates',
  deCommercialRegister: 'commercial register numbers',
  dePostalCode: 'German postal codes',
  ipAddress: 'IP addresses',
  macAddress: 'MAC addresses',
  cryptoWallet: 'Bitcoin addresses',
  providerKey: 'API keys',
  privateKey: 'private keys',
  secret: 'keys or passwords of this installation',
  word: 'listed words',
  custom: 'values that match a rule',
  flagged: 'passages your check service flagged',
  unreadable: 'images it could not read'
};

/**
 * "email addresses (2), IBANs (1)": kinds and counts, never the values.
 *
 * Each request to the model masks the whole conversation again, so its
 * notices repeat earlier counts: the largest one is the total. Each tool call
 * is masked on its own, so its counts add up (`sum`).
 */
function maskedList(t, language, notices, sum = false) {
  const counts = {};
  for (const notice of notices) {
    for (const [kind, count] of Object.entries(notice.counts || {})) {
      counts[kind] = sum ? (counts[kind] || 0) + count : Math.max(counts[kind] || 0, count);
    }
  }
  const items = Object.entries(counts).map(
    ([kind, count]) =>
      `${t(`guardrails.kindNames.${KIND_NAMES[kind] ? kind : 'custom'}`, KIND_NAMES[kind] || KIND_NAMES.custom)} (${count})`
  );
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  let list = items.join(', ');
  try {
    list = new Intl.ListFormat(language || 'en', { type: 'conjunction' }).format(items);
  } catch {
    /* the comma list above */
  }
  return { list, total };
}

/**
 * The "Protected" chip of an answer whose request went to the model with
 * placeholders (`guardrail/notice` kind `masked`, #4434). A button opens what
 * was masked, as kinds and counts.
 */
function MaskedChip({ notices }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const detailId = useId();
  // What went to the model, and what went to tools (#4434), said apart.
  const toModel = notices.filter(notice => notice.stage !== 'toolArguments');
  const toTools = notices.filter(notice => notice.stage === 'toolArguments');
  const model = maskedList(t, i18n?.language, toModel);
  const tools = maskedList(t, i18n?.language, toTools, true);
  const nonText = notices.some(notice => notice.nonText > 0);
  return (
    <div className="mb-2 text-xs" data-testid="guardrail-notice-masked">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen(value => !value)}
        className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2 py-0.5 text-fg-muted hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Icon name="shield-check" size="sm" className="shrink-0" />
        <span>{t('guardrails.notice.protected', 'Protected')}</span>
        <span className="sr-only">
          {t('guardrails.notice.protectedLabel', ': show what was sent as placeholders')}
        </span>
      </button>
      <div id={detailId} hidden={!open} className="mt-1 text-fg-muted">
        {model.total > 0 && (
          <p>
            {t(
              'guardrails.notice.protectedDetail',
              '{{count}} values were sent to the model as placeholders: {{kinds}}.',
              { count: model.total, kinds: model.list, interpolation: { escapeValue: false } }
            )}
          </p>
        )}
        {tools.total > 0 && (
          <p>
            {t(
              'guardrails.notice.protectedToolDetail',
              '{{count}} values were sent to tools outside iHub as placeholders: {{kinds}}.',
              { count: tools.total, kinds: tools.list, interpolation: { escapeValue: false } }
            )}
          </p>
        )}
        {nonText && (
          <p>
            {t(
              'guardrails.notice.protectedNonText',
              'Images, audio and files were sent as they are: they cannot be masked.'
            )}
          </p>
        )}
      </div>
    </div>
  );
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
  const masked = notices.filter(notice => notice.kind === 'masked');
  const maskChip = masked.length > 0 ? <MaskedChip notices={masked} /> : null;
  const toolNotices = notices.filter(
    notice => notice.kind === 'toolBlocked' || notice.kind === 'toolWithheld'
  );
  const chip =
    maskChip || toolNotices.length > 0 ? (
      <>
        {maskChip}
        {toolNotices.map((notice, index) => (
          <p
            key={`${notice.kind}-${notice.step}-${notice.callId || index}`}
            data-testid="guardrail-notice-tool"
            className="mb-2 flex items-start gap-1.5 text-xs text-fg-muted"
          >
            <Icon name="shield-exclamation" size="sm" className="mt-px shrink-0" />
            <span>{toolLine(t, language, notice)}</span>
          </p>
        ))}
      </>
    ) : null;
  const blocked = notices.find(notice => notice.kind === 'blocked');
  if (blocked) {
    // A withdrawn answer keeps what happened to its tool calls before.
    return (
      <>
        {chip}
        <p
          data-testid="guardrail-notice-blocked"
          className="mb-2 flex items-start gap-1.5 text-xs text-fg-muted"
        >
          <Icon name="shield-exclamation" size="sm" className="mt-px shrink-0" />
          <span>{blockedLine(t, language, blocked)}</span>
        </p>
      </>
    );
  }
  const warnings = notices.filter(notice => notice.kind === 'warning');
  if (warnings.length === 0) return chip;
  return (
    <>
      {chip}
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
    </>
  );
}
