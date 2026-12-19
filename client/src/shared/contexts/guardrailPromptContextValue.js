// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';

/**
 * The context of the content guardrail dialog (#4432), apart from its
 * provider, so a sender that only asks does not import the dialog.
 */
const GuardrailPromptContext = createContext(null);

/**
 * `{ ask({ code, details }) }`, which shows the dialog and resolves to
 * `{ choice: 'edit' }` or `{ choice: 'sendAnyway', reason }`; or `null`
 * outside the provider (the refusal is then shown as an error).
 */
export function useGuardrailPrompt() {
  return use(GuardrailPromptContext);
}

export default GuardrailPromptContext;
