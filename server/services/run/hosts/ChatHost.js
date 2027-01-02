// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The host of a chat turn: a person's chat, a scheduled run and both `/v1`
 * routes (`/v1/chat/completions`, `/v1/responses`), all through
 * `ChatService.runTurn`.
 *
 * `runTurn` runs one turn and projects it onto SSE v2 frames via
 * `chatChannel` / `chatSeams` (one run per turn, `run/started` …
 * `run/ended`): it continues or starts the ledger run, stores the question
 * (`settleUserTurn`), hands the model part to the run service
 * (`services/run/RunService.js`: frozen run context, seams from the profile of
 * who can answer, the grant re-checked on every tool call), stores the answer
 * (`materializeAssistantTurn`), schedules the title and keeps a pending
 * approval or connect with the chat. The helpers it needs stay on the
 * `ChatService` it gets as its collaborator (`svc`).
 *
 * The internal kill switch `platform.runs.chatOnRunService: false` (server
 * restart) runs the model part on the agent loop directly, with the seams the
 * turn wired before it moved onto the run service, and the callers keep the
 * principal of the request as it is (a scheduled run keeps the owner's admin
 * rights). It is removed one release later.
 *
 * @module services/run/hosts/ChatHost
 */

import crypto from 'node:crypto';
import configCache from '../../../configCache.js';
import { buildFailoverPlan, failoverNeeds } from '../../routing/failover.js';
import {
  abortChatRequest,
  activeRequests,
  hasActiveChatRequest,
  hasChatClient
} from '../../../sse.js';
import { isFailureFinishReason } from '../../../adapters/toolCalling/index.js';
import logger from '../../../utils/logger.js';
import { abortCause, abortReason, causeOfSignal, describeCause } from '../../chat/abortCause.js';
import { addUsage } from '../../loop/llmUsage.js';
import { createContextTracker } from '../../loop/contextTracker.js';
import { newRunId, isValidRunId } from '../../loop/RunLog.js';
import { RunStreamEmitter, bindStreamRun, unbindStreamRun } from '../../loop/RunStream.js';
import { createDeadline, registerRunClock } from '../../loop/runClock.js';
import { RUN_LOG_EVENTS, SSE_V2_EVENTS } from '../../../../shared/runEvents.js';
import { answerBasisOf, carriedBasis, settleKnowledgeScope } from '../../chat/answerBasis.js';
import { limitReachedIn } from '../../chat/outputLimit.js';
import { recordAnswerOriginMetrics } from '../../chat/answerOriginMetrics.js';
import {
  approvalSeam,
  imageLiftSeam,
  knowledgeSourceSeam,
  markInteractiveTools,
  passthroughSeam,
  questionSeam,
  structuredOutputSeam
} from '../../loop/seams/index.js';
import { figureSupportsSeam } from '../../sources/figureSupports.js';
import { createChatChannel } from '../../chat/chatChannel.js';
import { chatSteerSeam, createLeftover } from '../../chat/chatSteering.js';
import {
  activityOfLedger,
  discardRunActivity,
  recordRunActivity,
  seedRunActivity
} from '../../chat/runActivity.js';
import { createPageReadGate, resolveMaxPageReads } from '../../chat/pageReadLimit.js';
import { createTurnSkillLog } from '../../chat/turnSkillLog.js';
import {
  admitTurnProjects,
  materializeAssistantTurn,
  normalizeAttachments,
  settleAssistantTurn,
  settleUserTurn
} from '../../chat/chatMaterializer.js';
import { answerRecordOf, summaryOfAnswer } from '../../chat/chatAnswerClaim.js';
import { HOLDER_UNKNOWN, currentHold } from '../jobs/fencing.js';
import {
  chatTurnSeam,
  chatToolSeam,
  chatQuestionOptions,
  chatPassthroughOptions,
  chatApprovalOptions,
  approvalRefusalPayload
} from '../../chat/chatSeams.js';
import { continuationMessages, withCallArguments } from '../../chat/chatToolApproval.js';
import { isPlanCall, noteDeclinedPlan, planAnswerPayload } from '../../agents/planApproval.js';
import { planApprovalFor } from '../seamProfiles.js';
import { callToRun, callWithResult } from '../../loop/loopResume.js';
import { killPoint } from '../../../utils/killPoint.js';
import { connectResumeMessages, loopResumeOf } from '../../chat/chatConnectResume.js';
import { describeChatError } from '../../chat/chatErrors.js';
import { LLM_ERROR_CODES } from '../../loop/contracts/errors.js';
import { auditAgentToolCall } from '../runAudit.js';
import { inspectModelApiKey } from '../../../utils.js';
import { isAdmin } from '../../../utils/authorization.js';
import { scheduleChatTitle } from '../../chat/chatTitles.js';
import { appendSchedulingContextNote } from '../../scheduler/tasks/schedulingContext.js';
import { recordTextOutput } from '../../provenance/turnProvenance.js';
import {
  COMPONENT,
  CHAT_MAX_TOOL_ROUNDS,
  chatCompactionModel,
  chatContextPolicies,
  chatToolPolicies,
  wireUsage
} from '../../chat/chatTurnPolicies.js';
import { RunService, chatOnRunService, turnLoopSpec } from '../RunService.js';
import { createRunContext, isRunContext } from '../RunContext.js';
import { createEnvelope } from '../events/envelope.js';
import { messagesOf } from '../assemble/dataFrame.js';
import {
  currentUsageAttribution,
  usageAttributionOfRun,
  withUsageAttribution
} from '../../usage/usageAttribution.js';
import { resolveRequestPrincipal } from '../principalResolver.js';
import { minutesToMs, resolve as resolveRunLimits } from '../limits.js';
import {
  RUN_AGAIN_CODES,
  chatFileLookup,
  finalAnswerRecord,
  planResume,
  planRunAgain
} from '../jobs/resume.js';
import { describeEndState } from '../jobs/claim.js';
import {
  ATTENTION_RESOLUTIONS,
  insertBeforeQuestion,
  unknownOutcomeMessages
} from '../needsAttention.js';
import { getRunSummaryRepository } from '../../runtime/RunSummaryRepository.js';
import { matchTool } from '../../loop/toolArgs.js';
import { CONTEXT_WRAP_UP_NUDGE } from '../../loop/nudges.js';
import { notifyChatTurnEnded } from '../../notifications/producers.js';
import { restoreGoalEnd } from '../../agents/goalCheck.js';

const NO_STREAM = { emit: () => null, runId: null };

/**
 * Whether the reader of a durable turn is still there when it ends: the
 * caller's own answer when it supplied one (the inference API knows whether
 * its HTTP client is connected), else an attached SSE client.
 */
/**
 * Tell the owner of a kept chat that a turn answered while they had the chat
 * closed (the notification center). Not awaited; it never fails the turn.
 */
function notifyAwayTurn(turn, outcome, clientConnected) {
  const { persist } = turn;
  if (!persist || persist.temporary === true || turn.headless || clientConnected === true) return;
  let origin = null;
  if (turn.wake) origin = turn.wake.origin === 'followup' ? 'followup' : null;
  else if (turn.caller === 'chat' && !turn.user?.scheduledRun) origin = 'person';
  if (!origin) return;
  void (async () => {
    // The chat's title as stored: `persist.chat` only carries a change to it.
    const patched = typeof persist.chat?.title === 'string' ? persist.chat.title : null;
    const stored = patched
      ? null
      : await Promise.resolve(persist.repository?.getChat?.(turn.chatId)).catch(() => null);
    const chatTitle = patched || (typeof stored?.title === 'string' ? stored.title : null);
    await notifyChatTurnEnded({
      // The person's user id; the chat's owner can be a pseudonym of it.
      ownerId: turn.user?.id ? String(turn.user.id) : null,
      chatId: turn.chatId,
      appId: turn.app?.id ?? null,
      runId: turn.runId,
      origin,
      status: outcome?.status,
      durationMs: Number.isFinite(turn.startedAt) ? Date.now() - turn.startedAt : 0,
      watched: false,
      chatTitle
    });
  })().catch(() => {});
}

function clientConnectedOf(persist, chatId) {
  if (typeof persist?.clientConnected === 'function') {
    try {
      return persist.clientConnected() === true;
    } catch {
      return false;
    }
  }
  return hasChatClient(chatId);
}

/**
 * Whether a chat claimed for `runId` before its turn started is no longer
 * claimed for it, or another turn is in flight on it: the turn then yields
 * (`ChatService.runTurn`, `claimed`). Read right before the turn registers.
 *
 * @param {Object|null|undefined} repository
 * @param {string} chatId
 * @param {string} runId
 * @returns {Promise<boolean>}
 */
async function claimLost(repository, chatId, runId) {
  if (!repository) return false;
  const current = await repository.getChat(chatId).catch(() => null);
  return current?.activeRunId !== runId || hasActiveChatRequest(chatId);
}

/**
 * Who can answer the interactions of the turn (`seamProfiles.js`): the owner
 * of a scheduled run (it brings its approval seam), nobody for a headless turn,
 * else the person in the chat.
 *
 * @param {{approvalGate: Object|null, headless: boolean}} turn
 * @returns {'owner'|'none'|'person'}
 */
function interactionsOf({ approvalGate, headless }) {
  if (approvalGate) return 'owner';
  return headless ? 'none' : 'person';
}

/**
 * Whether a turn runs on the run service: as its caller decided (a caller
 * with a spec decided on), else as the switch reads now — for a caller that
 * builds no spec of its own.
 *
 * @param {boolean|undefined} decided
 * @param {Object|null} spec
 * @returns {boolean}
 */
function onRunServiceOf(decided, spec) {
  if (spec) return true;
  return typeof decided === 'boolean' ? decided : chatOnRunService();
}

/**
 * The call a woken turn's event is the result of (`_tellWake`): no tool of
 * that name is offered, the model only reads its result.
 */
export const WAKE_TOOL_NAME = 'read_wake_event';

/** The id of the call that brings an event into a woken turn: letters, digits and `_`. */
function wakeCallIdOf(eventId) {
  return `wake_${String(eventId)
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 40)}`;
}

/** Who answers an approval of a turn, by who can answer its interactions. */
const APPROVAL_ROUTE_OF = Object.freeze({ owner: 'owner', none: 'deny', person: 'person' });

/**
 * The run context of a turn on the run service: the caller's (`spec.context`),
 * else one for the request's principal, a person's request. Null when none can
 * be built (a principal without resolved permissions): the run service then
 * refuses the run.
 *
 * @param {Object|null} spec
 * @param {Object} user
 * @param {'owner'|'none'|'person'} interactions
 * @returns {Readonly<Object>|null}
 */
function turnContextOf(spec, user, interactions) {
  if (isRunContext(spec?.context)) return spec.context;
  // A scheduled run's context is its caller's (origin `schedule`, without
  // admin rights): never a person's request built here instead.
  if (interactions === 'owner') return null;
  const resolved = resolveRequestPrincipal(user, { origin: 'person' });
  if (!resolved.ok) return null;
  return createRunContext({
    principal: resolved.principal,
    principalType: resolved.principalType,
    origin: 'person',
    approvalRoute: APPROVAL_ROUTE_OF[interactions]
  });
}

/**
 * Where the model calls of a turn come from (`usage/usageAttribution.js`):
 * what the caller's run context says; without one, a scheduled run's task
 * from the principal's `scheduledRun` (the kill switch off), else what a
 * scope around the turn already says, else a person's request.
 *
 * @param {Object} params - the turn's parameters
 * @returns {Object}
 */
function turnUsageAttribution(params) {
  const context = params?.spec?.context;
  if (isRunContext(context)) return usageAttributionOfRun(context);
  const scheduled = params?.user?.scheduledRun;
  if (scheduled?.taskId) return { origin: 'scheduled', taskId: String(scheduled.taskId) };
  if (currentUsageAttribution().origin) return {};
  return { origin: 'interactive' };
}

/**
 * The id a call gets when it runs again: a call of its own, which a model
 * provider takes as a tool call id (letters, digits, `_`).
 *
 * @returns {string}
 */
export function newRerunCallId() {
  return `rerun_${crypto.randomUUID().replace(/-/g, '')}`;
}

/** What a refused "Run again" says, by the plan's code (`planRunAgain`). */
const RUN_AGAIN_REFUSALS = Object.freeze({
  [RUN_AGAIN_CODES.NOT_PENDING]:
    'This run no longer waits for a choice about this action, so nothing was run again.',
  [RUN_AGAIN_CODES.TOOL_GONE]:
    'The app no longer offers the tool of this action, so it was not run again.'
});

/**
 * The summary of a turn refused before it started, with nothing stored.
 *
 * @param {string} runId
 * @param {Object} refusal
 * @param {Object} [options]
 * @param {boolean} [options.told=false] - The turn's stream was told the refusal
 *   (`stream/error`, `run/ended`); otherwise the caller tells it
 * @returns {Object}
 */
function refusedTurn(runId, refusal, { told = false } = {}) {
  return {
    runId,
    status: 'error',
    content: '',
    finishReason: 'error',
    errorInfo: refusal,
    refusal,
    refusalTold: told,
    knowledgeSources: []
  };
}

/**
 * The turn's SSE v2 emitter (chat stream id = chatId, run id = this turn).
 * A caller with its own consumer (the inference API turning frames into
 * OpenAI-shaped events) injects one; the chat UI gets the default one,
 * delivered through the SSE layer.
 *
 * A stored turn without a stream (an integration posting with no SSE
 * client) still emits its frames into an emitter that delivers nowhere:
 * they are what records what the turn did for the stored answer
 * (`runActivity.js`). It is not bound to the chat's stream, so nothing
 * that looks for the turn producing on that stream mistakes it for one.
 *
 * @returns {{stream: Object, bound: boolean}}
 */
function streamOf({ emitter, streaming, chatId, persistence, runId }) {
  if (emitter) return { stream: emitter, bound: true };
  if (streaming && chatId) {
    return { stream: new RunStreamEmitter({ streamId: chatId, runId }), bound: true };
  }
  if (chatId && persistence?.repository) {
    return {
      stream: new RunStreamEmitter({ streamId: chatId, runId, deliver: () => false }),
      bound: false
    };
  }
  return { stream: NO_STREAM, bound: false };
}

/** The setting the time limit of a turn is read from, by its limit origin. */
const CEILING_KEYS = Object.freeze({
  interactive: 'runs.interactive.maxWallClockMinutes',
  autonomous: 'runs.autonomous.maxWallClockMinutes'
});

/**
 * Whose limits a turn runs under (`services/run/limits.js`): `autonomous`
 * when it works until its goal is reached (`goalRun`, set by the chat for a
 * message sent with a goal), `interactive` when a person started it and waits
 * for it (the chat, the inference API), `unattended` when it started without
 * one (a scheduled run). The run context says it; without one (the kill
 * switch off), the scheduled run's principal or trigger.
 *
 * @param {Object} params - the turn's parameters
 * @returns {'interactive'|'unattended'|'autonomous'}
 */
export function limitOriginOf(params) {
  if (params?.goalRun === true) return 'autonomous';
  const context = params?.spec?.context;
  if (isRunContext(context)) return context.origin === 'person' ? 'interactive' : 'unattended';
  if (params?.user?.scheduledRun || params?.trigger?.type === 'schedule') return 'unattended';
  return 'interactive';
}

/** A positive number of milliseconds, or null. */
function positiveMs(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The time limit of a turn a person started, in milliseconds: the ceiling of
 * its limit class in `platform.runs` (`interactive` or `autonomous`, lowered by
 * the person's groups), or a caller's tighter one. Null when the turn is
 * unattended: its limit is the loop's wall clock ({@link turnBudgets}).
 *
 * @returns {number|null}
 */
function interactiveCeilingMs(origin, limits, maxWallClockMs) {
  if (!CEILING_KEYS[origin]) return null;
  const candidates = [minutesToMs(limits?.maxWallClockMinutes), positiveMs(maxWallClockMs)].filter(
    Boolean
  );
  return candidates.length ? Math.min(...candidates) : null;
}

/** Tokens a usage record counts, 0 without one. */
function spentTokens(usage) {
  if (!usage) return 0;
  const total = Number.isFinite(usage.totalTokens)
    ? usage.totalTokens
    : (usage.promptTokens || 0) + (usage.completionTokens || 0);
  return total > 0 ? total : 0;
}

/**
 * The budgets of the turn's loop. A turn a person waits for gets its tool
 * rounds from `runs.interactive.maxToolRounds` and no wall clock in the loop:
 * its time limit ends it through the stop path instead
 * ({@link ChatHost#_armCeiling}), so what it wrote is kept as a stopped answer.
 * An unattended turn keeps the loop's wall clock, the lower of the caller's
 * (a scheduled task's `maxRunMinutes`) and `runs.unattended.maxWallClockMinutes`.
 *
 * @param {Object} turn
 * @returns {Object}
 */
export function turnBudgets(turn) {
  const limits = turn.limits || {};
  if (turn.limitOrigin === 'interactive') {
    return { maxToolRounds: limits.maxToolRounds ?? CHAT_MAX_TOOL_ROUNDS };
  }
  // A turn that works until its goal is reached: the rounds and the token
  // budget of `runs.autonomous`. Its time limit is the ceiling, as above. A
  // turn that continues its run after an approval carries what the run spent
  // so far: the token budget is the run's, not each part's.
  if (turn.limitOrigin === 'autonomous') {
    const carried = spentTokens(turn.carriedUsage);
    return {
      maxToolRounds: limits.maxToolRounds ?? CHAT_MAX_TOOL_ROUNDS,
      ...(limits.maxTokensPerRun > 0
        ? {
            maxTokensPerRun: limits.maxTokensPerRun,
            ...(carried > 0 ? { spentTokens: carried } : {})
          }
        : {})
    };
  }
  const wallClocks = [
    minutesToMs(limits.maxWallClockMinutes),
    positiveMs(turn.maxWallClockMs)
  ].filter(Boolean);
  return {
    maxToolRounds: CHAT_MAX_TOOL_ROUNDS,
    ...(wallClocks.length ? { maxWallClockMs: Math.min(...wallClocks) } : {})
  };
}

/**
 * The question of a turn rebuilt from its journal: its last user message
 * that is not the wrap-up nudge the loop adds (`loop/nudges.js`).
 *
 * @param {Array} messages
 * @returns {Object|undefined}
 */
function questionOf(messages) {
  const at = messages.findLastIndex(
    message => message?.role === 'user' && message.content !== CONTEXT_WRAP_UP_NUDGE
  );
  return at >= 0 ? messages[at] : messages.at(-1);
}

/**
 * Where the turn's loop starts: a continuation of a turn that paused on an
 * approval puts the stored part of that turn in place of the decision message
 * (an approved call is run by the loop itself, with the arguments that were
 * approved; a rejected or expired one gets its refusal as the tool result), a
 * resume after a connect (#3752) puts the stored step back (it replaces
 * nothing: it has no decision message) and runs the calls that failed again
 * through the seams, with no approval carried over.
 *
 * Both hand the loop the one resume shape (`services/loop/loopResume.js`):
 * the transcript to continue and the calls in it that wait for a result.
 *
 * @returns {{messages: Array, resume: {messages: Array, pendingCalls: Array}|null,
 *   startMessage: Object}}
 */
export function loopStartOf({ llmMessages, toolApproval, connectResume, stream, resumePlan }) {
  // Continued after a restart: the transcript the journal holds, with the
  // calls of the model's last answer (`services/run/jobs/resume.js`). The
  // turn starts at its question, so a pause later in the turn keeps every
  // step the turn made, also those before the restart.
  if (resumePlan?.kind === 'continue') {
    const { messages, pendingCalls } = resumePlan;
    return {
      messages,
      resume: { messages, pendingCalls },
      startMessage: questionOf(messages)
    };
  }
  const resume = toolApproval?.resume || null;
  let messages = llmMessages;
  let pendingCalls = null;
  if (resume?.call?.id && Array.isArray(resume.transcript) && resume.transcript.length) {
    // Arguments the person edited before approving: the model sees its call
    // as it ran.
    // An agent asked to change its plan sees the plan whole, however long.
    const transcript =
      (resume.outcome === 'approved' && resume.argsEdited) || resume.outcome === 'changes'
        ? withCallArguments(resume.transcript, resume.call.id, resume.args)
        : resume.transcript;
    messages = continuationMessages(llmMessages, transcript, {
      question: resume.question
    });
    const toolName = String(resume.call.name || resume.call.toolId || 'tool');
    const call = { id: resume.call.id, name: resume.call.name, args: resume.args || {} };
    if (resume.outcome === 'approved') {
      pendingCalls = [callToRun(call)];
    } else {
      const payload = isPlanCall(resume.call)
        ? planAnswerPayload(resume.outcome, llmMessages)
        : approvalRefusalPayload(resume.outcome, toolName);
      pendingCalls = [callWithResult(call, payload)];
      stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
        step: 0,
        callId: String(resume.call.id),
        toolId: String(resume.call.toolId || toolName),
        name: toolName,
        resultPreview: payload,
        // A plan sent back or cancelled is the person's answer, no failed call.
        ...(isPlanCall(resume.call)
          ? {}
          : { error: { code: payload.code, message: payload.message } })
      });
    }
  }
  let continuation = resume;
  if (connectResume?.calls?.length && Array.isArray(connectResume.transcript)) {
    messages = connectResumeMessages(llmMessages, connectResume.transcript, {
      question: connectResume.question
    });
    pendingCalls = loopResumeOf(connectResume.calls);
    continuation = connectResume;
  }
  // The last message before what this turn's loop adds (a continuation
  // starts after the stored transcript's predecessor), found by identity.
  const startMessage =
    messages === llmMessages
      ? llmMessages[llmMessages.length - 1]
      : messages[messages.length - continuation.transcript.length - 1];
  return {
    messages,
    resume: pendingCalls ? { messages, pendingCalls } : null,
    startMessage
  };
}

/**
 * A stream that holds the terminal frames (`stream/error`, `run/ended`) back
 * until {@link flush}: the answer is stored first, and then they are sent in
 * the order they were made (the client stops reading at either of them).
 *
 * @param {Object} stream
 * @returns {{stream: {emit: Function}, flush: () => void}}
 */
function holdTerminalFrames(stream) {
  const held = [];
  return {
    stream: {
      emit: (type, data) => {
        if (type === SSE_V2_EVENTS.STREAM_ERROR || type === SSE_V2_EVENTS.RUN_ENDED) {
          held.push([type, data]);
          return null;
        }
        return stream.emit(type, data);
      }
    },
    flush: () => {
      for (const [type, data] of held) stream.emit(type, data);
    }
  };
}

/**
 * The loop result of a run the run service refused before the model was
 * called: the turn ends as a failed turn, with the refusal's code.
 *
 * @param {{code?: string, message?: string}} error
 * @returns {Object}
 */
function refusedRunResult(error) {
  const refusal = Object.assign(new Error(error?.message || 'The run was refused'), {
    code: error?.code || 'RUN_REFUSED'
  });
  return { status: 'error', finishReason: 'error', content: '', error: refusal };
}

/**
 * The result of a turn the run service completed. A tainted run says so on
 * its result: its answer marks the chat (`run/chatTaint.js`).
 *
 * @param {{result: Object, run: Readonly<Object>}} completed
 * @returns {Object}
 */
export function completedTurnResult({ result, run }) {
  return run?.taint === true && result && typeof result === 'object'
    ? { ...result, tainted: true }
    : result;
}

/** The host of a chat turn: one host serves one turn of one `ChatService`. */
/**
 * The fields stored with a turn's answer: the host's own (`persist.assistant`)
 * and the id of the model that wrote it, which the chat names under the answer
 * with or without automatic routing.
 *
 * @param {Object} turn - The turn (`turn.model`)
 * @param {Object} [extra] - Further fields for the stored answer
 * @returns {Object}
 */
export function answerFields(turn, extra) {
  const fields = { ...extra };
  // A label the host set already (the inference API's `app:<id>/<model>`) stays.
  // After a failover the answer names the model that wrote it.
  const modelId = turn.failover?.model || turn.model?.id;
  if (modelId && !fields.model) fields.model = modelId;
  // "Automatisch": the answer says why it ran on its model.
  if (turn.routing && !fields.routing) fields.routing = publicRouting(turn.routing);
  // The person's model was busy or down and another one answered (#4516).
  if (turn.failover && !fields.failover) fields.failover = publicFailover(turn.failover);
  return fields;
}

/**
 * The model that wrote the answer: the turn's model, or after a failover the
 * model that took over.
 *
 * @param {Object|null} model - The turn's model
 * @param {Object|null} failover - `turn.failover`
 * @returns {Object|null}
 */
export function answeringModel(model, failover) {
  if (!failover?.model || failover.model === model?.id) return model || null;
  // The configuration the call went to, not a lookup that a reload can change.
  if (failover.modelConfig?.id === failover.model) return failover.modelConfig;
  let models = [];
  try {
    models = configCache.getModels?.()?.data || [];
  } catch {
    return model || null;
  }
  return models.find(candidate => candidate?.id === failover.model) || { id: failover.model };
}

/**
 * A failover as the stream and the stored answer carry it: the model that was
 * asked for, why it could not answer (a closed word) and whether iHub switched
 * on its own (`auto`) or the person chose the other model (`ask`).
 *
 * @param {Object|null} failover - `turn.failover`
 * @returns {{requested: string, reason: string, mode: string}|null}
 */
export function publicFailover(failover) {
  if (!failover || typeof failover.requested !== 'string') return null;
  return {
    requested: failover.requested,
    reason: typeof failover.reason === 'string' ? failover.reason : 'unavailable',
    mode: failover.mode === 'ask' ? 'ask' : 'auto'
  };
}

/**
 * Whether nobody asked for this turn right now (a schedule, a webhook, a
 * follow-up). A program that calls iHub is not meant: it gets its answer.
 *
 * @param {Object} turn
 * @returns {boolean}
 */
function startedByNobody(turn) {
  const origin = turn.spec?.context?.origin;
  return origin ? origin !== 'person' : Boolean(turn.user?.scheduledRun);
}

/**
 * The failover plan of a chat turn (`routing/failover.js`): null when failover
 * is off for the app or nothing could take over. A switch is recorded on the
 * turn, so the answer names the model that wrote it and why.
 *
 * @param {Object} turn
 * @returns {Object|null}
 */
export function chatFailoverPlan(turn) {
  let policy = null;
  let models = [];
  try {
    policy = configCache.getModelRouting?.() || null;
    models = configCache.getModels?.()?.data || [];
  } catch {
    return null;
  }
  return buildFailoverPlan({
    policy,
    models,
    app: turn.app || null,
    user: turn.user || null,
    model: turn.model,
    routing: turn.routing,
    needs: failoverNeeds({
      messages: turn.llmMessages,
      tools: Array.isArray(turn.loopTools) && turn.loopTools.length > 0
    }),
    // An offer the person accepted never moves on to a third model by itself.
    // "Every time in this chat" starts with the next turn: the retry the person
    // accepted stays on the model they named.
    askOnly: turn.failover?.mode === 'ask' && !turn.routing,
    // Enforce mode: an approval or a way out never extends to a backup.
    level: turn.failoverLevel || null,
    // "Every time in this chat": the person's choice on an earlier offer. Where
    // nobody is present there is nobody to ask, so `ask` switches on its own.
    autoForChat: turn.failoverAuto === true || startedByNobody(turn),
    requested: turn.failover?.requested || null,
    // Called once the model that took over answers, not when it is picked.
    onSwitch: ({ to, reason, mode }) => {
      turn.failover = {
        model: to.id,
        modelConfig: to,
        requested: turn.failover?.requested || turn.model?.id,
        reason,
        mode
      };
      // The context window shown with the answer is that model's.
      turn.contextTracker?.useModel?.(to);
    }
  });
}

/**
 * The routing decision as the stream and the stored answer carry it: no model
 * id (the answer names its model) and nothing but closed words and ids.
 *
 * @param {Object|null} routing - The decision (`routeChatTurn`)
 * @returns {Object|null}
 */
export function publicRouting(routing) {
  if (!routing || typeof routing !== 'object' || typeof routing.level !== 'string') return null;
  return {
    router: typeof routing.router === 'string' ? routing.router : 'auto',
    level: routing.level,
    because: typeof routing.because === 'string' ? routing.because : null,
    kinds: Array.isArray(routing.kinds) ? routing.kinds.filter(k => typeof k === 'string') : [],
    sticky: routing.sticky === true,
    ...publicRoute(routing)
  };
}

const ROUTE_SOURCES = new Set(['pattern', 'judge', 'default']);
const JUDGE_STATUSES = new Set(['ok', 'other', 'timeout', 'error', 'skipped']);

/** The route and judge result of a decision, as far as they are well formed. */
function publicRoute(routing) {
  const route = routing.route;
  return {
    ...(route && ROUTE_SOURCES.has(route.source)
      ? {
          route: { id: typeof route.id === 'string' ? route.id : null, source: route.source }
        }
      : {}),
    ...(JUDGE_STATUSES.has(routing.judge) ? { judge: routing.judge } : {}),
    // Enforce mode answered with a cleared model instead of the one picked.
    ...(typeof routing.rerouted?.from === 'string' && routing.rerouted.from
      ? { rerouted: { from: routing.rerouted.from } }
      : {})
  };
}

export class ChatHost {
  /**
   * @param {import('../../chat/ChatService.js').default} svc - the chat service the turn
   *   runs for: its ledger, interaction log, tool runner, loop, telemetry and the
   *   storage of a pending approval or connect stay there
   */
  constructor(svc) {
    this.svc = svc;
  }

  /**
   * Run one chat turn.
   *
   * With `streaming: true` the turn is one run on the chat's SSE v2 stream
   * (`run/started`, `step/delta`, `tool/*`, `interaction/raised`,
   * `run/paused`, `stream/error`, `run/ended`) and the returned summary is
   * informational. With `streaming: false` nothing is emitted and the caller
   * answers the HTTP request from the summary. Interactive tools are headless
   * without a stream (nobody could answer), so `ask_user` gets a
   * `NO_USER_AVAILABLE` result instead of pausing.
   *
   * @param {Object} params
   * @param {Object} [params.spec] - the run spec the caller built (`RunService.turnRunSpec`):
   *   the run context and the assembled request. Its `prep` stands for `params.prep`. Without
   *   one the turn runs with a context for `user`, a person's request.
   * @param {boolean} [params.onRunService] - whether the turn runs on the run service, as the
   *   caller read the switch `platform.runs.chatOnRunService` (once per turn); a spec means
   *   on; left out, the switch is read when the turn starts
   * @param {Object} params.prep - `prepareChatRequest().data`
   * @param {string} params.chatId
   * @param {string} [params.messageId] - client exchange id of the assistant placeholder
   * @param {Array<{skillName:string, skillId?:string, activatedBy?:string, description?:string}>} [params.activatedSkills] -
   *   skills the turn activates up front (`requestedSkills`, `/name` in the message)
   * @param {boolean} [params.streaming=true]
   * @param {Function} params.buildLogData - `(streaming, extra) => logData`
   * @param {number} [params.timeoutMs] - hard timeout per model call
   * @param {Function} [params.getLocalizedError] - `(key, params, language) => Promise<string>`
   * @param {string} [params.language='en']
   * @param {Object} [params.user] - the principal the turn runs as; with a spec, its context's
   * @param {string} [params.runId] - run id to use (default: minted)
   * @param {{interactionId?: string}} [params.continueRun] - `runId` names a paused run of this
   *   chat whose interaction this turn answers: the turn continues that run (same id, one
   *   journal for the whole turn) when `RunLog.continueRun` allows it, and otherwise runs
   *   under a new id. Stored turns only.
   * @param {Object} [params.persistence] - stored-chat context. Every chat turn from the chat
   *   route carries one; a caller without one (an app invoked internally, a headless agent)
   *   runs an unstored turn.
   *   `{ repository, ownerId, identityMode, content, clientMessageId?, attachments?,
   *   replaceFromMessageId?, temporary? }`, where `repository` is a `ChatRepository`, `ownerId`/
   *   `identityMode` are the run principal resolved once by the caller, and `content` is the
   *   raw text of the new user message (the stored history is never client-asserted, but the
   *   message being sent comes from the request). Optional extras for callers that store more
   *   than the chat UI does (the inference API): `message` (fields on the stored user message:
   *   `variables`, `renderedContent`), `chat` (fields patched onto the chat document with the
   *   user turn), `projects` (the container and attachments the turn writes under the chat
   *   lock, `resolveChatProjects().projectPatch`), `projectId` (the container the turn was
   *   prepared for; its question is stored only while the chat is still in it) — a conflict
   *   refuses the turn before the model is called, before it supersedes a running turn when
   *   the stored chat already shows it, and the summary carries `refusal`; `assistant` (fields on the stored answer:
   *   `model`), `origin` (how a chat
   *   created by this turn came about) and `clientConnected` (`() => boolean`, whether the
   *   caller is still there to read the answer; default: an SSE client is attached).
   * @param {RunStreamEmitter} [params.emitter] - Stream emitter to use instead of the chat's
   *   SSE-delivered one, for a caller that consumes the frames itself (the inference API
   *   turns them into OpenAI-shaped events).
   * @param {boolean} [params.headless=!streaming] - No user can answer a clarification: the
   *   ask_user tool is refused instead of pausing the turn.
   * @param {Object} [params.structuredOutput] - Check the final answer against an output
   *   contract: `{ validate: (content) => verdict, maxRetries?: number, onAttemptRejected? }`.
   *   An invalid answer is retried inside the run (`maxRetries`, default 1); one that never
   *   becomes valid ends the turn as an error (`OUTPUT_VALIDATION_FAILED`). A valid answer's
   *   content is the validated JSON, and the summary carries `structuredOutput`.
   * @param {boolean} [params.goalRun] - The turn works until its goal is reached
   *   (`goalRuns`): its time, tool rounds and token budget are `runs.autonomous`.
   * @param {Array<Object>} [params.extraSeams] - Further loop seams, run after the tool
   *   projection and before the question and passthrough seams (a scheduled run's
   *   integration check).
   * @param {Object} [params.approvalGate] - The approval seam to use instead of the chat's
   *   (a scheduled run's, which pauses for the task owner). Runs before every other seam.
   * @param {Function} [params.taintRaise] - Raise the approval of a call the taint gate
   *   parks, where the run's own approvals go (a scheduled run's: to the task owner).
   *   Without it, such a call in a run whose owner answers is refused.
   * @param {{toolId: string, args: Object}|null} [params.taintApproved] - The parked call a
   *   person approved, which passes the taint gate once with exactly these arguments (a
   *   scheduled run's continuation).
   * @param {Object} [params.toolApproval] - Chat tool approval state (#2945):
   *   `{ grants?: string[], resume?: { interactionId, outcome: 'approved'|'rejected'|'expired',
   *   call: { id, name, toolId }, args, transcript } }` from `settleChatApprovals`. With
   *   `resume` the turn continues the paused one: its transcript replaces the decision
   *   message, and the approved call runs with exactly `args`.
   * @param {Object} [params.connectResume] - The call(s) to resume after a connect (#3752):
   *   `{ id, calls, transcript, question, basis }` from `prepareConnectResume`. The turn
   *   continues the stored one: the calls run once through the seams with the stored
   *   arguments (the approval policy still asks) and the model continues. No user message.
   * @param {boolean} [params.canApproveTools] - The client renders approval cards. Without
   *   it (and for a headless turn) a gated call gets `APPROVAL_REQUIRED_NO_USER`.
   * @param {{type: string, source?: string}} [params.trigger] - What started the turn, as the
   *   run ledger records it (default: a user).
   * @param {number} [params.maxWallClockMs] - A tighter time limit than the one of
   *   `platform.runs` for the turn's origin (a scheduled task's `maxRunMinutes`).
   * @param {string} [params.clientTimezone] - The user's IANA timezone, handed to the tools
   *   (the scheduling tools read it) and to the scheduling note in the system prompt.
   * @param {Object|null} [params.priorContext] - The `context` stored with the last answer
   *   of the history the prompt holds: the context figure starts from it instead of
   *   counting the history again (see `loop/contextTracker.js`).
   * @param {boolean} [params.promptResent] - The next turn resends this turn's prompt as it
   *   is (whole history, nothing left out, no context only this turn carries): only then is
   *   the stored context one a next turn can start from.
   * @param {boolean} [params.historyIncluded=true] - The prompt includes the chat's earlier
   *   turns (`sendChatHistory`): only then does the loop give the run the digests of their
   *   compaction checkpoints and let it read their results back.
   * @param {boolean} [params.startsLeftover=false] - The caller starts the messages the person
   *   sent into this answer and the answer did not read as the next turn of a kept chat
   *   (the chat route does, `chatTurnStart.js`): the chat is claimed for that turn when this
   *   one lets go of it, and the result names it (`leftover`). Otherwise they are dropped.
   * @param {boolean} [params.claimed=false] - The chat was claimed for `runId` before this
   *   turn started (a next turn made of an answer's leftover, `chatTurnStart.js`). The turn
   *   then yields to any newer one: it runs only while that claim holds and no other turn
   *   is in flight on the chat, checked before it would supersede anything and again under
   *   the chat lock when its question is stored. A turn that yields stores nothing and
   *   answers `{ status: 'superseded', superseded: true }`.
   * @returns {Promise<Object>} `{ runId, status, content, finishReason, usage, messages, knowledgeSources,
   *   pendingInteraction?, toolName?, error?, errorInfo?, structuredOutput?, refusal?, leftover? }`
   */
  async runTurn(params) {
    // Every model call of the turn (the answer, its title) is recorded with
    // where it came from, in both positions of the kill switch; on the run
    // service the run context says it again for the loop's calls.
    return withUsageAttribution({ ...turnUsageAttribution(params), chatId: params?.chatId }, () =>
      this._runTurnScoped(params)
    );
  }

  /** {@link ChatHost#runTurn} inside the turn's usage attribution. @private */
  async _runTurnScoped(params) {
    const svc = this.svc;
    const turn = this._turnOf(params);

    // A turn whose project fields no longer hold (a racing first turn opened
    // the chat in another project) is refused before it supersedes anything:
    // otherwise the conflicting request would cancel the accepted turn that
    // is generating, then fail itself. Checked again under the chat lock when
    // the question is stored.
    const refusal = await this._admitProjects(turn);
    if (refusal) return refusedTurn(turn.runId, refusal);

    // A turn the chat was claimed for already never supersedes a newer one: a
    // message the person sent while it was being prepared wins. Checked right
    // before the turn registers, with nothing awaited in between, so a newer
    // turn on this worker either registered first (this one yields) or comes
    // after and supersedes this one.
    if (turn.claimed && (await claimLost(turn.persist?.repository, turn.chatId, turn.runId))) {
      return svc._yieldedTurn(turn.chatId, turn.runId);
    }

    // Continued after a restart: where the journal says the run stands. A
    // run that cannot go on ends here, before anything runs.
    if (turn.restartResume) {
      const stopped = await this._planRestart(turn);
      if (stopped) return stopped;
    }
    // "Run again" of a call whose outcome is unknown: where the run that
    // stopped stood, with that call under a new id. Nothing runs when that
    // cannot be rebuilt.
    if (turn.runAgain) {
      const stopped = await this._planRunAgain(turn);
      if (stopped) return stopped;
    }
    // Woken by an event (a follow-up that came due): the event enters the
    // transcript as the result of a call, never as a message of the person.
    // A run continued after a restart has it in its journal already.
    if (turn.wake && !turn.resumeJournaled) {
      const stopped = this._tellWake(turn);
      if (stopped) return stopped;
    }
    // A message written instead of choosing for an answer that stopped at a
    // call whose outcome is unknown: the model is told so before the message.
    if (
      turn.afterAttention &&
      !turn.runAgain &&
      turn.resumePlan?.kind !== 'continue' &&
      !turn.toolApproval?.resume &&
      !turn.connectResume
    ) {
      await this._tellUnknownOutcome(turn);
    }

    this._register(turn);
    await this._continuePausedRun(turn);
    const { stream, bound } = streamOf({ ...turn, persistence: turn.persist });
    turn.stream = stream;
    turn.streamBound = bound;
    if (bound && stream !== NO_STREAM) bindStreamRun(turn.chatId, turn.runId, stream);

    logger.debug('Chat turn started', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId: turn.runId,
      appId: turn.app?.id,
      modelId: turn.model?.id,
      toolCount: turn.loopTools.length,
      toolNames: turn.loopTools.map(t => t.id).join(', '),
      streaming: turn.streaming,
      hasUserFileData: !!turn.userFileData
    });

    if (!turn.continued && !turn.resumeJournaled) {
      await svc._startLedgerRun({
        runId: turn.runId,
        kind: 'chat',
        user: turn.user,
        refs: turn.refs,
        model: turn.model,
        language: turn.language,
        trigger: turn.trigger
      });
      // Picked up after a restart before its journal reached the disk: it runs
      // from its question, and its journal says it was continued.
      if (turn.restartResume) svc._appendResumedEvent(turn.runId, turn.restartResume);
      // Run again: the journal names the call it repeats and the call's new id,
      // which the evidence record links (`reruns`).
      if (turn.runAgain?.call) {
        svc.runLog.append(turn.runId, RUN_LOG_EVENTS.RUN_RERUN, {
          callId: turn.runAgain.call.newCallId,
          toolId: turn.runAgain.call.toolId,
          of: { runId: turn.runAgain.runId, callId: turn.runAgain.call.callId }
        });
      }
    }

    // Scheduling tools resolve "tomorrow at nine" against the user's clock, so
    // the model has to be told what that clock says.
    appendSchedulingContextNote(turn.llmMessages, turn.loopTools, {
      timezone: turn.clientTimezone
    });

    const stopped = await this._storeQuestion(turn);
    if (stopped) return stopped;

    this._announce(turn);
    const parts = this._turnParts(turn);
    const start = loopStartOf({ ...turn, stream });
    noteDeclinedPlan(turn.runId, turn.toolApproval?.resume);

    // From here the answered approval is used: a caller must not put it back.
    if (turn.toolApproval && typeof turn.toolApproval === 'object')
      turn.toolApproval.started = true;
    if (turn.connectResume && typeof turn.connectResume === 'object') {
      turn.connectResume.started = true;
    }

    // Until this turn's wrap-up is done (answer stored, chat released, stream
    // unbound — the `finally` below), a continuation of its run waits: a
    // pause shows its card before that, and a quick answer must not race it.
    const releaseRunHold =
      typeof svc.runLog.hold === 'function' ? svc.runLog.hold(turn.runId) : () => {};
    const disarmCeiling = this._armCeiling(turn);
    try {
      const result = await this._runModel(turn, parts, start);
      await this._keepPending(turn, result, parts, start);
      return await this._closeTurn(turn, result, parts);
    } catch (error) {
      await this._crashed(turn, error);
      throw error;
    } finally {
      // Whatever the turn did not settle above is dropped: a run that no
      // longer held its chat was replaced by a newer message.
      // A turn put back for the next server process keeps what waits for it:
      // the run that continues reads it from the chat's stored events.
      let leftoverEnd = turn.persist ? 'superseded' : 'run_ended';
      if (turn.released) leftoverEnd = 'released';
      await turn.leftover.finish(leftoverEnd);
      if (stream !== NO_STREAM) unbindStreamRun(turn.chatId, turn.runId);
      if (turn.trackRequest && activeRequests.get(turn.chatId) === turn.controller) {
        activeRequests.delete(turn.chatId);
      }
      disarmCeiling();
      releaseRunHold();
    }
  }

  /**
   * The time limit of a turn a person waits for (#3781): when it passes, the
   * turn is stopped like a press of Stop, with the cause `time_limit` naming
   * the limit. The answer keeps what it wrote, the chat says why it stopped,
   * and the person can ask it to go on. Counted from the start of the turn.
   * It stands still while a sub-agent of the turn waits for the person in
   * this chat (`delegation/childInteractions.js`): it is registered as the
   * turn's run clock (`loop/runClock.js`).
   *
   * @private
   * @returns {() => void} Clears the timer
   */
  _armCeiling(turn) {
    if (!turn.ceilingMs) return () => {};
    const minutes = Math.round((turn.ceilingMs / 60_000) * 100) / 100;
    const remaining = Math.max(0, turn.ceilingMs - (Date.now() - turn.startedAt));
    const deadline = createDeadline(remaining, () => {
      if (turn.controller.signal.aborted) return;
      const cause = abortCause('time_limit', {
        via: 'ChatHost.ceiling',
        related: { runId: turn.runId },
        limit: { key: CEILING_KEYS[turn.limitOrigin], value: minutes, unit: 'minutes' }
      });
      logger.info('Chat turn reached its time limit', {
        component: COMPONENT,
        chatId: turn.chatId,
        runId: turn.runId,
        limitMinutes: minutes,
        limitSource: turn.limits?.sources?.maxWallClockMinutes || null
      });
      turn.controller.abort(abortReason(cause));
    });
    const unregister = registerRunClock(turn.runId, deadline);
    return () => {
      unregister();
      deadline.clear();
    };
  }

  /**
   * The turn's parameters with their defaults, and the state the turn builds
   * up as it runs.
   *
   * @private
   */
  _turnOf(params) {
    const {
      spec = null,
      prep: givenPrep,
      chatId,
      messageId,
      activatedSkills = [],
      streaming = true,
      buildLogData,
      timeoutMs,
      getLocalizedError,
      language = 'en',
      user,
      runId: givenRunId,
      continueRun = null,
      persistence = null,
      emitter = null,
      structuredOutput = null,
      extraSeams = [],
      approvalGate = null,
      taintRaise = null,
      taintApproved = null,
      toolApproval = null,
      connectResume = null,
      trigger = null,
      maxWallClockMs = null,
      clientTimezone = null,
      outputId = undefined,
      priorContext = null,
      promptResent = false,
      historyIncluded = true,
      startsLeftover = false,
      claimed = false,
      abortSignal = null,
      restartResume = null,
      runAgain = null,
      wake = null,
      wakeMarker = null,
      afterAttention = null,
      releaseOnAbort = null
    } = params;
    const headless = params.headless ?? !streaming;
    const canApproveTools = params.canApproveTools ?? !headless;
    const prep = spec?.prep ?? givenPrep;
    const {
      app,
      model,
      llmMessages,
      tools = [],
      toolSearch = null,
      maxTokens,
      responseFormat,
      responseSchema,
      llmOptions = {},
      userFileData,
      promptSources = [],
      knowledgeScope = null,
      integrationScopes = {},
      integrationSearches = {},
      toolSelection = null,
      routing = null,
      failover = null,
      failoverAuto = false,
      failoverLevel = null
    } = prep;
    const persist = persistence?.repository ? persistence : null;
    // The run limits of the turn: whether a person waits for it, and what
    // `platform.runs` and the principal's groups allow it.
    const limitOrigin = limitOriginOf(params);
    const limits = resolveRunLimits(limitOrigin, user, model);
    return {
      spec,
      prep,
      // "Automatisch": why the turn runs on its model (`routing/routeTurn.js`).
      routing: publicRouting(routing),
      // An accepted failover offer: the answer says which model it replaced.
      ...(failover?.model ? { failover } : {}),
      // "Every time in this chat": failovers of this chat switch on their own.
      ...(failoverAuto === true ? { failoverAuto: true } : {}),
      // Enforce mode: a model taking over is cleared for the chat's level.
      ...(typeof failoverLevel === 'string' ? { failoverLevel } : {}),
      chatId,
      messageId,
      activatedSkills,
      streaming,
      log: typeof buildLogData === 'function' ? buildLogData : () => ({}),
      timeoutMs,
      getLocalizedError,
      language,
      user,
      givenRunId,
      continueRun,
      persistence,
      persist,
      emitter,
      headless,
      structuredOutput,
      extraSeams,
      approvalGate,
      taintRaise: typeof taintRaise === 'function' ? taintRaise : null,
      taintApproved: taintApproved && typeof taintApproved === 'object' ? taintApproved : null,
      toolApproval,
      connectResume,
      canApproveTools,
      trigger,
      maxWallClockMs,
      limitOrigin,
      limits,
      ceilingMs: interactiveCeilingMs(limitOrigin, limits, maxWallClockMs),
      clientTimezone,
      outputId,
      priorContext,
      promptResent,
      historyIncluded: historyIncluded !== false,
      startsLeftover,
      claimed,
      abortSignal,
      restartResume,
      runAgain,
      wake: wake && typeof wake === 'object' ? wake : null,
      wakeMarker: wakeMarker && typeof wakeMarker === 'object' ? wakeMarker : null,
      afterAttention,
      releaseOnAbort: typeof releaseOnAbort === 'function' ? releaseOnAbort : null,
      resumePlan: null,
      resumeJournaled: false,
      resumeEvents: null,
      app,
      model,
      llmMessages,
      tools,
      toolSearch,
      maxTokens,
      responseFormat,
      responseSchema,
      llmOptions,
      userFileData,
      promptSources,
      knowledgeScope,
      integrationScopes,
      integrationSearches,
      toolSelection,
      loopTools: markInteractiveTools(tools),
      startedAt: Date.now(),
      runId: givenRunId && isValidRunId(givenRunId) ? givenRunId : newRunId('chat'),
      refs: { chatId, appId: app?.id, ...(messageId ? { messageId } : {}) },
      interactions: interactionsOf({ approvalGate, headless }),
      // Decided once per turn: by the caller (`onRunService`; a spec means on),
      // else here. Never read again while the turn runs.
      onRunService: onRunServiceOf(params.onRunService, spec),
      // Who asked, for the log and the audit log of the turn's tool calls.
      caller: spec?.caller ?? 'chat',
      // Whether the chat is in the store: only then does a generated file go
      // there as soon as its tool finishes (the card links to it).
      chatStored: false
    };
  }

  /**
   * The refusal of a turn whose project fields no longer hold, or null.
   *
   * @private
   */
  async _admitProjects(turn) {
    if (!turn.persist) return null;
    return admitTurnProjects({
      repository: turn.persist.repository,
      chatId: turn.chatId,
      projects: turn.persist.projects || null,
      projectId: turn.persist.projectId
    });
  }

  /**
   * One in-flight request per chat: a new turn supersedes the previous one
   * and the stop endpoint / client disconnect abort through this controller.
   *
   * A durable turn is tracked even without a stream. It was started by a
   * caller with no SSE connection — an integration, or a client whose stream
   * has not come up — and it keeps running after any client goes away, so
   * leaving it out of `activeRequests` would make it the one turn Stop can
   * never reach: the endpoint would answer "stopped" while the model ran to
   * completion and billed the tokens.
   *
   * @private
   */
  _register(turn) {
    const { chatId, runId } = turn;
    turn.controller = new AbortController();
    turn.trackRequest = !!chatId && (turn.streaming || !!turn.persist);
    if (!turn.trackRequest) {
      this._follow(turn);
      return;
    }
    // The turn in flight may be on another worker: the follow-up no longer
    // stops it from the browser, so the server has to.
    if (hasActiveChatRequest(chatId)) {
      const cause = abortCause('superseded', {
        via: 'ChatService.runTurn',
        related: { runId }
      });
      logger.info('Chat turn supersedes the one in flight', {
        component: COMPONENT,
        chatId,
        ...describeCause(cause)
      });
      if (activeRequests.has(chatId)) activeRequests.get(chatId).abort(abortReason(cause));
      else abortChatRequest(chatId, cause, { before: Date.now() });
    }
    turn.controller.startedAt = Date.now();
    activeRequests.set(chatId, turn.controller);
    this._follow(turn);
  }

  /**
   * A stop from outside the turn (the job the turn runs as was cancelled,
   * `abortSignal`) stops the turn, also when it came before the turn
   * registered: such a stop found no controller to abort.
   *
   * @private
   */
  _follow(turn) {
    const outside = turn.abortSignal;
    if (!outside || typeof outside.addEventListener !== 'function') return;
    const stop = () => {
      if (!turn.controller.signal.aborted) turn.controller.abort(outside.reason);
    };
    if (outside.aborted) stop();
    else outside.addEventListener('abort', stop, { once: true });
  }

  /**
   * A turn that answers a paused one continues its run, so the journal of
   * that one run holds the whole turn — what happened before the pause, the
   * answer, and the rest — and the answer's evidence record covers it all.
   * When the run cannot be continued this turn runs under a new id, as
   * every turn did before; the paused run keeps its `run/end` (`paused`).
   *
   * @private
   */
  async _continuePausedRun(turn) {
    const { continueRun, givenRunId } = turn;
    turn.continued = null;
    if (continueRun && turn.runId === givenRunId) {
      if (turn.persist) {
        turn.continued = await this.svc._continueLedgerRun({
          runId: turn.runId,
          interactionId: continueRun.interactionId,
          chatId: turn.chatId,
          appId: turn.app?.id,
          modelId: turn.model?.id
        });
      }
      // Never a second `run/start` in the paused run's journal.
      if (!turn.continued) turn.runId = newRunId('chat');
    }
    // A turn that could not continue its paused run still reaches the results
    // that run condensed (#3819): its journal is kept while it is paused.
    turn.archiveRunIds =
      continueRun && !turn.continued && givenRunId !== turn.runId && isValidRunId(givenRunId)
        ? [givenRunId]
        : [];
    // What the run used before the pause: its end counts the whole turn.
    turn.carriedUsage = turn.continued?.paused?.data?.usage || null;
    // The messages the person sent into this answer that it did not read: they
    // become the next turn, or are dropped, when the turn lets go of the chat.
    turn.leftover = createLeftover({
      runId: turn.runId,
      startsNextTurn: turn.startsLeftover === true && Boolean(turn.persist)
    });
  }

  /**
   * A durable turn records the human half twice: on the ledger, so the run
   * can be replayed as a conversation, and in the chat store, which is what
   * the history UI reads back. Both happen before the first client frame so
   * the chat document exists by the time anything can ask for it.
   *
   * Returns the summary of a turn that ends here (superseded, or refused
   * because the chat's container changed under it), or null.
   *
   * @private
   */
  async _storeQuestion(turn) {
    const svc = this.svc;
    const { persist, runId, chatId, stream } = turn;
    if (!persist) return null;
    // What the turn does — its searches, tool calls, workflow steps — is
    // stored with the answer; folding starts before the first frame.
    recordRunActivity(runId);
    // Continued after a restart: the calls the process before made are part
    // of what the turn did.
    if (turn.resumeJournaled && turn.resumeEvents) seedRunActivity(runId, turn.resumeEvents);
    turn.resumeEvents = null;
    const attachments = normalizeAttachments(persist.attachments);
    // A resume after a connect has no user message: the person sent nothing.
    // A run continued after a restart has its question in its journal already.
    if (!persist.silent && !turn.resumeJournaled) {
      svc._appendUserMessageEvent({
        runId,
        messageId: turn.messageId,
        content: persist.content,
        attachments,
        guardrailOverrides: persist.message?.guardrailOverrides
      });
    }
    const settled = await settleUserTurn({
      silent: persist.silent === true,
      questionStored: persist.questionStored === true,
      repository: persist.repository,
      chatId,
      ownerId: persist.ownerId,
      identityMode: persist.identityMode,
      appId: turn.app?.id,
      // A routed turn: the chat keeps "Automatisch", the answer names the model.
      modelId: persist.chatModelId ?? turn.model?.id,
      settings: persist.settings,
      variables: persist.variables,
      runId,
      content: persist.content,
      // The only client id on the wire is the exchange id of the assistant
      // placeholder, which the client also puts on the message it sends.
      clientMessageId: persist.clientMessageId ?? turn.messageId ?? null,
      attachments,
      replaceFromMessageId: persist.replaceFromMessageId,
      message: persist.message,
      chat: persist.chat,
      projects: persist.projects,
      projectId: persist.projectId,
      origin: persist.origin,
      temporary: persist.temporary === true,
      onlyWhileClaimed: turn.claimed === true
    });
    turn.chatStored = settled.chatStored === true;
    // Claimed for this turn before it started, and taken by a newer turn on
    // another worker since: nothing of it was stored, and nothing was told
    // (`run/started` comes after this), so the newer turn's stream stays its own.
    if (settled.superseded) {
      discardRunActivity(runId);
      svc._endLedgerRun(runId, {
        status: 'aborted',
        finishReason: 'aborted',
        usage: turn.carriedUsage,
        cause: abortCause('superseded', { via: 'ChatService.runTurn' }),
        startedAt: turn.startedAt
      });
      if (stream !== NO_STREAM) unbindStreamRun(chatId, runId);
      if (activeRequests.get(chatId) === turn.controller) activeRequests.delete(chatId);
      return svc._yieldedTurn(chatId, runId);
    }
    // The chat's container changed under this turn (a first turn that
    // raced it opened the chat in another project): nothing of it was
    // stored, and it ends here, before the model is called.
    if (settled.refusal) {
      const { refusal } = settled;
      discardRunActivity(runId);
      stream.emit(SSE_V2_EVENTS.STREAM_ERROR, refusal);
      stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
        status: 'error',
        finishReason: 'error',
        error: refusal
      });
      svc._endLedgerRun(runId, {
        status: 'error',
        finishReason: 'error',
        error: refusal,
        usage: turn.carriedUsage,
        startedAt: turn.startedAt
      });
      if (stream !== NO_STREAM) unbindStreamRun(chatId, runId);
      if (turn.trackRequest && activeRequests.get(chatId) === turn.controller) {
        activeRequests.delete(chatId);
      }
      return refusedTurn(runId, refusal, { told: true });
    }
    return null;
  }

  /**
   * `run/started`, the knowledge scope and the skills the turn activates up front.
   *
   * @private
   */
  _announce(turn) {
    const { stream, knowledgeScope } = turn;
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, {
      kind: 'chat',
      ...(turn.model?.id ? { model: turn.model.id } : {}),
      ...(turn.routing ? { routing: turn.routing } : {}),
      // Nobody's message started it: an open chat says so while the answer is
      // written (the stored answer carries the same marker).
      ...(turn.wakeMarker ? { wake: turn.wakeMarker } : {}),
      refs: turn.refs
    });
    // Continued after a restart: the client replaces the text the run had
    // streamed with what the continued run writes (one marker in the chat,
    // stored with the answer as well).
    if (turn.restartResume) {
      const { attempt, reason } = turn.restartResume;
      const frame = stream.emit(SSE_V2_EVENTS.RUN_RESUMED, { attempt, reason });
      turn.resumedAfterRestart = {
        attempt,
        reason: reason || null,
        at: frame?.ts || new Date().toISOString()
      };
    }
    // Which projects this turn reached, and whether each was loaded in full
    // or left to the knowledge tools (#1036): on the stream for the badge and
    // on the ledger so a re-sync and the stored answer carry it too.
    if (knowledgeScope?.projects?.length) {
      stream.emit(SSE_V2_EVENTS.KNOWLEDGE_SCOPE, knowledgeScope);
      this.svc.runLog.append(turn.runId, RUN_LOG_EVENTS.KNOWLEDGE_SCOPE, knowledgeScope);
    }
    for (const skill of turn.activatedSkills || []) {
      if (!skill?.skillName) continue;
      stream.emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
        phase: 'skill.activation',
        message: skill.skillName,
        data: {
          skillName: skill.skillName,
          ...(skill.skillId ? { skillId: skill.skillId } : {}),
          ...(skill.activatedBy ? { activatedBy: skill.activatedBy } : {}),
          description: skill.description || ''
        }
      });
    }
  }

  /**
   * What the turn collects for its answer and the seams that collect it: the
   * pieces both ways of running the model part put in the same order
   * (approval, projection, question, passthrough, image lift, output contract,
   * turn and steering).
   *
   * @private
   */
  _turnParts(turn) {
    const svc = this.svc;
    const { chatId, runId, stream, streaming, persist, log } = turn;
    const channel = streaming ? createChatChannel({ chatId, runId, stream }) : null;
    const collected = {
      // MCP App views this turn rendered, stored with the answer so reopening
      // the chat draws them again.
      mcpAppViews: [],
      // Per-user OAuth MCP servers the turn's tools asked the user to connect,
      // stored with the answer so the Connect card survives the sign-in redirect.
      authPrompts: [],
      // The calls that returned `INTEGRATION_AUTH_REQUIRED`, kept with the chat
      // so the connect can resume them (#3752).
      connectCalls: [],
      // Scheduled-task proposals the scheduling tools made, stored with the
      // answer so the confirmation card is still there when the chat reopens.
      scheduledTaskProposals: [],
      // Files the turn's tools generated (a PDF from `create_pdf`), with their
      // bytes, stored with the answer as `document` artifacts of the chat so the
      // download card is still there when the chat reopens.
      generatedFiles: [],
      // Pictures the turn's tools returned (an MCP server's `image` block); they
      // join the pictures the model generated.
      generatedImages: []
    };
    // How full the model's context window is, reported live and with the end of the run.
    // It starts from the context stored with the previous answer, unless the
    // turn continues a stored transcript (an approval or a connect), which that
    // context does not describe.
    // A continued transcript's first count holds the tool calls and results of
    // before the pause, which no later turn resends: no next turn starts from it.
    const continuesTranscript = Boolean(
      turn.toolApproval?.resume || turn.connectResume || turn.resumePlan?.kind === 'continue'
    );
    const contextTracker = createContextTracker(turn.model, {
      prior: continuesTranscript ? null : turn.priorContext,
      resent: turn.promptResent && !continuesTranscript
    });
    // A failover moves the window to the model that took over.
    turn.contextTracker = contextTracker;
    const structured = turn.structuredOutput;
    const outputSeam =
      typeof structured?.validate === 'function'
        ? structuredOutputSeam({
            validate: structured.validate,
            maxRetries: Number.isInteger(structured.maxRetries) ? structured.maxRetries : 1,
            onAttemptRejected: structured.onAttemptRejected
          })
        : null;
    const resume = turn.toolApproval?.resume || null;
    // knowledgeSourceSeam runs before chatToolSeam so its `outcome.knowledgeSource`
    // is on the outcome when chatToolSeam projects the tool result to `tool/completed`.
    const projection = [
      knowledgeSourceSeam,
      chatToolSeam({
        chatId,
        buildLogData: log,
        logInteraction: svc.logInteraction,
        // Live progress is for a client that watches the stream.
        streamProgress: Boolean(streaming),
        ...collected,
        // A stored chat keeps a generated file as an artifact when the tool
        // finishes: the client is sent the card, never the bytes.
        // A chat that could not be stored keeps the bytes on the card instead.
        artifactStore: turn.chatStored ? (persist.repository.artifactStore?.() ?? null) : null
      }),
      ...(Array.isArray(turn.extraSeams) ? turn.extraSeams.filter(Boolean) : [])
    ];
    const trailing = [
      chatTurnSeam({
        chatId,
        buildLogData: log,
        streaming,
        telemetry: svc.telemetry,
        contextTracker
      }),
      // A message the person sent into the answer, read at a step: told and stored.
      chatSteerSeam({
        chatId,
        runId,
        stream,
        repository: turn.chatStored ? persist.repository : null
      }),
      // Links for an answer that names no source. Not when it has to be JSON:
      // the links go into its text.
      ...(outputSeam || turn.responseSchema || turn.responseFormat === 'json'
        ? []
        : [figureSupportsSeam])
    ];
    return {
      channel,
      collected,
      contextTracker,
      outputSeam,
      projection,
      trailing,
      resume,
      // The approval gate (#2945) takes a call over before anything announces
      // or runs it: a gated call never shows as started. A scheduled run brings
      // its own (it pauses for the task owner); a chat turn asks the person in
      // the chat, or — headless, or a client that cannot draw the card — refuses
      // the call with APPROVAL_REQUIRED_NO_USER.
      approval: {
        // A turn that is not stored cannot be continued after the answer.
        headless: turn.headless || turn.canApproveTools === false || !persist,
        grants: turn.toolApproval?.grants || [],
        // `false` in a personal app someone else wrote: no grant for the chat.
        chatGrants: turn.toolApproval?.chatGrants,
        approvedCall:
          resume?.outcome === 'approved' && resume.call?.id
            ? { callId: resume.call.id, args: resume.args }
            : null,
        interactionService: svc.interactionService,
        runLog: svc.runLog
      },
      question: {
        getCount: () => svc.getClarificationCount(chatId),
        incrementCount: () => svc.incrementClarificationCount(chatId),
        interactionService: svc.interactionService
      },
      pageReads: createPageReadGate(resolveMaxPageReads(turn.app)),
      // The skills the model loads in this turn: a tool whose skill carries rules
      // (`create_dashboard`) checks that it did (`activate_skill` writes to it).
      turnSkills: createTurnSkillLog()
    };
  }

  /**
   * What a tool call of the turn vouches for. The tool runner
   * (`services/run/ToolRunner.js`) builds the tool's parameters: `language`
   * is a default the model's arguments may override, while the chat, the
   * user, the app and the scopes the user picked for the chat
   * (`integrationScopes`, #3050) never can. Page reads are capped per turn by
   * the gate (`websearch.maxPageReads`).
   *
   * An MCP tool of a server with MCP Apps enabled hands back its raw result on
   * the shared `info` object, where `chatToolSeam` builds the view from it
   * (declared, or embedded in the result).
   *
   * @private
   */
  _toolContext(turn, parts, info) {
    return {
      // The caller of the turn (`chat`, `schedule`, `inference`): the tool
      // runner logs it and audits a refused call under it.
      origin: turn.caller,
      // The approval seam is the first seam of the turn.
      approval: 'seam',
      principal: turn.user,
      chatId: turn.chatId,
      appConfig: turn.app,
      language: turn.language,
      integrationScopes: turn.integrationScopes,
      integrationSearches: turn.integrationSearches,
      turnSkills: parts.turnSkills,
      // What the user switched on for the chat: a task the scheduling tools
      // propose from it starts with these tools and web search.
      chatToolSelection: turn.toolSelection,
      clientTimezone: turn.clientTimezone,
      chatStored: Boolean(turn.persist),
      pageReads: parts.pageReads,
      onMcpAppResult: result => {
        if (info) info.mcpAppResult = result;
      }
    };
  }

  /**
   * The turn's inputs of the loop that do not depend on how it runs.
   *
   * @private
   */
  _loopInputs(turn, start) {
    return {
      runId: turn.runId,
      chatId: turn.chatId,
      language: turn.language,
      messages: start.messages,
      tools: turn.loopTools,
      resume: start.resume,
      archiveRunIds: turn.archiveRunIds,
      // A stored chat keeps its compaction checkpoints (#3192); a temporary
      // (incognito) one keeps nothing.
      persistChat: Boolean(turn.persist) && turn.persist.temporary !== true,
      // A turn sent without earlier turns (`sendChatHistory: false`) gets
      // nothing of them from the checkpoints either: no digests, no recall.
      chatHistory: turn.historyIncluded !== false,
      budgets: turnBudgets(turn),
      signal: turn.controller.signal,
      timeoutMs: turn.timeoutMs,
      refs: {
        ...turn.refs,
        userId: turn.user?.id,
        // Who the chat is stored under, which can differ from the user's id
        // (pseudonymized identity mode): the checkpoints are filed under it.
        ...(turn.persist?.ownerId ? { chatOwnerId: turn.persist.ownerId } : {})
      }
    };
  }

  /**
   * The model part of the turn: on the run service, or — with the kill switch
   * off — on the agent loop directly.
   *
   * @private
   */
  async _runModel(turn, parts, start) {
    if (!turn.onRunService) return this._runOnLoop(turn, parts, start);
    return this._runOnService(turn, parts, start);
  }

  /**
   * The model part on the run service: a frozen run context, the seams from
   * the profile of who can answer, and every tool call checked against the
   * run's grant (`RunService.run`). A run the service refuses ends as a failed
   * turn, with the refusal audited.
   *
   * @private
   */
  async _runOnService(turn, parts, start) {
    const svc = this.svc;
    const context = turnContextOf(turn.spec, turn.user, turn.interactions);
    const spec = turnLoopSpec(
      {
        kind: 'turn',
        context,
        prep: turn.prep,
        appId: turn.app?.id ?? null,
        caller: turn.caller
      },
      this._loopInputs(turn, start)
    );
    const host = {
      kind: 'chat',
      interactions: turn.interactions,
      principal: turn.user,
      buildLogData: turn.log,
      interactionBindings: {
        approval: parts.approval,
        ...(turn.approvalGate ? { approvalGate: turn.approvalGate } : {}),
        ...(turn.taintRaise ? { taintRaise: turn.taintRaise } : {}),
        ...(turn.taintApproved ? { taintApproved: turn.taintApproved } : {}),
        question: parts.question,
        passthrough: { chatStored: Boolean(turn.persist), streaming: turn.streaming }
      },
      structuredOutput: parts.outputSeam,
      projectionSeams: () => parts.projection,
      seams: () => parts.trailing,
      meta: { stream: turn.stream },
      channel: parts.channel,
      // When the model is busy or down: which model may take over (#4516).
      failover: chatFailoverPlan(turn),
      toolContext: info => this._toolContext(turn, parts, info),
      completed: completedTurnResult,
      failed: ({ error }) => refusedRunResult(error)
    };
    return new RunService({ chatService: svc }).run(spec, host);
  }

  /**
   * The model part on the agent loop, with the seams the turn wired before it
   * moved onto the run service (the kill switch `platform.runs.chatOnRunService`
   * set to false).
   *
   * @private
   */
  async _runOnLoop(turn, parts, start) {
    const svc = this.svc;
    const { chatId, app, model, user, log } = turn;
    const gate =
      turn.approvalGate ||
      approvalSeam(
        chatApprovalOptions({
          chatId,
          app,
          platform: configCache.getPlatform?.() || null,
          headless: parts.approval.headless,
          grants: parts.approval.grants,
          chatGrants: parts.approval.chatGrants,
          approvedCall: parts.approval.approvedCall,
          buildLogData: log,
          logInteraction: svc.logInteraction,
          interactionService: svc.interactionService,
          runLog: svc.runLog
        })
      );
    const planGate = turn.approvalGate
      ? null
      : planApprovalFor({
          chatId,
          app,
          user,
          language: turn.language,
          approval: parts.approval,
          buildLogData: log,
          logInteraction: svc.logInteraction
        });
    const seams = [
      ...(planGate ? [planGate] : []),
      gate,
      ...parts.projection,
      questionSeam(
        chatQuestionOptions({
          chatId,
          appId: app?.id,
          buildLogData: log,
          logInteraction: svc.logInteraction,
          headless: turn.headless,
          ...parts.question
        })
      ),
      passthroughSeam(
        chatPassthroughOptions({
          chatId,
          chatStored: Boolean(turn.persist),
          user,
          app,
          integrationScopes: turn.integrationScopes,
          userFileData: turn.userFileData,
          streaming: turn.streaming,
          buildLogData: log,
          logInteraction: svc.logInteraction,
          toolRunner: svc.toolRunner,
          language: turn.language
        })
      ),
      imageLiftSeam,
      ...(parts.outputSeam ? [parts.outputSeam] : []),
      ...parts.trailing
    ];
    const inputs = this._loopInputs(turn, start);
    return svc.agentLoop.run({
      runId: inputs.runId,
      kind: 'chat',
      model,
      // When the model is busy or down: which model may take over (#4516).
      failover: chatFailoverPlan(turn),
      messages: inputs.messages,
      ...(inputs.resume ? { resume: inputs.resume } : {}),
      tools: inputs.tools,
      toolSearch: turn.toolSearch,
      toolExecution: 'server',
      policies: {
        budgets: inputs.budgets,
        // Chat tools have side effects — one call at a time, except the
        // trusted reads of a step when the feature is on (`chatToolPolicies`).
        tools: chatToolPolicies({ app, model, user }),
        context: chatContextPolicies(model)
      },
      summaryModel: chatCompactionModel({ model, user }),
      ...(inputs.archiveRunIds.length ? { archiveRunIds: inputs.archiveRunIds } : {}),
      ...(inputs.persistChat ? { persistChat: true } : {}),
      ...(inputs.chatHistory === false ? { chatHistory: false } : {}),
      options: {
        maxTokens: turn.maxTokens,
        responseFormat: turn.responseFormat,
        responseSchema: turn.responseSchema,
        ...turn.llmOptions
      },
      language: inputs.language,
      signal: inputs.signal,
      timeoutMs: inputs.timeoutMs,
      refs: inputs.refs,
      meta: { stream: turn.stream },
      seams,
      channel: parts.channel,
      executeTool: (call, { toolId, toolDef, args, info, signal, idempotencyKey }) =>
        svc.toolRunner.execute(call, {
          toolId,
          toolDef,
          args,
          signal,
          idempotencyKey,
          toolContext: this._toolContext(turn, parts, info)
        })
    });
  }

  /**
   * Keep what a paused or interrupted turn needs with the chat.
   *
   * Paused on a chat approval: keep what the continuation needs with the
   * chat, and only then show the card (`interaction/raised`), so even an
   * immediate answer finds it. One that could not be kept is cancelled
   * and never shown as answerable.
   *
   * The calls that stopped on a missing connection stay with the chat, so
   * the connect can run them once (#3752). Before the answer is stored:
   * a client that reopens the chat at once finds the record.
   * Not for a headless turn (the inference API, a scheduled run) nor a
   * temporary chat: nobody can come back to continue them.
   *
   * @private
   */
  async _keepPending(turn, result, parts, start) {
    const svc = this.svc;
    const { persist, approvalGate, chatId, runId, stream } = turn;
    if (approvalGate || !persist) return;
    const prior = turn.toolApproval?.resume?.basis || turn.connectResume?.basis;
    if (result.status === 'paused' && result.pendingInteraction?.kind === 'approval') {
      const stored = await svc._storePendingApproval({
        repository: persist.repository,
        chatId,
        runId,
        grants: turn.toolApproval?.grants || [],
        interaction: result.pendingInteraction,
        messages: result.messages,
        startMessage: start.startMessage,
        // What this turn found so far: the answer after the approval rests on it too.
        basis: carriedBasis({ prior, result })
      });
      if (stored) {
        // The approval is kept with the chat; the card is not shown yet.
        killPoint('approval-pause');
        stream.emit(SSE_V2_EVENTS.INTERACTION_RAISED, { interaction: result.pendingInteraction });
      } else {
        const notStored = {
          code: 'APPROVAL_NOT_STORED',
          message: 'The approval could not be kept with the chat; the call was not run.'
        };
        const source = result.pendingInteraction.source;
        stream.emit(SSE_V2_EVENTS.TOOL_COMPLETED, {
          step: result.pendingInteraction.step || 0,
          callId: String(source?.toolCallId || '0'),
          toolId: String(source?.toolId || 'tool'),
          name: String(source?.toolId || 'tool'),
          resultPreview: { error: true, ...notStored },
          error: notStored
        });
      }
    }
    const connectCalls = parts.collected.connectCalls;
    if (
      !turn.headless &&
      persist.temporary !== true &&
      result.status === 'completed' &&
      connectCalls.length > 0
    ) {
      await svc._storePendingConnect({
        repository: persist.repository,
        chatId,
        runId,
        user: turn.user,
        calls: connectCalls,
        messages: result.messages,
        startMessage: start.startMessage,
        continues: turn.connectResume?.answerRunIds || [],
        basis: carriedBasis({ prior, result })
      });
    }
  }

  /**
   * End the turn: project the result onto its terminal frames (held back), end
   * the ledger run, store the answer, then send the held frames, and schedule
   * the title.
   *
   * @private
   */
  async _closeTurn(turn, result, parts) {
    const svc = this.svc;
    const { persist, chatId, runId, model } = turn;
    // Stopped for a shutdown, and the job is put back for the next process:
    // no answer is stored and the run does not end; it continues there.
    if (turn.controller.signal.aborted && turn.releaseOnAbort?.()) return this._released(turn);
    const held = holdTerminalFrames(turn.stream);
    const prior = turn.toolApproval?.resume?.basis || turn.connectResume?.basis || null;
    const outcome = await this._finishTurn({
      result,
      outputId: turn.outputId,
      user: turn.user,
      runId,
      chatId,
      streaming: turn.streaming,
      stream: held.stream,
      buildLogData: turn.log,
      model,
      timeoutMs: turn.timeoutMs,
      getLocalizedError: turn.getLocalizedError,
      language: turn.language,
      channel: parts.channel,
      ...parts.collected,
      promptSources: turn.promptSources,
      knowledgeScope: turn.knowledgeScope,
      // What the turn this one continues had used (an approval paused it).
      priorBasis: prior,
      contextTracker: parts.contextTracker,
      resumedAfterRestart: turn.resumedAfterRestart || null,
      // Read when the turn ends: a failover happens while it runs.
      failoverOf: () => turn.failover || null,
      signal: turn.controller.signal,
      structured: parts.outputSeam
        ? {
            validate: turn.structuredOutput.validate,
            attempts: () => parts.outputSeam.attempts(),
            verdictFor: answer => parts.outputSeam.verdictFor(answer)
          }
        : null
    });
    // The ledger's terminal frame first, then the chat document.
    //
    // A client reopening a chat asks the document whether a turn is running
    // and, if it is, replays the run's ledger to catch up. Materializing
    // first opens a window between the answer being appended and the run
    // being released — `materializeAssistantTurn` takes the chat lock for
    // each separately — in which the document still says `running` and the
    // ledger holds no `run/ended`. A client reopening inside it attaches to
    // a run that is already over: nothing further arrives, so the placeholder
    // spins and the composer stays behind a Stop button until the user
    // presses it. Ending the ledger first means the replay always carries the
    // terminal frame, and the reattach settles instead of latching.
    //
    // The reverse window — a released document while the ledger has not
    // ended — costs nothing: a document that is not `running` is never
    // reattached to in the first place.
    //
    // A turn that runs as a job checks its hold first (`run/jobs/fencing.js`):
    // a holder that was taken over still ends its journal (a late record) but
    // leaves the run's summary to the new holder (`RunLog.append`). Its end
    // carries the answer as the chat stores it: the record an answer claim
    // names, so every writer of the answer stores the same content
    // (`chatAnswerClaim.js`).
    const hold = currentHold();
    if (hold) await hold.check('runEnd').catch(() => {});
    svc._endLedgerRun(runId, {
      status: outcome.status,
      finishReason: outcome.finishReason,
      ...(hold && outcome.status === 'completed' && typeof outcome.content === 'string'
        ? {
            answer: answerRecordOf(
              result?.tainted === true ? { ...outcome, tainted: true } : outcome
            )
          }
        : {}),
      // A continued run's end counts what it used before the pause too.
      usage: turn.carriedUsage ? addUsage(turn.carriedUsage, outcome.usage) : outcome.usage,
      error: outcome.errorInfo || outcome.error || undefined,
      knowledgeSources: outcome.knowledgeSources,
      answerBasis: outcome.answerBasis,
      limitReachedIn: outcome.limitReachedIn,
      provenance: outcome.provenance,
      cause: outcome.abortCause,
      // Another model answered: a replay of the ledger names it, as the live end did.
      ...(turn.failover?.model
        ? { model: turn.failover.model, failover: publicFailover(turn.failover) }
        : {}),
      startedAt: turn.startedAt
    });
    // The single choke point: every terminal shape `_finishTurn` produces —
    // normal, aborted, error, passthrough answer, malformed response —
    // passes through here with the same summary.
    //
    // The answer is stored BEFORE the client is told the turn is over. A
    // client that has seen `run/ended` re-reads the stored chat (a reattached
    // turn does at once, `useAppChat`'s `rereadStoredChat`; a user reloads):
    // told first, it can read the chat in the window before the append and
    // replace the answer on screen with a transcript that lacks it. The
    // stored activity does not need the frame: the materializer settles a
    // run that is still open in its recording (`runActivity.js`).
    try {
      if (persist) {
        const clientConnected = clientConnectedOf(persist, chatId);
        const stored = await materializeAssistantTurn({
          repository: persist.repository,
          chatId,
          runId,
          summary: result?.tainted === true ? { ...outcome, tainted: true } : outcome,
          clientConnected,
          message: answerFields(turn, persist.assistant),
          runLog: svc.runLog,
          // The person (the chat's owner can be a pseudonym of them).
          personId: turn.user?.id,
          takeLeftover: turn.leftover.takerFor(outcome.status, outcome.abortCause?.kind)
        });
        // Only an answer that is in the chat is worth telling about.
        if (stored) notifyAwayTurn(turn, outcome, clientConnected);
      }
    } finally {
      held.flush();
    }
    // A named chat is easier to find again. After the answer is stored and
    // not awaited: the title never delays the turn, and it works the same
    // when the client has long gone, because the user is a closure value.
    if (persist && outcome.status === 'completed' && !outcome.error) {
      scheduleChatTitle({
        repository: persist.repository,
        chatId,
        user: turn.user,
        chatModel: model,
        appId: turn.app?.id,
        language: turn.language,
        firstAnswerOnly: true,
        // The level the turn was cleared for, routed or picked by hand.
        contentLevel: turn.routing?.level ?? turn.clearanceLevel ?? null
      });
    }
    // A leftover the caller starts as the next turn (`chatTurnStart.js`).
    const next = await turn.leftover.finish(persist ? 'superseded' : 'run_ended');
    if (next) outcome.leftover = next;
    return outcome;
  }

  /**
   * A turn stopped for a shutdown whose job is put back: what it streamed of
   * the step it was in is dropped by the client when the run continues
   * (`run/resumed`), its journal stays open, and nothing is stored.
   *
   * @private
   */
  _released(turn) {
    turn.released = true;
    discardRunActivity(turn.runId);
    logger.info('Chat turn put back for the next server process', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId: turn.runId
    });
    return {
      runId: turn.runId,
      status: 'released',
      released: true,
      content: '',
      finishReason: 'released',
      knowledgeSources: []
    };
  }

  /**
   * Where a run continued after a restart stands (`services/run/jobs/resume.js`):
   * the ledger run is taken over here (`run/resumed` with the attempt), and the
   * transcript and the calls of the model's last answer are read from its
   * journal. A run whose journal ended, whose transcript cannot be rebuilt
   * unchanged, or whose last answer has a call that may have changed
   * something without a result, ends here with the reason; nothing runs.
   *
   * @private
   * @returns {Promise<Object|null>} The turn's result when it ends here
   */
  async _planRestart(turn) {
    const svc = this.svc;
    const { attempt, reason = 'pickup', fileScopes = [] } = turn.restartResume;
    const adopted =
      typeof svc.runLog.resumeAfterRestart === 'function'
        ? await svc.runLog.resumeAfterRestart(turn.runId, { attempt, reason })
        : null;
    // No journal of it: it had not started; it runs from its question.
    if (!adopted) {
      turn.resumePlan = { kind: 'fresh' };
      return null;
    }
    // What the run did before the restart: stored with its answer.
    turn.resumeEvents = adopted.events;
    if (adopted.ended) {
      // The journal ended with an answer the chat does not hold yet (its
      // holder stopped, or was taken over, before it stored it): nothing is
      // left to ask the model, the answer is stored (`chatAnswerClaim.js`).
      const answer = finalAnswerRecord(adopted.events);
      if (answer) {
        // The end a goal left the run with lived in the memory of the holder
        // that stopped: the stored answer keeps it from the journal.
        restoreGoalEnd(turn.runId, adopted.events);
        return this._resumeAnswered(turn, answer);
      }
      return this._resumeStopped(turn, { code: 'INTERRUPTED' }, { ledger: false });
    }
    turn.resumeJournaled = true;
    const plan = await planResume({
      events: adopted.events,
      files: chatFileLookup({
        scopes: [{ type: 'chat', id: turn.chatId }, ...fileScopes]
      }),
      toolOf: name =>
        matchTool(name, turn.loopTools) || matchTool(name, turn.toolSearch?.deferred || []),
      readSpill: ref => svc.runLog.readSpill(turn.runId, ref)
    });
    turn.resumePlan = plan;
    if (plan.kind === 'stop' || plan.kind === 'ended') {
      return this._resumeStopped(turn, plan, { ledger: true });
    }
    return null;
  }

  /**
   * Where "Run again" starts (`services/run/jobs/resume.js`, `planRunAgain`):
   * the transcript of the run that stopped, read from its journal and checked,
   * with the call whose outcome is unknown under a new id. The new run offers
   * its own tools, so the call is judged and approved as this run offers it.
   * A plan that cannot be made refuses the turn with its code; nothing runs
   * and nothing is stored.
   *
   * @private
   * @returns {Promise<Object|null>} The turn's result when it ends here
   */
  async _planRunAgain(turn) {
    const svc = this.svc;
    const { runId, callId, fileScopes = [] } = turn.runAgain;
    const events = await svc.runLog.readEvents(runId);
    const plan = await planRunAgain({
      events,
      files: chatFileLookup({
        scopes: [{ type: 'chat', id: turn.chatId }, ...fileScopes]
      }),
      toolOf: name =>
        matchTool(name, turn.loopTools) || matchTool(name, turn.toolSearch?.deferred || []),
      readSpill: ref => svc.runLog.readSpill(runId, ref),
      callId,
      newCallId: newRerunCallId()
    });
    if (plan.kind !== 'continue') {
      const code = plan.code || RUN_AGAIN_CODES.NOT_PENDING;
      logger.warn('A run could not be run again', {
        component: COMPONENT,
        chatId: turn.chatId,
        runId: turn.runId,
        code
      });
      return refusedTurn(turn.runId, {
        status: 409,
        code: 'RUN_AGAIN_NOT_AVAILABLE',
        message: RUN_AGAIN_REFUSALS[code] || describeEndState(code),
        details: { reason: code }
      });
    }
    turn.runAgain = { ...turn.runAgain, call: plan.call };
    turn.resumePlan = {
      kind: 'continue',
      messages: plan.messages,
      pendingCalls: plan.pendingCalls
    };
    logger.info('A call whose outcome was unknown runs again', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId: turn.runId,
      of: runId,
      toolId: plan.call.toolId
    });
    return null;
  }

  /**
   * The event that woke the chat enters the transcript (#3785): the model
   * finds, after the chat so far, a call of {@link WAKE_TOOL_NAME} and its
   * result, the event's text inside the run's data frame
   * (`assemble/dataFrame.js`). The text is never a message of the person:
   * the follow-up's prompt was written by a model, maybe in a tainted run.
   *
   * @private
   * @returns {Object|null} the summary of a turn that ends here (the event
   *   cannot enter), or null
   */
  _tellWake(turn) {
    const { wake } = turn;
    const context = isRunContext(turn.spec?.context) ? turn.spec.context : null;
    if (!context || context.origin === 'person') {
      return refusedTurn(turn.runId, {
        code: 'WAKE_CONTEXT_MISSING',
        message: 'A woken turn runs in the context of the event that woke it.'
      });
    }
    const messages = [];
    try {
      // Reports that arrived together wake the chat once: each enters as a
      // block of its own, oldest first.
      for (const event of [wake, ...(Array.isArray(wake.more) ? wake.more : [])]) {
        const envelope = createEnvelope({
          type: event.type,
          origin: event.origin,
          chatId: turn.chatId,
          by: event.by || null,
          generation: event.generation,
          taint: event.taint === true || wake.taint === true,
          id: event.eventId,
          createdAt: event.createdAt,
          payload: { text: event.text, fields: event.fields || {} }
        });
        const callId = wakeCallIdOf(event.eventId);
        messages.push(
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: callId,
                type: 'function',
                function: { name: WAKE_TOOL_NAME, arguments: '{}' }
              }
            ]
          },
          ...messagesOf(envelope, { run: context, toolCallId: callId, toolName: WAKE_TOOL_NAME })
        );
      }
    } catch (error) {
      logger.warn('The event that woke a chat could not enter its run', {
        component: COMPONENT,
        chatId: turn.chatId,
        runId: turn.runId,
        error: error.code || error.message
      });
      return refusedTurn(turn.runId, {
        code: 'WAKE_INVALID',
        message: 'The event that woke the chat cannot be read.'
      });
    }
    if (!Array.isArray(turn.llmMessages)) turn.llmMessages = [];
    turn.llmMessages.push(...messages);
    return null;
  }

  /**
   * The person wrote a message in a chat whose previous answer stopped at a
   * call whose outcome is unknown (`needsAttention.js`, `afterAttentionOf`).
   * The model gets that call, as the run recorded it, and a tool result that
   * says the outcome is unknown, right before the new message; nothing is
   * repeated. The choice the answer waited for is resolved as `continued`,
   * so the card no longer offers "Run again" on a transcript that went on.
   *
   * A call that a "Run again" repeated already is not told again (its new
   * answer is in the history). The journal of the run is read for the call's
   * name and arguments; without it the model gets the same in words.
   *
   * @private
   * @returns {Promise<void>}
   */
  async _tellUnknownOutcome(turn) {
    const svc = this.svc;
    const { runId, needs } = turn.afterAttention;
    const summaries = svc.runSummaries || getRunSummaryRepository();
    let attention = null;
    try {
      attention = (await summaries.get(runId))?.attention ?? null;
    } catch (error) {
      logger.warn('The summary of a run that stopped could not be read', {
        component: COMPONENT,
        chatId: turn.chatId,
        runId,
        error: error.message
      });
    }
    if (attention?.resolution === ATTENTION_RESOLUTIONS.RERUN) return;
    const events = await Promise.resolve(svc.runLog.readEvents?.(runId) ?? []).catch(() => []);
    const told = unknownOutcomeMessages({
      events,
      needs,
      toolOf: name => matchTool(name, turn.loopTools)
    });
    insertBeforeQuestion(turn.llmMessages, told);
    if (!attention || attention.resolution) return;
    try {
      await summaries.changeAttention(runId, current =>
        current && !current.resolution
          ? {
              ...current,
              resolution: ATTENTION_RESOLUTIONS.CONTINUED,
              resolvedAt: new Date().toISOString()
            }
          : undefined
      );
    } catch (error) {
      logger.warn('A message after a run that needs attention was not noted on the run', {
        component: COMPONENT,
        chatId: turn.chatId,
        runId,
        error: error.message
      });
    }
  }

  /**
   * A run that cannot continue after a restart: its journal ends with the
   * reason, and the turn ends as refused with it (the job's host stores the
   * answer that says so).
   *
   * @private
   */
  async _resumeStopped(turn, plan, { ledger }) {
    const code = plan.code || 'INTERRUPTED';
    const message = describeEndState(code);
    logger.warn('A run could not continue after a restart', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId: turn.runId,
      code
    });
    const needs = Array.isArray(plan.needs) && plan.needs.length > 0 ? plan.needs : null;
    if (plan.call) {
      auditAgentToolCall({
        run: isRunContext(turn.spec?.context) ? turn.spec.context : null,
        refs: turn.refs,
        runId: turn.runId,
        toolDef: (turn.loopTools || []).find(tool => tool?.id === plan.call.toolId) || null,
        toolId: plan.call.toolId,
        result: 'unknown'
      });
    }
    if (ledger) {
      this.svc._endLedgerRun(turn.runId, {
        status: 'error',
        finishReason: 'error',
        error: { code, message },
        // A call whose outcome is unknown: the run needs its owner, who may
        // run it again or leave it as is (`services/run/needsAttention.js`).
        ...(needs ? { attention: { code, needs } } : {}),
        startedAt: turn.startedAt
      });
    }
    // The question was stored by the attempt before: it gets the answer that
    // says why the run did not go on, and the chat is released.
    if (turn.persist?.repository && turn.chatId) {
      try {
        await settleAssistantTurn({
          repository: turn.persist.repository,
          chatId: turn.chatId,
          runId: turn.runId,
          // The chat names a plain interruption as every interrupted answer.
          summary: {
            status: 'error',
            content: '',
            errorInfo: {
              code: code === 'INTERRUPTED' ? 'RUN_INTERRUPTED' : code,
              message,
              // The answer says what the run needs (ids only): the chat draws the
              // card for it from the run (`GET /api/runs/{runId}`).
              ...(needs ? { needs } : {})
            },
            // The calls made before the restart (the one whose outcome is not
            // known among them): nothing recorded this turn in this process.
            activity: activityOfLedger(turn.runId, turn.resumeEvents) || undefined
          },
          clientConnected: hasChatClient(turn.chatId),
          onlyIfUnanswered: true,
          runLog: this.svc.runLog
        });
      } catch (error) {
        logger.warn('The answer of a run that could not continue was not stored', {
          component: COMPONENT,
          chatId: turn.chatId,
          runId: turn.runId,
          error: error.message
        });
      }
    }
    return refusedTurn(turn.runId, {
      code,
      message,
      ...(Array.isArray(plan.needs) ? { needs: plan.needs } : {})
    });
  }

  /**
   * A run continued after a restart or a takeover whose journal ended with an
   * answer: that answer is stored (the content of the record the answer claim
   * names, `chatAnswerClaim.js`) and the turn ends as completed. Nothing runs.
   *
   * @private
   */
  async _resumeAnswered(turn, record) {
    logger.info('A run continued after its answer was recorded; the answer is stored', {
      component: COMPONENT,
      chatId: turn.chatId,
      runId: turn.runId
    });
    // Its text, sources and provenance, as the holder that wrote it stored them.
    const summary = summaryOfAnswer(record);
    if (turn.persist?.repository && turn.chatId) {
      await settleAssistantTurn({
        repository: turn.persist.repository,
        chatId: turn.chatId,
        runId: turn.runId,
        summary,
        message: answerFields(turn),
        clientConnected: hasChatClient(turn.chatId),
        onlyIfUnanswered: true,
        runLog: this.svc.runLog,
        personId: turn.user?.id
      });
    }
    return { runId: turn.runId, ...summary };
  }

  /**
   * The bug path: the loop never throws for model or tool failures.
   *
   * @private
   */
  async _crashed(turn, error) {
    const svc = this.svc;
    const { persist, chatId, runId, stream } = turn;
    logger.error('Chat turn crashed', { component: COMPONENT, chatId, runId, error });
    // Ledger first here too, for the reason above; `stream/error` and
    // `run/ended` after the chat is settled, as on the ordinary path.
    svc._endLedgerRun(runId, {
      status: 'error',
      finishReason: 'error',
      error,
      usage: turn.carriedUsage,
      startedAt: turn.startedAt
    });
    const internal = { code: 'INTERNAL_ERROR', message: error.message || 'Internal error' };
    // `_finishTurn` never ran, so nothing else releases the chat: without
    // this it stays `running` with a live `activeRunId` forever.
    // Whether this process still holds the run could not be read
    // (`HolderUnknownError`): nothing is stored on an unknown hold. The chat
    // stays the run's; the holder that continues it, or its resume, stores
    // the answer the journal holds (`_resumeAnswered`) or ends it.
    const holderUnknown = error?.code === HOLDER_UNKNOWN;
    try {
      if (persist && !holderUnknown) {
        await materializeAssistantTurn({
          repository: persist.repository,
          chatId,
          runId,
          summary: {
            status: 'error',
            content: '',
            finishReason: 'error',
            errorInfo: internal
          },
          clientConnected: clientConnectedOf(persist, chatId),
          runLog: svc.runLog,
          personId: turn.user?.id,
          takeLeftover: turn.leftover.takerFor('error')
        });
      }
    } finally {
      stream.emit(SSE_V2_EVENTS.STREAM_ERROR, internal);
      stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
        status: 'error',
        finishReason: 'error',
        error: internal
      });
    }
  }

  /**
   * Project the loop result onto the terminal frames (`stream/error`,
   * `run/paused`, `run/ended`) and the interaction log.
   * @private
   */
  async _finishTurn(params) {
    const finish = this._finishContext(params);
    const { result } = params;
    if (result.status === 'aborted') return this._finishAborted(finish, params);
    if (result.status === 'error') return this._finishError(finish, params);
    if (result.status === 'paused') return this._finishPaused(finish, params);
    if (result.finishReason === 'tool_passthrough_complete') {
      return this._finishPassthrough(finish, params);
    }
    // Degenerate completion: a failure finish reason (e.g. Gemini's
    // MALFORMED_FUNCTION_CALL) with no answer output would reach the client as
    // a clean end with an empty bubble — surface an error instead.
    if (!finish.producedOutput && isFailureFinishReason(result.finishReason)) {
      return this._finishMalformed(finish, params);
    }
    return this._finishCompleted(finish, params);
  }

  /**
   * What every terminal branch of `_finishTurn` shares: the summary, the end
   * frame, the provenance, the basis and the settled scope.
   *
   * @private
   */
  _finishContext({
    result,
    outputId,
    user = null,
    runId,
    stream,
    model,
    getLocalizedError,
    language,
    channel,
    mcpAppViews = [],
    authPrompts = [],
    scheduledTaskProposals = [],
    generatedFiles = [],
    generatedImages = [],
    knowledgeScope = null,
    priorBasis = null,
    contextTracker = null,
    resumedAfterRestart = null,
    failoverOf = () => null
  }) {
    const svc = this.svc;
    // A continuation after an approval starts a new loop run: what the turn used
    // before it paused is added, so the answer's basis is the whole turn's.
    const loopSources = [
      ...new Set([...(priorBasis?.knowledgeSources || []), ...(result.knowledgeSources || [])])
    ];
    const integrations = [
      ...new Set([...(priorBasis?.integrations || []), ...(result.integrations || [])])
    ];
    const content = result.content || '';
    const usage = wireUsage(result.usage);
    const summary = {
      runId,
      status: result.status,
      content,
      finishReason: result.finishReason,
      usage: result.usage,
      messages: result.messages,
      // On the summary rather than only on the stream: a generated image is
      // part of what the turn produced, and the materializer stores it beside
      // the transcript so reopening the chat still shows it. Every terminal
      // branch below spreads this object, so an aborted turn keeps the
      // pictures it had already emitted.
      images: [...(result.images || []), ...generatedImages],
      // Same reasoning for MCP App views: part of the answer, restored on reopen.
      mcpApps: mcpAppViews,
      integrationAuthRequired: authPrompts,
      scheduledTaskProposals,
      generatedFiles,
      // Everything the turn found — web pages, documents, records — and the
      // passages they back, which the sources panel draws again on reopen.
      sources: result.sources || null,
      // Continued after a server restart: the marker the answer keeps.
      ...(resumedAfterRestart ? { resumedAfterRestart } : {})
      // `knowledgeSources` is set by the branches that name the answer's
      // sources on `run/ended` — the ledger records the summary's list, so it
      // must be exactly what the stream reported.
    };
    // The window as the turn left it (tool results included), sent with the
    // end of the run and stored with the answer, so a reopened chat shows it.
    // What the next turn sends: the prompt this turn started from plus its
    // answer. Tool calls and results are not replayed (later prompts are built
    // from the stored messages), so they are in the live frames only.
    const context = contextTracker?.replay(content) || contextTracker?.last() || undefined;
    if (context) summary.context = context;
    return {
      loopSources,
      content,
      summary,
      emit: (type, data) => stream.emit(type, data),
      translate: async (key, params) => {
        if (typeof getLocalizedError !== 'function') return null;
        try {
          return await getLocalizedError(key, params || {}, language);
        } catch {
          return null;
        }
      },
      // `runTurn` passes a stream that holds the terminal frames back until the
      // answer is stored, so the client is told the turn is over only then.
      endRun: data => {
        // Another model answered: the end of the run names it and why (#4516).
        const failover = failoverOf();
        stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
          ...(usage ? { usage } : {}),
          ...(context ? { context } : {}),
          ...(failover ? { model: failover.model, failover: publicFailover(failover) } : {}),
          ...data
        });
      },
      // The provenance object of the answer (EU AI Act Art. 50(2)): hashed from
      // the text the caller receives, so it runs after structured-output
      // validation and before citation markers. A store failure never fails the
      // turn. Set on the summary so every terminal branch below carries it onto
      // the stored message, and on `run/ended` so a ledger replay keeps it.
      attachProvenance: async () => {
        // After a failover the record names the model that wrote the text.
        const writer = answeringModel(model, failoverOf());
        const provenance = await recordTextOutput({
          outputId,
          text: summary.content,
          finalText: result.answerText,
          model: { id: writer?.id },
          modelConfig: writer,
          marking: result.marking?.text,
          user
        });
        if (provenance) summary.provenance = provenance;
        return provenance;
      },
      provenanceOf: () => (summary.provenance ? { provenance: summary.provenance } : {}),
      // What the answer is based on, from the sources the turn used and the
      // connected systems that informed it: the kinds the footer's chip shows.
      answerBasisFor: (sources, { byModel = true } = {}) => {
        const basis = answerBasisOf({ knowledgeSources: sources, integrations, byModel });
        // Counted once per answer: how many kinds it names, and whether the sources
        // name an origin the basis leaves out.
        recordAnswerOriginMetrics(basis, result?.sources);
        return basis;
      },
      // The knowledge scope is reported when the turn starts, with what went into
      // the prompt. A project a search of the turn then returned contributed too:
      // said again, with that settled, just before the turn ends.
      reportSettledScope: () => {
        const settled = settleKnowledgeScope(
          knowledgeScope,
          result.sources,
          priorBasis?.projectsRead
        );
        if (!settled || settled === knowledgeScope) return;
        stream.emit(SSE_V2_EVENTS.KNOWLEDGE_SCOPE, settled);
        svc.runLog.append(runId, RUN_LOG_EVENTS.KNOWLEDGE_SCOPE, settled);
      },
      // Whether the turn wrote any answer — text or a picture — the user sees.
      producedOutput: channel
        ? channel.state.answerOutput
        : content.length > 0 || (result.images?.length ?? 0) > 0,
      // Set by `_checkStructuredOutput` on a valid answer.
      structuredOutput: undefined
    };
  }

  /**
   * Stop button, client disconnect or a superseding turn: no error bubble.
   *
   * @private
   */
  async _finishAborted(finish, { buildLogData, streaming, model, promptSources = [], signal }) {
    const svc = this.svc;
    await svc.telemetry.recordChatCallEnd({
      baseLog: buildLogData(streaming),
      model,
      outcome: 'aborted'
    });
    // A stopped turn keeps what it had already written, and that answer is
    // based on what the turn used until then. One that wrote nothing has no
    // answer to name a source for.
    const knowledgeSources = finish.producedOutput
      ? svc.resolveAnswerSources(finish.loopSources, promptSources)
      : undefined;
    const answerBasis = knowledgeSources ? finish.answerBasisFor(knowledgeSources) : undefined;
    // Who stopped it: the reason the turn's controller was aborted with.
    const cause = causeOfSignal(signal);
    // What was generated and shown is recorded; no text, no record.
    await finish.attachProvenance();
    if (answerBasis) finish.reportSettledScope();
    finish.endRun({
      status: 'aborted',
      finishReason: 'connection_closed',
      cause,
      ...(knowledgeSources ? { knowledgeSources } : {}),
      ...(answerBasis ? { answerBasis } : {}),
      ...finish.provenanceOf()
    });
    return {
      ...finish.summary,
      status: 'aborted',
      finishReason: 'connection_closed',
      abortCause: cause,
      ...(knowledgeSources ? { knowledgeSources } : {}),
      ...(answerBasis ? { answerBasis } : {})
    };
  }

  /**
   * A failed model call or tool round.
   *
   * @private
   */
  async _finishError(
    finish,
    {
      result,
      user,
      chatId,
      runId,
      model,
      language,
      getLocalizedError,
      timeoutMs,
      buildLogData,
      streaming
    }
  ) {
    const svc = this.svc;
    const err = result.error;
    const errorInfo = await describeChatError(err, {
      model,
      language,
      getLocalizedError,
      timeoutMs,
      // Only a rejected call raises the question whether a key was sent at all.
      keyless:
        err?.code === LLM_ERROR_CODES.AUTH_FAILED &&
        !!model &&
        inspectModelApiKey(model, { quiet: true }).state === 'keyless',
      // The host and the socket code name internals: for an administrator only.
      revealEndpoint: isAdmin(user)
    });
    await svc.telemetry.recordChatCallEnd({
      baseLog: buildLogData(streaming),
      model,
      outcome: 'error',
      error: err
    });
    logger.error('Chat turn failed', {
      component: COMPONENT,
      chatId,
      runId,
      modelId: model?.id,
      provider: model?.provider,
      // No err.message: it can carry the provider's raw error text.
      code: errorInfo.code
    });
    if (errorInfo.isContextWindowError) {
      logger.warn('Context window exceeded', {
        component: COMPONENT,
        chatId,
        modelId: model?.id,
        contextWindow: model?.contextWindow
      });
    }
    await svc.logInteraction(
      'chat_error',
      buildLogData(streaming, {
        responseType: 'error',
        error: {
          message: errorInfo.logMessage,
          code: errorInfo.code,
          details: errorInfo.logDetails,
          isContextWindowError: errorInfo.isContextWindowError
        },
        response: finish.content
      })
    );
    // The cause of a failed model call (`failureCause`, `upstreamStatus`, and for an
    // administrator `host` / `errorCode`), on both frames: `run/ended.error`
    // replaces what `stream/error` set on the run.
    const failure = errorInfo.failure || {};
    // A message a content guardrail refused: say which guardrail and what it
    // found (kinds, never the text) before the error frame.
    if (err?.code === LLM_ERROR_CODES.GUARDRAIL_BLOCKED && err.details?.notice?.kind) {
      finish.emit(SSE_V2_EVENTS.GUARDRAIL_NOTICE, err.details.notice);
    }
    finish.emit(SSE_V2_EVENTS.STREAM_ERROR, {
      code: String(errorInfo.code || 'ERROR'),
      message: errorInfo.message,
      ...(errorInfo.details !== undefined ? { details: errorInfo.details } : {}),
      retryable: false,
      isContextWindowError: !!errorInfo.isContextWindowError,
      ...failure
    });
    finish.endRun({
      status: 'error',
      finishReason: 'error',
      error: { code: String(errorInfo.code || 'ERROR'), message: errorInfo.message, ...failure }
    });
    return { ...finish.summary, status: 'error', finishReason: 'error', error: err, errorInfo };
  }

  /**
   * The turn pauses for the user's answer: the question or approval seam
   * already sent `interaction/raised`; no badge.
   *
   * @private
   */
  _finishPaused(finish, { result }) {
    const pendingInteraction = result.pendingInteraction;
    finish.emit(SSE_V2_EVENTS.RUN_PAUSED, {
      reason: 'interaction',
      ...(pendingInteraction?.id ? { interactionId: String(pendingInteraction.id) } : {})
    });
    return {
      ...finish.summary,
      finishReason: result.finishReason === 'approval' ? 'approval' : 'clarification',
      pendingInteraction
    };
  }

  /**
   * The output contract, checked on the answer the run ended with. A
   * passthrough answer never went through the seam, so this is its only
   * check; a model answer the seam already judged keeps that verdict (a
   * second run of the time-bounded pattern checks could disagree), and one
   * it never saw is checked here. Either way it is the answer alone that is
   * checked — the final step's text, or the passthrough tool's output — not
   * prose written before a tool call. Returns the terminal summary of a
   * failed check, or null.
   *
   * @private
   */
  async _checkStructuredOutput(
    finish,
    { result, structured, chatId, runId, model, buildLogData, streaming },
    { passthrough = false } = {}
  ) {
    if (!structured) return null;
    const { content } = finish;
    let answer = content;
    if (passthrough && typeof result.terminate?.content === 'string') {
      answer = result.terminate.content;
    } else if (typeof result.answerText === 'string') {
      answer = result.answerText;
    }
    let verdict = passthrough ? null : structured.verdictFor?.(answer) || null;
    if (!verdict) {
      try {
        verdict = structured.validate(answer);
      } catch (error) {
        verdict = { valid: false, errors: [{ path: '', message: error.message }] };
      }
    }
    const attempts = Math.max(1, structured.attempts?.() || 0);
    if (verdict.valid) {
      finish.structuredOutput = { valid: true, value: verdict.value, attempts };
      // What the caller and the stored history get is the validated JSON,
      // without the fences or prose a model may have wrapped it in.
      if (typeof verdict.text === 'string') finish.summary.content = verdict.text;
      return null;
    }
    const errors = Array.isArray(verdict.errors) ? verdict.errors : [];
    const message =
      (await finish.translate('outputValidationFailed')) ||
      `The answer did not match the output schema after ${attempts} attempt${
        attempts === 1 ? '' : 's'
      }.`;
    logger.warn('Structured output failed validation', {
      component: COMPONENT,
      chatId,
      runId,
      modelId: model?.id,
      attempts,
      errorCount: errors.length
    });
    await this.svc.logInteraction(
      'chat_error',
      buildLogData(streaming, {
        responseType: 'error',
        error: { message, code: 'OUTPUT_VALIDATION_FAILED', details: errors },
        response: content
      })
    );
    finish.emit(SSE_V2_EVENTS.STREAM_ERROR, {
      code: 'OUTPUT_VALIDATION_FAILED',
      message,
      details: errors,
      retryable: true
    });
    finish.endRun({
      status: 'error',
      finishReason: 'error',
      error: { code: 'OUTPUT_VALIDATION_FAILED', message }
    });
    return {
      ...finish.summary,
      status: 'error',
      finishReason: 'error',
      errorInfo: { message, code: 'OUTPUT_VALIDATION_FAILED', details: errors },
      structuredOutput: { valid: false, errors, attempts }
    };
  }

  /**
   * A passthrough tool's output is the answer.
   *
   * @private
   */
  async _finishPassthrough(finish, params) {
    const svc = this.svc;
    const { result, buildLogData, streaming, promptSources = [] } = params;
    const rejected = await this._checkStructuredOutput(finish, params, { passthrough: true });
    if (rejected) return rejected;
    const toolName = result.terminate?.toolName;
    await svc.logInteraction(
      'chat_response',
      buildLogData(streaming, {
        responseType: 'success',
        response: finish.content.substring(0, 1000),
        source: 'passthrough_tool',
        toolName
      })
    );
    const knowledgeSources = svc.resolveAnswerSources(finish.loopSources, promptSources, {
      byModel: false
    });
    // The tool's output has a basis only when it used something.
    const passthroughBasis = finish.answerBasisFor(knowledgeSources, { byModel: false });
    const answerBasis = passthroughBasis.length > 0 ? passthroughBasis : undefined;
    // A passthrough answer is tool output, but the user sees it as the AI
    // app's answer, so it is recorded with the turn's model.
    await finish.attachProvenance();
    finish.reportSettledScope();
    finish.endRun({
      status: 'completed',
      finishReason: 'tool_passthrough_complete',
      ...(toolName ? { toolName: String(toolName) } : {}),
      knowledgeSources,
      ...(answerBasis ? { answerBasis } : {}),
      ...finish.provenanceOf()
    });
    return {
      ...finish.summary,
      status: 'completed',
      toolName,
      knowledgeSources,
      ...(answerBasis ? { answerBasis } : {}),
      ...(finish.structuredOutput ? { structuredOutput: finish.structuredOutput } : {})
    };
  }

  /**
   * A failure finish reason with no answer output.
   *
   * @private
   */
  async _finishMalformed(finish, { result, chatId, runId, model, buildLogData, streaming }) {
    const message =
      (await finish.translate('malformedModelResponse')) ||
      'The model returned a malformed response. Please try again.';
    logger.warn('Model completed with failure finish reason and no output', {
      component: COMPONENT,
      chatId,
      runId,
      provider: model?.provider,
      modelId: model?.id,
      finishReason: result.finishReason
    });
    await this.svc.logInteraction(
      'chat_error',
      buildLogData(streaming, {
        responseType: 'error',
        error: {
          message,
          code: 'MALFORMED_RESPONSE',
          details: { finishReason: result.finishReason }
        },
        response: finish.content
      })
    );
    finish.emit(SSE_V2_EVENTS.STREAM_ERROR, {
      code: 'MALFORMED_RESPONSE',
      message,
      details: { finishReason: result.finishReason },
      retryable: true
    });
    finish.endRun({
      status: 'error',
      finishReason: 'error',
      error: { code: 'MALFORMED_RESPONSE', message }
    });
    return {
      ...finish.summary,
      status: 'error',
      finishReason: 'error',
      errorInfo: { message, code: 'MALFORMED_RESPONSE' }
    };
  }

  /**
   * The model's answer.
   *
   * @private
   */
  async _finishCompleted(finish, params) {
    const svc = this.svc;
    const { result, buildLogData, streaming, promptSources = [] } = params;
    const rejected = await this._checkStructuredOutput(finish, params);
    if (rejected) return rejected;
    const finishReason = result.finishReason || 'stop';
    const knowledgeSources = svc.resolveAnswerSources(finish.loopSources, promptSources);
    const answerBasis = finish.answerBasisFor(knowledgeSources);
    // Hit the output limit: thinking it all away reads differently from an
    // answer cut off mid-sentence (see outputLimit.js).
    const limitReached = limitReachedIn({
      finishReason,
      answerText: result.answerText,
      stepUsage: result.stepUsage
    });
    if (limitReached) finish.summary.limitReachedIn = limitReached;
    await finish.attachProvenance();
    finish.reportSettledScope();
    finish.endRun({
      status: result.status || 'completed',
      finishReason,
      ...(limitReached ? { limitReachedIn: limitReached } : {}),
      knowledgeSources,
      answerBasis,
      ...finish.provenanceOf()
    });
    await svc.logInteraction(
      'chat_response',
      buildLogData(streaming, {
        responseType: 'success',
        response: finish.summary.content.substring(0, 1000)
      })
    );
    return {
      ...finish.summary,
      finishReason,
      knowledgeSources,
      answerBasis,
      ...(finish.structuredOutput ? { structuredOutput: finish.structuredOutput } : {})
    };
  }
}

export default ChatHost;
