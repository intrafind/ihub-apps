// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/**
 * What a content guardrail said about an answer (`guardrail/notice`, #4432).
 *
 * - `warning`: the answer is shown, with the administrator's message above it.
 * - `blocked`: the administrator's message replaced the answer (it is the
 *   answer's text); this line only says why.
 *
 * The server decides both and sends the message; nothing here looks at the
 * answer. Announced once as a status, never as an alert.
 *
 * @param {{notices: Array<{kind: string, message: string}>}} props
 */
export default function GuardrailNotice({ notices }) {
  const { t } = useTranslation();
  if (!Array.isArray(notices) || notices.length === 0) return null;
  const blocked = notices.find(notice => notice.kind === 'blocked');
  if (blocked) {
    return (
      <p
        role="status"
        data-testid="guardrail-notice-blocked"
        className="mb-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400"
      >
        <Icon name="shield-exclamation" size="sm" className="shrink-0" />
        <span>
          {t('guardrails.notice.withdrawn', 'Withdrawn by a content rule of your organization')}
        </span>
      </p>
    );
  }
  const warnings = notices.filter(notice => notice.kind === 'warning');
  if (warnings.length === 0) return null;
  return (
    <div
      role="status"
      data-testid="guardrail-notice-warning"
      className="mb-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <Icon name="exclamation-triangle" size="sm" className="mt-0.5 shrink-0" />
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
