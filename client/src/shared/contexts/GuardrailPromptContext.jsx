// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo, useRef, useState } from 'react';
import GuardrailWarningDialog from '../../features/chat/components/GuardrailWarningDialog';
import ModelClearanceDialog from '../../features/chat/components/ModelClearanceDialog';
import GuardrailPromptContext from './guardrailPromptContextValue';

/** How long an answer given to the browser check stands in for the server's question. */
export const PRE_APPROVAL_TTL_MS = 2 * 60 * 1000;

/**
 * Once used, how long the same answer still stands for the other chats a
 * message went to at once (compare mode sends it to every panel).
 */
const SAME_MESSAGE_MS = 5000;

/** The question's identity: the same refusal about the same guardrails. */
function questionKeyOf(code, details) {
  const ids = (details?.guardrails || []).map(guardrail => guardrail.id).sort();
  return `${code}|${ids.join(',')}`;
}

/**
 * Hosts the dialog a chat shows when a content guardrail warned about or
 * refused a message (#4432). One dialog at a time. The same question asked
 * again while it is open (compare mode sends one message to every panel, and
 * each panel's server asks) waits for the same answer; another question
 * settles the open one as "Edit".
 *
 * The browser check asks first, before the message is sent. When the person
 * chose "Send anyway" there (`preApprove`), the server's question about the
 * same guardrails is answered with that choice and reason, without a second
 * dialog: the server records the override as usual.
 */
export function GuardrailPromptProvider({ children }) {
  const [prompt, setPrompt] = useState(null);
  // Who waits for the open dialog's answer, and the question it asks.
  const waitersRef = useRef([]);
  const openKeyRef = useRef(null);
  const preApprovalRef = useRef(null);

  const settle = useCallback(answer => {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    openKeyRef.current = null;
    setPrompt(null);
    for (const resolve of waiters) resolve(answer);
  }, []);

  const preApprove = useCallback(({ guardrailIds, reason = '', text = '' }) => {
    preApprovalRef.current = {
      ids: new Set(guardrailIds || []),
      reason,
      // The message it was given for: it answers only the server's question
      // about that message (in compare mode, one per panel).
      text: String(text).trim(),
      until: Date.now() + PRE_APPROVAL_TTL_MS
    };
  }, []);

  /** The answer the browser check already got for this question about this message. */
  const takePreApproval = useCallback((details, text) => {
    const approval = preApprovalRef.current;
    if (!approval || approval.until < Date.now()) return null;
    if (!approval.text || typeof text !== 'string' || text.trim() !== approval.text) return null;
    if (!details?.overridable || !details?.confirmation) return null;
    const ids = (details.guardrails || []).map(guardrail => guardrail.id);
    if (ids.length === 0 || !ids.every(id => approval.ids.has(id))) return null;
    if (details.reasonRequired && !approval.reason.trim()) return null;
    // Used: it stands only a moment longer, for the same message in other chats.
    approval.until = Math.min(approval.until, Date.now() + SAME_MESSAGE_MS);
    return { choice: 'sendAnyway', reason: approval.reason };
  }, []);

  const ask = useCallback(
    ({ code, details, text }) => {
      const answered = takePreApproval(details, text);
      if (answered) return Promise.resolve(answered);
      const key = questionKeyOf(code, details);
      return new Promise(resolve => {
        if (openKeyRef.current === key) {
          waitersRef.current.push(resolve);
          return;
        }
        const earlier = waitersRef.current;
        waitersRef.current = [resolve];
        openKeyRef.current = key;
        for (const waiting of earlier) waiting({ choice: 'edit' });
        setPrompt({ code, details });
      });
    },
    [takePreApproval]
  );

  // The model picked is not approved for the chat (enforce mode of model
  // routing): one question at a time; a new one settles the open one as "Edit".
  const [clearance, setClearance] = useState(null);
  const clearanceWaiterRef = useRef(null);
  const settleClearance = useCallback(answer => {
    const resolve = clearanceWaiterRef.current;
    clearanceWaiterRef.current = null;
    setClearance(null);
    resolve?.(answer);
  }, []);
  const askClearance = useCallback(({ details, models }) => {
    return new Promise(resolve => {
      clearanceWaiterRef.current?.({ choice: 'edit' });
      clearanceWaiterRef.current = resolve;
      setClearance({ details, models });
    });
  }, []);

  const value = useMemo(() => ({ ask, preApprove, askClearance }), [ask, preApprove, askClearance]);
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
      {clearance && (
        <ModelClearanceDialog
          details={clearance.details}
          models={clearance.models}
          onAnswer={settleClearance}
        />
      )}
    </GuardrailPromptContext>
  );
}

export default GuardrailPromptProvider;
