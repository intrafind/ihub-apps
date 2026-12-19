// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A new worker of the browser guardrail check, or `null` where the browser
 * has none. In its own module because of `import.meta`, which the tests'
 * CommonJS cannot parse (they map this module to a stub).
 *
 * @returns {Worker|null}
 */
export default function createComposerGuardrailWorker() {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./composerGuardrails.worker.js', import.meta.url), {
      type: 'module'
    });
  } catch {
    return null;
  }
}
