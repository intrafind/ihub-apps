// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Content guardrails at the model call: the input stage before a request is
 * built, and the output filter over the streamed answer.
 *
 * `LLMClient` is the one place every model call passes, so this is the
 * backstop for every surface: chat, workflows, agents, scheduled tasks and the
 * `/v1` API. Nobody can answer a warning there, so `warn` acts as the
 * guardrail's `unattended` action; the chat asks the person before the turn
 * starts (#4432 slice 4) and passes what it checked in `precheck`.
 *
 * Nothing here keeps matched text: results carry kinds and offsets, events
 * are written by `guardrailEvents.js`, and errors carry the admin's message.
 *
 * @module services/guardrails/contentGuardrails
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { FINDING_KINDS, stricterVerdict } from '../../../shared/guardrails/kinds.js';
import { LLMError, LLM_ERROR_CODES } from '../loop/contracts/errors.js';
import { checkText } from './GuardrailChain.js';
import { getCompiledGuardrails, resolveApplicable } from './guardrailConfig.js';
import { recordGuardrailResults } from './guardrailEvents.js';
import { getInstallationSecrets } from './detectors/secrets.js';
import { cutAtWordStart, holdBackLength, needsWordBoundary } from './outputBuffer.js';
import { partsFromMessages, textOf } from './messageParts.js';
import { STEER_MARKER } from '../../../shared/steerMarker.js';
import { OFF_THREAD_MIN_CHARS, runChainOffThread } from './checkPool.js';
import { addRemoteFindings, hasRemoteDetectors } from './remoteDetectors.js';
import { modelCheckSettings } from './detectors/modelCheck.js';
import { withEntities } from './detectors/entities/entityDetection.js';
import { usesEntities } from './detectors/entities/entityLookup.js';
import logger from '../../utils/logger.js';
import { startSpan } from '../../telemetry/spans.js';
import { recordGuardrailMasked } from '../../telemetry/metrics.js';
import { runCustomRegex } from './detectors/customRegex.js';
import { PlaceholderMap, maskMessages, placeholderKind } from './pseudonymizer.js';

const COMPONENT = 'ContentGuardrails';

const FINDING_KIND_SET = new Set(FINDING_KINDS);
const KIND_BY_PLACEHOLDER = new Map(FINDING_KINDS.map(kind => [placeholderKind({ kind }), kind]));

/** The characters of text in a transcript: content and tool-call arguments. */
function transcriptLength(messages) {
  let length = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    const { content } = message || {};
    if (typeof content === 'string') length += content.length;
    else if (Array.isArray(content)) {
      for (const part of content) {
        length += typeof part === 'string' ? part.length : part?.text?.length || 0;
      }
    }
    for (const call of message?.tool_calls || []) {
      const args = call?.function?.arguments;
      length += typeof args === 'string' ? args.length : 0;
    }
  }
  return length;
}

/**
 * The finding kind of a placeholder token (`CREDIT_CARD_2` → `creditCard`);
 * an admin's own label counts as `custom`.
 *
 * @param {string} token
 * @returns {string}
 */
export function kindOfToken(token) {
  const kind = token.replace(/_\d+$/, '');
  return KIND_BY_PLACEHOLDER.get(kind) || 'custom';
}

/** Runs whose input was checked, so an agent loop's next step does not check (and count) it again. */
const MAX_MEMO_ENTRIES = 500;

/**
 * The admin's message of a guardrail in the caller's language.
 *
 * @param {Object} guardrail
 * @param {string} [language]
 * @returns {string}
 */
export function guardrailMessage(guardrail, language) {
  const message = guardrail?.message || {};
  const base = typeof language === 'string' ? language.split('-')[0] : null;
  return (
    (language && message[language]) ||
    (base && message[base]) ||
    message.en ||
    'This content is not allowed here.'
  );
}

/** A guardrail's name in the person's language. */
function guardrailName(guardrail, language) {
  const name = guardrail?.name || {};
  const base = typeof language === 'string' ? language.split('-')[0] : null;
  return String(
    (language && name[language]) || (base && name[base]) || name.en || guardrail?.id || ''
  );
}

/**
 * What the chat shows about guardrails that refused or warned: which ones (by
 * name) and what they found (by kind). Never the text that matched.
 *
 * @param {Object} params
 * @param {'blocked'|'warning'} params.kind
 * @param {'input'|'output'} params.stage
 * @param {Object[]} params.guardrails - The compiled guardrails that acted
 * @param {Object[]} params.results - The chain's results
 * @param {string} [params.language]
 * @returns {{kind: string, stage: string, guardrailIds: string[],
 *   guardrails: Array<{id: string, name: string}>, kinds: string[], message: string}}
 */
export function guardrailNotice({ kind, stage, guardrails, results, language }) {
  const ids = new Set(guardrails.map(guardrail => guardrail.id));
  const kinds = new Set();
  for (const result of results || []) {
    if (!ids.has(result.guardrailId)) continue;
    for (const found of Object.keys(result.kinds || {})) {
      if (FINDING_KIND_SET.has(found)) kinds.add(found);
    }
  }
  return {
    kind,
    stage,
    guardrailIds: [...ids],
    guardrails: guardrails.map(guardrail => ({
      id: guardrail.id,
      name: guardrailName(guardrail, language).slice(0, 200)
    })),
    kinds: [...kinds],
    message: guardrailMessage(guardrails[0], language)
  };
}

/**
 * The error of a call a guardrail refused. Carries ids, kinds and the admin's
 * message; never the text that matched.
 *
 * @param {Object} params
 * @param {'input'|'output'} params.stage
 * @param {Object[]} params.blocking - Compiled guardrails whose verdict was `block`
 * @param {Object[]} params.results - The chain's results
 * @param {string} [params.language]
 * @param {Object} [params.model]
 * @returns {LLMError}
 */
export function guardrailBlockedError({ stage, blocking, results, language, model }) {
  const message = guardrailMessage(blocking[0], language);
  const kinds = {};
  for (const result of results) {
    if (result.action !== 'block') continue;
    for (const [kind, count] of Object.entries(result.kinds)) {
      kinds[kind] = (kinds[kind] || 0) + count;
    }
  }
  return new LLMError(message, {
    code: LLM_ERROR_CODES.GUARDRAIL_BLOCKED,
    providerCode: 'GUARDRAIL',
    provider: model?.provider,
    modelId: model?.id,
    details: {
      stage,
      guardrails: blocking.map(guardrail => ({
        id: guardrail.id,
        message: guardrailMessage(guardrail, language)
      })),
      kinds,
      // What the chat shows under the refused message (`guardrail/notice`).
      notice: guardrailNotice({ kind: 'blocked', stage, guardrails: blocking, results, language })
    }
  });
}

/**
 * The guardrail summary of a call record (`gr`): guardrails checked, of
 * those with findings, and the strongest action taken.
 */
export function createGuardrailSummary() {
  const summary = { checked: 0, hits: 0, action: 'pass' };
  return {
    add(results) {
      for (const result of results || []) {
        summary.checked += 1;
        if (result.findings.length > 0 || result.failure) summary.hits += 1;
        summary.action = stricterVerdict(summary.action, result.action);
      }
    },
    /** `{ c, h, a }`, or null when no guardrail was checked. */
    toRecord() {
      if (summary.checked === 0) return null;
      return { c: summary.checked, h: summary.hits, a: summary.action };
    }
  };
}

function hashParts(parts) {
  const hash = crypto.createHash('sha256');
  for (const { part, text } of parts) hash.update(part).update('\0').update(text).update('\0');
  return hash.digest('hex');
}

/**
 * The guardrails a person overruled in the chat for the message this request
 * carries (`chatPrecheck.js`). The confirmation was given for that message:
 * once the request's own message is another one (a message sent into the
 * running answer), it no longer applies.
 *
 * @param {{confirmed?: string[], text?: string, files?: string[]}|null} precheck
 * @param {Array<{part: string, text: string}>} parts
 * @returns {Set<string>}
 */
function confirmedFor(precheck, parts) {
  const confirmed = new Set(confirmedForOne(precheck, parts));
  // A turn that continues a paused run also holds what was confirmed for the
  // run's question (`chatTurnStart.continuedPrecheckOf`), each with its own binding.
  for (const earlier of Array.isArray(precheck?.also) ? precheck.also : []) {
    for (const id of confirmedForOne(earlier, parts)) confirmed.add(id);
  }
  return confirmed;
}

/**
 * Whether the last user message of a request is a steer (a message the
 * person sent into the running answer, `loop/steering.js`): no confirmation
 * given for the turn's own message covers it. A person's own text cannot
 * hold the raw marker (`neutraliseSteerMarker`).
 *
 * @param {Array} messages
 * @returns {boolean}
 */
function lastUserIsSteer(messages) {
  const last = Array.isArray(messages) ? messages.findLast(m => m?.role === 'user') : null;
  if (!last) return false;
  if (last._steer === true) return true;
  return textOf(last.content).includes(STEER_MARKER);
}

function confirmedForOne(precheck, parts) {
  const ids = Array.isArray(precheck?.confirmed) ? precheck.confirmed : [];
  if (ids.length === 0) return new Set();
  const text = typeof precheck.text === 'string' ? precheck.text.trim() : '';
  if (text) {
    const message = parts.find(part => part.part === 'userMessage')?.text || '';
    return message.includes(text) ? new Set(ids) : new Set();
  }
  // A message of files alone: the request must carry those files.
  const files = Array.isArray(precheck.files) ? precheck.files.filter(Boolean) : [];
  if (files.length === 0) return new Set();
  const attachments = parts.find(part => part.part === 'attachments')?.text || '';
  return files.every(probe => attachments.includes(probe)) ? new Set(ids) : new Set();
}

/**
 * The chain's outcome with the overruled guardrails let through: each one
 * that found something reports `overridden` (its event says so) and acts no
 * more. A guardrail whose check failed was not overruled.
 *
 * @param {{verdict: string, results: Object[]}} checked
 * @param {Set<string>} confirmed
 * @returns {{verdict: string, results: Object[]}}
 */
export function applyOverrides(checked, confirmed) {
  if (!confirmed || confirmed.size === 0) return checked;
  let verdict = 'pass';
  const results = checked.results.map(result => {
    const overruled =
      confirmed.has(result.guardrailId) &&
      result.findings.length > 0 &&
      !result.failure &&
      (result.configured === 'warn' || result.configured === 'block');
    const next = overruled
      ? { ...result, action: 'pass', unconfirmed: false, overridden: true }
      : result;
    verdict = stricterVerdict(verdict, next.action);
    return next;
  });
  return { ...checked, verdict, results };
}

/**
 * `promise`, or the signal's reason as soon as the signal aborts (even a
 * falsy reason rejects).
 */
function waitUnlessAborted(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/**
 * @param {Object} [deps] - Seams for tests
 * @param {(stage: string, call: Object) => Object[]} [deps.resolve]
 * @param {() => string[]} [deps.secrets]
 * @param {(params: Object) => Promise<number>} [deps.record]
 * @param {() => *} [deps.configIdentity] - Changes when the guardrails change
 */
export function createContentGuardrails(deps = {}) {
  const resolveConfigured =
    deps.resolve || ((stage, call) => resolveApplicable({ stage, ...call }));
  // A call whose guardrails only observe (the redaction app's own model call,
  // #4436 Q3): each guardrail records what it finds but neither masks, warns
  // nor refuses.
  const resolve = (stage, { observeOnly, ...call }) => {
    const guardrails = resolveConfigured(stage, call);
    return observeOnly
      ? guardrails.map(guardrail => ({ ...guardrail, action: 'observe' }))
      : guardrails;
  };
  const secrets = deps.secrets || getInstallationSecrets;
  const record = deps.record || recordGuardrailResults;
  const configIdentity = deps.configIdentity || (() => getCompiledGuardrails());
  const configGuardrails = deps.guardrails || (() => getCompiledGuardrails());
  // `null` checks every text on the event loop (tests).
  const offThread = deps.offThread === undefined ? runChainOffThread : deps.offThread;
  const memo = new Map();
  // Off-thread checks still running, by memo key: a second identical call waits for the first.
  const inFlight = new Map();
  const identities = new WeakMap();
  let nextIdentity = 1;

  const identityOf = () => {
    const value = configIdentity();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      return String(value);
    }
    if (!identities.has(value)) identities.set(value, nextIdentity++);
    return identities.get(value);
  };

  const remember = (key, value) => {
    memo.set(key, value);
    if (memo.size > MAX_MEMO_ENTRIES) memo.delete(memo.keys().next().value);
  };

  const persist = (results, context) => {
    record({ results, context }).catch(error =>
      logger.warn('Could not record guardrail results', {
        component: COMPONENT,
        error: error?.message
      })
    );
  };

  /** Throws when the outcome blocks; otherwise `{ verdict }`. */
  const conclude = (outcome, guardrails, call) => {
    if (outcome.verdict === 'block') {
      const blockingIds = outcome.results.filter(r => r.action === 'block').map(r => r.guardrailId);
      throw guardrailBlockedError({
        stage: 'input',
        blocking: guardrails.filter(guardrail => blockingIds.includes(guardrail.id)),
        results: outcome.results,
        language: call.language,
        model: call.model
      });
    }
    return { verdict: outcome.verdict };
  };

  const modelCheckContext = (call, extra = {}) => ({
    requestId: call.requestId || null,
    runId: call.runId || null,
    chatId: call.chatId || null,
    language: call.language,
    appId: call.appId || null,
    modelId: call.model?.id || null,
    user: call.user || null,
    ...(call.confidential ? { confidential: true } : {}),
    ...(call.ownModelsOnly ? { ownModelsOnly: true } : {}),
    ...extra
  });

  /**
   * Run model checks and record them. Resolves to the outcome; never rejects
   * for a failed check (that is a result), only for the caller's stop.
   */
  const runModelChecks = (call, { stage, guardrails, parts, unattended, confirmed }) =>
    addRemoteFindings(
      { verdict: 'pass', results: [] },
      {
        guardrails,
        parts,
        stage,
        unattended,
        context: modelCheckContext(call),
        signal: call.signal,
        modelChecks: true
      },
      { call: deps.callWebhook, callModelCheck: deps.callModelCheck }
    ).then(raw => {
      const checked = applyOverrides(raw, confirmed);
      if (checked.results.length > 0 && !call.signal?.aborted) {
        call.summary?.add(checked.results);
        persist(checked.results, {
          stage,
          user: call.user || null,
          chatId: call.chatId || null,
          appId: call.appId || null,
          modelId: call.model?.id || null,
          surface: call.surface || null,
          runId: call.runId || null,
          requestId: call.requestId || null,
          source: 'server'
        });
      }
      return checked;
    });

  /**
   * The notices of an outcome: `blocked` (stage's guardrails that block) and
   * `warning` (those that warn).
   */
  const noticesOf = (checked, guardrails, stage, language) => {
    const ids = action =>
      new Set(checked.results.filter(r => r.action === action).map(r => r.guardrailId));
    const blockIds = ids('block');
    const warnIds = ids('warn');
    const of = (kind, set) => {
      if (set.size === 0) return null;
      // The categories the checking model named: the admin's own words.
      const categories = new Set();
      for (const result of checked.results) {
        if (!set.has(result.guardrailId)) continue;
        for (const finding of result.findings) if (finding.label) categories.add(finding.label);
      }
      return {
        ...guardrailNotice({
          kind,
          stage,
          guardrails: guardrails.filter(guardrail => set.has(guardrail.id)),
          results: checked.results,
          language
        }),
        checkedBy: 'modelCheck',
        categories: [...categories].slice(0, 10)
      };
    };
    return { block: of('blocked', blockIds), warning: of('warning', warnIds) };
  };

  /**
   * Whether a model-check guardrail may refuse a call, so the call must wait
   * for it: it blocks, warns where nobody can answer and that means block,
   * or refuses when its check fails.
   */
  const mayRefuse = (guardrail, unattended) =>
    guardrail.action === 'block' ||
    guardrail.onError === 'closed' ||
    (unattended && guardrail.action === 'warn' && guardrail.unattended === 'block');

  /** `hold` when one of the guardrails that may refuse holds, else `interrupt`. */
  const timingOf = acting =>
    acting.some(guardrail =>
      guardrail.detectors.some(detector => modelCheckSettings(detector).timing === 'hold')
    )
      ? 'hold'
      : 'interrupt';

  // Model checks started for a run and content (#4435): the steps of an agent
  // run send the same message again, and it is checked once.
  const modelCheckStarted = new Map();

  return {
    /**
     * Start the model checks (#4435) of a request, beside the model call. Call
     * it once the request passed `checkInput`, with the messages as they are
     * sent (masked where a guardrail masks).
     *
     * The handle says whether one of the checks may refuse the call
     * (`acting`) and how the answer waits for it (`timing`); `verdict`
     * resolves to the notice of a refusal, or null. Checks that only observe
     * are recorded when they arrive and change nothing.
     *
     * A run's message is checked once, also across the steps of an agent run
     * (a later step gets the same handle); a run that is not sampled is not
     * checked by an observing guardrail. Warnings are the chat's to ask
     * (`chatPrecheck.js`): here, where nobody answers, a warning takes the
     * guardrail's `unattended` action, and a guardrail the person overruled
     * for this message lets it through.
     *
     * @param {Object} fullCall - As for `checkInput`, plus `guardrailCall`, and
     *   `sentMessages`: the messages before masking, for what the person confirmed
     * @returns {{acting: boolean, timing: 'interrupt'|'hold',
     *   verdict: Promise<{block: Object|null}>}|null} null when nothing was started
     */
    startModelChecks(fullCall) {
      // The check's own model call starts none: no check of a check.
      if (fullCall.guardrailCall || fullCall.record === false) return null;
      // What the person confirmed is matched against the message they sent,
      // not its masked form; the checks read only what is sent.
      const { sentMessages, ...call } = fullCall;
      const { messages, model, user = null, appId = null, runId = null } = call;
      const confirmable = sentMessages || messages;
      const guardrails = resolve('input', {
        observeOnly: call.observeOnly,
        user,
        appId,
        modelId: model?.id,
        modelChecks: 'only'
      });
      if (guardrails.length === 0) return null;
      const scopes = new Set(guardrails.flatMap(guardrail => guardrail.scope));
      const allParts = partsFromMessages(messages);
      const parts = allParts.filter(
        part => scopes.has(part.part) && typeof part.text === 'string' && part.text
      );
      if (parts.length === 0) return null;
      // Like `checkInput`: the nodes of a workflow share a run, not an app or a model.
      const applied = guardrails
        .map(guardrail => guardrail.id)
        .sort((a, b) => a.localeCompare(b))
        .join(',');
      const key = runId ? `${runId}|${identityOf()}|${applied}|${hashParts(parts)}` : null;
      const started = key ? modelCheckStarted.get(key) : undefined;
      if (started) return started;
      const confirmed = lastUserIsSteer(confirmable)
        ? new Set()
        : confirmedFor(call.precheck, partsFromMessages(confirmable));
      const acting = guardrails.filter(guardrail => mayRefuse(guardrail, true));
      const verdict = runModelChecks(call, {
        stage: 'input',
        guardrails,
        parts,
        unattended: true,
        confirmed
      }).then(
        checked => ({ block: noticesOf(checked, guardrails, 'input', call.language).block }),
        error => {
          // A stopped call: nothing to record. Anything else is a bug here,
          // never the check's own failure (that is a result).
          if (!call.signal?.aborted) {
            logger.warn('A model check could not run', {
              component: COMPONENT,
              error: error?.code || error?.name
            });
          }
          return { block: null };
        }
      );
      const handle = { acting: acting.length > 0, timing: timingOf(acting), verdict };
      if (key) {
        modelCheckStarted.set(key, handle);
        if (modelCheckStarted.size > MAX_MEMO_ENTRIES) {
          modelCheckStarted.delete(modelCheckStarted.keys().next().value);
        }
      }
      return handle;
    },

    /**
     * The model checks (#4435) of an answer, run once it is complete.
     *
     * `acting` says whether the answer must wait for them: a guardrail that
     * blocks, or warns (its notice goes with the answer). `check()` runs them
     * on the whole answer and the arguments of its tool calls and resolves to
     * the notices; nothing to wait for when no guardrail acts.
     *
     * @param {Object} call - As for `createOutputFilter`, plus `signal`
     * @returns {{acting: boolean, timing: 'interrupt'|'hold',
     *   check: (answer: string, toolText?: string) =>
     *     Promise<{block: Object|null, warning: Object|null}>}|null}
     */
    startAnswerModelChecks(call) {
      if (call.guardrailCall || call.record === false) return null;
      const { model, user = null, appId = null } = call;
      const guardrails = resolve('output', {
        observeOnly: call.observeOnly,
        user,
        appId,
        modelId: model?.id,
        modelChecks: 'only'
      });
      if (guardrails.length === 0) return null;
      const acting = guardrails.filter(
        guardrail => guardrail.action === 'warn' || mayRefuse(guardrail, false)
      );
      return {
        acting: acting.length > 0,
        timing: timingOf(acting.filter(guardrail => mayRefuse(guardrail, false))),
        check(answer, toolText = '') {
          const parts = [answer, toolText]
            .filter(text => typeof text === 'string' && text)
            .map(text => ({ part: 'answer', text }));
          if (parts.length === 0) return Promise.resolve({ block: null, warning: null });
          return runModelChecks(call, {
            stage: 'output',
            guardrails,
            parts,
            unattended: false,
            confirmed: new Set()
          }).then(
            checked => noticesOf(checked, guardrails, 'output', call.language),
            error => {
              if (!call.signal?.aborted) {
                logger.warn('A model check could not run', {
                  component: COMPONENT,
                  error: error?.code || error?.name
                });
              }
              return { block: null, warning: null };
            }
          );
        }
      };
    },

    /**
     * Check the request of a call. Throws `GUARDRAIL_BLOCKED` when it may not
     * be sent. A long request is checked in the check thread: the result is
     * then a promise, which rejects with the same error.
     *
     * @param {Object} call
     * @param {Array} call.messages
     * @param {Object} call.model
     * @param {Object|null} [call.user]
     * @param {string|null} [call.appId]
     * @param {string|null} [call.chatId]
     * @param {string|null} [call.runId]
     * @param {string} [call.surface]
     * @param {string} [call.language]
     * @param {{checkedHashes?: string[]}} [call.precheck] - What the chat checked already
     * @param {ReturnType<typeof createGuardrailSummary>} [call.summary]
     * @param {boolean} [call.record] - `false`: only tell whether the request
     *   passes (a failover candidate is vetted); nothing is counted, recorded
     *   or remembered for a later call, and no check service is asked
     * @returns {{verdict: string}|Promise<{verdict: string}>}
     */
    checkInput(call) {
      const { messages, model, user = null, appId = null, runId = null, summary } = call;
      const guardrails = resolve('input', {
        observeOnly: call.observeOnly,
        user,
        appId,
        modelId: model?.id
      });
      if (guardrails.length === 0) return { verdict: 'pass' };
      // Only the parts some guardrail reads: an agent step that adds a turn
      // to the history does not make the user message new.
      const scopes = new Set(guardrails.flatMap(guardrail => guardrail.scope));
      const allParts = partsFromMessages(messages);
      const parts = allParts.filter(part => scopes.has(part.part));
      if (parts.length === 0) return { verdict: 'pass' };
      const hash = hashParts(parts);
      if (call.precheck?.checkedHashes?.includes(hash)) return { verdict: 'pass' };
      // The guardrails the person overruled for this message in the chat
      // ("Send anyway"): only while the request still carries that message,
      // told by all its parts (not only those the guardrails read), and never
      // for a message sent into the running answer.
      const confirmed = lastUserIsSteer(messages)
        ? new Set()
        : confirmedFor(call.precheck, allParts);

      // An agent loop sends the same user message with every step: check it
      // once per run, and count it once. The guardrails that apply are part
      // of the key: a workflow's nodes share a run but not a model or app.
      const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      const applied = guardrails
        .map(guardrail => guardrail.id)
        .sort(byCodeUnit)
        .join(',');
      const overruled = [...confirmed].sort(byCodeUnit).join(',');
      const recording = call.record !== false;
      const key =
        runId && recording ? `${runId}|${identityOf()}|${applied}|${overruled}|${hash}` : null;
      const cached = key ? memo.get(key) : undefined;
      if (cached) return conclude(cached, guardrails, call);
      // The same check still running in the thread (two steps of one run at
      // once): wait for it, so its events are written and counted once.
      const running = key ? inFlight.get(key) : undefined;
      if (running) {
        // This caller's own signal ends its wait; the shared check goes on
        // for the others.
        return waitUnlessAborted(running, call.signal).then(
          outcome => conclude(outcome, guardrails, call),
          error => {
            if (call.signal?.aborted) throw error;
            // The first caller gave up: check for this one.
            return this.checkInput(call);
          }
        );
      }

      const span = startSpan('guardrail input', {
        attributes: { 'ihub.guardrail.stage': 'input' }
      });
      const request = {
        stage: 'input',
        parts,
        user,
        appId,
        modelId: model?.id,
        unattended: true,
        // A guardrail that is overruled must not hide the ones after it.
        exhaustive: confirmed.size > 0,
        guardrails
      };
      const recordOutcome = raw => {
        const checked = applyOverrides(raw, confirmed);
        span.setAttributes({
          'ihub.guardrail.outcome': checked.verdict,
          'ihub.guardrail.ids': checked.results
            .filter(result => result.action !== 'pass')
            .map(result => result.guardrailId)
        });
        span.end();
        const outcome = { verdict: checked.verdict, results: checked.results };
        if (!recording) return outcome;
        if (key) remember(key, outcome);
        summary?.add(checked.results);
        persist(checked.results, {
          stage: 'input',
          user,
          chatId: call.chatId || null,
          appId,
          modelId: model?.id || null,
          surface: call.surface || null,
          runId,
          requestId: call.requestId || null,
          source: 'server'
        });
        return outcome;
      };
      const settle = checked => conclude(recordOutcome(checked), guardrails, call);
      // Guardrails that ask a check service (#4434) add its answer to what
      // the chain found: then the check is a promise.
      // A check that records nothing (a failover candidate vetted) asks no
      // service: nothing leaves iHub, and the service decides when the message
      // is really sent.
      const remote = recording && guardrails.some(hasRemoteDetectors);
      // In the input span's context, so each service's span is its child.
      const withRemote = checked =>
        span
          .run(() =>
            addRemoteFindings(
              checked,
              {
                guardrails,
                parts,
                stage: 'input',
                unattended: true,
                exhaustive: confirmed.size > 0,
                context: {
                  requestId: call.requestId || null,
                  appId,
                  modelId: model?.id || null,
                  user
                },
                signal: call.signal
              },
              { call: deps.callWebhook }
            )
          )
          .catch(error => {
            span.abort();
            span.end();
            throw error;
          });
      // Guardrails that read with an entity model (#4434) have it read the
      // texts first, in its own thread: then the check is a promise too.
      const reads = guardrails.some(guardrail => usesEntities(guardrail));
      const failSpan = error => {
        if (call.signal?.aborted) span.abort();
        else span.fail(error);
        span.end();
        throw error;
      };
      const runInline = lookup => {
        try {
          return checkText(request, { secrets, entities: lookup?.find ?? null });
        } catch (error) {
          span.fail(error);
          span.end();
          throw error;
        }
      };

      // A long text (a large attachment) is checked off the event loop, so
      // the check does not hold up every other request. A failed thread
      // falls back to the event loop: a guardrail is never skipped.
      const length = parts.reduce((sum, part) => sum + (part.text?.length || 0), 0);
      let threadSecrets = null;
      if (offThread && length >= OFF_THREAD_MIN_CHARS) {
        // The secrets are read only when a guardrail looks for them. A failed
        // read is left to the event loop path, which applies the guardrail's
        // error policy and ends the span.
        try {
          threadSecrets = guardrails.some(guardrail =>
            guardrail.detectors?.some(detector => detector.type === 'secrets')
          )
            ? secrets()
            : [];
        } catch {
          threadSecrets = null;
        }
      }
      if (threadSecrets) {
        span.setAttributes({ 'ihub.guardrail.thread': true });
        const payload = {
          guardrails,
          parts,
          unattended: true,
          exhaustive: confirmed.size > 0,
          secrets: threadSecrets
        };
        // In the input span's context, so the thread's span is its child.
        const inThread = lookup =>
          span
            .run(() =>
              offThread(lookup ? { ...payload, entities: lookup.toJSON() } : payload, {
                signal: call.signal
              })
            )
            .then(
              checked => checked,
              error => {
                // The caller gave up: nothing is checked, recorded or sent.
                if (call.signal?.aborted) {
                  span.abort();
                  span.end();
                  throw error;
                }
                logger.warn('Guardrail check thread failed; checking on the event loop', {
                  component: COMPONENT,
                  error: error?.code || error?.name
                });
                return runInline(lookup);
              }
            );
        const pending = (
          reads
            ? span
                .run(() => withEntities(guardrails, inThread, { signal: call.signal }))
                .catch(failSpan)
            : inThread(null)
        )
          .then(checked => (remote ? withRemote(checked) : checked))
          .then(checked => recordOutcome(checked))
          .finally(() => {
            if (key) inFlight.delete(key);
          });
        if (key) inFlight.set(key, pending);
        return pending.then(outcome => conclude(outcome, guardrails, call));
      }
      if (remote || reads) {
        const local = reads
          ? span
              .run(() => withEntities(guardrails, runInline, { signal: call.signal }))
              .catch(failSpan)
          : Promise.resolve(runInline());
        const pending = local
          .then(checked => (remote ? withRemote(checked) : checked))
          .then(checked => recordOutcome(checked))
          .finally(() => {
            if (key) inFlight.delete(key);
          });
        if (key) inFlight.set(key, pending);
        return pending.then(outcome => conclude(outcome, guardrails, call));
      }
      return settle(runInline());
    },

    /**
     * The masked copy of a request (#4434), or null when no guardrail that
     * masks applies or nothing was found. Runs after `checkInput`: a request
     * that guardrail refused is never masked.
     *
     * Throws `GUARDRAIL_BLOCKED` when a guardrail that masks refuses images,
     * audio or files (`nonText: "block"`) and the request has some.
     *
     * A long transcript (a large attachment, big tool results) is masked in
     * the check thread, like a long input check, so it does not hold up
     * every other request. A failed thread falls back to the event loop.
     *
     * @param {Object} call - As for `checkInput`; `signal` ends the wait for the thread
     * @returns {Promise<{messages: Array<Object>, map: import('./pseudonymizer.js').PlaceholderMap,
     *   restore: boolean, onSent: () => void, notice: Object}|null>}
     */
    /**
     * Changes when the guardrails change: a caller that checks and masks
     * reads it before and after, and runs both again when it moved.
     *
     * @returns {*}
     */
    revision() {
      const value = configIdentity();
      // No guardrails file is a new empty list on every read: one revision.
      return Array.isArray(value) && value.length === 0 ? null : value;
    },

    async prepareMasking(call) {
      const { messages, model, user = null, appId = null } = call;
      const guardrails = resolve('input', {
        observeOnly: call.observeOnly,
        user,
        appId,
        modelId: model?.id
      }).filter(guardrail => guardrail.action === 'mask');
      // Tool results a `toolResult` guardrail marked when the tool ran, and
      // texts made from them (a condensed digest): masked by that guardrail
      // as long as it is still on. One switched to block or warn since then
      // masks them too: what it would now withhold must not reach the model
      // unmasked. Only one switched to observe lets them through.
      const marked = new Set(
        (Array.isArray(messages) ? messages : []).flatMap(message =>
          message?.role !== 'system' && Array.isArray(message?.guardrailMask)
            ? message.guardrailMask
            : []
        )
      );
      const toolResultGuardrails = marked.size
        ? configGuardrails().filter(
            guardrail =>
              marked.has(guardrail.id) &&
              guardrail.enabled &&
              guardrail.action !== 'observe' &&
              guardrail.stages.includes('toolResult') &&
              !guardrails.includes(guardrail)
          )
        : [];
      if (guardrails.length === 0 && toolResultGuardrails.length === 0) return null;
      const masking = [...guardrails, ...toolResultGuardrails];
      const mask = async lookup => {
        if (offThread && transcriptLength(messages) >= OFF_THREAD_MIN_CHARS) {
          let threadSecrets = null;
          try {
            threadSecrets = masking.some(guardrail =>
              guardrail.detectors?.some(detector => detector.type === 'secrets')
            )
              ? secrets()
              : [];
          } catch {
            // Left to the event loop, where the guardrail's error policy applies.
          }
          if (threadSecrets) {
            try {
              const result = await offThread(
                {
                  kind: 'mask',
                  guardrails,
                  toolResultGuardrails,
                  messages,
                  secrets: threadSecrets,
                  parts: [],
                  ...(lookup ? { entities: lookup.toJSON() } : {})
                },
                { signal: call.signal }
              );
              return { ...result, map: PlaceholderMap.fromJSON(result.map) };
            } catch (error) {
              if (call.signal?.aborted) throw error;
            }
          }
        }
        return maskMessages(
          messages,
          guardrails,
          { secrets, runRegex: runCustomRegex, entities: lookup?.find ?? null },
          { toolResultGuardrails }
        );
      };
      // An entity model reads the texts first, in its own thread (#4434).
      const masked = masking.some(guardrail => usesEntities(guardrail))
        ? await withEntities(masking, mask, { signal: call.signal })
        : await mask(null);
      // Sending a request with only some values masked would leak the rest:
      // too many values, or a detector failed with `onError: "closed"`.
      // Images and files refuse only for a guardrail that reads their
      // message: a tool-result guardrail does not refuse a person's photo.
      const readsNonText = new Set(masked.nonTextGuardrailIds || []);
      const refusing = masked.map.incomplete
        ? masking
        : masking.filter(
            guardrail => guardrail.nonText === 'block' && readsNonText.has(guardrail.id)
          );
      if ((masked.map.incomplete || masked.nonText > 0) && refusing.length > 0) {
        const results = refusing.map(guardrail => ({
          guardrailId: guardrail.id,
          action: 'block',
          kinds: {},
          findings: []
        }));
        throw guardrailBlockedError({
          stage: 'input',
          blocking: refusing,
          results,
          language: call.language,
          model
        });
      }
      if (masked.map.size === 0) return null;
      const values = masked.map.valueCount;
      // Kinds as the chat names them (`email`), with how many values each.
      const counts = {};
      for (const token of masked.map.countedTokens()) {
        const kind = kindOfToken(token);
        counts[kind] = (counts[kind] || 0) + 1;
      }
      return {
        messages: masked.messages,
        map: masked.map,
        // Any guardrail that leaves placeholders in the answer wins.
        restore: masking.every(guardrail => guardrail.restore !== false),
        // Counted when the provider answers, so a call that never left iHub
        // (no key, a failed request) does not count as values sent.
        onSent: () => recordGuardrailMasked(values),
        notice: {
          kind: 'masked',
          stage: 'input',
          guardrailIds: masking.slice(0, 20).map(guardrail => guardrail.id),
          guardrails: masking.slice(0, 20).map(guardrail => ({
            id: guardrail.id,
            name: guardrailName(guardrail, call.language).slice(0, 200)
          })),
          kinds: Object.keys(counts).filter(kind => FINDING_KIND_SET.has(kind)),
          counts,
          nonText: masked.nonText,
          message: ''
        }
      };
    },

    /**
     * The filter of an answer, or null when no output guardrail applies (the
     * answer then streams untouched).
     *
     * @param {Object} call - As for `checkInput`, without `messages`
     * @returns {OutputFilter|null}
     */
    createOutputFilter(call) {
      const { model, user = null, appId = null, summary } = call;
      const guardrails = resolve('output', {
        observeOnly: call.observeOnly,
        user,
        appId,
        modelId: model?.id
      });
      if (guardrails.length === 0) return null;
      return new OutputFilter({
        guardrails,
        secrets,
        language: call.language,
        model,
        summary,
        onResults: results =>
          persist(results, {
            stage: 'output',
            user,
            chatId: call.chatId || null,
            appId,
            modelId: model?.id || null,
            surface: call.surface || null,
            runId: call.runId || null,
            requestId: call.requestId || null,
            source: 'server'
          })
      });
    }
  };
}

/** How much released text the streaming check reads before the held text. */
const RELEASED_CONTEXT = 48;

/**
 * The last {@link RELEASED_CONTEXT} characters of the released text, from a
 * word start, so a whole-word match is never found in the end of a word.
 */
function releasedTail(text) {
  if (text.length <= RELEASED_CONTEXT) return text;
  const tail = text.slice(text.length - RELEASED_CONTEXT);
  const space = tail.search(/\s/u);
  return space < 0 ? '' : tail.slice(space);
}

/**
 * Holds back the end of an answer that could still be the start of a match,
 * releases the rest, and refuses the answer when an output guardrail blocks.
 *
 * `push()` and `flush()` return `{ release, blocked }`: the text that may be
 * shown, and, on a block, the notice that replaces the rest of the answer.
 * Once blocked, everything after is dropped.
 */
export class OutputFilter {
  constructor({ guardrails, secrets, language, model, summary, onResults }) {
    this.guardrails = guardrails;
    this.secrets = secrets;
    this.language = language;
    this.model = model;
    this.summary = summary;
    this.onResults = onResults;
    // Held tails start at a word, so a whole-word match is never found in the
    // end of a longer word that was already released.
    this.wordBoundary = needsWordBoundary(guardrails);
    this.pending = '';
    // The end of what was already released: the streaming check reads it
    // before the held text, since a pattern can need words before its value
    // ("Steuernummer: 181/815/08155", "DE 811 569 869").
    this.released = '';
    this.answer = '';
    this.blocked = null;
    this.ms = 0;
    // Images of the answer: no detector reads them (`nonTextAnswers`).
    this.nonText = 0;
    // Held until the answer ends when a guardrail may refuse an answer with images.
    this.holdsNonText = guardrails.some(guardrail => guardrail.nonTextAnswers === 'block');
    // Open while the answer streams; ended by `flush()`, a block or `close()`.
    this.span = startSpan('guardrail output', {
      attributes: { 'ihub.guardrail.stage': 'output' }
    });
  }

  _endSpan(outcome, results = []) {
    if (!this.span) return;
    this.span.setAttributes({
      'ihub.guardrail.outcome': outcome,
      'ihub.guardrail.ids': results
        .filter(result => result.action !== 'pass')
        .map(result => result.guardrailId)
    });
    this.span.end();
    this.span = null;
  }

  /**
   * Count images of the answer, which no guardrail can read.
   *
   * @param {number} count
   */
  addNonText(count) {
    if (Number.isInteger(count) && count > 0) this.nonText += count;
  }

  /**
   * The results of the final check with what the guardrails that record or
   * refuse images say about them: kind `unreadable`, one per image. Merged
   * into the guardrail's own result, the stricter action wins.
   */
  _withNonText(results) {
    if (this.nonText === 0) return results;
    const merged = results.map(result => ({ ...result }));
    for (const guardrail of this.guardrails) {
      const policy = guardrail.nonTextAnswers;
      if (policy !== 'record' && policy !== 'block') continue;
      const action = policy === 'block' ? 'block' : 'observe';
      let result = merged.find(entry => entry.guardrailId === guardrail.id);
      if (!result) {
        result = {
          guardrailId: guardrail.id,
          configured: guardrail.action,
          action: 'pass',
          kinds: {},
          findings: [],
          detectors: [],
          failure: null,
          unconfirmed: false,
          ms: 0
        };
        merged.push(result);
      }
      result.kinds = { ...result.kinds, unreadable: this.nonText };
      result.action = stricterVerdict(result.action, action);
    }
    return merged;
  }

  /** The answer ended without `flush()` (an error, a stop): end the span. */
  close() {
    this._endSpan(this.blocked ? 'block' : 'incomplete');
  }

  _check(text, final, toolText = '') {
    const started = performance.now();
    const parts = [{ part: 'answer', text }];
    // The arguments of the model's tool calls are part of what it produced:
    // a structured answer lifted from a tool call, or a value a tool would
    // carry out of the installation.
    if (toolText) parts.push({ part: 'answer', text: toolText });
    const checked = checkText(
      // A warning on an answer needs no answer from anyone: it is shown with it.
      { stage: 'output', parts, guardrails: this.guardrails, exhaustive: !final },
      { secrets: this.secrets }
    );
    this.ms += performance.now() - started;
    if (final)
      return checked.verdict === 'block' ? { block: checked } : { results: checked.results };
    // A finding that touches the end may still grow or turn out not to be
    // one (a listed word that is the start of a longer word, a number with
    // more digits): keep it back until the next chunk decides.
    let earliest = text.length;
    let blocksNow = false;
    for (const result of checked.results) {
      if (result.action === 'block' && (result.failure || result.findings.length === 0)) {
        blocksNow = true;
      }
      for (const finding of result.findings) {
        if (finding.end >= text.length) earliest = Math.min(earliest, finding.start);
        else if (result.action === 'block') blocksNow = true;
      }
    }
    if (blocksNow) return { block: checked };
    return { touchingAt: earliest };
  }

  _refuse(checked) {
    const blockingIds = checked.results.filter(r => r.action === 'block').map(r => r.guardrailId);
    const blocking = this.guardrails.filter(guardrail => blockingIds.includes(guardrail.id));
    this.summary?.add(checked.results);
    this.onResults?.(checked.results);
    this._endSpan('block', checked.results);
    this.pending = '';
    this.blocked = guardrailNotice({
      kind: 'blocked',
      stage: 'output',
      guardrails: blocking,
      results: checked.results,
      language: this.language
    });
    return { release: '', blocked: this.blocked };
  }

  /**
   * @param {string} text - The next piece of the answer
   * @returns {{release: string, blocked: Object|null}}
   */
  push(text) {
    if (this.blocked) return { release: '', blocked: null };
    if (!text) return { release: '', blocked: null };
    this.pending += text;
    this.answer += text;
    const prefix = this.released;
    const verdict = this._check(prefix + this.pending, false);
    if (verdict.block) return this._refuse(verdict.block);
    const hold = Math.max(
      holdBackLength(this.pending, this.guardrails, { secrets: this.secrets }),
      // A finding that began in the released part holds all that is pending.
      prefix.length + this.pending.length - Math.max(verdict.touchingAt, prefix.length)
    );
    let cut = this.pending.length - hold;
    if (this.wordBoundary) cut = cutAtWordStart(this.pending, cut);
    const release = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    this.released = releasedTail(this.released + release);
    return { release, blocked: null };
  }

  /**
   * The end of the answer: checks the held tail and the whole answer once
   * (one event per guardrail, not one per chunk).
   *
   * @param {string} [toolText] - The arguments of the turn's tool calls, checked with the answer
   * @returns {{release: string, blocked: Object|null, notice: Object|null}}
   */
  flush(toolText = '') {
    if (this.blocked) return { release: '', blocked: null, notice: null };
    const checked = this._check(this.answer, true, toolText);
    if (checked.block) return { ...this._refuse(checked.block), notice: null };
    const whole = { results: this._withNonText(checked.results) };
    if (whole.results.some(result => result.action === 'block')) {
      return { ...this._refuse({ verdict: 'block', results: whole.results }), notice: null };
    }
    this.summary?.add(whole.results);
    this.onResults?.(whole.results);
    const release = this.pending;
    this.pending = '';
    const warned = whole.results.filter(result => result.action === 'warn');
    const warnedIds = new Set(warned.map(result => result.guardrailId));
    const notice =
      warned.length > 0
        ? guardrailNotice({
            kind: 'warning',
            stage: 'output',
            guardrails: this.guardrails.filter(guardrail => warnedIds.has(guardrail.id)),
            results: whole.results,
            language: this.language
          })
        : null;
    this._endSpan(notice ? 'warn' : 'pass', whole.results);
    return { release, blocked: null, notice };
  }
}

/** The process-wide instance `LLMClient` uses by default. */
export const contentGuardrails = createContentGuardrails();
