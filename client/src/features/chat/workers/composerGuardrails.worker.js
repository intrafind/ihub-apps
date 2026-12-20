// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { checkComposerText } from '../utils/composerGuardrails.js';

/**
 * Runs the browser check of the content guardrails off the page's thread
 * when a guardrail has an admin's own pattern (#4432): a pattern that takes
 * long cannot freeze the composer; the page stops this worker instead.
 */
self.onmessage = ({ data }) => {
  const { id, text, guardrails } = data || {};
  try {
    self.postMessage({ id, results: checkComposerText(text, guardrails) });
  } catch {
    self.postMessage({ id, error: true });
  }
};
