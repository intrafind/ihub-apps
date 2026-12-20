// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { overrideLines } from '../utils/guardrailText';

/**
 * The mark under a message the person sent despite a content guardrail
 * (#4432): which guardrail, what it found by kind and count, and the reason.
 * Stored with the message, so it is the same after a reload, in an export and
 * in a shared chat. It never shows the text that matched.
 *
 * @param {{overrides: Array<Object>}} props
 */
export default function GuardrailOverrideMark({ overrides }) {
  const { t, i18n } = useTranslation();
  const lines = overrideLines(t, i18n?.language, overrides);
  if (lines.length === 0) return null;
  return (
    <div
      data-testid="guardrail-override-mark"
      className="mt-1 flex max-w-full items-start gap-1.5 text-xs text-fg-muted"
    >
      <Icon name="shield-exclamation" size="sm" className="mt-px shrink-0" />
      <div className="min-w-0 break-words">
        {lines.map((line, index) => (
          <p key={overrides[index]?.guardrailId || line}>{line}</p>
        ))}
      </div>
    </div>
  );
}
