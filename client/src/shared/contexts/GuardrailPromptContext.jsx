// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo, useRef, useState } from 'react';
import GuardrailWarningDialog from '../../features/chat/components/GuardrailWarningDialog';
import GuardrailPromptContext from './guardrailPromptContextValue';

/** How long an answer given to the browser check stands in for the server's question. */
export const PRE_APPROVAL_TTL_MS = 2 * 60 * 1000;

/**
 * Hosts the dialog a chat shows when a content guardrail warned about or
 * refused a message (#4432). One dialog at a time: a second question while
 * one is open settles the first as "Edit".
 *
 * The browser check asks first, before the message is sent. When the person
 * chose "Send anyway" there (`preApprove`), the server's question about the
 * same guardrails is answered with that choice and reason, without a second
 * dialog: the server records the override as usual.
 */
export function GuardrailPromptProvider({ children }) {
  const [prompt, setPrompt] = useState(null);
  const resolveRef = useRef(null);
  const preApprovalRef = useRef(null);

  const settle = useCallback(answer => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setPrompt(null);
    resolve?.(answer);
  }, []);

  const preApprove = useCallback(({ guardrailIds, reason = '' }) => {
    preApprovalRef.current = {
      ids: new Set(guardrailIds || []),
      reason,
      until: Date.now() + PRE_APPROVAL_TTL_MS
    };
  }, []);

  /** The answer the browser check already got for this question, used once. */
  const takePreApproval = useCallback(details => {
    const approval = preApprovalRef.current;
    if (!approval || approval.until < Date.now()) return null;
    if (!details?.overridable || !details?.confirmation) return null;
    const ids = (details.guardrails || []).map(guardrail => guardrail.id);
    if (ids.length === 0 || !ids.every(id => approval.ids.has(id))) return null;
    if (details.reasonRequired && !approval.reason.trim()) return null;
    preApprovalRef.current = null;
    return { choice: 'sendAnyway', reason: approval.reason };
  }, []);

  const ask = useCallback(
    ({ code, details }) => {
      const answered = takePreApproval(details);
      if (answered) return Promise.resolve(answered);
      return new Promise(resolve => {
        resolveRef.current?.({ choice: 'edit' });
        resolveRef.current = resolve;
        setPrompt({ code, details });
      });
    },
    [takePreApproval]
  );

  const value = useMemo(() => ({ ask, preApprove }), [ask, preApprove]);
  return (
    <GuardrailPromptContext value={value}>
      {children}
      {prompt && (
        <GuardrailWarningDialog
          code={prompt.code}
          details={prompt.details}
          onEdit={() => settle({ choice: 'edit' })}
          onSendAnyway={reason => settle({ choice: 'sendAnyway', reason })}
          onSendMasked={
            prompt.details?.source === 'browser'
              ? () => settle({ choice: 'sendMasked' })
              : undefined
          }
        />
      )}
    </GuardrailPromptContext>
  );
}

export default GuardrailPromptProvider;
