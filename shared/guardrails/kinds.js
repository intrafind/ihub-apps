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
  'deSocialSecurity',
  'deHealthInsurance',
  'deVatId',
  'deIdCard',
  'deTaxNumber',
  'deLicensePlate',
  'deCommercialRegister',
  'dePostalCode',
  'ipAddress',
  'macAddress',
  'cryptoWallet',
  'providerKey',
  'privateKey'
]);

/**
 * Kinds an entity model finds (#4433, #4434): names of people, addresses,
 * organisations and dates of birth. Evaluation sets annotate them too.
 */
export const ENTITY_KINDS = Object.freeze(['name', 'address', 'organisation', 'dateOfBirth']);

/**
 * Kinds that only the server finds: values of this installation, passages
 * a check service flagged, and images in an answer no guardrail can read
 * (`unreadable`, see `nonTextAnswers`). The browser check never reports them.
 */
export const SERVER_ONLY_KINDS = Object.freeze(['secret', 'flagged', 'unreadable']);

/**
 * What the model in the browser looks for (#4437) in a guardrail that has no
 * entity model on the server to say it.
 */
export const DEFAULT_BROWSER_ENTITY_KINDS = Object.freeze(['name', 'address']);

/**
 * Every kind a finding can carry: the built-in patterns, this installation's
 * secrets, a listed word, a match of an admin's own regex, a passage a check
 * service flagged (`flagged`, webhook detector) and what an entity model
 * found. Also the i18n key suffix `guardrails.kinds.<kind>`, which says in
 * words what was found.
 */
export const FINDING_KINDS = Object.freeze([
  ...BUILTIN_KINDS,
  'secret',
  'word',
  'custom',
  'flagged',
  'unreadable',
  ...ENTITY_KINDS
]);

/**
 * Every kind an evaluation set may annotate. An admin's own label is
 * `custom:<label>` and is accepted besides these.
 */
export const EVAL_KINDS = FINDING_KINDS;

/**
 * The detector types. `webhook` (#4434) asks a check service the
 * installation runs; `entities` runs an entity model or an NER service the
 * installation has (#4434); `modelCheck` asks a language model the admin
 * picked whether a text breaks a policy in plain words (#4435).
 */
export const DETECTOR_TYPES = Object.freeze([
  'builtin',
  'regex',
  'wordlist',
  'secrets',
  'webhook',
  'entities',
  'modelCheck'
]);

/**
 * Detector types that only run on the server. Never sent to a browser: the
 * browser's own entity model is `browser.model` of the guardrail (#4437).
 */
export const SERVER_ONLY_DETECTORS = Object.freeze([
  'secrets',
  'webhook',
  'entities',
  'modelCheck'
]);

/**
 * The stages a model check reads: the messages a model is sent, its answer
 * (checked once it is complete) and what tools return. Not tool arguments.
 */
export const MODEL_CHECK_STAGES = Object.freeze(['input', 'output', 'toolResult']);

/**
 * The actions a model check may have. It cannot mask: it judges a text as a
 * whole and finds no passage to replace.
 */
export const MODEL_CHECK_ACTIONS = Object.freeze(['observe', 'warn', 'block']);

/**
 * When a blocking model check stops an answer (#4435): `interrupt` shows the
 * answer while it streams and withdraws it on a flag; `hold` shows nothing
 * until the check allows it. Where shown text cannot be taken back (the API,
 * voice, unattended runs) a check always holds.
 */
export const MODEL_CHECK_TIMINGS = Object.freeze(['interrupt', 'hold']);

/** Most model-check guardrails that run for one model call; more are skipped. */
export const MAX_MODEL_CHECKS_PER_CALL = 3;

/** Whether a guardrail is a model check: its one detector asks a model. */
export function isModelCheckGuardrail(guardrail) {
  const detectors = guardrail?.detectors;
  return (
    Array.isArray(detectors) &&
    detectors.length > 0 &&
    detectors.every(detector => detector?.type === 'modelCheck')
  );
}

/** Most check services (`webhook` detectors) one guardrail asks. */
export const MAX_WEBHOOKS = 3;

/**
 * Where a guardrail runs: before the model call, on the answer, on the
 * arguments a tool gets, or on what a tool returns (#4434).
 */
export const STAGES = Object.freeze(['input', 'output', 'toolArguments', 'toolResult']);

/** The stages that check a tool call, narrowed by `appliesTo.tools`. */
export const TOOL_STAGES = Object.freeze(['toolArguments', 'toolResult']);

/** Which parts of the input a guardrail reads. */
export const SCOPES = Object.freeze(['systemPrompt', 'userMessage', 'history', 'attachments']);

/** The default input scope: the person's own text, not the admin's prompt or old turns. */
export const DEFAULT_SCOPE = Object.freeze(['userMessage', 'attachments']);

/**
 * What a guardrail does when it fires, weakest first. The order is the
 * "strictest verdict wins" order of the chain. `mask` (#4434) sends the
 * request with placeholders: weaker than a warning, which still asks the
 * person first.
 */
export const ACTIONS = Object.freeze(['observe', 'mask', 'warn', 'block']);

/** What a masking guardrail does with images, audio and files, which it cannot mask. */
export const NON_TEXT_POLICIES = Object.freeze(['pass', 'block']);

/**
 * What a guardrail on answers does with the images of an answer, which it
 * cannot read: let them through (`pass`, as before), let them through and
 * record an event (`record`), or refuse the answer (`block`).
 */
export const NON_TEXT_ANSWER_POLICIES = Object.freeze(['pass', 'record', 'block']);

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

/**
 * Lists of guardrail ids as one, without repeats: the marks of a tool result
 * that a `toolResult` guardrail masks (`guardrailMask`), and of every text
 * made from it (a condensed digest, a recalled result).
 *
 * @param {...(string[]|undefined)} lists
 * @returns {string[]}
 */
export function mergeMarks(...lists) {
  const ids = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const id of list) if (typeof id === 'string' && id) ids.add(id);
  }
  return [...ids];
}
