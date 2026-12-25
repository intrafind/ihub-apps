// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { BUILTIN_PATTERNS } from '../../../../../../shared/guardrails/patterns.js';
import { SECONDARY_BUTTON_CLASS } from '../formStyles';

/** The longest pattern a guardrail's own pattern may have (`guardrailsConfigSchema.js`). */
const MAX_OWN_PATTERN = 200;

/**
 * What a built-in pattern looks for: its regex and what is checked beyond
 * it, with a button that copies the regex into a pattern of the guardrail's
 * own, to change it there. The copy keeps only the regex, not the check.
 *
 * @param {Object} props
 * @param {string} props.kind - A built-in kind
 * @param {(detector: Object) => void} props.onCopy - Adds the copy to the guardrail
 * @param {boolean} [props.disabled]
 */
export default function GuardrailBuiltinRule({ kind, onCopy, disabled = false }) {
  const { t } = useTranslation();
  const rule = BUILTIN_PATTERNS[kind]?.rule;
  if (!rule) return null;
  const tooLong = rule.pattern.length > MAX_OWN_PATTERN;
  return (
    <details className="ml-7 text-xs" data-testid={`guardrail-rule-${kind}`}>
      <summary className="cursor-pointer text-fg-muted hover:text-fg">
        {t('admin.guardrails.rule.show', 'Show the rule')}
      </summary>
      <div className="mt-1 space-y-1">
        <code className="block break-all rounded bg-surface-muted px-2 py-1 font-mono text-fg">
          {rule.pattern}
        </code>
        <p className="text-fg-muted">{t(`admin.guardrails.rule.check.${rule.check}`)}</p>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          disabled={disabled || tooLong}
          onClick={() => onCopy({ type: 'regex', label: `own_${kind}`, pattern: rule.pattern })}
        >
          {t('admin.guardrails.rule.copy', 'Copy as own pattern')}
        </button>
        {tooLong && (
          <p className="text-fg-muted">
            {t(
              'admin.guardrails.rule.tooLong',
              'Too long to copy: an own pattern has at most {{max}} characters.',
              { max: MAX_OWN_PATTERN }
            )}
          </p>
        )}
      </div>
    </details>
  );
}
