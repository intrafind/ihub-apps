// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A sub-agent asks the person in its parent's chat (#3196, #3785).
 *
 * A blocking sub-agent runs inside its parent's `delegate` call while the
 * parent's answer streams. When the sub-agent needs a person — a read tool
 * whose approval mode is `always`, or an `ask_user` question — it raises the
 * interaction on its own run and shows the card in the parent chat, then
 * waits in place for the answer:
 *
 * 1. The interaction is raised on the sub-agent's run id, with
 *    `source.surfaceChatId` (the parent chat) and `source.subAgent` (its run,
 *    the parent's run, the title of its task, its depth, the app and
 *    `actsAs: 'user'`), all set here and never by a model.
 * 2. The parent chat's stream gets the frames of the sub-agent's run:
 *    `run/started` with the parent as `parentRunId`, `interaction/raised` and
 *    `run/paused`. A reload gets them again ({@link openChildInteractionFrames}).
 * 3. The person answers on `POST /api/runs/{runId}/interactions/{id}/answer`.
 *    Only that sub-agent goes on; the parent and the other sub-agents keep
 *    waiting for theirs. Several cards can be open at once.
 * 4. While it waits, the sub-agent's and the parent's wall clocks stand still
 *    and the sub-agent does not count against the user's working sub-agents.
 *
 * What a sub-agent may not do here:
 *
 * - "Allow for this chat" is not offered on its card, and the parent chat's
 *   grants do not apply to it: each call is asked for.
 * - It asks only the question types of `ask_user` that have no hidden input
 *   ({@link CHILD_QUESTION_INPUT_TYPES}); any other is refused with a result
 *   its model reads. Nothing checks what a text question asks for: the
 *   system prompt tells the sub-agent never to ask for a secret.
 *
 * A call that may change something in a connected system always asks the
 * person, also where the chat itself would not ask ({@link asksBeforeChange}):
 * several sub-agents work at once and the person sees their steps only
 * afterwards. An admin who chose that the tool never asks is followed, except
 * for a call that deletes or overwrites.
 *
 * @module services/delegation/childInteractions
 */
import crypto from 'node:crypto';
import defaultInteractionService from '../loop/InteractionService.js';
import defaultRunLog from '../loop/RunLog.js';
import {
  RunStreamEmitter,
  buildEnvelope,
  getStreamRun as defaultGetStreamRun
} from '../loop/RunStream.js';
import { suspendRunClocks } from '../loop/runClock.js';
import { buildQuestionPrompt } from '../loop/questionPrompt.js';
import { approvalDisplayData, forcedPolicy, justificationOf } from '../loop/seams/approvalSeam.js';
import { approvalRefusalPayload } from '../chat/chatSeams.js';
import { adminNeverAsks, resolveToolApproval } from '../../utils/toolApproval.js';
import { installedIntegrationById } from '../integrations/installedRefs.js';
import { needsApproval } from '../../../shared/toolApproval.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import { validateAskUserParams } from '../../tools/askUser.js';
import logger from '../../utils/logger.js';
import { detectSecrets, installationSecretsOrNone } from '../guardrails/detectors/secrets.js';
import { recordSubAgentQuestionRefused } from '../../telemetry/metrics.js';
import { logAudit } from '../AuditLogService.js';

const COMPONENT = 'SubAgentInteractions';

/** How long the person has to answer a sub-agent's card. */
export const SUB_AGENT_ANSWER_TIMEOUT_MS = 15 * 60 * 1000;

/** The `ask_user` input types a sub-agent may use: none of them hides what is typed. */
export const CHILD_QUESTION_INPUT_TYPES = Object.freeze([
  'text',
  'select',
  'multiselect',
  'confirm',
  'number',
  'date'
]);

/** Codes of the results a sub-agent's model gets instead of an answer. */
export const CHILD_INTERACTION_CODES = Object.freeze({
  QUESTION_REFUSED: 'SUB_AGENT_QUESTION_REFUSED',
  NO_ANSWER: 'SUB_AGENT_NO_ANSWER',
  STOPPED: 'SUB_AGENT_STOPPED',
  ANSWER_WITHHELD: 'SUB_AGENT_ANSWER_WITHHELD'
});

/**
 * Words that ask for a secret, in English and German (#4671). A sub-agent
 * works from content it read, and that content can tell it to ask the person
 * for a password: such a question never reaches the person.
 *
 * Whole words only, so "token limit of the model" stays a question, and
 * "tokens" as a unit does: the word must stand for a credential.
 */
const SECRET_REQUEST =
  /(?<![\p{L}\p{N}])(?:[\p{L}-]*passwor[dt]e?s?|[\p{L}-]*passwörter|[\p{L}-]*kennwort|[\p{L}-]*kennwörter|passphrases?|passcodes?|pins?|pin(?:[- ]?codes?|[- ]?nummer| numbers?)|tans?|otps?|one[- ]time (?:code|password)s?|einmal(?:code|passwort|kennwort)|verification codes?|bestätigungscode|2fa[- ]codes?|mfa[- ]codes?|api[- _]?keys?|api[- ]?schlüssel|access[- _]?keys?|secret[- _]?keys?|private[- _]?keys?|privater schlüssel|client[- _]?secrets?|access[- _]?tokens?|bearer[- _]?tokens?|auth(?:entication)?[- _]?tokens?|session[- _]?tokens?|refresh[- _]?tokens?|security codes?|sicherheitscode|zugangsdaten|anmeldedaten|login[- ]?daten|credentials|login details|recovery (?:code|key|phrase)s?|seed phrases?|cvv|cvc|card numbers?|kartennummer|kreditkartennummer)(?![\p{L}\p{N}])/iu;

/**
 * Whether an `ask_user` call asks the person for a secret: in its question,
 * its placeholder or the label of an option.
 *
 * @param {Object} args - the model's arguments
 * @returns {boolean}
 * @example
 * asksForSecret({ question: 'What is your password for the portal?' }) // true
 * asksForSecret({ question: 'Which year do you mean?' })               // false
 */
export function asksForSecret(args = {}) {
  const texts = [args?.question, args?.message, args?.title, args?.placeholder];
  for (const option of Array.isArray(args?.options) ? args.options : []) {
    texts.push(typeof option === 'string' ? option : option?.label, option?.value);
  }
  return texts.some(text => typeof text === 'string' && SECRET_REQUEST.test(text));
}

/**
 * Whether what the person typed holds a key or password of this installation
 * (`guardrails/detectors/secrets.js`): such an answer is not handed on.
 *
 * @param {Object} answer - the answer of the card
 * @param {string[]} [secrets]
 * @returns {boolean}
 */
export function answerHoldsSecret(answer, secrets = installationSecretsOrNone()) {
  if (!secrets.length) return false;
  // Everything that is handed on is checked: text, numbers, lists and `data`.
  const holds = (value, depth = 0) => {
    if (value === null || value === undefined) return false;
    // Deeper than any form answers: not looked through, so not handed on.
    if (depth > 6) return true;
    if (typeof value === 'string') return detectSecrets(value, secrets).length > 0;
    if (typeof value === 'number' || typeof value === 'bigint') return holds(String(value), depth);
    if (Array.isArray(value)) return value.some(item => holds(item, depth + 1));
    if (typeof value === 'object') {
      return Object.entries(value).some(
        ([key, item]) => holds(key, depth + 1) || holds(item, depth + 1)
      );
    }
    return false;
  };
  return holds(answer?.value) || holds(answer?.data);
}

/**
 * The cards waiting for an answer in this process, by parent chat and
 * interaction id: what a client that re-attaches to the parent's answer needs
 * to show them again.
 *
 * @type {Map<string, Map<string, {parentRunId: string, childRunId: string, interaction: Object}>>}
 */
const openCards = new Map();

function openCard(chatId, entry) {
  if (!openCards.has(chatId)) openCards.set(chatId, new Map());
  openCards.get(chatId).set(entry.interaction.id, entry);
}

function closeCard(chatId, interactionId) {
  const open = openCards.get(chatId);
  if (!open) return;
  open.delete(interactionId);
  if (open.size === 0) openCards.delete(chatId);
}

/** The frames that show one open card, as the live stream sent them. */
function cardFrames(chatId, { parentRunId, childRunId, interaction }) {
  const frame = (type, data) => buildEnvelope({ streamId: chatId, runId: childRunId, type, data });
  return [
    frame(SSE_V2_EVENTS.RUN_STARTED, { kind: 'subagent', parentRunId, refs: { chatId } }),
    frame(SSE_V2_EVENTS.INTERACTION_RAISED, { interaction }),
    frame(SSE_V2_EVENTS.RUN_PAUSED, { reason: 'interaction', interactionId: interaction.id })
  ];
}

/**
 * The sub-agents' cards still open under a chat run, as frames: the resume of
 * the parent's answer adds them after its snapshot (`chat/chatResume.js`).
 *
 * @param {string} chatId - the parent chat
 * @param {string} parentRunId - the parent's run being resumed
 * @returns {Object[]} SSE v2 envelopes, in the order the cards were raised
 */
export function openChildInteractionFrames(chatId, parentRunId) {
  const open = openCards.get(chatId);
  if (!open) return [];
  return [...open.values()]
    .filter(entry => entry.parentRunId === parentRunId)
    .flatMap(entry => cardFrames(chatId, entry));
}

/** Forget every open card. Tests only. */
export function _resetChildInteractions() {
  openCards.clear();
}

/**
 * Where a sub-agent's cards are shown: its parent's chat, while the parent's
 * answer streams there. Null when nobody watches the parent (then the
 * sub-agent asks nobody, as a headless run).
 *
 * @param {Object} params
 * @param {Readonly<Object>} params.parent - the parent's run context
 * @param {string} params.chatId - the parent chat
 * @param {string} params.childRunId
 * @param {string} params.title - the title of the task
 * @param {Object} params.app - the app the parent runs
 * @param {string} [params.language]
 * @param {AbortSignal} [params.signal] - the parent's call
 * @param {() => void} [params.onWaitStart] - the sub-agent waits for a person
 * @param {() => void} [params.onWaitEnd] - it goes on
 * @param {Object} [deps]
 * @returns {Object|null} the surface
 */
export function childSurfaceOf(
  { parent, chatId, childRunId, title, app, language, signal, onWaitStart, onWaitEnd },
  { getStreamRun = defaultGetStreamRun, runLog = defaultRunLog } = {}
) {
  if (!parent?.runId || typeof chatId !== 'string' || !chatId) return null;
  if (getStreamRun(chatId)?.runId !== parent.runId) return null;
  const runMeta = runLog.getRunMeta?.(parent.runId) || null;
  const appName = nameOf(app?.name, language);
  return {
    chatId,
    parentRunId: parent.runId,
    childRunId,
    depth: (Number.isInteger(parent.depth) ? parent.depth : 0) + 1,
    title: String(title || '').slice(0, 200),
    app: app?.id ? { id: String(app.id), ...(appName ? { name: appName } : {}) } : null,
    principalId: runMeta?.principalId ? String(runMeta.principalId) : null,
    identityMode: runMeta?.identityMode || null,
    anonymous: runMeta?.anonymous === true,
    signal: signal || null,
    onWaitStart: typeof onWaitStart === 'function' ? onWaitStart : null,
    onWaitEnd: typeof onWaitEnd === 'function' ? onWaitEnd : null,
    // Whether none of its tools can change anything; set when its run is assembled.
    readsOnly: true,
    // Whether the sub-agent's run was shown in the parent chat (its first card).
    announced: false
  };
}

function nameOf(name, language) {
  if (typeof name === 'string') return name.slice(0, 200);
  if (name && typeof name === 'object') {
    const value = name[language] || name.en || Object.values(name).find(v => typeof v === 'string');
    return typeof value === 'string' ? value.slice(0, 200) : '';
  }
  return '';
}

/** The server-set fields of a sub-agent's card. */
function sourceOf(surface, extra) {
  const { readOutside: _readOutside, ...rest } = extra || {};
  return {
    ...rest,
    surfaceChatId: surface.chatId,
    subAgent: {
      runId: surface.childRunId,
      parentRunId: surface.parentRunId,
      title: surface.title,
      depth: surface.depth,
      actsAs: 'user',
      // What the card says the sub-agent may do: set when its tools are known.
      ...(surface.readsOnly === false ? { mayChange: true } : { readsOnly: true }),
      ...(extra?.readOutside === true ? { readOutside: true } : {}),
      ...(surface.app?.id ? { appId: surface.app.id } : {}),
      ...(surface.app?.name ? { appName: surface.app.name } : {})
    },
    ...(surface.app?.id ? { appId: surface.app.id } : {}),
    ...(surface.principalId ? { principalId: surface.principalId } : {}),
    ...(surface.identityMode ? { identityMode: surface.identityMode } : {}),
    ...(surface.anonymous ? { anonymous: true } : {})
  };
}

/** Wait for the answer, or for the parent's call to stop. */
function answerOrStop(interactionService, id, signal) {
  const answer = interactionService.waitForAnswer(id, {
    timeoutMs: SUB_AGENT_ANSWER_TIMEOUT_MS
  });
  if (!signal) return answer;
  return new Promise((resolve, reject) => {
    const onAbort = () =>
      reject(Object.assign(new Error('The answer was stopped'), { code: 'ABORTED' }));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    answer.then(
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
 * Put one card to the person in the parent chat and wait for the answer.
 *
 * @param {Object} surface - from {@link childSurfaceOf}
 * @param {Object} draft - `kind`, `prompt`, `step`, `source` of the interaction
 * @param {Object} deps
 * @returns {Promise<{outcome: 'answered'|'expired'|'stopped', answer?: Object}>}
 */
export async function askInParentChat(
  surface,
  draft,
  {
    interactionService = defaultInteractionService,
    runLog = defaultRunLog,
    emitterFor = (chatId, runId) => new RunStreamEmitter({ streamId: chatId, runId })
  } = {}
) {
  const interaction = await interactionService.raise({
    id: `subagent-${draft.kind}-${crypto.randomUUID()}`,
    runId: surface.childRunId,
    step: Number.isInteger(draft.step) ? draft.step : 0,
    kind: draft.kind,
    origin: 'tool',
    prompt: draft.prompt,
    policy: {
      timeoutMs: SUB_AGENT_ANSWER_TIMEOUT_MS,
      onTimeout: draft.kind === 'approval' ? 'deny' : 'fail',
      fallback: 'deny'
    },
    source: sourceOf(surface, draft.source || {})
  });
  const entry = {
    parentRunId: surface.parentRunId,
    childRunId: surface.childRunId,
    interaction
  };
  const stream = emitterFor(surface.chatId, surface.childRunId);
  // Registered before the first frame: a reload in between still finds it.
  openCard(surface.chatId, entry);
  const [started, raised, paused] = cardFrames(surface.chatId, entry);
  if (!surface.announced) {
    surface.announced = true;
    stream.emit(started.type, started.data);
  }
  stream.emit(raised.type, raised.data);
  stream.emit(paused.type, paused.data);
  logger.info('Sub-agent asks in the parent chat', {
    component: COMPONENT,
    runId: surface.childRunId,
    parentRunId: surface.parentRunId,
    kind: draft.kind
  });

  const resume = suspendRunClocks([surface.childRunId, surface.parentRunId]);
  surface.onWaitStart?.();
  let result;
  try {
    const answered = await answerOrStop(interactionService, interaction.id, surface.signal);
    result = { outcome: 'answered', answer: answered?.answer || {} };
  } catch (error) {
    if (error?.code === 'ABORTED') {
      await interactionService.cancel(interaction.id, 'aborted').catch(() => {});
      result = { outcome: 'stopped' };
    } else {
      // Only time that ran out counts as "not answered in time": a card that was
      // cancelled, whose run was deleted, or a failure ends the wait without that mark.
      const timedOut = error?.code === 'EXPIRED';
      result = { outcome: 'expired', timedOut };
      // The row of the sub-agent says that it went on without the person.
      if (timedOut) surface.unanswered = (surface.unanswered || 0) + 1;
    }
  } finally {
    surface.onWaitEnd?.();
    resume();
    closeCard(surface.chatId, interaction.id);
  }
  if (result.outcome !== 'stopped') {
    stream.emit(SSE_V2_EVENTS.RUN_RESUMED, {
      interactionId: interaction.id,
      // Time ran out: the card stays, as expired.
      ...(result.timedOut === true ? { unanswered: true } : {})
    });
    try {
      await runLog.append?.(surface.childRunId, RUN_LOG_EVENTS.RUN_RESUMED, {
        interactionId: interaction.id,
        ...(result.timedOut === true ? { unanswered: true } : {})
      });
    } catch {
      // The ledger is a record; the sub-agent goes on without it.
    }
  }
  return result;
}

/**
 * End the sub-agent's run in the parent chat, when a card showed it there.
 *
 * @param {Object|null} surface
 * @param {{status: string, finishReason?: string}} ended
 */
export function endChildInParentChat(surface, ended, { emitterFor } = {}) {
  if (!surface?.announced) return;
  const stream = emitterFor
    ? emitterFor(surface.chatId, surface.childRunId)
    : new RunStreamEmitter({ streamId: surface.chatId, runId: surface.childRunId });
  stream.emit(SSE_V2_EVENTS.RUN_ENDED, ended);
}

/** Whether the sub-agent has read content from outside iHub when it asks. */
function readOutsideOf(ctx) {
  return ctx?.meta?.run?.taint === true;
}

function toolMessage(info, payload) {
  return {
    role: 'tool',
    tool_call_id: info.call?.id,
    name: info.name,
    content: JSON.stringify(payload)
  };
}

function stoppedPayload() {
  return {
    error: true,
    code: CHILD_INTERACTION_CODES.STOPPED,
    message: 'The answer was stopped before the person answered.'
  };
}

/**
 * Whether a sub-agent's call asks the person although its approval mode does
 * not: every call that is no read, as the chat counts it (a read an MCP server
 * claims is one), unless an admin lets the tool run without asking: with
 * **Never ask**, or with an allow rule. A call that deletes or overwrites
 * always asks.
 *
 * @param {Object} toolDef
 * @param {Object} policy - the tool's resolved approval policy
 * @param {Object} [options]
 * @param {Object|null} [options.platform]
 * @param {(instanceId: string) => Object|null} [options.installationById]
 * @returns {boolean}
 */
export function asksBeforeChange(
  toolDef,
  policy,
  { platform = null, installationById = installedIntegrationById } = {}
) {
  if (policy.sideEffect === 'read') return false;
  if (policy.sideEffect === 'destructive') return true;
  if (policy.rule?.decision === 'allow') return false;
  const instanceId = toolDef?._integration?.instanceId;
  return !adminNeverAsks(toolDef, instanceId ? installationById(instanceId) : null, platform);
}

/**
 * The approval gate of a sub-agent: a call whose resolved approval mode asks
 * for a person is put to the person in the parent chat, and runs once they
 * approve it. The parent chat's grants do not apply, and the card offers none.
 *
 * @param {Object} params
 * @param {Object} params.surface
 * @param {Object} params.app
 * @param {Object|null} [params.platform]
 * @param {Object} [deps] - see {@link askInParentChat}
 * @returns {Object} the seam
 */
export function childApprovalSeam({ surface, app, platform = null }, deps = {}) {
  const resolvePolicy = toolDef => {
    const policy = resolveToolApproval(toolDef, app, platform);
    return !needsApproval(policy) && asksBeforeChange(toolDef, policy, { platform })
      ? { ...policy, approval: 'always', approvalSource: 'subAgent' }
      : policy;
  };
  return {
    name: 'approval',
    mayTakeOver(_ctx, info) {
      const toolDef = info?.toolDef;
      if (!toolDef || toolDef.interactive === true) return false;
      return needsApproval(resolvePolicy(toolDef));
    },
    async preTool(ctx, info) {
      const { toolDef } = info;
      if (!toolDef || toolDef.interactive === true) return null;
      const policy = forcedPolicy(resolvePolicy(toolDef), info);
      if (!needsApproval(policy)) {
        info.allowedBy ??= policy.rule?.decision === 'allow' ? 'rule' : 'not_needed';
        return null;
      }
      const displayData = approvalDisplayData(info, policy, {
        justification: justificationOf(ctx, info.call)
      });
      // No "Allow for this chat" on a sub-agent's card.
      displayData.grants = [];
      const asked = await askInParentChat(
        surface,
        {
          kind: 'approval',
          step: ctx.iteration,
          prompt: {
            title: `Run ${displayData.toolName}?`,
            message:
              `A sub-agent wants to run "${displayData.toolName}". ` + 'It waits until you choose.',
            inputType: 'confirm',
            displayData
          },
          source: {
            ...(info.call?.id ? { toolCallId: String(info.call.id) } : {}),
            toolId: displayData.toolId,
            ...(readOutsideOf(ctx) ? { readOutside: true } : {})
          }
        },
        deps
      );
      if (asked.outcome === 'answered' && isApproved(asked.answer)) {
        // Who allowed the call, for the agent's change record.
        info.allowedBy = 'approved';
        return null;
      }
      const payload =
        asked.outcome === 'stopped'
          ? stoppedPayload()
          : approvalRefusalPayload(
              asked.outcome === 'expired' ? 'expired' : 'rejected',
              displayData.toolName
            );
      return { handled: true, execution: 'clarification', message: toolMessage(info, payload) };
    }
  };
}

function isApproved(answer) {
  const decision = answer?.decision || (answer?.value ? undefined : 'approve');
  return decision === 'approve' || answer?.value === 'approve';
}

/**
 * Whether a sub-agent may put this `ask_user` call to the person.
 *
 * @param {Object} args - the model's arguments
 * @returns {{valid: true}|{valid: false, error: string}}
 */
export function validateChildQuestion(args = {}) {
  const type = args?.input_type ?? 'text';
  if (!CHILD_QUESTION_INPUT_TYPES.includes(type)) {
    return {
      valid: false,
      error: `A sub-agent cannot ask for "${String(type).slice(0, 40)}". Ask with one of: ${CHILD_QUESTION_INPUT_TYPES.join(', ')}.`
    };
  }
  const verdict = validateAskUserParams(args);
  return verdict?.valid === false ? verdict : { valid: true };
}

/** The tool result a sub-agent's model gets for the person's answer. */
function answerPayload(answer) {
  if (answer?.skipped) {
    return { status: 'skipped', message: 'The user skipped the question.' };
  }
  const value = answer?.value;
  return {
    status: 'answered',
    answer: value === undefined ? null : value,
    ...(answer?.data ? { data: answer.data } : {})
  };
}

const QUESTION_REFUSAL_TEXT = Object.freeze({
  secret: 'A sub-agent asked for a secret; the question was not shown',
  answer_secret: 'The answer to a sub-agent held a secret of the installation; it was withheld'
});

/**
 * Count, log and audit a question that was not shown or an answer that was
 * not passed on. Ids and the reason only: never the question or the answer.
 *
 * @param {Object} surface
 * @param {'secret'|'answer_secret'} reason
 */
function noteQuestionRefusal(surface, reason) {
  recordSubAgentQuestionRefused(reason);
  logger.warn(QUESTION_REFUSAL_TEXT[reason], {
    component: COMPONENT,
    runId: surface.childRunId,
    parentRunId: surface.parentRunId
  });
  try {
    logAudit({
      action: 'execute',
      resource: 'subAgent',
      resourceId: surface.childRunId,
      actor: {
        id: String(surface.principalId ?? 'unknown'),
        name: String(surface.principalId ?? 'unknown'),
        groups: [],
        authenticated: surface.anonymous !== true
      },
      source: 'web',
      result: 'failure',
      summary: QUESTION_REFUSAL_TEXT[reason],
      details: {
        parentRunId: surface.parentRunId,
        ...(surface.app?.id ? { appId: surface.app.id } : {}),
        reason
      }
    });
  } catch (error) {
    logger.warn('The audit entry for a sub-agent question could not be written', {
      component: COMPONENT,
      runId: surface.childRunId,
      errorName: error?.name
    });
  }
}

/**
 * The question gate of a sub-agent: `ask_user` is put to the person in the
 * parent chat; the answer is the call's result.
 *
 * @param {Object} params
 * @param {Object} params.surface
 * @param {Object} [deps] - see {@link askInParentChat}
 * @returns {Object} the seam
 */
export function childQuestionSeam({ surface }, deps = {}) {
  return {
    name: 'question',
    mayTakeOver(_ctx, info) {
      return info?.toolDef?.interactive === true;
    },
    async preTool(ctx, info) {
      if (info?.toolDef?.interactive !== true) return null;
      const verdict = validateChildQuestion(info.args);
      if (!verdict.valid) {
        return {
          handled: true,
          execution: 'clarification',
          message: toolMessage(info, {
            error: true,
            code: CHILD_INTERACTION_CODES.QUESTION_REFUSED,
            message: verdict.error
          })
        };
      }
      if (asksForSecret(info.args)) {
        noteQuestionRefusal(surface, 'secret');
        return {
          handled: true,
          execution: 'clarification',
          message: toolMessage(info, {
            error: true,
            code: CHILD_INTERACTION_CODES.QUESTION_REFUSED,
            message:
              'A sub-agent never asks for a password, a key, a code or another secret. The question was not shown. Go on without it, and say in your report what you could not do.'
          })
        };
      }
      const asked = await askInParentChat(
        surface,
        {
          kind: 'question',
          step: ctx.iteration,
          prompt: buildQuestionPrompt(info.args),
          source: {
            ...(info.call?.id ? { toolCallId: String(info.call.id) } : {}),
            toolId: String(info.toolId || 'ask_user'),
            ...(readOutsideOf(ctx) ? { readOutside: true } : {})
          }
        },
        deps
      );
      let payload;
      if (
        asked.outcome === 'answered' &&
        answerHoldsSecret(asked.answer, (deps.installationSecrets || installationSecretsOrNone)())
      ) {
        noteQuestionRefusal(surface, 'answer_secret');
        payload = {
          error: true,
          code: CHILD_INTERACTION_CODES.ANSWER_WITHHELD,
          message:
            'The answer held a secret and was not passed on. Go on without it, and say in your report what is open.'
        };
      } else if (asked.outcome === 'answered') payload = answerPayload(asked.answer);
      else if (asked.outcome === 'stopped') payload = stoppedPayload();
      else {
        payload = {
          error: true,
          code: CHILD_INTERACTION_CODES.NO_ANSWER,
          message:
            'The user did not answer in time. Go on with what you have, and say in your report what is open.'
        };
      }
      return { handled: true, execution: 'clarification', message: toolMessage(info, payload) };
    }
  };
}
