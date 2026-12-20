// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Inline: the worker's code travels inside this chunk and starts from a
// `blob:` URL. A worker file loaded by `new URL(…, import.meta.url)` would
// break the npm package build (vite.embed.config.js), whose host bundlers
// cannot follow that reference with options.
import ComposerGuardrailWorker from './composerGuardrails.worker.js?worker&inline';

/**
 * A new worker of the browser guardrail check, or `null` where the browser
 * has none or a page's policy refuses it. In its own module because of the
 * `?worker` import, which the tests cannot load (they map this module to a
 * stub).
 *
 * @returns {Worker|null}
 */
export default function createComposerGuardrailWorker() {
  if (typeof Worker === 'undefined') return null;
  try {
    return new ComposerGuardrailWorker();
  } catch {
    return null;
  }
}
