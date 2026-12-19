// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The closed vocabulary of content guardrails (concept
 * `concepts/guardrails-and-ai-monitoring/`, issue #4432).
 *
 * Imported by the server (schema, chain, events, metrics) and the client (admin
 * page, chat warnings), so a kind, an action or a stage never drifts between
 * the two. Dependency-free and side-effect-free.
 *
 * @module shared/guardrails/kinds
 */

/** The kinds the built-in patterns find. Also the i18n key suffix `guardrails.kinds.<kind>`. */
export const BUILTIN_KINDS = Object.freeze([
  'email',
  'phone',
  'iban',
  'creditCard',
  'deTaxId',
  'providerKey',
  'privateKey'
]);

/** Kinds that only the server finds: values of this installation. Never sent to a browser. */
export const SERVER_ONLY_KINDS = Object.freeze(['secret']);

/**
 * Every kind a finding can carry: the built-in patterns, this installation's
 * secrets, a listed word, and a match of an admin's own regex. Also the i18n
 * key suffix `guardrails.kinds.<kind>`, which says in words what was found.
 */
export const FINDING_KINDS = Object.freeze([
  ...BUILTIN_KINDS,
  ...SERVER_ONLY_KINDS,
  'word',
  'custom'
]);

/**
 * The detector types of this story. Later stories add `entities`, `webhook`
 * and `modelCheck` (#4434, #4435) through the detector registry.
 */
export const DETECTOR_TYPES = Object.freeze(['builtin', 'regex', 'wordlist', 'secrets']);

/** Where a guardrail runs: before the model call, or on the answer. #4434 adds tool stages. */
export const STAGES = Object.freeze(['input', 'output']);

/** Which parts of the input a guardrail reads. */
export const SCOPES = Object.freeze(['systemPrompt', 'userMessage', 'history', 'attachments']);

/** The default input scope: the person's own text, not the admin's prompt or old turns. */
export const DEFAULT_SCOPE = Object.freeze(['userMessage', 'attachments']);

/**
 * What a guardrail does when it fires, weakest first. The order is the
 * "strictest verdict wins" order of the chain. `mask` comes with #4434.
 */
export const ACTIONS = Object.freeze(['observe', 'warn', 'block']);

/** Choices a warning may offer the person. */
export const WARN_CHOICES = Object.freeze(['edit', 'sendMasked', 'sendAnyway']);

/** What `warn` becomes where nobody can answer it (workflows, scheduled tasks, the API). */
export const UNATTENDED_ACTIONS = Object.freeze(['observe', 'block']);

/** What happens when a detector fails or runs out of time. */
export const ON_ERROR = Object.freeze(['open', 'closed']);

/** The modes of the check in the browser. */
export const BROWSER_MODES = Object.freeze(['test', 'active']);

/** Every verdict of the chain, weakest first: `pass` when nothing fired. */
export const VERDICTS = Object.freeze(['pass', ...ACTIONS]);

const VERDICT_RANK = new Map(VERDICTS.map((verdict, index) => [verdict, index]));

/**
 * The stricter of two verdicts.
 *
 * @param {string} a
 * @param {string} b
 * @returns {string}
 */
export function stricterVerdict(a, b) {
  return (VERDICT_RANK.get(b) ?? 0) > (VERDICT_RANK.get(a) ?? 0) ? b : a;
}
