// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo, useRef, useState } from 'react';
import GuardrailWarningDialog from '../../features/chat/components/GuardrailWarningDialog';
import GuardrailPromptContext from './guardrailPromptContextValue';

/**
 * Hosts the dialog a chat shows when a content guardrail warned about or
 * refused a message (#4432). One dialog at a time: a second question while
 * one is open settles the first as "Edit".
 */
export function GuardrailPromptProvider({ children }) {
  const [prompt, setPrompt] = useState(null);
  const resolveRef = useRef(null);

  const settle = useCallback(answer => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setPrompt(null);
    resolve?.(answer);
  }, []);

  const ask = useCallback(
    ({ code, details }) =>
      new Promise(resolve => {
        resolveRef.current?.({ choice: 'edit' });
        resolveRef.current = resolve;
        setPrompt({ code, details });
      }),
    []
  );

  const value = useMemo(() => ({ ask }), [ask]);
  return (
    <GuardrailPromptContext value={value}>
      {children}
      {prompt && (
        <GuardrailWarningDialog
          code={prompt.code}
          details={prompt.details}
          onEdit={() => settle({ choice: 'edit' })}
          onSendAnyway={reason => settle({ choice: 'sendAnyway', reason })}
        />
      )}
    </GuardrailPromptContext>
  );
}

export default GuardrailPromptProvider;
