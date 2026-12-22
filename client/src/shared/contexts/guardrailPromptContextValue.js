// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';

/**
 * The context of the content guardrail dialog (#4432), apart from its
 * provider, so a sender that only asks does not import the dialog.
 */
const GuardrailPromptContext = createContext(null);

/**
 * `{ ask({ code, details, text }), preApprove({ guardrailIds, reason, text }) }`: `ask`
 * shows the dialog and resolves to `{ choice: 'edit' }`,
 * `{ choice: 'sendAnyway', reason }` or, for the browser check,
 * `{ choice: 'sendMasked' }`; `preApprove` keeps a "Send anyway" given to the
 * browser check for the server's question about the same message (`text`);
 * `askClearance({ details, models })` asks what to do with a model that is not
 * approved for the chat (`ModelClearanceDialog`). `null` outside the provider (the
 * refusal is then shown as an error).
 */
export function useGuardrailPrompt() {
  return use(GuardrailPromptContext);
}

export default GuardrailPromptContext;
