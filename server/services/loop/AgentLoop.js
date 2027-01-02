// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * AgentLoop — the ONE tool loop.
 *
 * One invocation is one *segment*: the model works until it produces a final
 * answer, raises an interaction, exhausts its budget, or is aborted. Every
 * provider call goes through `LLMClient`; every cross-cutting behaviour is a
 * seam registration (`use()`), never a second loop:
 *
 *   built in   run-level token budget with graceful wrap-up, round cap, tool
 *              circuit breakers (rate limit / consecutive failures), proactive
 *              and reactive context compaction, abort awareness, structured
 *              output (incl. the Anthropic synthetic `json` tool lift),
 *              argument repair + parameter defaults, segment planner (parallel
 *              tool batches), hallucinated-tool envelopes, ledger events,
 *              caller-executed toolsets (degenerate run contract)
 *   seams      pre-step / pre-tool / post-tool / step-end hooks (+ chunk,
 *              stream-end, hallucination, circuit-breaker, compaction
 *              notifications)
 *
 * @module services/loop/AgentLoop
 */
import { createDeadline, registerRunClock } from './runClock.js';
import { combinePlans as combineTextPlans } from '../provenance/watermark/watermarkPlan.js';
import crypto from 'node:crypto';
import defaultLlmClient, { isErrorLedgered } from './LLMClient.js';
import runLogSingleton, { isValidRunId } from './RunLog.js';
import { raceAbort } from './abortRace.js';
import defaultLogger from '../../utils/logger.js';
import { loopPoliciesSchema } from './contracts/loop.js';
import { LLMError, LLM_ERROR_CODES, isLLMError, isAbortError } from './contracts/errors.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { addUsage, normalizeUsage } from './llmUsage.js';
import {
  repairToolArguments,
  applyParameterDefaults,
  brokenJsonArguments,
  matchTool
} from './toolArgs.js';
import { classifyToolResult } from './toolClassify.js';
import { isCitationProducing } from '../tools/toolCategory.js';
import { auditAgentToolCall, isTimeout } from '../run/runAudit.js';
import { activityOriginOf, startedDisplayOf } from '../../utils/toolDisplay.js';
import { extractToolOutcome, extractToolSources, finalizeSourceFrame } from '../sources/index.js';
import { runToolCallScope } from '../sources/toolCallScope.js';
import {
  emptySourceSet,
  mergeSources,
  sourcesFromGrounding
} from '../../../shared/sources/index.js';
import { planToolBatches } from './segmentPlanner.js';
import { takeSteersDurably, steerMessage, openSteering, STEER_MARKER } from './steering.js';
import { markSteerDone } from './steerQueue.js';
import { neutraliseSteerMarker } from '../../../shared/steerMarker.js';
import {
  isNativeWebSearchRejection,
  isNativeWebSearchUnavailable,
  markNativeWebSearchUnavailable,
  resolveNativeWebSearchFallbackTools as defaultResolveNativeWebSearchFallbackTools
} from './nativeWebSearchFallback.js';
import {
  isForcedToolUseUnavailable,
  isToolChoiceRejection,
  markForcedToolUseUnavailable,
  planToolChoice,
  turnHasToolCalls
} from './toolChoice.js';
import {
  compactIfOversized,
  elideRetriedCallArguments,
  microcompactMessages,
  isContextOverflowError,
  shrinkFailedToolCalls,
  isFailedResult,
  estimateTokens
} from './contextCompaction.js';
import { estimateTranscriptTokens } from './contextTracker.js';
import {
  RECALL_TOOL_ID,
  applyDigest,
  collectCalls,
  condensedStateOf,
  kindsOf,
  recallPage,
  recallToolDefinition,
  recallMatches,
  renderDigest,
  digestRoomOf,
  escapeCondensedPrefix,
  factsRoomOf,
  isCondensedContent,
  notesOf,
  DIGEST_FALLBACK_REASONS,
  MIN_DIGEST_CHARS,
  selectBatches,
  summarizeCalls,
  summaryFailureOf,
  taskOf
} from './findingsDigest.js';
import { MAX_COMPACTION_DIGEST_CHARS } from './contracts/sseV2.js';
import {
  toolDisabledNudge,
  ALL_TOOLS_DEAD_NUDGE,
  tokenBudgetNudge,
  ROUND_CAP_NUDGE,
  ROUND_CAP_SEARCH_NUDGE,
  EMPTY_ANSWER_NUDGE,
  TIME_WRAP_UP_NUDGE,
  CONTEXT_WRAP_UP_NUDGE,
  CONTEXT_FULL_NUDGE,
  nudgeMessage
} from './nudges.js';

import { readResume } from './loopResume.js';
import { isTrustedReadOnly } from '../../utils/toolApproval.js';
import { killPoint } from '../../utils/killPoint.js';
import { HOLDER_UNKNOWN, checkHold } from '../run/jobs/fencing.js';
import { recordLookupDecision, recordToolCall } from '../../telemetry/metrics.js';
import { isWebSearchEngineTool } from '../search/webSearchEngines.js';
import { decideLookup, decidedStream } from './lookupDecision.js';
import { countToolCall } from '../usage/workUsage.js';
import { toolCallOutcomeOf } from '../chat/answerOriginMetrics.js';
import {
  CHECKPOINT_CONTEXT_TAG,
  checkpointContext,
  checkpointMessage,
  getChatCheckpointStore
} from '../chat/ChatCheckpointStore.js';
import { endToolSpan, startToolSpan } from '../../telemetry/traces.js';
import { endedChildOf, startedChildOf } from '../delegation/childRows.js';
import { toolPolicySeam } from './seams/toolPolicySeam.js';
import { toolGuardrailSeam } from '../guardrails/toolGuardrailSeam.js';
import { mergeMarks } from '../../../shared/guardrails/kinds.js';
import { watchForCircles } from '../agents/circleWatch.js';

const COMPONENT = 'AgentLoop';
const PREVIEW_CHARS = 1024;
/** Longest preview kept in the transcript for a tool result that was spilled. */
const SPILL_PREVIEW_CHARS = 16 * 1024;

/** Resolve a (partial) policies object against the contract defaults. */
export function resolvePolicies(partial = {}) {
  return loopPoliciesSchema.parse(partial || {});
}

function abortError(message = 'Agent loop aborted') {
  return new LLMError(message, { code: LLM_ERROR_CODES.ABORTED, providerCode: 'ABORTED' });
}

function wallClockError() {
  return new LLMError('Agent loop wall-clock budget exceeded', {
    code: LLM_ERROR_CODES.TIMEOUT,
    providerCode: 'WALL_CLOCK'
  });
}

/** One signal that aborts when any of the given ones does (absent ones ignored). */
function combineSignals(...signals) {
  const list = signals.filter(Boolean);
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  return AbortSignal.any(list);
}

function looksLikeJson(text) {
  return /^\s*[[{]/.test(text);
}

function previewValue(value) {
  if (value === null || value === undefined) return null;
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return '[unserialisable]';
  }
  if (typeof text !== 'string') return null;
  return text.length > PREVIEW_CHARS
    ? `${text.slice(0, PREVIEW_CHARS)}…[truncated ${text.length - PREVIEW_CHARS} chars]`
    : text;
}

function serializeToolContent(result) {
  if (typeof result === 'string') return result;
  if (result === undefined) return '';
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

/**
 * Whether a seam may take a call over before it runs: hold it for a person's
 * approval, put a question, hand the turn to a passthrough tool. Asked of
 * every seam that has the hook `mayTakeOver`; a seam that fails to answer
 * counts as yes, so a call is never put beside another one by mistake.
 *
 * The planner reads the approval stamp of a tool; the seam resolves the
 * policy itself, also for a tool nobody stamped (the loop's own
 * `recall_tool_result`, `search_tools`). Asking the seam keeps the two from
 * disagreeing about a call that pauses the turn.
 *
 * @param {Array<Object>} seams
 * @param {Object} ctx - the run context
 * @param {{call: Object, toolDef: Object|null, args: Object}} item - a resolved call
 * @returns {boolean}
 */
function seamsMayTakeOver(seams, ctx, item) {
  const info = {
    call: item.call,
    toolDef: item.toolDef,
    toolId: item.toolDef?.id || item.call?.function?.name,
    name: item.call?.function?.name,
    args: item.args
  };
  return seams.some(seam => {
    if (typeof seam?.mayTakeOver !== 'function') return false;
    try {
      return seam.mayTakeOver(ctx, info) === true;
    } catch {
      return true;
    }
  });
}

/** What the record of an agent's changes says of a call a seam took over. */
function takenOverChange(handled, info) {
  if (handled.terminate?.finishReason === 'approval') return { result: 'held' };
  if (handled.execution === 'passthrough' && !handled.refusal) {
    return {
      result: handled.terminate?.status === 'error' ? 'failed' : 'succeeded',
      allowedBy: info.allowedBy ?? 'not_needed'
    };
  }
  return { result: 'refused' };
}

/** What it says of a call that returned: a refusal by the tool runner never ran. */
function endedChange(failure, failed, { allowedBy }) {
  if (failure?.name === 'ToolCallRefusedError') return { result: 'refused', allowedBy: null };
  if (isTimeout(failure)) return { result: 'unknown', allowedBy };
  return { result: failed ? 'failed' : 'succeeded', allowedBy };
}

/**
 * Whether a call is written to the ledger's disk before it runs (the flush
 * rule, docs/run-ledger.md): every call of a tool that is not a trusted read
 * (`utils/toolApproval` `isTrustedReadOnly`: a declared `read`, never an MCP
 * annotation and never a default), and a call an approval allowed, whatever
 * its tool. The loop's own tools (`recall_tool_result`, `search_tools`) read
 * this run's memory and change nothing.
 *
 * @param {Object|null} toolDef
 * @param {{resumed?: boolean}} [options] - `resumed`: a call of `resume.pendingCalls`
 * @returns {boolean}
 */
export function mustRecordBeforeRun(toolDef, { resumed = false } = {}) {
  if (!toolDef || toolDef.isCompactionRecall || toolDef.isToolSearch) return false;
  return resumed || !isTrustedReadOnly(toolDef);
}

async function runHooks(seams, hook, ...args) {
  for (const seam of seams) {
    const fn = seam?.[hook];
    if (typeof fn !== 'function') continue;
    const out = await fn(...args);
    if (out && typeof out === 'object' && out.handled) return out;
  }
  return null;
}

export class AgentLoop {
  /**
   * @param {Object} [opts]
   * @param {import('./LLMClient.js').LLMClient} [opts.llmClient]
   * @param {import('./RunLog.js').RunLog} [opts.runLog]
   * @param {Object} [opts.logger]
   * @param {Array} [opts.seams] - initial seam registrations
   * @param {Function} [opts.resolveNativeWebSearchFallbackTools] - `(directive, {app, language, user}) => tools`
   *   offered when a provider rejects native web search (default: toolLoader's braveSearch)
   */
  constructor(opts = {}) {
    this.llmClient = opts.llmClient || defaultLlmClient;
    this.runLog = opts.runLog || runLogSingleton;
    this.logger = opts.logger || defaultLogger;
    // The compaction checkpoints of chats (#3192); the store on the active
    // storage provider unless a test passes one.
    this.checkpoints = opts.checkpoints || null;
    this._seams = [...(opts.seams || [])];
    this._toolPolicySeam = opts.toolPolicySeam || toolPolicySeam();
    // Content guardrails on tool arguments and results (#4434): right behind
    // the tool rules, before any approval card shows the arguments. `null`
    // leaves them out (tests).
    this._toolGuardrailSeam =
      opts.toolGuardrailSeam !== undefined ? opts.toolGuardrailSeam : toolGuardrailSeam();
    this.resolveNativeWebSearchFallbackTools =
      opts.resolveNativeWebSearchFallbackTools || defaultResolveNativeWebSearchFallbackTools;
  }

  /**
   * Register a seam `{ name, preStep, preTool, liftResult, filterResult, postTool, stepEnd,
   * onChunk, streamEnd, onHallucinated, onCircuitBroken, onCompactionStart,
   * onCompaction, onAnswer }`.
   *
   * `onCompactionStart(ctx, info)` runs before a findings digest is written
   * (it can take a while: the summary model reads the results), and
   * `onCompaction(ctx, info)` once the transcript was compacted, by a digest
   * or by collapsing messages (`lossy`). `info` carries the fields of the
   * ledger's `context/compaction` (`compactionId`, `trigger`, `strategy`,
   * `lossy`, `tokensBefore`, `tokensAfter`, `itemsSummarised`, `kinds`,
   * `digest`, …) plus `freedTokens` and the new `messages`.
   *
   * `streamEnd(ctx, { outcome, result? })` closes every model call that `preStep`
   * opened, however it ended: `outcome` is `completed` (with the accumulated
   * `result`), `error` (the provider failed) or `aborted` (Stop, or the run's
   * deadline). It runs before `stepEnd` and before any tool of the step, and
   * on the paths that never reach `stepEnd` (the loop returns from its `catch`
   * on an error or an abort). A throw from the hook is logged, never raised.
   */
  use(seam) {
    if (seam) this._seams.push(seam);
    return this;
  }

  /**
   * Run one segment.
   *
   * @param {Object} request
   * @param {string} [request.runId] - ledger run this segment belongs to
   * @param {string} [request.kind='agent']
   * @param {Object} request.model - resolved model object
   * @param {Array} request.messages - starting transcript (not mutated)
   * @param {Array} [request.tools] - tool specs offered to the model
   * @param {Object} [request.toolSearch] - `createToolSearch()`: the tools left out of `tools`.
   *   What `search_tools` finds joins `tools` for the model's next step
   * @param {Array} [request.nativeWebSearchFallbackTools] - the search tools to offer
   *   when the provider turns native web search down, resolved by the caller (the run
   *   service resolves them once, for the run's tool grant too). Without it the loop
   *   resolves them itself when it needs them
   * @param {'server'|'caller'} [request.toolExecution='server']
   * @param {Object} [request.policies] - partial loop policies (see contracts/loop.js)
   * @param {Object} [request.options] - LLMClient options (maxTokens, responseSchema, thinking*, …)
   * @param {string} [request.language]
   * @param {AbortSignal} [request.signal]
   * @param {Object} [request.refs] - correlation ids for ledger/telemetry
   * @param {Function} [request.executeTool] - `(call, { toolDef, args, ctx }) => result | toolMessage`
   * @param {Object} [request.channel] - `{ onChunk(chunk, ctx), onToolStart(info), onToolEnd(info) }`
   * @param {Object} [request.state] - `{ budget: {input, output, total} }` shared run-level budget
   * @param {Object} [request.meta] - opaque caller data forwarded to seams
   * @param {Object} [request.summaryModel] - the model that writes findings digests
   *   (`policies.context.strategy: 'digest'`); default: `request.model`
   * @param {string[]} [request.archiveRunIds] - earlier runs of the same chat turn (a
   *   turn that continued a paused run under a new id) whose condensed results
   *   `recall_tool_result` may read; a run of another chat is ignored
   * @param {boolean} [request.persistChat] - the chat (`refs.chatId`) is stored:
   *   its compaction checkpoints are read at the start and written with each
   *   digest (`ChatCheckpointStore`, #3192)
   * @param {boolean} [request.chatHistory=true] - the run includes the chat's earlier
   *   turns: false (`sendChatHistory: false`) gives it neither the digests of their
   *   checkpoints nor a recall of their results; its own are still kept
   * @param {Array} [request.seams] - per-run seams (in addition to `use()`d ones)
   * @param {string} [request.purpose='agent-step']
   * @param {number} [request.timeoutMs] - hard timeout for each model call
   * @param {Object} [request.resume] - continue a turn that stopped (an approval, a
   *   connect): `{ messages, pendingCalls: [{ call, disposition, result? }] }`
   *   (`contracts/loop.js` `loopResumeSchema`, `loopResume.js`). `messages` is the
   *   transcript to continue (default: `request.messages`). Before the first model call
   *   the loop handles the pending calls in order: `run` runs the call with its
   *   arguments (through the seams, like any call), `result` takes the given result;
   *   either takes the place of the transcript's placeholder for `call.id`. The older
   *   shapes `{ toolCall, args }` and `{ toolCalls: [{ toolCall, args }] }` of the
   *   legacy workflow path read as calls that run.
   * @returns {Promise<Object>} LoopResult
   */
  async run(request) {
    const startedAt = Date.now();
    const policies = resolvePolicies(request.policies);
    // Copied: the native web search fallback may add a tool for this run only.
    const tools = Array.isArray(request.tools) ? [...request.tools] : [];
    // Tools left out of `tools` that the model finds with `search_tools`: what
    // it finds is added to `tools` (services/tools/toolSearch.js).
    const toolSearch = request.toolSearch || null;
    const toolExecution = request.toolExecution === 'caller' ? 'caller' : 'server';
    // Tool rules and admin hooks (#3195) come first on every run: before a
    // seam asks a person or announces a call.
    const seams = [
      this._toolPolicySeam,
      ...(this._toolGuardrailSeam ? [this._toolGuardrailSeam] : []),
      ...this._seams,
      ...(request.seams || [])
    ];
    const runId = request.runId || null;
    // One shape whatever the caller handed in (`loopResume.js`).
    const resume = readResume(request.resume);
    const startMessages = resume.messages ?? request.messages;
    // A run that continues after a pause takes messages from its person again.
    openSteering(runId);
    // Ledger events need a well-formed run id; anything else is telemetry-only.
    const ledgerId = runId && isValidRunId(runId) ? runId : null;
    if (runId && !ledgerId) {
      this.logger.debug('AgentLoop runId is not ledger-addressable; ledger events skipped', {
        component: COMPONENT,
        runId: String(runId).slice(0, 64)
      });
    }
    const purpose = request.purpose || 'agent-step';
    const segmentId = request.segment || `seg-${crypto.randomUUID().slice(0, 8)}`;
    const model = request.model;
    if (!model) {
      throw new LLMError('AgentLoop requires a resolved model', {
        code: LLM_ERROR_CODES.INVALID_REQUEST
      });
    }

    const maxRounds = policies.budgets.maxToolRounds;
    const maxTokensPerRun = policies.budgets.maxTokensPerRun || 0;
    const carriedTokens = policies.budgets.spentTokens || 0;
    // The wall-clock budget is an abort signal, not just a timestamp checked
    // between awaits: combined with the caller's signal it cuts an in-flight
    // model call or tool short when the invocation deadline passes.
    const wallClockMs = policies.budgets.maxWallClockMs || 0;
    const deadline = wallClockMs ? new AbortController() : null;
    // Not unref'd on purpose: while a tool or model call is in flight this
    // timer is what guarantees the invocation ends; it is cleared in `finally`.
    // It stands still while a sub-agent of the run waits for a person
    // (`runClock.suspendRunClocks`).
    const deadlineTimer = deadline
      ? createDeadline(wallClockMs, () => deadline.abort(wallClockError()))
      : null;
    const unregisterClock = deadlineTimer ? registerRunClock(runId, deadlineTimer) : () => {};
    // The time to wrap up: once it has passed, the gate after the next tool
    // round forces the final answer, so a run that would be cut off by the
    // deadline ends with what it found. A timer like the deadline, so that a
    // wait for a person stops it too.
    const wrapUpMs = policies.budgets.wrapUpAfterMs || 0;
    let wrapUpDue = false;
    const wrapUpTimer =
      wrapUpMs && (!wallClockMs || wrapUpMs < wallClockMs)
        ? createDeadline(wrapUpMs, () => {
            wrapUpDue = true;
          })
        : null;
    const unregisterWrapUp = wrapUpTimer ? registerRunClock(runId, wrapUpTimer) : () => {};
    const signal = combineSignals(request.signal, deadline?.signal);
    const runBudget = request.state?.budget || { input: 0, output: 0, total: 0 };
    if (request.state) request.state.budget = runBudget;
    // What the run spent, with what it spent before an approval paused it.
    const tokensSpent = () => carriedTokens + runBudget.total;
    const tokensUsedUp = () => maxTokensPerRun > 0 && tokensSpent() >= maxTokensPerRun;

    const options = { ...request.options };
    const responseSchema = options.responseSchema;
    if (responseSchema && !options.responseFormat) options.responseFormat = 'json';
    let nativeWebSearch = options.nativeWebSearch ?? null;

    const ctx = {
      request,
      runId,
      ledgerId,
      kind: request.kind || 'agent',
      model,
      tools,
      toolSearch,
      policies,
      messages: [...startMessages],
      stream: null,
      // The tools the model is offered in the model call under way (empty
      // while none are), and the lookup of the one a call name refers to. A
      // seam that sees a call as it streams (`onChunk`) resolves the name here.
      offeredTools: [],
      resolveTool: name => matchTool(name, ctx.offeredTools),
      iteration: 0,
      disabledTools: new Set(),
      knowledgeSources: new Set(),
      // The connected systems that informed the turn, by name ('' for one with
      // none): the answer's basis names each of them.
      integrations: new Set(),
      // What the segment's producers found (tool calls, adapters, provider search).
      // What a step that waited for its person had found before.
      sources: request.resume?.sources
        ? mergeSources(emptySourceSet(), request.resume.sources)
        : emptySourceSet(),
      // State the run's tool calls share (services/sources/toolCallScope.js):
      // the passage numbers already handed out, so citations stay unique.
      toolTurn: { passageMarkers: 0 },
      state: request.state,
      meta: request.meta || {},
      refs: request.refs || {},
      channel: request.channel || null,
      signal,
      logger: this.logger,
      llmClient: this.llmClient,
      runLog: this.runLog,
      addKnowledgeSource: source => {
        if (source) ctx.knowledgeSources.add(source);
      },
      addIntegration: label => {
        ctx.integrations.add(typeof label === 'string' ? label : '');
      },
      /**
       * A content guardrail's notice on a tool call (#4434): written to the
       * ledger and handed to the channel, which streams it as `guardrail/notice`.
       * @param {Object} notice - `{ step, kind, stage, callId?, guardrailIds, guardrails, kinds, message }`
       */
      reportGuardrailNotice: notice => {
        if (!notice?.kind) return;
        this._ledger(ledgerId, RUN_LOG_EVENTS.GUARDRAIL_NOTICE, notice);
        ctx.channel?.onGuardrailNotice?.(notice);
      },
      /**
       * Report sources a producer found: merged into `ctx.sources`, written to
       * the ledger and handed to the channel (`onSources`) as `sources/added`.
       * @param {Object|null} frame - `{ items, queries?, supports? }`
       * @param {{step?: number, callId?: string, toolId?: string, defaults?: Object}} [where]
       * @returns {Promise<Object|null>} the frame as reported, null when it held nothing
       */
      addSources: async (frame, { step, callId, toolId, defaults } = {}) => {
        const finalized = finalizeSourceFrame(frame, defaults);
        if (!finalized) return null;
        const merged = mergeSources(ctx.sources, finalized);
        // A repeat that adds nothing (Google sends its grounding again with
        // every chunk) is not reported again. A tool call's frame always is:
        // it is also that call's own list.
        if (merged === ctx.sources && !callId) return null;
        ctx.sources = merged;
        const data = {
          ...(Number.isInteger(step) ? { step } : {}),
          ...(callId ? { callId: String(callId) } : {}),
          ...(toolId ? { toolId: String(toolId) } : {}),
          ...finalized
        };
        this._ledger(ledgerId, RUN_LOG_EVENTS.SOURCES_ADDED, data);
        if (ctx.channel?.onSources) await ctx.channel.onSources(data, ctx);
        return data;
      }
    };

    // A tool the turn withdrew before it paused stays withdrawn when it goes
    // on: the transcript holds the refusal that withdrew it.
    if (resume.messages) {
      for (const name of withdrawnToolNames(startMessages)) {
        const id = matchTool(name, tools)?.id;
        if (id) ctx.disabledTools.add(id);
      }
    }

    // A turn that already holds a tool call (it resumed after the model asked a
    // question) has had its first call: nothing is forced again.
    const priorToolUse = policies.tools.choice !== 'auto' && turnHasToolCalls(startMessages);
    // `choice: 'decide'`: asked once, before the first step (`loop/lookupDecision.js`).
    let decidesLookup =
      policies.tools.choice === 'decide' &&
      !priorToolUse &&
      toolExecution !== 'caller' &&
      !isForcedToolUseUnavailable(model.id);
    let forcedToolUseRejected = false;
    // Reasoning used up the whole output limit once: the answer is asked for without it.
    let withoutReasoning = false;

    let forceFinish = false;
    let forceReason = null;
    // Google searches inside the model call itself: at the round limit that
    // costs no further round, so the last answer may still search and cite.
    const searchesAtRoundCap = () =>
      nativeWebSearch?.provider === 'google' && !ctx.compaction?.wrapUp;
    // Whether the loop forces the final answer (a limit was reached): a seam's
    // `preStep` adds no instruction to go on then (`agents/todoList.js`).
    Object.defineProperty(ctx, 'forceFinish', { get: () => forceFinish });
    // For a seam that makes a model call of its own (`agents/endQuestion.js`): whether the run's
    // token budget is used up, and the model that answers now (another one after a failover).
    Object.defineProperty(ctx, 'tokensUsedUp', { get: tokensUsedUp });
    Object.defineProperty(ctx, 'answeringModel', { get: () => request.failover?.current || model });
    /** The token budget is used up: the next call is the last, without tools. */
    const closeTokenBudget = step => {
      forceFinish = true;
      forceReason = 'tokens';
      ctx.messages.push(
        nudgeMessage(tokenBudgetNudge({ spent: tokensSpent(), max: maxTokensPerRun }))
      );
      this._ledger(ledgerId, RUN_LOG_EVENTS.BUDGET_EXHAUSTED, {
        step,
        reason: 'tokens',
        runUsage: {
          promptTokens: runBudget.input,
          completionTokens: runBudget.output,
          totalTokens: runBudget.total
        },
        limits: { maxTokensPerRun, maxToolRounds: maxRounds }
      });
    };
    let reactiveAttempts = 0;
    // The provider's count of the last call's prompt and how many transcript
    // messages it held: the compaction check adds what came after instead of
    // counting the transcript again. Dropped when the transcript is compacted.
    let promptAnchor = null;
    let callMessageCount = 0;
    let iteration = 0;
    let content = '';
    let answerText = ''; // what the last model step answered, without earlier steps' prose
    // Watermark plans of the text-producing steps (#3331): the turn is marked only if all were.
    const markingPlans = [];
    let finishReason = null;
    let usage = null;
    let lastStepUsage = null; // the final model call's own usage, not the turn's sum
    const thoughtSignatures = [];
    const images = [];
    let forcedFinalOffered = false; // a tool-less final call was made after a budget gate fired
    let calledTools = false; // a model step of this run called a tool
    let askedForAnswer = false; // the empty answer after tool calls was asked for once
    let terminal = null; // { status, finishReason, pendingInteraction?, toolCalls? }

    const archiveRunIds = (
      Array.isArray(request.archiveRunIds) ? request.archiveRunIds : []
    ).filter(id => isValidRunId(id) && id !== ledgerId);
    this._ledger(ledgerId, RUN_LOG_EVENTS.SEGMENT_START, {
      segment: segmentId,
      purpose,
      ...(archiveRunIds.length ? { archiveRunIds: archiveRunIds.slice(0, 16) } : {})
    });

    const assertNotAborted = () => {
      if (deadline?.signal.aborted) throw wallClockError();
      if (signal?.aborted) throw abortError('Agent loop aborted (cancelled or timed out)');
    };

    // What the turn condensed so far (#3819). A turn resumed after a pause
    // carries its digests in the transcript: refs and digest numbers go on
    // from there, and the recall tool is offered again.
    const condensedSoFar = condensedStateOf(ctx.messages);
    ctx.compaction = {
      nextRef: condensedSoFar.nextRef,
      digests: condensedSoFar.digests,
      // Carried over a pause: the cap and the failures hold for the whole run.
      count: condensedSoFar.summarized,
      failures: condensedSoFar.failures,
      recalls: 0,
      archive: new Map(),
      archiveLoading: null,
      archiveRuns: [],
      // Calls that failed when they ran: their result may later be elided or
      // bounded and no longer say so (shrinkFailedToolCalls).
      failedCallIds: new Set(),
      // A turn resumed after a pause that had wrapped up stays wrapped up:
      // its transcript holds the wrap-up nudge after its user message.
      ...(wrappedUpIn(ctx.messages) ? { wrapUp: true, wrapUpTold: true } : {}),
      // The prompt after the last digest (0: none yet), for the cooldown.
      lastTokensAfter: 0
    };
    if (condensedSoFar.nextRef > 1) this._offerRecall(ctx);
    // A stored chat whose earlier turns condensed results: refs go on after
    // them, their digests are in the prompt and their originals readable.
    await this._openChatCheckpoint(ctx);

    const buildResult = (status, extra = {}) => ({
      runId,
      status,
      content,
      answerText,
      marking: (plan => (plan ? { text: plan } : null))(combineTextPlans(markingPlans)),
      finishReason: extra.finishReason ?? finishReason,
      usage: usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0, source: 'estimate' },
      stepUsage: lastStepUsage,
      runUsage: {
        promptTokens: runBudget.input,
        completionTokens: runBudget.output,
        totalTokens: runBudget.total
      },
      iterations: iteration,
      sources: ctx.sources,
      thoughtSignatures,
      images,
      disabledTools: [...ctx.disabledTools],
      budgetExhausted: forceFinish,
      budgetReason: forceReason,
      messages: ctx.messages,
      knowledgeSources: [...ctx.knowledgeSources],
      integrations: [...ctx.integrations],
      maxTokens: options.maxTokens ?? model.maxOutputTokens ?? null,
      durationMs: Date.now() - startedAt,
      ...extra
    });

    // Native web search the provider turns down (a 400 naming web search:
    // disabled for the organisation, unsupported by the model or a gateway)
    // degrades to the app's web search engine instead of failing the turn.
    // The rejection is remembered per model so later calls skip the doomed
    // request.
    const applyNativeWebSearchFallback = async reason => {
      const directive = nativeWebSearch;
      nativeWebSearch = null;
      let fallbackTools = [];
      try {
        // The caller's resolution when it made one: the run's tool grant holds
        // exactly those tools, and a second resolution could pick another engine.
        fallbackTools = Array.isArray(request.nativeWebSearchFallbackTools)
          ? request.nativeWebSearchFallbackTools
          : await this.resolveNativeWebSearchFallbackTools(directive, {
              app: options.appConfig,
              language: request.language,
              // The engine's group grant holds for the fallback tool too: a chat
              // carries the user in the provider options, a workflow node on the
              // request itself.
              user: request.user ?? options.user
            });
      } catch (err) {
        this.logger.warn('Could not resolve the native web search fallback tool', {
          component: COMPONENT,
          runId,
          error: err?.message
        });
      }
      const added = [];
      for (const tool of fallbackTools || []) {
        if (tool && !tools.some(t => t.id === tool.id)) {
          tools.push(tool);
          added.push(tool.id);
        }
      }
      this.logger.warn('Native web search unavailable — falling back to a search tool', {
        component: COMPONENT,
        runId,
        modelId: model.id,
        provider: directive?.provider,
        reason,
        fallbackTools: added
      });
    };

    if (nativeWebSearch && isNativeWebSearchUnavailable(model.id)) {
      await applyNativeWebSearchFallback('provider rejected native web search earlier');
    }

    /** The result of a run a seam ended (pause, passthrough answer, refusal). */
    const terminalResult = terminal =>
      buildResult(terminal.status || 'completed', {
        finishReason: terminal.finishReason || finishReason,
        pendingInteraction: terminal.pendingInteraction,
        content: terminal.content !== undefined ? content + terminal.content : content,
        ...(terminal.error ? { error: terminal.error } : {}),
        terminate: terminal
      });

    try {
      // ── resume: the calls of a turn that stopped ──────────────────────
      // A turn that paused on an approval continues here: the transcript ends
      // with the model's tool call and an `awaiting_approval` placeholder for
      // it. The call runs with exactly the arguments that were approved (the
      // model is not asked to issue it again) and its result takes the
      // placeholder's place; then the model continues as usual. A refused
      // approval hands its refusal in as the call's result instead.
      // A resume after a connect (#3752) names several calls; they run in
      // order, each once, and the first one a seam ends (an approval it asks
      // for) ends the run, as it does for any call.
      const pendingCalls = toolExecution === 'server' ? resume.pendingCalls : [];
      for (const [position, pending] of pendingCalls.entries()) {
        const { call } = pending;
        const placeholderOf = () =>
          ctx.messages.findIndex(m => m?.role === 'tool' && m.tool_call_id === call.id);
        if (pending.disposition === 'result') {
          const placeholder = placeholderOf();
          const content = serializeToolContent(pending.result);
          // A result a guardrail masked when the tool ran stays masked (#4434).
          const mark = pending.guardrailMask?.length
            ? { guardrailMask: pending.guardrailMask }
            : {};
          if (placeholder >= 0) {
            ctx.messages[placeholder] = { ...ctx.messages[placeholder], content, ...mark };
          } else {
            ctx.messages.push({
              role: 'tool',
              tool_call_id: call.id,
              name: call.function.name,
              content,
              ...mark
            });
          }
          continue;
        }
        // The model found the tool with `search_tools` in the request that
        // paused: this request starts with it left out again, so loading it is
        // part of running the call a person approved.
        let approvedTool = matchTool(call.function?.name, tools);
        if (!approvedTool) {
          approvedTool = toolSearch?.take(call.function?.name) || null;
          if (approvedTool) tools.push(approvedTool);
        }
        const item = {
          call,
          toolDef: approvedTool,
          args: pending.args,
          argsRepaired: false,
          position
        };
        ctx.iteration = 0;
        const outcome = await this._executeOne(ctx, item, {
          seams,
          iteration: 0,
          groupIndex: 0,
          toolExecution,
          // Runs once: the ledger holds it before it runs, whatever the tool.
          resumed: true
        });
        const [first, ...rest] = outcome.messages;
        const placeholder = placeholderOf();
        if (first && placeholder >= 0) ctx.messages.splice(placeholder, 1, first);
        else if (first) ctx.messages.push(first);
        for (const message of rest) ctx.messages.push(message);
        // A circuit-breaker nudge (a user message) goes after the tool block.
        if (outcome.breaker) {
          const nudge = await this._applyCircuitBreaker(ctx, outcome.breaker, {
            seams,
            iteration: 0
          });
          if (nudge) ctx.messages.push(nudge);
        }
        if (outcome.terminate) return terminalResult(outcome.terminate);
      }
      // A run that used up its tokens before an approval paused it gets the
      // approved call's result, then only a final answer.
      if (pendingCalls.length > 0 && tokensUsedUp()) closeTokenBudget(0);

      // Past the round cap, exactly one more call is allowed when a budget gate
      // fired on the last round without a tool-less final call having been
      // made yet (a cap of 1 spends its only round on tools).
      while (iteration < maxRounds || (forceFinish && !forcedFinalOffered)) {
        iteration++;
        ctx.iteration = iteration;
        assertNotAborted();

        // Human steer messages queued for this run are delivered here, at the
        // step boundary, inside an explicit trust marker (see steering.js).
        // Here every tool call of the previous step has its result, so a
        // message never lands between a call and its result, nor inside a
        // batch of calls that ran side by side.
        const steers = await takeSteersDurably(runId, {
          chatId: ctx.refs?.chatId || null,
          readIds: () => this._readSteerIds(runId)
        });
        for (const steer of steers) {
          const message = steerMessage(steer);
          ctx.messages.push(message);
          this._ledger(ledgerId, RUN_LOG_EVENTS.MESSAGE_USER, {
            step: iteration,
            content: message.content,
            synthetic: 'steer',
            steerId: steer.id,
            text: steer.message,
            by: steer.by,
            at: steer.at
          });
          // The surface tells its reader and stores the message at this step.
          await runHooks(seams, 'onSteerApplied', ctx, {
            id: steer.id,
            step: iteration,
            text: steer.message,
            by: steer.by,
            at: steer.at
          });
          // On the ledger now: a later holder of the run does not read it again.
          if (steer.claim) await markSteerDone(steer.claim);
        }

        // `streamEnd` closes this model call whichever way it ends, so it
        // wraps everything from `preStep` on: a seam that armed something in
        // `preStep` is told even when a later hook, the request or the stream
        // fails.
        let result;
        let streamOutcome = 'error';
        let choicePlan = null;
        // The answer text of this call as it streamed, for a stop in the middle of it.
        let streamedText = '';
        try {
          await runHooks(seams, 'preStep', ctx);

          // Wrapping up (the context is nearly full): told once, and the
          // tools that gather more — searches, page reads — are withdrawn;
          // the tools that make the answer's files stay.
          const wrapUp = ctx.compaction?.wrapUp === true;
          if (wrapUp && !ctx.compaction.wrapUpTold) {
            ctx.compaction.wrapUpTold = true;
            ctx.messages.push(nudgeMessage(CONTEXT_WRAP_UP_NUDGE));
          }
          const availableTools = tools.filter(
            t => !ctx.disabledTools.has(t.id) && !(wrapUp && gathers(t))
          );
          let offeredTools = availableTools.length > 0 && !forceFinish ? availableTools : undefined;
          ctx.offeredTools = offeredTools || [];

          // "Call a tool first": forced through the provider where the model
          // takes it, as a one-off instruction after the conversation where it
          // does not. Never kept in the transcript.
          choicePlan = planToolChoice({
            choice: policies.tools.choice,
            offeredTools,
            iteration,
            priorToolUse,
            model,
            forcedRejected: forcedToolUseRejected
          });

          // A run of a job that another server process continued (it was taken
          // over while this one stood still) starts no further model call
          // (`run/jobs/fencing.js`): the check aborts it here.
          await checkHold('model');
          // Automatic model routing in enforce mode, for a run outside a chat
          // turn (a workflow step, an MCP or A2A caller): each call checks what
          // it sends, tool results included, and goes only to a cleared model.
          const notCleared =
            typeof request.checkClearance === 'function'
              ? request.checkClearance({ model, messages: ctx.messages })
              : null;
          if (notCleared) {
            throw new LLMError(`Model ${model.id} is not cleared for this content`, {
              code: LLM_ERROR_CODES.INVALID_REQUEST,
              providerCode: 'MODEL_NOT_CLEARED',
              modelId: model.id,
              details: { level: notCleared.level, clearedModels: notCleared.clearedModels }
            });
          }
          callMessageCount = ctx.messages.length;
          // A search the model decided on beforehand stands in for this call.
          let decided = null;
          const searchTools = decidesLookup ? ctx.offeredTools.filter(isWebSearchEngineTool) : [];
          decidesLookup = false;
          if (searchTools.length > 0) {
            const { decision, response } = await decideLookup({
              llmClient: this.llmClient,
              model,
              messages: ctx.messages,
              searchTools,
              options,
              language: request.language,
              signal,
              timeoutMs: request.timeoutMs,
              telemetry: {
                runId,
                step: iteration,
                segment: segmentId,
                appId: ctx.refs.appId,
                userId: ctx.refs.userId,
                chatId: ctx.refs.chatId,
                executionId: ctx.refs.executionId,
                reportUser: request.user ?? null
              },
              logger: this.logger
            });
            if (decision) recordLookupDecision(model.id, decision);
            if (response?.usage) {
              usage = addUsage(usage, response.usage);
              runBudget.input += response.usage.promptTokens || 0;
              runBudget.output += response.usage.completionTokens || 0;
              runBudget.total = runBudget.input + runBudget.output;
            }
            if (decision === 'search') {
              // Its tokens are counted above, and say nothing about the size of the
              // real prompt. What it wrote or thought beside the call is not kept.
              decided = {
                requestId: response.requestId,
                content: '',
                toolCalls: response.toolCalls,
                finishReason: response.finishReason,
                usage: normalizeUsage({ promptTokens: 0, completionTokens: 0 }, 'provider')
              };
            } else if (tokensUsedUp()) {
              // The decision took the last tokens: this call is the last one, without tools.
              closeTokenBudget(iteration);
              offeredTools = undefined;
              ctx.offeredTools = [];
              choicePlan = { ...choicePlan, force: false, nudge: null };
              callMessageCount = ctx.messages.length;
            }
          }
          const stream = decided
            ? decidedStream(decided)
            : await this.llmClient.execute({
                model,
                messages: choicePlan.nudge
                  ? [...ctx.messages, nudgeMessage(choicePlan.nudge)]
                  : ctx.messages,
                options: {
                  ...options,
                  ...(withoutReasoning ? { thinkingEnabled: false } : {}),
                  ...(choicePlan.force ? { toolChoice: 'required' } : {}),
                  tools: offeredTools,
                  nativeWebSearch:
                    (!forceFinish && !wrapUp) || (forceReason === 'rounds' && searchesAtRoundCap())
                      ? nativeWebSearch
                      : null,
                  responseSchema,
                  responseFormat: options.responseFormat
                },
                language: request.language,
                signal,
                timeoutMs: request.timeoutMs,
                // When the model is busy or down: which model may take over (#4516).
                ...(request.failover ? { failover: request.failover } : {}),
                telemetry: {
                  runId,
                  step: iteration,
                  purpose,
                  toolExecution: offeredTools ? toolExecution : 'none',
                  segment: segmentId,
                  appId: ctx.refs.appId,
                  userId: ctx.refs.userId,
                  chatId: ctx.refs.chatId,
                  executionId: ctx.refs.executionId,
                  // A workflow or agent run carries its user on the request, not in
                  // the provider options: name it on the usage record only (no
                  // usage-limit enforcement for workflows).
                  reportUser: request.user ?? null
                }
              });
          ctx.stream = stream;
          for await (const chunk of stream) {
            for (const text of chunk.content || []) {
              if (typeof text === 'string') streamedText += text;
            }
            for (const seam of seams) {
              if (typeof seam.onChunk === 'function') await seam.onChunk(ctx, chunk);
            }
            if (ctx.channel?.onChunk) await ctx.channel.onChunk(chunk, ctx);
            // Part of the answer is out, the rest is not.
            killPoint('mid-model-stream');
            // What a model adapter found (iAssistant) and what provider-run web
            // search reported, as it streams in.
            // A model adapter's own sources are iAssistant's: its documents.
            if (chunk.sources) {
              await ctx.addSources(chunk.sources, {
                step: iteration,
                defaults: { origin: { kind: 'iassistant' } }
              });
            }
            if (chunk.groundingMetadata) {
              await ctx.addSources(sourcesFromGrounding(chunk.groundingMetadata), {
                step: iteration
              });
            }
          }
          result = stream.result();
          streamOutcome = 'completed';
        } catch (err) {
          streamOutcome = isAbortError(err) || signal?.aborted ? 'aborted' : 'error';
          // The provider turned down the forced call (the newest Claude models
          // do, as does extended thinking): remember it for this model and
          // retry the same round, which now asks in words instead.
          if (choicePlan?.force && !isAbortError(err) && isToolChoiceRejection(err)) {
            forcedToolUseRejected = true;
            markForcedToolUseUnavailable(model.id, { reason: err.message });
            this.logger.warn('Provider rejected a forced tool call — asking for one in words', {
              component: COMPONENT,
              runId,
              modelId: model.id,
              provider: model.provider,
              reason: err.message
            });
            iteration--;
            continue;
          }
          if (nativeWebSearch && !isAbortError(err) && isNativeWebSearchRejection(err)) {
            markNativeWebSearchUnavailable(model.id, { reason: err.message });
            await applyNativeWebSearchFallback(err.message);
            iteration--;
            continue;
          }
          if (
            !isAbortError(err) &&
            isContextOverflowError(err) &&
            reactiveAttempts < policies.context.maxReactiveAttempts
          ) {
            // A digest first: everything but the newest batch condensed to its
            // calls and sources, without a model call, and still readable by
            // ref. Only when that frees nothing are old bodies collapsed.
            if (policies.context.strategy === 'digest') {
              const freed = await this._digestCompaction(ctx, {
                seams,
                iteration,
                knownTokens: undefined,
                runBudget,
                options,
                overflow: true
              });
              if (freed > 0) {
                reactiveAttempts++;
                promptAnchor = null;
                iteration--;
                continue;
              }
            }
            const mc = microcompactMessages(ctx.messages, {
              keepRecent: policies.context.reactiveKeepRecent
            });
            if (mc.freedChars > 0) {
              reactiveAttempts++;
              const elided = elisionInfo(ctx.messages, mc, {
                step: iteration,
                trigger: 'overflow',
                fallbackReason: 'context_overflow'
              });
              const freedByMessage = freedByMessageOf(ctx.messages, mc.messages);
              ctx.messages = mc.messages;
              promptAnchor = null;
              this.logger.warn('Reactive context recovery: microcompacted messages, retrying', {
                component: COMPONENT,
                runId,
                attempt: reactiveAttempts,
                freedChars: mc.freedChars,
                collapsed: mc.collapsed
              });
              this._ledger(ledgerId, RUN_LOG_EVENTS.CONTEXT_COMPACTION, elided);
              await runHooks(seams, 'onCompaction', ctx, {
                ...mc,
                ...elided,
                freedByMessage
              });
              iteration--;
              continue;
            }
            // Nothing left to condense or shorten: long arguments of calls
            // that were refused (a model resending a broken workbook), then,
            // as a last resort, an answer without tools — the tool list
            // leaves the prompt, and the turn ends with an answer, not an
            // error.
            const shrunk = shrinkFailedToolCalls(ctx.messages, {
              failedIds: ctx.compaction?.failedCallIds
            });
            if (shrunk.freedChars > 0) {
              reactiveAttempts++;
              ctx.messages = shrunk.messages;
              promptAnchor = null;
              this.logger.warn('Reactive context recovery: shortened failed tool calls, retrying', {
                component: COMPONENT,
                runId,
                attempt: reactiveAttempts,
                freedChars: shrunk.freedChars,
                shortened: shrunk.shortened
              });
              iteration--;
              continue;
            }
            // Only when the call offered tools or native web search (a
            // wrap-up has withdrawn that already): without them the retry
            // would send the same prompt again.
            const sentNativeSearch = !!nativeWebSearch && !ctx.compaction?.wrapUp;
            if (!forceFinish && (ctx.offeredTools.length > 0 || sentNativeSearch)) {
              reactiveAttempts++;
              forceFinish = true;
              ctx.messages.push(nudgeMessage(CONTEXT_FULL_NUDGE));
              promptAnchor = null;
              this.logger.warn('Reactive context recovery: answering without tools', {
                component: COMPONENT,
                runId,
                attempt: reactiveAttempts
              });
              iteration--;
              continue;
            }
          }
          // Stopped while this call streamed its answer (Stop, a newer message,
          // the time limit of an answer): what the reader already saw is part of
          // the answer, so a stopped answer keeps it.
          if (streamOutcome === 'aborted' && streamedText) {
            content += streamedText;
            answerText = streamedText;
          }
          throw err;
        } finally {
          const endInfo =
            streamOutcome === 'completed'
              ? { outcome: streamOutcome, result }
              : { outcome: streamOutcome };
          // One seam at a time: a display hook must never replace the failure it
          // is reporting, nor stop the seams after it from learning that the call
          // ended (`chatToolSeam` stops its waiting timer here).
          for (const seam of seams) {
            if (typeof seam?.streamEnd !== 'function') continue;
            try {
              await seam.streamEnd(ctx, endInfo);
            } catch (hookErr) {
              this.logger.warn('streamEnd seam failed', {
                component: COMPONENT,
                runId,
                seam: seam?.name,
                error: hookErr?.message
              });
            }
          }
        }

        // ── consume the step result ─────────────────────────────────────
        // `stepText` is what this step answered, `content` the run's running total.
        let stepText = result.content || '';
        if (result.content) content += result.content;
        if (result.finishReason) finishReason = result.finishReason;
        if (result.thoughtSignatures?.length) thoughtSignatures.push(...result.thoughtSignatures);
        if (result.images?.length) images.push(...result.images);

        let toolCalls = (result.toolCalls || []).filter(c => c.function?.name?.trim());
        if (responseSchema && toolCalls.length > 0) {
          // Anthropic implements structured output as a synthetic `json` tool call.
          const jsonCall = toolCalls.find(c => c.function.name === 'json');
          if (jsonCall?.function?.arguments) {
            content += jsonCall.function.arguments;
            stepText += jsonCall.function.arguments;
            toolCalls = toolCalls.filter(c => c !== jsonCall);
          }
        }
        answerText = stepText;
        if (stepText) markingPlans.push(result.marking?.text ?? null);

        const stepUsage = result.usage
          ? result.usage
          : normalizeUsage(
              {
                // Per message, remembered on it: earlier messages are not counted again.
                promptTokens: estimateTranscriptTokens(ctx.messages),
                completionTokens: estimateTokens(result.content || '')
              },
              'estimate'
            );
        usage = addUsage(usage, stepUsage);
        lastStepUsage = stepUsage;
        promptAnchor =
          result.usage &&
          result.usage.source !== 'estimate' &&
          Number(result.usage.promptTokens) > 0
            ? { tokens: Number(result.usage.promptTokens), messageCount: callMessageCount }
            : null;
        runBudget.input += stepUsage.promptTokens || 0;
        runBudget.output += stepUsage.completionTokens || 0;
        runBudget.total = runBudget.input + runBudget.output;

        this._ledger(ledgerId, RUN_LOG_EVENTS.MESSAGE_ASSISTANT, {
          step: iteration,
          requestId: result.requestId,
          content: result.content || '',
          toolCalls: toolCalls.map(c => ({
            id: c.id || `${c.index}`,
            index: c.index,
            type: c.type || 'function',
            name: c.function.name,
            arguments: c.function.arguments || '',
            metadata: c.metadata
          })),
          usage: result.usage || undefined,
          finishReason: result.finishReason,
          hasImages: (result.images || []).length > 0,
          groundingMetadata: result.groundingMetadata || undefined,
          // Only a turn with calls goes back to the model.
          providerContent: (toolCalls.length > 0 && result.providerContent) || undefined
        });
        this._ledger(ledgerId, RUN_LOG_EVENTS.BUDGET_CHECKPOINT, {
          step: iteration,
          usage: stepUsage,
          runUsage: {
            promptTokens: runBudget.input,
            completionTokens: runBudget.output,
            totalTokens: runBudget.total
          },
          limits: { maxTokensPerRun, maxToolRounds: maxRounds }
        });

        await runHooks(seams, 'stepEnd', ctx, {
          iteration,
          result,
          usage: stepUsage,
          runBudget,
          toolCalls
        });

        if (forceFinish) forcedFinalOffered = true;
        if (toolCalls.length > 0) calledTools = true;

        if (toolCalls.length === 0) {
          if (!finishReason) finishReason = result.finishReason || 'stop';
          // A seam may reject the final answer and ask for one more attempt
          // (structured-output validation). The rejected answer and the
          // correction go into the transcript, and the answer starts over, so
          // the run's content is the accepted attempt alone. Only while a
          // round is left; otherwise the seam sees `canRetry: false` and the
          // answer stands as it is.
          // The budget this answer ends on (`tokens`, `rounds`, `tools_dead`, `time`),
          // or null. An answer without tool calls skips the gates below, so a
          // spent token budget or the last round counts here too: no retry
          // may start another model call past either.
          let budgetReason = null;
          // The context fallback withdraws the tools with no reason of its own:
          // the budgets are still checked for its answer.
          if (forceFinish && forceReason) budgetReason = forceReason;
          else if (tokensUsedUp()) {
            budgetReason = 'tokens';
          } else if (iteration >= maxRounds) budgetReason = 'rounds';
          const canRetry = budgetReason === null;
          // Reasoning took the whole output limit and left no room for the answer
          // (small local models do this): once more, without reasoning.
          if (
            canRetry &&
            !withoutReasoning &&
            !stepText.trim() &&
            finishReason === 'length' &&
            model.thinking?.enabled &&
            result.thinking?.length > 0
          ) {
            withoutReasoning = true;
            finishReason = null;
            this.logger.warn('Reasoning used up the output limit; asking again without it', {
              component: COMPONENT,
              runId,
              modelId: model.id,
              provider: model.provider
            });
            continue;
          }
          // Tools called, then no answer (only reasoning): the run's text would be
          // just the notes written between the calls, and a workflow step would
          // hand those on as its result. Asked once; not after the output limit,
          // which a second call would only hit again.
          if (
            canRetry &&
            calledTools &&
            !askedForAnswer &&
            !stepText.trim() &&
            finishReason !== 'length'
          ) {
            askedForAnswer = true;
            ctx.messages.push({ role: 'assistant', content: '(no answer)' });
            ctx.messages.push(nudgeMessage(EMPTY_ANSWER_NUDGE));
            this._ledger(ledgerId, RUN_LOG_EVENTS.MESSAGE_USER, {
              step: iteration,
              content: EMPTY_ANSWER_NUDGE,
              synthetic: 'nudge'
            });
            finishReason = null;
            continue;
          }
          const review = await runHooks(seams, 'onAnswer', ctx, {
            content,
            stepText,
            finishReason,
            iteration,
            canRetry,
            budgetReason
          });
          if (canRetry && typeof review?.retry === 'string' && review.retry) {
            if (review.error) {
              this._ledger(ledgerId, RUN_LOG_EVENTS.ERROR, {
                step: iteration,
                code: String(review.error.code || 'ANSWER_REJECTED'),
                message: String(review.error.message || 'Answer rejected'),
                recoverable: true
              });
            }
            // Providers refuse an empty assistant message; an empty answer
            // is still an answer the correction refers to.
            ctx.messages.push({ role: 'assistant', content: stepText || '(no answer)' });
            ctx.messages.push(nudgeMessage(review.retry));
            this._ledger(ledgerId, RUN_LOG_EVENTS.MESSAGE_USER, {
              step: iteration,
              content: review.retry,
              synthetic: 'nudge'
            });
            // `keep`: the answer was not wrong, only not the end (a goal that is
            // not met yet): it stays part of the run's content, and the next
            // turn's text follows it, after the seam's `separator`.
            if (review.keep !== true) content = '';
            else if (typeof review.separator === 'string') content += review.separator;
            finishReason = null;
            continue;
          }
          break;
        }

        if (toolExecution === 'caller') {
          // Degenerate run: hand the calls back; never execute, compact or ask.
          return buildResult('completed', {
            finishReason: 'tool_calls',
            toolCalls: toolCalls.map(c => ({
              id: c.id,
              index: c.index,
              name: c.function.name,
              arguments: repairToolArguments(c.function.arguments).args,
              rawArguments: c.function.arguments,
              metadata: c.metadata
            }))
          });
        }

        if (forceFinish) {
          finishReason = 'budget_exhausted';
          break;
        }

        const repairs = toolCalls.map(call => repairToolArguments(call.function.arguments));
        const assistantMessage = {
          role: 'assistant',
          content: result.content || null,
          // Replay the arguments the tools run with, as JSON. A call without
          // arguments streams `''` and broken JSON gets repaired; strict
          // OpenAI-compatible servers (Ollama) reject either in history.
          tool_calls: toolCalls.map((call, i) => ({
            ...call,
            function: { ...call.function, arguments: JSON.stringify(repairs[i].args) }
          }))
        };
        if (result.thoughtSignatures?.length)
          assistantMessage.thoughtSignatures = result.thoughtSignatures;
        if (result.providerContent) assistantMessage.providerContent = result.providerContent;
        ctx.messages.push(assistantMessage);

        // ── execute the tool calls (segment planner → batches) ──────────
        const resolved = toolCalls.map((call, i) => {
          const toolDef = matchTool(call.function.name, tools);
          const repair = repairs[i];
          const args = applyParameterDefaults(repair.args, toolDef);
          return { call, toolDef, args, argsRepaired: repair.repaired };
        });
        const batches = planToolBatches(resolved, policies.tools, {
          mayTakeOver: item => seamsMayTakeOver(seams, ctx, item)
        });
        const outcomes = new Array(resolved.length);
        // Circuit-breaker nudges (user messages): appended after all tool
        // results of the step, never between them.
        const nudges = [];
        let aborted = false;

        for (let groupIndex = 0; groupIndex < batches.length; groupIndex++) {
          const batch = batches[groupIndex];
          if (terminal || aborted) break;
          try {
            assertNotAborted();
          } catch (err) {
            aborted = err;
            break;
          }
          const settled = await Promise.all(
            batch.map(item =>
              this._executeOne(ctx, item, {
                seams,
                iteration,
                groupIndex,
                groupSize: batch.length,
                toolExecution
              }).catch(err => ({ position: item.position, error: err }))
            )
          );
          for (const outcome of settled) outcomes[outcome.position] = outcome;
          // The breaker counts the calls of the batch in the model's order, so
          // a tool is disabled the same way whichever call finished first.
          for (const outcome of [...settled].sort((a, b) => a.position - b.position)) {
            if (!outcome.breaker) continue;
            const nudge = await this._applyCircuitBreaker(ctx, outcome.breaker, {
              seams,
              iteration
            });
            if (nudge) nudges.push(nudge);
          }
          // An abort, or a hold that could not be read at a tool check: no
          // further batch runs, and the error ends the loop after the synthetic
          // results (an unknown hold fails the run, as at the model check).
          const abortedOutcome = settled.find(
            o => o.error && (isAbortError(o.error) || o.error.code === HOLDER_UNKNOWN)
          );
          if (abortedOutcome) aborted = abortedOutcome.error;
          const terminating = settled.find(o => o.terminate);
          if (terminating) terminal = terminating.terminate;
        }

        // Append messages in the model's original call order; calls that never ran
        // (abort / termination) get synthetic results so the transcript stays consistent.
        for (let i = 0; i < resolved.length; i++) {
          const item = resolved[i];
          const outcome = outcomes[i];
          if (outcome?.error && !isAbortError(outcome.error)) {
            ctx.messages.push({
              role: 'tool',
              tool_call_id: item.call.id,
              name: item.call.function.name,
              content: JSON.stringify({ error: true, message: outcome.error.message })
            });
            continue;
          }
          if (!outcome || outcome.error) {
            ctx.messages.push({
              role: 'tool',
              tool_call_id: item.call.id,
              name: item.call.function.name,
              content: JSON.stringify({
                error: true,
                message: aborted ? 'aborted' : 'not executed (turn ended)'
              })
            });
            continue;
          }
          for (const message of outcome.messages) ctx.messages.push(message);
        }
        for (const nudge of nudges) ctx.messages.push(nudge);

        if (aborted) throw aborted;
        if (terminal) return terminalResult(terminal);

        // ── failed calls sent again: only the newest attempt in full ────
        const retried = elideRetriedCallArguments(ctx.messages);
        if (retried.collapsed > 0) {
          // Per message, so a context figure anchored on a provider count is
          // rebased only by what was freed inside it.
          const freedByMessage = freedByMessageOf(ctx.messages, retried.messages);
          ctx.messages = retried.messages;
          promptAnchor = null;
          this.logger.info('Shortened the arguments of failed tool calls sent again', {
            component: COMPONENT,
            runId,
            iteration,
            collapsed: retried.collapsed,
            freedChars: retried.freedChars
          });
          this._ledger(ledgerId, RUN_LOG_EVENTS.CONTEXT_COMPACTION, {
            step: iteration,
            trigger: 'retried_call',
            collapsed: retried.collapsed,
            freedChars: retried.freedChars
          });
          await runHooks(seams, 'onCompaction', ctx, {
            trigger: 'retried_call',
            ...retried,
            freedByMessage,
            freedTokens: freedByMessage.reduce((sum, [, tokens]) => sum + tokens, 0)
          });
        }

        // ── proactive compaction ────────────────────────────────────────
        const knownTokens = promptAnchor
          ? promptAnchor.tokens +
            estimateTranscriptTokens(ctx.messages.slice(promptAnchor.messageCount))
          : undefined;
        if (policies.context.strategy === 'digest') {
          // Older tool batches become a findings digest (#3819). The next
          // model call sets the anchor anew before it is read again; the
          // live context figure is rebased by the `onCompaction` seam.
          let freed = await this._digestCompaction(ctx, {
            seams,
            iteration,
            knownTokens,
            runBudget,
            options
          });
          // Still near the window with the newest batch kept: it is condensed
          // too, before the run wraps up.
          if (ctx.compaction.condenseNewest) {
            ctx.compaction.condenseNewest = false;
            const known =
              Number.isFinite(knownTokens) && knownTokens > 0
                ? Math.max(0, knownTokens - freed)
                : undefined;
            const more = await this._digestCompaction(ctx, {
              seams,
              iteration,
              knownTokens: known,
              runBudget,
              options,
              keepNone: true
            });
            if (more === 0) this._wrapUpIfFull(ctx, options, known);
            freed += more;
          }
          if (freed === 0) this._wrapUpIfFull(ctx, options, knownTokens);
        } else {
          const compaction = compactIfOversized(ctx.messages, {
            thresholdTokens: policies.context.compactThresholdTokens,
            keepRecent: policies.context.compactKeepRecent,
            knownTokens
          });
          if (compaction.compacted) {
            const elided = elisionInfo(ctx.messages, compaction, {
              step: iteration,
              trigger: 'proactive',
              knownTokens
            });
            const freedByMessage = freedByMessageOf(ctx.messages, compaction.messages);
            ctx.messages = compaction.messages;
            promptAnchor = null;
            this.logger.info('Proactively compacted agent context', {
              component: COMPONENT,
              runId,
              iteration,
              collapsed: compaction.collapsed,
              freedChars: compaction.freedChars
            });
            this._ledger(ledgerId, RUN_LOG_EVENTS.CONTEXT_COMPACTION, elided);
            await runHooks(seams, 'onCompaction', ctx, {
              ...compaction,
              ...elided,
              freedByMessage
            });
          }
        }

        // ── force-finish gates: exactly one per iteration ───────────────
        // The recall tool only reads this run's own results: it keeps no turn going.
        const workingTools = tools.filter(t => !t.isCompactionRecall);
        if (workingTools.length > 0 && workingTools.every(t => ctx.disabledTools.has(t.id))) {
          forceFinish = true;
          forceReason = 'tools_dead';
          ctx.messages.push(nudgeMessage(ALL_TOOLS_DEAD_NUDGE));
          this._ledger(ledgerId, RUN_LOG_EVENTS.BUDGET_EXHAUSTED, {
            step: iteration,
            reason: 'tools_dead',
            limits: { maxTokensPerRun, maxToolRounds: maxRounds }
          });
        } else if (tokensUsedUp()) {
          closeTokenBudget(iteration);
        } else if (wrapUpDue) {
          forceFinish = true;
          forceReason = 'time';
          ctx.messages.push(nudgeMessage(TIME_WRAP_UP_NUDGE));
          this._ledger(ledgerId, RUN_LOG_EVENTS.BUDGET_EXHAUSTED, {
            step: iteration,
            reason: 'time',
            limits: { maxTokensPerRun, maxToolRounds: maxRounds }
          });
        } else if (iteration >= maxRounds - 1) {
          forceFinish = true;
          forceReason = 'rounds';
          ctx.messages.push(
            nudgeMessage(searchesAtRoundCap() ? ROUND_CAP_SEARCH_NUDGE : ROUND_CAP_NUDGE)
          );
          this._ledger(ledgerId, RUN_LOG_EVENTS.BUDGET_EXHAUSTED, {
            step: iteration,
            reason: 'rounds',
            limits: { maxTokensPerRun, maxToolRounds: maxRounds }
          });
        }
      }

      const status =
        forceFinish && finishReason === 'budget_exhausted' ? 'budget_exhausted' : 'completed';
      return buildResult(status);
    } catch (caught) {
      // A model call or tool cut short by the wall-clock deadline surfaces as
      // an abort; report it as the budget failure it is.
      const err = deadline?.signal.aborted && isAbortError(caught) ? wallClockError() : caught;
      const llmErr = isLLMError(err) ? err : null;
      // A failed model call is already in the ledger, written by the client.
      const ledgered = isErrorLedgered(err, ledgerId);
      if (isAbortError(err)) {
        if (!ledgered) {
          this._ledger(ledgerId, RUN_LOG_EVENTS.ERROR, {
            step: iteration,
            code: LLM_ERROR_CODES.ABORTED,
            message: err.message,
            recoverable: false
          });
        }
        return buildResult('aborted', { error: err, finishReason: 'aborted' });
      }
      if (!ledgered) {
        this._ledger(ledgerId, RUN_LOG_EVENTS.ERROR, {
          step: iteration,
          code: llmErr?.code || 'LOOP_ERROR',
          message: err.message,
          providerCode: llmErr?.providerCode ?? null,
          status: llmErr?.status ?? null,
          recoverable: false
        });
      }
      return buildResult('error', { error: err, finishReason: 'error' });
    } finally {
      if (deadlineTimer) deadlineTimer.clear();
      unregisterClock();
      if (wrapUpTimer) wrapUpTimer.clear();
      unregisterWrapUp();
    }
  }

  /**
   * Store the tool message's content as the model got it (the bounded wrapper
   * of a spilled result, the full text otherwise) when the ledger's preview
   * would cut it. Null when the preview holds it, the ledger does not
   * persist, or the write failed: a resume then treats the call as having no
   * result it can hand back.
   * @private
   * @returns {Promise<Object|null>}
   */
  async _spillToolContent(ctx, content, { call, iteration }) {
    if (typeof content !== 'string' || content.length <= PREVIEW_CHARS) return null;
    if (!ctx.ledgerId || typeof ctx.runLog?.spill !== 'function') return null;
    try {
      return await ctx.runLog.spill(
        ctx.ledgerId,
        `tool-content-${iteration}-${call.id || call.index || 0}`,
        content,
        looksLikeJson(content) ? 'application/json' : 'text/plain'
      );
    } catch (err) {
      this.logger.warn('Tool message spill failed; a resume cannot hand this result back', {
        component: COMPONENT,
        runId: ctx.runId,
        error: err.code || err.message
      });
      return null;
    }
  }

  /**
   * Keep the transcript bounded: a tool result above
   * `policies.context.spillThresholdBytes` is stored in the run's spill store
   * (when the ledger persists) and replaced by a preview plus reference, so a
   * large tool response neither fills the heap nor the next model call.
   * @private
   * @returns {Promise<{message: Object, bytes: number, spillRef: Object|null}>}
   */
  async _boundToolMessage(ctx, message, { call, toolId, iteration }) {
    const content = message?.content;
    const bytes = typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : 0;
    const threshold = ctx.policies.context.spillThresholdBytes;
    if (typeof content !== 'string' || !threshold || bytes <= threshold) {
      return { message, bytes, spillRef: null };
    }
    let spillRef = null;
    if (ctx.ledgerId && typeof ctx.runLog?.spill === 'function') {
      try {
        spillRef = await ctx.runLog.spill(
          ctx.ledgerId,
          `tool-${iteration}-${call.id || call.index || 0}`,
          content,
          looksLikeJson(content) ? 'application/json' : 'text/plain'
        );
      } catch (err) {
        this.logger.warn('Tool result spill failed; keeping the preview only', {
          component: COMPONENT,
          runId: ctx.runId,
          tool: toolId,
          error: err.message
        });
      }
    }
    const previewChars = Math.min(SPILL_PREVIEW_CHARS, threshold);
    const bounded = {
      truncated: true,
      bytes,
      preview: content.slice(0, previewChars),
      ...(spillRef ? { spill: { path: spillRef.path, sha256: spillRef.sha256 } } : {}),
      note:
        `Tool result of ${bytes} bytes exceeded the transcript limit of ${threshold} bytes; ` +
        `only the first ${previewChars} characters are included.`
    };
    this.logger.info('Tool result exceeded the transcript limit', {
      component: COMPONENT,
      runId: ctx.runId,
      tool: toolId,
      bytes,
      threshold,
      spilled: !!spillRef
    });
    return { message: { ...message, content: JSON.stringify(bounded) }, bytes, spillRef };
  }

  /**
   * Write the run's events to disk now (`RunLog.flushRun`).
   *
   * A write that fails is logged and the call goes on, as it did before the
   * flush rule: the events stay buffered and the next flush writes them. A
   * call is not refused because the disk failed.
   *
   * @private
   * @param {Object} ctx - the run context
   * @param {string} toolId - the call it is for, for the log
   * @param {string} when - `before the call` or `after the call`, for the log
   * @returns {Promise<boolean>} whether the run's events are on disk
   */
  async _flushRun(ctx, toolId, when) {
    if (!ctx.ledgerId || typeof ctx.runLog?.flushRun !== 'function') return false;
    try {
      return await ctx.runLog.flushRun(ctx.ledgerId);
    } catch (err) {
      this.logger.warn(`The run ledger could not be written ${when}`, {
        component: COMPONENT,
        runId: ctx.runId,
        toolId,
        error: err?.message
      });
      return false;
    }
  }

  /**
   * Execute one tool call inside its span (`execute_tool {tool}`): what the
   * tool calls out to (a search, an MCP server, a sub-agent) becomes its child.
   * See {@link AgentLoop#_executeOneTraced}.
   */
  async _executeOne(ctx, item, opts) {
    const toolId = item?.toolDef?.id || item?.call?.function?.name;
    const span = startToolSpan({
      toolDef: item?.toolDef,
      toolId,
      callId: item?.call?.id,
      origin: activityOriginOf(item?.toolDef)
    });
    // What came of the call, filled in as it goes, for the record of what an
    // agent changed.
    const change = { result: null, allowedBy: null };
    try {
      return await span.run(() => this._executeOneTraced(ctx, item, opts, span, change));
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      span.end();
      if (change.result) {
        auditAgentToolCall({
          run: ctx.meta?.run ?? null,
          refs: ctx.refs,
          runId: ctx.runId,
          toolDef: item.toolDef,
          toolId,
          ...change
        });
      }
    }
  }

  /**
   * Execute one resolved tool call through the seams.
   * @private
   * @returns {Promise<{position:number, messages:Array, terminate?:Object}>}
   */
  async _executeOneTraced(
    ctx,
    item,
    { seams, iteration, groupIndex, groupSize = 1, toolExecution, resumed = false },
    span,
    change
  ) {
    const { call, toolDef, argsRepaired, position } = item;
    // A guardrail may put placeholders into the arguments (`preTool`): the
    // tool gets, and the ledger keeps, what was sent.
    let { args } = item;
    const toolId = toolDef?.id || call.function.name;
    const name = call.function.name;
    const ledgerId = ctx.ledgerId;
    const started = Date.now();
    const messages = [];
    // A call that shares its batch with others says so, and where it stands
    // in the model's order: its row is placed by that, whichever call of the
    // batch starts or finishes first. A call that runs alone carries neither.
    const sideBySide = groupSize > 1 ? { parallelGroup: groupIndex, callIndex: position } : null;
    const info = {
      call,
      toolDef,
      toolId,
      name,
      args,
      argsRepaired,
      iteration,
      groupIndex,
      ...(sideBySide ? { sideBySide } : {})
    };
    const display = startedDisplayOf(toolDef);

    if (ctx.signal?.aborted) throw abortError('Agent loop aborted (cancelled or timed out)');

    // Refused before any seam sees it, so it asks for no approval, is taken
    // over by no passthrough and shows nothing starting: a tool withdrawn for
    // the rest of the turn and a search withdrawn for the wrap-up (a model can
    // still repeat a call it saw earlier in the turn), and arguments the tool's schema wants as JSON that came as
    // broken text, which the tool could only fail on.
    const brokenJson = toolDef ? brokenJsonArguments(args, toolDef) : [];
    const refused =
      toolDef && ctx.disabledTools.has(toolDef.id)
        ? { result: DISABLED_RESULT, error: { message: DISABLED_RESULT.message } }
        : ctx.compaction?.wrapUp && gathers(toolDef)
          ? { result: WITHDRAWN_RESULT, error: { message: WITHDRAWN_RESULT.message } }
          : brokenJson.length > 0
            ? {
                result: {
                  error: true,
                  code: 'INVALID_ARGUMENTS',
                  message: 'The arguments are not valid. Fix each problem and call the tool again.',
                  errors: brokenJson
                },
                error: { message: 'The tool refused the call', code: 'INVALID_ARGUMENTS' }
              }
            : null;
    if (refused) {
      const content = JSON.stringify(refused.result);
      const callId = call.id || `${call.index}`;
      this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_CALL, {
        step: iteration,
        callId,
        toolId,
        name,
        ...display,
        args,
        argsRepaired,
        execution: toolExecution,
        parallelGroup: groupIndex,
        ...(sideBySide ? { callIndex: position } : {})
      });
      this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_RESULT, {
        step: iteration,
        callId,
        toolId,
        name,
        resultPreview: previewValue(content),
        resultBytes: content.length,
        error: { ...refused.error, rateLimited: false },
        durationMs: 0
      });
      messages.push({ role: 'tool', tool_call_id: call.id, name, content });
      // Broken arguments count as a failed call, so a model that keeps sending
      // them loses the tool instead of repeating it until the rounds run out.
      const breaker =
        brokenJson.length > 0 && !ctx.disabledTools.has(toolId)
          ? {
              toolId,
              toolDef,
              verdict: { failed: true, rateLimited: false, message: refused.result.message }
            }
          : null;
      return { position, messages, terminate: null, ...(breaker ? { breaker } : {}) };
    }

    // pre-tool seams may take the call over (approval gate, question, passthrough)
    const handled = await runHooks(seams, 'preTool', ctx, info);
    args = info.args;
    const masked = info.argsMasked === true ? { argsMasked: true } : {};
    if (handled) {
      if (toolDef) Object.assign(change, takenOverChange(handled, info));
      const handledCallId = call.id || `${call.index}`;
      this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_CALL, {
        step: iteration,
        callId: handledCallId,
        toolId,
        name,
        ...display,
        args,
        argsRepaired,
        ...masked,
        execution: handled.execution || (toolDef?.passthrough ? 'passthrough' : 'clarification'),
        parallelGroup: groupIndex,
        ...(sideBySide ? { callIndex: position } : {})
      });
      // A call a seam refused (a passthrough plan that is not valid) has a result
      // the model reads; without it the call would stand open in the ledger.
      if (handled.refusal) {
        this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_RESULT, {
          step: iteration,
          callId: handledCallId,
          toolId,
          name,
          resultPreview: previewValue(handled.refusal.content),
          resultBytes: handled.refusal.content.length,
          error: {
            message: 'The tool refused the call',
            ...(handled.refusal.code ? { code: String(handled.refusal.code) } : {}),
            rateLimited: false
          },
          durationMs: 0
        });
        // Told not to call the tool again in this turn: it goes, or the model
        // calls it again regardless and can reason in circles over the
        // contradiction until its output runs out (k3s01, Qwen3.6).
        if (handled.refusal.withdraw === true && !ctx.disabledTools.has(toolId)) {
          ctx.disabledTools.add(toolId);
          this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_DISABLED, {
            step: iteration,
            toolId,
            reason: 'policy',
            failures: 0,
            lastMessage: String(handled.refusal.code || '').slice(0, 200)
          });
        }
      } else if (handled.recordResult && typeof handled.message?.content === 'string') {
        // A call a seam refused for good (a guardrail stopped it) did not run:
        // its stand-in result goes into the log too, so a run resumed after a
        // restart hands it back instead of asking whether the call ran.
        const content = handled.message.content;
        // A long one (an admin's message with quotes) is kept whole, as a
        // tool's own result is: a resume rejects a cut preview.
        const contentSpill = await this._spillToolContent(ctx, content, { call, iteration });
        this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_RESULT, {
          step: iteration,
          callId: handledCallId,
          toolId,
          name,
          resultPreview: previewValue(content),
          resultBytes: Buffer.byteLength(content, 'utf8'),
          ...(contentSpill ? { contentSpill } : {}),
          durationMs: 0
        });
      }
      if (handled.message) messages.push(handled.message);
      if (Array.isArray(handled.messages)) messages.push(...handled.messages);
      return { position, messages, terminate: handled.terminate || null };
    }

    const callId = call.id || `${call.index}`;
    const callKey = callKeyOf(ctx, callId, iteration);
    // A `delegate` call: its sub-agent, kept so a chat rebuilt from the log
    // shows the row the live stream did (`delegation/childRows.js`).
    const startedChild = startedChildOf(ctx.runId, info);
    this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_CALL, {
      step: iteration,
      callId,
      toolId,
      name,
      ...display,
      args,
      argsRepaired,
      ...masked,
      execution: toolExecution,
      parallelGroup: groupIndex,
      ...(sideBySide ? { callIndex: position } : {}),
      ...(startedChild ? { child: startedChild } : {})
    });
    // The flush rule (docs/run-ledger.md): a call that may change something is
    // on disk before it runs, and so is the call an approval allowed (the
    // approval is used up once it is there). A continuation that finds the
    // call without a result knows it started, and does not run it again.
    const durable = mustRecordBeforeRun(toolDef, { resumed });
    if (durable) {
      await this._flushRun(ctx, toolId, 'before the call');
      // The order is fixed: the call is on disk with its epoch, then the
      // holder is checked, then the tool runs. A holder that was taken over
      // runs nothing; the new one finds the call without a result and does
      // not repeat it (`run/jobs/fencing.js`).
      try {
        await checkHold('tool');
      } catch (error) {
        if (error?.code === HOLDER_UNKNOWN) {
          // Whether this process still holds the run could not be read: the
          // tool does not run, and the run fails (as at the model check). The
          // call gets its result, which says so: no call is left on disk
          // without one. Had this process lost the run, the record is late
          // and a resume leaves it out.
          this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_RESULT, {
            step: iteration,
            callId,
            toolId,
            name,
            resultPreview: { error: true, reason: 'not_run' },
            error: { code: 'NOT_RUN', message: 'The tool was not run', rateLimited: false },
            durationMs: 0,
            // A sub-agent that never started ends here too, or a rebuilt
            // chat keeps its row running.
            ...(startedChild ? { child: endedChildOf(ctx.runId, info) } : {})
          });
        }
        throw error;
      }
    }
    // A name the model made up is no tool, and the caller runs its own tools.
    if (toolDef && toolExecution === 'server') {
      const chatId = this.runLog?.getRunMeta?.(ledgerId)?.refs?.chatId ?? null;
      countToolCall({ toolId, runId: ctx.runId, chatId });
    }
    if (ctx.channel?.onToolStart) await ctx.channel.onToolStart(info, ctx);

    let message;
    let rawResult;
    let failure = null;
    // Files a seam took out of the result before it was serialised (`liftResult`).
    let lifted = null;
    // Whether the postTool filter already read the result, and replaced it.
    let resultFiltered = false;
    let resultReplaced = false;
    // Sources the call reports beside its result (services/sources/toolCallScope).
    const reported = [];
    // Where the call looked (projects, a search profile), by name, beside its result.
    const places = [];
    if (!toolDef) {
      const available = ctx.tools.map(t => t.id).filter(Boolean);
      const safeMessage =
        `Tool '${String(name).slice(0, 80)}' is not registered for this agent. ` +
        `Available tools: ${available.length ? available.join(', ') : '(none)'}. ` +
        `Pick one of those or stop calling tools.`;
      rawResult = { error: true, reason: 'tool_not_registered', message: safeMessage };
      message = {
        role: 'tool',
        tool_call_id: call.id,
        name,
        content: JSON.stringify(rawResult)
      };
      await runHooks(seams, 'onHallucinated', ctx, {
        ...info,
        availableTools: available,
        message: safeMessage
      });
    } else {
      try {
        if (toolDef.isCompactionRecall) {
          // A condensed result read again by ref (#3819): answered from this
          // run's own results, never from a path the model names.
          rawResult = await this._recall(ctx, args, info);
        } else if (toolDef.isToolSearch && ctx.toolSearch) {
          // `search_tools` answers from the tools this request left out, and
          // what it finds joins the tools the model is offered from its next
          // step on (`availableTools` is read again on every round).
          const { text, found } = ctx.toolSearch.search(args);
          for (const tool of found) {
            if (!ctx.tools.some(t => t.id === tool.id)) ctx.tools.push(tool);
          }
          rawResult = text;
        } else {
          if (typeof ctx.request.executeTool !== 'function') {
            throw new LLMError(`No tool executor configured for '${toolId}'`, {
              code: LLM_ERROR_CODES.INVALID_REQUEST,
              providerCode: 'NO_TOOL_EXECUTOR'
            });
          }
          // The call is about to run; for a call that may change something,
          // the ledger holds it.
          killPoint('after-tool-start');
          // Until it returns, nobody knows whether it took effect.
          Object.assign(change, { result: 'unknown', allowedBy: info.allowedBy ?? 'not_needed' });
          rawResult = await raceAbort(
            () =>
              runToolCallScope(
                reported,
                () =>
                  ctx.request.executeTool(call, {
                    toolDef,
                    toolId,
                    args,
                    ctx,
                    info,
                    signal: ctx.signal,
                    // The same for every attempt of this call, so a tool can
                    // tell a repeat from a new call.
                    ...(ctx.runId ? { idempotencyKey: `${ctx.runId}:${callKey}` } : {})
                  }),
                ctx.toolTurn,
                places
              ),
            ctx.signal,
            () => abortError('Agent loop aborted (cancelled or timed out)')
          );
        }
        if (
          rawResult &&
          typeof rawResult === 'object' &&
          rawResult.role === 'tool' &&
          rawResult.tool_call_id
        ) {
          message = rawResult;
          rawResult = undefined;
        } else {
          // An admin's postTool hook reads the result first (services/loop/
          // seams/toolPolicySeam.js), so a result it replaces or withholds
          // never has its files stored.
          const filtered = { rawResult };
          await runHooks(seams, 'filterResult', ctx, info, filtered);
          rawResult = filtered.rawResult;
          let replacedText = null;
          if (filtered.replaced) {
            resultReplaced = true;
            if (typeof filtered.content === 'string') replacedText = filtered.content;
          } else {
            // A seam may take binary payloads out of the result (an MCP tool's
            // base64 blocks) before it is serialised and bounded, so they never
            // reach the transcript or the run log's spill store.
            const holder = { rawResult };
            await runHooks(seams, 'liftResult', ctx, info, holder);
            rawResult = holder.rawResult;
            lifted = holder.lifted || null;
          }
          message = {
            role: 'tool',
            tool_call_id: call.id,
            name,
            content: replacedText ?? serializeToolContent(rawResult)
          };
          resultFiltered = true;
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        failure = err;
        rawResult = {
          error: true,
          message: `Tool execution failed: ${err.message || 'Unknown error'}`
        };
        message = { role: 'tool', tool_call_id: call.id, name, content: JSON.stringify(rawResult) };
      }
    }

    // A seam may replace the result before it is bounded and spilled (an
    // admin's postTool hook, services/loop/seams/toolPolicySeam.js), so the
    // spill, a later recall and the postTool seams all hold what it left. A
    // result the tool returned as a message, or a failure, is read here.
    if (!resultFiltered) {
      const filtered = { rawResult, message };
      await runHooks(seams, 'filterResult', ctx, info, filtered);
      ({ rawResult, message } = filtered);
      if (filtered.replaced) resultReplaced = true;
    }
    // A replaced result brings none of what the tool reported on the side.
    if (resultReplaced) reported.length = 0;

    // Whether the call failed, from the result as the tool returned it: once an
    // oversized result is bounded, the transcript holds a preview wrapper that
    // no longer says so.
    // Only a result the loop condensed may start like a condensed stub.
    if (isCondensedContent(message.content)) {
      message = { ...message, content: escapeCondensedPrefix(message.content) };
    }
    const callFailed =
      !!failure || classifyToolResult(message).failed || isFailedResult(message.content);
    if (callFailed && call.id) ctx.compaction?.failedCallIds.add(call.id);
    if (change.result) Object.assign(change, endedChange(failure, callFailed, change));
    watchForCircles(ctx, {
      toolId,
      args,
      result: message.content,
      round: iteration,
      acted: !callFailed && !gathers(toolDef)
    });
    const bound = await this._boundToolMessage(ctx, message, { call, toolId, iteration });
    const outcome = {
      rawResult,
      message: bound.message,
      durationMs: Date.now() - started,
      error: failure,
      ...(places.length ? { places } : {}),
      ...(lifted ? { lifted } : {}),
      // What the call found, taken from the full result: the previews that
      // reach clients are too short to hold it (see services/sources).
      sources: extractToolSources({
        toolId,
        toolDef,
        args,
        result: rawResult ?? message.content,
        reported,
        failed: !!failure
      }),
      // What the call came to, declared from the full result: how many hits a
      // search returned, whether a read delivered text (`resultCount`,
      // `readOutcome`; absent when the result does not say).
      ...extractToolOutcome({
        toolId,
        toolDef,
        args,
        result: rawResult ?? message.content,
        failed: !!failure
      })
    };
    await runHooks(seams, 'postTool', ctx, info, outcome);
    // No tool result poses as a message of the person (`shared/steerMarker.js`).
    outcome.message = withoutSteerMarker(outcome.message);
    // A guardrail that masks tool results marked this one (`filterResult`):
    // `LLMClient` sends it to the model with placeholders.
    if (Array.isArray(info.guardrailMask) && info.guardrailMask.length) {
      outcome.message = { ...outcome.message, guardrailMask: [...info.guardrailMask] };
    }
    messages.push(outcome.message);

    const verdict = classifyToolResult(outcome.message);
    endToolSpan(span, {
      origin: outcome.activityOrigin || display.activityOrigin,
      outcome: toolCallOutcomeOf(outcome, { failed: callFailed }),
      count: outcome.resultCount,
      bytes: bound.bytes,
      failed: verdict.failed || callFailed,
      rateLimited: verdict.rateLimited
    });
    // Where a search or fetch looked, and what it came to: the server's own
    // decision, counted so a call it cannot place shows up.
    if (display.activityKind === 'search' || display.activityKind === 'fetch') {
      recordToolCall(
        outcome.activityOrigin || display.activityOrigin,
        toolCallOutcomeOf(outcome, { failed: callFailed })
      );
    }
    // What the model got, when the preview cannot hold it: a run continued
    // after a restart hands the model exactly this (`run/jobs/resume.js`).
    const contentSpill = await this._spillToolContent(ctx, outcome.message.content, {
      call,
      iteration
    });
    const endedChild = startedChild ? endedChildOf(ctx.runId, info) : null;
    this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_RESULT, {
      step: iteration,
      callId,
      toolId,
      name,
      resultPreview: previewValue(outcome.message.content),
      resultBytes: bound.bytes,
      ...(bound.spillRef ? { spillRef: bound.spillRef } : {}),
      ...(contentSpill ? { contentSpill } : {}),
      error: verdict.failed
        ? { message: verdict.message, rateLimited: verdict.rateLimited }
        : undefined,
      durationMs: outcome.durationMs,
      hasImage: !!outcome.message.imageData,
      knowledgeSource: outcome.knowledgeSource,
      ...(outcome.activityOrigin ? { activityOrigin: outcome.activityOrigin } : {}),
      ...(endedChild ? { child: endedChild } : {}),
      ...(Number.isInteger(outcome.resultCount) ? { resultCount: outcome.resultCount } : {}),
      ...(outcome.readOutcome ? { readOutcome: outcome.readOutcome } : {}),
      ...(outcome.places?.length ? { places: outcome.places } : {}),
      // A run continued after a restart hands the result back masked (#4434).
      ...(outcome.message.guardrailMask ? { guardrailMask: outcome.message.guardrailMask } : {})
    });
    // The outcome of a call that may have changed something is on disk too: a
    // continuation reuses it instead of asking what happened.
    if (durable) await this._flushRun(ctx, toolId, 'after the call');
    killPoint('after-result-stored');
    if (outcome.sources) {
      await ctx.addSources(outcome.sources, {
        step: iteration,
        callId: call.id || `${call.index}`,
        toolId
      });
    }
    if (ctx.channel?.onToolEnd) await ctx.channel.onToolEnd({ ...info, outcome, verdict }, ctx);

    // The circuit breaker runs after the batch, in the model's call order
    // (`_applyCircuitBreaker`), so whether a tool is disabled does not depend
    // on which call of a batch finishes first.
    return {
      position,
      messages,
      terminate: outcome.terminate || null,
      breaker: { toolId, toolDef, verdict }
    };
  }

  /**
   * The circuit breaker for one call that ran:
   * counts its failure, and disables the tool for the rest of the segment once
   * it failed in too many steps in a row (or was rate-limited too often). Run once per
   * call, after its batch, in the model's call order.
   *
   * @private
   * @returns {Promise<Object|null>} the nudge to append after the step's tool
   *   results when this call disabled the tool, else null
   */
  async _applyCircuitBreaker(ctx, { toolId, toolDef, verdict }, { seams, iteration }) {
    const ledgerId = ctx.ledgerId;
    const runId = ctx.runId;
    const key = toolId;
    if (verdict.failed) {
      if (verdict.rateLimited) ctx._rateLimitFails = bump(ctx._rateLimitFails, key);
      // Calls of one step were all written before the model saw the first
      // error, so together they are one try: it gets to correct them.
      if (ctx._failedInStep?.get(key) !== iteration) {
        ctx._consecutiveFails = bump(ctx._consecutiveFails, key);
        ctx._failedInStep = new Map(ctx._failedInStep).set(key, iteration);
      }
    } else {
      ctx._consecutiveFails = reset(ctx._consecutiveFails, key);
      ctx._failedInStep?.delete(key);
    }
    const rl = ctx._rateLimitFails?.get(key) || 0;
    const streak = ctx._consecutiveFails?.get(key) || 0;
    const { maxRateLimitFailures, maxConsecutiveFailures } = ctx.policies.tools;
    const tripped =
      (verdict.rateLimited && rl >= maxRateLimitFailures) || streak >= maxConsecutiveFailures;
    if (tripped && !ctx.disabledTools.has(key)) {
      ctx.disabledTools.add(key);
      const reason = rl >= maxRateLimitFailures ? 'rate_limited' : 'repeated_failures';
      const count = reason === 'rate_limited' ? rl : streak;
      this.logger.warn('Tool circuit-broken — withholding for this segment', {
        component: COMPONENT,
        runId,
        tool: key,
        reason,
        failures: count
      });
      this._ledger(ledgerId, RUN_LOG_EVENTS.TOOL_DISABLED, {
        step: iteration,
        toolId: key,
        reason,
        failures: count,
        lastMessage: verdict.message?.slice(0, 200)
      });
      await runHooks(seams, 'onCircuitBroken', ctx, {
        tool: key,
        reason,
        failures: count,
        lastMessage: verdict.message,
        iteration
      });
      return nudgeMessage(
        toolDisabledNudge({
          toolId: key,
          reason,
          count,
          message: verdict.message,
          isSearch: isCitationProducing(toolDef)
        })
      );
    }
    return null;
  }

  /**
   * Offer the tool that reads a condensed result again, once per run.
   * @private
   */
  _offerRecall(ctx) {
    if (ctx.policies.context.maxRecallsPerRun <= 0) return;
    if (ctx.tools.some(tool => tool?.id === RECALL_TOOL_ID)) return;
    ctx.tools.push(recallToolDefinition(ctx.request.language));
  }

  /**
   * Proactive compaction with a findings digest (#3819): when the prompt is
   * over the threshold, the oldest complete tool batches are condensed until
   * it is projected at `compactTargetShare` of the threshold. The decision
   * uses the provider's count (`knownTokens`), which holds the tool
   * definitions; only without one is the transcript estimated, tool
   * definitions included.
   *
   * The summary model pulls the facts out (`summarizeCalls`); when it fails,
   * the same batches still get a digest of their calls and sources, marked
   * `lossy`. After two failures, or `maxCompactionsPerRun` digests, the run
   * goes on with such digests without asking the model. An abort of the run
   * is thrown.
   *
   * @private
   * @returns {Promise<number>} the tokens freed (0 when nothing was condensed)
   */
  async _digestCompaction(
    ctx,
    { seams, iteration, knownTokens, runBudget, options, overflow = false, keepNone = false }
  ) {
    const policy = ctx.policies.context;
    const threshold = policy.compactThresholdTokens;
    const tokensBefore =
      Number.isFinite(knownTokens) && knownTokens > 0
        ? Math.round(knownTokens)
        : estimateTranscriptTokens(ctx.messages) + toolDefinitionTokens(ctx.offeredTools);
    // Near the model's window the next call may be refused as too long: then
    // neither the cooldown nor the second kept batch stands in the way. A
    // model whose output cap is large next to its window has its answer line
    // below the threshold: it condenses from there, before it would wrap up.
    const answerLine = this._answerLine(ctx, options);
    if (!overflow && tokensBefore <= Math.min(threshold, answerLine)) return 0;

    const state = ctx.compaction;
    const urgent = overflow || tokensBefore > answerLine;
    // The last compaction could not bring the prompt under the threshold (what
    // cannot be condensed — the system prompt, uploads, digests — is that
    // large): the next one waits until the prompt has grown by a tenth of the
    // threshold, instead of paying a summary call on every step.
    if (
      !urgent &&
      state.lastTokensAfter > threshold &&
      tokensBefore < state.lastTokensAfter + threshold * MIN_COMPACTION_PROGRESS
    ) {
      return 0;
    }
    const toolOf = name => matchTool(name, ctx.tools);
    const targetTokens = Math.floor(threshold * policy.compactTargetShare);
    // How many of the newest batches the selection kept as they are.
    let kept = keepNone ? 0 : overflow ? 1 : policy.digestKeepRecentBatches;
    let selection = selectBatches(ctx.messages, {
      tokensBefore,
      // After an overflow the estimate is below what the provider counted:
      // everything but the newest batch goes.
      targetTokens: overflow ? 0 : targetTokens,
      keepRecentBatches: kept,
      toolOf
    });
    // Urgent and the kept batches are what fills the window (large results,
    // a small window): keep only the newest, which the model has not read.
    if (urgent && !overflow && selection.projectedTokens > targetTokens && kept > 1) {
      kept = 1;
      selection = selectBatches(ctx.messages, {
        tokensBefore,
        targetTokens,
        keepRecentBatches: 1,
        toolOf
      });
    }
    // Still above the line with only the newest batch kept: that batch is
    // condensed too. The answer needs the room more than the raw pages do,
    // and its facts are in the notes.
    if (urgent && kept > 0 && selection.projectedTokens > answerLine) {
      kept = 0;
      selection = selectBatches(ctx.messages, {
        tokensBefore,
        targetTokens: overflow ? 0 : targetTokens,
        keepRecentBatches: 0,
        toolOf
      });
    }
    const { batches, freedTokens: projectedFreed } = selection;
    // Too little to free for what a compaction costs (a summary call, the
    // prompt cache from the first condensed message on, and of the tool list
    // when the recall tool joins it): left as it is. After an overflow any
    // room helps.
    if (
      batches.length === 0 ||
      (!overflow && projectedFreed < tokensBefore * MIN_COMPACTION_PROGRESS)
    ) {
      return 0;
    }
    const calls = collectCalls(ctx.messages, batches, { nextRef: state.nextRef, toolOf });
    if (calls.length === 0) return 0;
    // A digest never makes the transcript longer: it gets at most the room
    // the results leave, and results too short for one are left as they are.
    const digestNumber = state.digests + 1;
    const digestRoom = digestRoomOf(ctx.messages, calls, digestNumber);
    if (digestRoom < MIN_DIGEST_CHARS) return 0;
    // Nor more tokens: a repetitive result can count fewer than shorter,
    // denser notes. What a digest frees, by the same estimate as the prompt.
    const replaced = estimateTranscriptTokens(calls.map(call => ctx.messages[call.index]));
    const freedBy = text => {
      const next = applyDigest(ctx.messages, calls, text, digestNumber);
      return replaced - estimateTranscriptTokens(calls.map(call => next[call.index]));
    };
    // The smallest digest — calls and sources only — must free tokens with
    // whatever reason it may come to name, or the results are left as they
    // are: it is what a digest falls back to when a larger one would not.
    const smallest = reason =>
      renderDigest({
        number: digestNumber,
        calls,
        fallbackReason: reason,
        maxChars: MIN_DIGEST_CHARS
      });
    if ([null, ...DIGEST_FALLBACK_REASONS].some(reason => freedBy(smallest(reason).text) <= 0)) {
      return 0;
    }

    const started = Date.now();
    const compactionId = `cmp-${crypto.randomUUID().slice(0, 8)}`;
    const summaryModel = ctx.request.summaryModel || ctx.model;
    const info = {
      compactionId,
      step: iteration,
      trigger: overflow ? 'overflow' : 'proactive',
      strategy: 'digest',
      tokensBefore,
      itemsSummarised: calls.length,
      kinds: kindsOf(calls, toolDef => startedDisplayOf(toolDef).activityKind)
    };
    state.nextRef += calls.length;
    for (const call of calls) {
      state.archive.set(call.ref, {
        ref: call.ref,
        name: call.name,
        args: call.args,
        callId: call.callId,
        content: call.content,
        // Read back by `recall_tool_result`: masked as when the tool ran.
        ...(call.guardrailMask ? { guardrailMask: call.guardrailMask } : {})
      });
    }
    await runHooks(seams, 'onCompactionStart', ctx, info);

    // The model is asked while it has not failed twice and the run is under its
    // cap — never after an overflow, which must free room before the retry.
    // The notes of the run are bounded: once their share of the window is
    // used up, a digest keeps calls and sources only, without a summary
    // call, and the run wraps up — more results could not be kept.
    const notesLeftTokens = this._notesLeftTokens(ctx, options);
    const notesLeft = Math.floor(notesLeftTokens * NOTES_CHARS_PER_TOKEN);
    const notesFull = notesLeft < MIN_DIGEST_CHARS;
    const useModel =
      !overflow && !notesFull && state.failures < 2 && state.count < policy.maxCompactionsPerRun;
    let summary = null;
    let fallbackReason = null;
    // A result over the spill threshold is a preview in the transcript: the
    // summary reads the original (the transcript stays bounded), or the
    // digest says the result was only partly read.
    const unread = useModel ? await this._readSpilledForSummary(ctx, calls) : 0;
    if (useModel) {
      try {
        summary = await summarizeCalls({
          llmClient: this.llmClient,
          model: summaryModel,
          calls,
          task: taskOf(ctx.messages),
          signal: ctx.signal,
          timeoutMs: policy.summaryTimeoutMs,
          maxTokens: policy.summaryMaxTokens,
          // The user the turn runs for: usage limits and reports count the summary.
          options: options.user ? { user: options.user } : {},
          language: ctx.request.language,
          // The room its lines have once condensed: told to the model, so it
          // chooses what to drop instead of losing the end of the notes.
          roomChars: factsRoomOf(
            Math.min(policy.maxDigestChars, digestRoom, Math.max(MIN_DIGEST_CHARS, notesLeft))
          ),
          telemetry: {
            // No ledger run of its own: the turn's `context/compaction` records it.
            autoRun: false,
            kind: 'utility',
            purpose: 'context-compaction',
            appId: ctx.refs.appId,
            chatId: ctx.refs.chatId,
            executionId: ctx.refs.executionId,
            reportUser: ctx.request.user ?? null
          }
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        // Stopped (or out of time) while the digest was written: the run ends as it would mid-step.
        if (ctx.signal?.aborted) throw abortError('Agent loop aborted (cancelled or timed out)');
        summary = null;
        this.logger.warn('Findings digest failed', {
          component: COMPONENT,
          runId: ctx.runId,
          error: err?.message
        });
      }
      fallbackReason = summaryFailureOf(summary, calls) || (unread > 0 ? 'summary_partial' : null);
      if (fallbackReason === 'summary_failed' || fallbackReason === 'summary_empty') {
        state.failures += 1;
      }
    } else {
      if (overflow) fallbackReason = 'context_overflow';
      else fallbackReason = state.failures >= 2 ? 'summary_unavailable' : 'compaction_limit';
    }
    if (summary?.usage) {
      runBudget.input += summary.usage.promptTokens || 0;
      runBudget.output += summary.usage.completionTokens || 0;
      runBudget.total = runBudget.input + runBudget.output;
    }

    const factsFound = summary?.facts?.length || 0;
    const notFoundFound = summary?.notFound?.length || 0;
    const render = maxChars =>
      renderDigest({
        number: digestNumber,
        calls,
        facts: summary?.facts || [],
        notFound: summary?.notFound || [],
        fallbackReason,
        maxChars
      });
    // Within the characters the results leave, then smaller until it frees
    // tokens too; at the smallest size, calls and sources only.
    let digestChars = Math.min(
      policy.maxDigestChars,
      digestRoom,
      Math.max(MIN_DIGEST_CHARS, notesLeft)
    );
    // The notes budget is in tokens: dense figures can take more of them than
    // the characters suggest.
    const overNotes = text =>
      estimateTranscriptTokens([{ role: 'tool', content: text }]) > notesLeftTokens;
    let rendered = render(digestChars);
    while (
      (freedBy(rendered.text) <= 0 || overNotes(rendered.text)) &&
      digestChars > MIN_DIGEST_CHARS
    ) {
      digestChars = Math.max(MIN_DIGEST_CHARS, Math.floor(digestChars * 0.7));
      rendered = render(digestChars);
    }
    // At the smallest size and still freeing nothing, or still over what the
    // notes have left: calls and sources only. The notes are then spent, and
    // the run wraps up — more results could not be kept.
    const notesSpent = overNotes(rendered.text);
    if (freedBy(rendered.text) <= 0 || notesSpent) {
      rendered = smallest(
        fallbackReason || (factsFound + notFoundFound > 0 ? 'digest_truncated' : null)
      );
    }
    const { text: digestText, factsShown, notFoundShown } = rendered;
    // Findings that did not fit — facts or what was not found — are in the
    // results only (the model is told to read them again): the compaction
    // lost something the summary had.
    if (!fallbackReason && (factsShown < factsFound || notFoundShown < notFoundFound)) {
      fallbackReason = 'digest_truncated';
    }
    const before = calls.map(call => ctx.messages[call.index]);
    const next = applyDigest(ctx.messages, calls, digestText, digestNumber);
    const after = calls.map(call => next[call.index]);
    const freedTokens = Math.max(
      0,
      estimateTranscriptTokens(before) - estimateTranscriptTokens(after)
    );
    const freedChars = Math.max(
      0,
      before.reduce((n, m) => n + String(m?.content ?? '').length, 0) -
        after.reduce((n, m) => n + String(m?.content ?? '').length, 0)
    );
    ctx.messages = next;
    state.digests = digestNumber;
    // `maxCompactionsPerRun` counts the digests the summary model was asked for.
    if (useModel) state.count += 1;
    state.lastTokensAfter = Math.max(0, tokensBefore - freedTokens);
    this._offerRecall(ctx);

    // The originals and a long digest go to the run's spill store: the
    // recall tool reads them after a resume, an admin from the journal.
    const archiveRef = await this._spill(ctx, `${compactionId}-results`, {
      refs: Object.fromEntries(calls.map(call => [call.ref, state.archive.get(call.ref)]))
    });
    // And with the chat, so a later turn or a continuation run starts from
    // the digest and reads the originals after this run's journal is gone.
    await this._writeChatCheckpoint(ctx, { calls, digestText });
    const summaryRef =
      digestText.length > MAX_COMPACTION_DIGEST_CHARS
        ? await this._spill(ctx, `${compactionId}-digest`, digestText, 'text/plain')
        : null;

    // Still near the window after condensing: no room for more results and
    // the answer. The run wraps up — gathering stops, the answer is written.
    // Only once nothing is left to condense: when the projection let the
    // newest batch stay and the digest turned out larger, that batch goes
    // next (`condenseNewest`), before gathering stops.
    const stillFull = urgent && tokensBefore - freedTokens > answerLine;
    const wrapUp = (stillFull && kept === 0) || notesFull || notesSpent;
    if (wrapUp) state.wrapUp = true;
    if (stillFull && kept > 0) state.condenseNewest = true;
    const record = {
      ...info,
      ...(wrapUp ? { wrapUp: true } : {}),
      collapsed: calls.length,
      freedChars,
      lossy: Boolean(fallbackReason),
      ...(fallbackReason ? { fallbackReason } : {}),
      tokensAfter: Math.max(0, tokensBefore - freedTokens),
      digest:
        digestText.length > MAX_COMPACTION_DIGEST_CHARS
          ? `${digestText.slice(0, MAX_COMPACTION_DIGEST_CHARS)}…`
          : digestText,
      ...(digestText.length > MAX_COMPACTION_DIGEST_CHARS ? { digestTruncated: true } : {}),
      facts: factsShown,
      droppedFacts: (summary?.dropped || 0) + (factsFound - factsShown),
      ...(useModel && summaryModel?.id ? { model: String(summaryModel.id) } : {}),
      durationMs: Date.now() - started,
      ...(archiveRef ? { archiveRef } : {}),
      ...(summaryRef ? { summaryRef } : {})
    };
    this.logger.info('Condensed earlier tool results into a findings digest', {
      component: COMPONENT,
      runId: ctx.runId,
      iteration,
      items: calls.length,
      facts: record.facts,
      droppedFacts: record.droppedFacts,
      tokensBefore,
      tokensAfter: record.tokensAfter,
      lossy: record.lossy,
      fallbackReason: fallbackReason || undefined,
      durationMs: record.durationMs
    });
    this._ledger(ctx.ledgerId, RUN_LOG_EVENTS.CONTEXT_COMPACTION, record);
    await runHooks(seams, 'onCompaction', ctx, {
      ...record,
      digest: digestText,
      freedTokens,
      // Per message: a context figure anchored on a provider count subtracts
      // only what was freed inside it (the newest batch may lie after it).
      // Signed: the result that carries the digest can grow while the
      // others shrink.
      freedByMessage: calls.map((call, i) => [
        call.index,
        estimateTranscriptTokens([before[i]]) - estimateTranscriptTokens([after[i]])
      ]),
      messages: ctx.messages
    });
    return freedTokens;
  }

  /**
   * The originals of spilled results, for the summary only: a result over the
   * spill threshold is a bounded preview in the transcript, and a figure
   * after the preview could not reach the digest. Read from this run or a
   * run of the same chat; one that cannot be read is marked partly read.
   * Mutates `call.content` / `call.cut` of the calls being condensed (their
   * originals are archived before).
   * @private
   * @returns {Promise<number>} how many spilled results could not be read
   */
  async _readSpilledForSummary(ctx, calls) {
    let unread = 0;
    for (const call of calls) {
      let bounded = null;
      try {
        bounded = JSON.parse(call.content);
      } catch {
        continue;
      }
      if (bounded?.truncated !== true) continue;
      let original = null;
      if (bounded.spill?.path && typeof ctx.runLog?.readSpill === 'function') {
        await this._loadArchived(ctx, null);
        original = await this._readSpillOf(ctx, bounded.spill, [
          ctx.ledgerId,
          ...ctx.compaction.archiveRuns
        ]);
      }
      if (typeof original === 'string' && original.length > 0) {
        call.content = original;
      } else {
        call.cut = true;
        unread += 1;
      }
    }
    return unread;
  }

  /**
   * The prompt size above which the next call leaves too little room for
   * more tool results and the answer: {@link URGENT_WINDOW_SHARE} of what the
   * model takes as input — its window less the output the call asks for
   * (vLLM counts `maxTokens` against the window). Without a known window, a
   * multiple of the compaction threshold.
   * @private
   */
  _answerLine(ctx, options) {
    const inputLimit = this._inputLimit(ctx, options);
    return inputLimit
      ? inputLimit * URGENT_WINDOW_SHARE
      : ctx.policies.context.compactThresholdTokens * 1.6;
  }

  /**
   * What the model takes as input: its window less the output the call asks
   * for (vLLM counts `maxTokens` against the window), at least half the
   * window; 0 when the window is not known.
   * @private
   */
  _inputLimit(ctx, options) {
    const window = Number(ctx.model?.contextWindow) || 0;
    const reserve = Number(options?.maxTokens ?? ctx.model?.maxOutputTokens) || 0;
    return window ? Math.max(window - reserve, window * 0.5) : 0;
  }

  /**
   * How many tokens the notes of the run may still grow by: all digests
   * together take at most `maxNotesShare` of the model's input (of twice the
   * compaction threshold when the window is not known).
   * @private
   */
  _notesLeftTokens(ctx, options) {
    const policy = ctx.policies.context;
    const inputLimit = this._inputLimit(ctx, options) || policy.compactThresholdTokens * 2;
    return Math.max(0, policy.maxNotesShare * inputLimit - notesOf(ctx.messages).tokens);
  }

  /**
   * After a compaction that freed nothing: a prompt still above the answer
   * line leaves no room for more results, so the run wraps up.
   * @private
   */
  _wrapUpIfFull(ctx, options, knownTokens) {
    if (!ctx.compaction || ctx.compaction.wrapUp) return;
    const tokens =
      Number.isFinite(knownTokens) && knownTokens > 0
        ? knownTokens
        : estimateTranscriptTokens(ctx.messages) + toolDefinitionTokens(ctx.offeredTools);
    if (tokens > this._answerLine(ctx, options)) ctx.compaction.wrapUp = true;
  }

  /**
   * Store a compaction's payload in the run's spill store; null when the
   * ledger does not persist or the write failed (the recall tool then reads
   * from memory only).
   * @private
   */
  async _spill(ctx, name, payload, contentType = 'application/json') {
    if (!ctx.ledgerId || typeof ctx.runLog?.spill !== 'function') return null;
    try {
      const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return await ctx.runLog.spill(ctx.ledgerId, name, content, contentType);
    } catch (err) {
      this.logger.warn('Compaction spill failed', {
        component: COMPONENT,
        runId: ctx.runId,
        error: err.message
      });
      return null;
    }
  }

  /** @private */
  _checkpointStore() {
    return this.checkpoints || getChatCheckpointStore();
  }

  /**
   * Open the compaction checkpoints of the run's chat (#3192): only for a
   * stored chat (`request.persistChat`). Refs go on after the chat's last
   * one; the digests of earlier runs come in a message of their own after the
   * system prompt, once; the recall
   * tool is offered when they name originals. A store that fails leaves the
   * run as it was.
   * @private
   */
  async _openChatCheckpoint(ctx) {
    const state = ctx.compaction;
    const chatId = ctx.refs?.chatId;
    if (ctx.request.persistChat !== true || !chatId) return;
    let current = null;
    try {
      const store = this._checkpointStore();
      if (!store?.isAvailable?.()) return;
      current = await store.load(chatId);
      // Only after the load: a run that does not know the chat's last ref
      // must not write one that an earlier checkpoint already names.
      state.chatCheckpoints = true;
      // Sent without earlier turns: the refs go on after theirs, and that is
      // all; nothing of them is read back.
      state.chatRecall = ctx.request.chatHistory !== false;
    } catch (err) {
      this.logger.warn('Compaction checkpoints of the chat could not be read', {
        component: COMPONENT,
        runId: ctx.runId,
        chatId,
        error: err.message
      });
      return;
    }
    if (!current) return;
    // The life of the chat the run opened: a recall never reads another's.
    state.chatInstance = current.instance ?? null;
    state.nextRef = Math.max(state.nextRef, current.nextRef);
    if (!state.chatRecall) return;
    if (!current.checkpoints.some(checkpoint => checkpoint.refs?.length > 0)) return;
    this._offerRecall(ctx);
    const excludeRunIds = [
      ctx.runId,
      ctx.ledgerId,
      ...(Array.isArray(ctx.request.archiveRunIds) ? ctx.request.archiveRunIds : [])
    ];
    const text = checkpointContext(current, { excludeRunIds });
    if (!text) return;
    // A resumed run has them in its transcript already.
    const opening = `<${CHECKPOINT_CONTEXT_TAG}>`;
    if (
      ctx.messages.some(
        message =>
          message?.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.startsWith(opening)
      )
    ) {
      return;
    }
    // Their own message after the system prompt, never in it.
    const index = ctx.messages.findIndex(message => message?.role !== 'system');
    const at = index === -1 ? ctx.messages.length : index;
    ctx.messages = [
      ...ctx.messages.slice(0, at),
      // Digests of masked results stay masked (#4434).
      checkpointMessage(
        text,
        mergeMarks(
          ...current.checkpoints
            .filter(checkpoint => !excludeRunIds.includes(checkpoint.runId))
            .map(checkpoint => checkpoint.guardrailMask)
        )
      ),
      ...ctx.messages.slice(at)
    ];
  }

  /**
   * Keep a compaction with the chat: the digest and the originals it
   * condensed, a spilled original read in full from the spill store. A
   * failed write is logged; the run goes on with its own archive.
   * @private
   */
  async _writeChatCheckpoint(ctx, { calls, digestText }) {
    const state = ctx.compaction;
    if (!state.chatCheckpoints) return;
    const results = {};
    for (const call of calls) {
      const entry = state.archive.get(call.ref);
      if (!entry) continue;
      let content = String(entry.content ?? '');
      let bounded = null;
      try {
        bounded = JSON.parse(content);
      } catch {
        /* not a spilled result */
      }
      if (bounded?.truncated === true && bounded.spill?.path) {
        const original = await this._readSpillOf(ctx, bounded.spill, [
          entry.runId,
          ctx.ledgerId,
          ...state.archiveRuns
        ]);
        if (original !== null) content = original;
      }
      results[call.ref] = {
        name: entry.name,
        args: entry.args,
        callId: entry.callId,
        content,
        ...(entry.guardrailMask ? { guardrailMask: entry.guardrailMask } : {})
      };
    }
    try {
      await this._checkpointStore().append(ctx.refs.chatId, {
        ownerId: ctx.refs.chatOwnerId || ctx.refs.userId,
        runId: ctx.ledgerId || ctx.runId,
        digest: digestText,
        results,
        signal: ctx.signal
      });
    } catch (err) {
      this.logger.warn('Compaction checkpoint not kept with the chat', {
        component: COMPONENT,
        runId: ctx.runId,
        error: err.message
      });
    }
  }

  /**
   * An original a compaction checkpoint of the run's chat names: a result an
   * earlier turn, or a run this one continues, condensed.
   * @private
   */
  async _readChatCheckpoint(ctx, ref) {
    if (!ctx.compaction.chatCheckpoints || ctx.compaction.chatRecall !== true) return null;
    try {
      const { chatInstance } = ctx.compaction;
      const entry = await this._checkpointStore().read(
        ctx.refs.chatId,
        ref,
        chatInstance !== undefined ? { instance: chatInstance } : {}
      );
      return entry ? { ...entry, fromChat: true } : null;
    } catch (err) {
      this.logger.warn('Condensed result of the chat could not be read', {
        component: COMPONENT,
        runId: ctx.runId,
        error: err.message
      });
      return null;
    }
  }

  /**
   * `recall_tool_result`: one page of a condensed result of this run. A result
   * the loop had spilled (over the transcript limit) is read in full from the
   * spill store.
   * @private
   */
  async _recall(ctx, args, info = null) {
    const state = ctx.compaction;
    const ref = /r\s*(\d+)/i.exec(String(args?.ref ?? ''))?.[1];
    if (!ref) {
      return { error: true, message: 'Pass the ref of a condensed result, e.g. "r3".' };
    }
    const limitReached = () => ({
      error: true,
      message:
        'The limit of results read again in this turn is reached. Work with the condensed results.'
    });
    if (state.recalls >= ctx.policies.context.maxRecallsPerRun) return limitReached();
    const entry =
      state.archive.get(`r${ref}`) ||
      (await this._loadArchived(ctx, `r${ref}`)) ||
      (await this._readChatCheckpoint(ctx, `r${ref}`));
    if (!entry) {
      // A ref the transcript names whose original this run cannot reach (an
      // earlier run of the turn, or a ledger that does not persist).
      const known = Number(ref) < state.nextRef;
      return {
        error: true,
        message: known
          ? `The full text of r${ref} is no longer available. Work with the condensed results; run the call again only if they do not hold what you need.`
          : `There is no condensed result r${ref} in this turn. The refs are listed in the condensed results.`
      };
    }
    // Checked again after the wait: parallel recalls may have used the limit up.
    if (state.recalls >= ctx.policies.context.maxRecallsPerRun) return limitReached();
    state.recalls += 1;
    // A result a guardrail masked goes back to the model masked (#4434).
    if (info && Array.isArray(entry.guardrailMask) && entry.guardrailMask.length) {
      info.guardrailMask = mergeMarks(info.guardrailMask, entry.guardrailMask);
    }
    let content = entry.content;
    let bounded = null;
    try {
      bounded = JSON.parse(content);
    } catch {
      /* not a spilled result */
    }
    if (bounded?.truncated === true && bounded.spill?.path) {
      // The run that spilled it: the entry's, this one, or an earlier run of
      // the turn — only runs whose chat was checked (`_loadArchived`), never
      // a run id the request merely names.
      await this._loadArchived(ctx, null);
      const original = await this._readSpillOf(ctx, bounded.spill, [
        entry.runId,
        ctx.ledgerId,
        ...state.archiveRuns
      ]);
      if (original !== null) content = original;
    }
    const full = { ...entry, content: String(content ?? '') };
    const pattern = typeof args?.pattern === 'string' ? args.pattern.trim() : '';
    if (pattern) return recallMatches(full, pattern);
    return recallPage(full, Number(args?.offset) || 0);
  }

  /**
   * The condensed results of earlier segments of this run (a turn resumed
   * after a pause) and of the paused runs the turn continues from under a new
   * id, read once from the journals' spill stores. Each segment records the
   * runs it continues (`segment/start.archiveRunIds`), so a chain of pauses —
   * same id or new ones — is followed back, at most {@link MAX_ARCHIVE_RUNS}
   * runs and only those of the same chat.
   * @private
   */
  async _loadArchived(ctx, ref) {
    const state = ctx.compaction;
    if (typeof ctx.runLog?.readEvents !== 'function') return null;
    // Loaded once; parallel recalls in one batch all wait for the same load.
    state.archiveLoading ??= this._loadArchiveRuns(ctx);
    await state.archiveLoading;
    return ref ? state.archive.get(ref) || null : null;
  }

  /**
   * A spilled original, read from the run its reference names — only if that
   * run is one of `runs` (this run, or a checked run of the same chat) — and
   * checked against its hash when the reference carries one. Never another
   * run's blob of the same name.
   * @private
   * @returns {Promise<string|null>}
   */
  async _readSpillOf(ctx, spill, runs) {
    const checked = runs.filter(
      (id, index, all) => id && isValidRunId(id) && all.indexOf(id) === index
    );
    const owner = /^spill\/([^/]+)\/[^/]+$/.exec(String(spill?.path ?? ''))?.[1];
    for (const runId of owner ? checked.filter(id => id === owner) : checked) {
      let text;
      try {
        text = await ctx.runLog.readSpill(runId, { path: spill.path });
      } catch {
        continue; // not this run's spill
      }
      if (
        typeof spill.sha256 === 'string' &&
        crypto.createHash('sha256').update(text, 'utf8').digest('hex') !== spill.sha256
      ) {
        continue;
      }
      return text;
    }
    return null;
  }

  /** @private */
  async _loadArchiveRuns(ctx) {
    const state = ctx.compaction;
    const queue = [
      ctx.ledgerId,
      ...(Array.isArray(ctx.request.archiveRunIds) ? ctx.request.archiveRunIds : [])
    ];
    const seen = new Set();
    while (queue.length > 0 && seen.size < MAX_ARCHIVE_RUNS) {
      const runId = queue.shift();
      if (!runId || !isValidRunId(runId) || seen.has(runId)) continue;
      seen.add(runId);
      let events = [];
      try {
        events = await ctx.runLog.readEvents(runId);
      } catch (err) {
        this.logger.warn('Condensed results could not be read back', {
          component: COMPONENT,
          runId: ctx.runId,
          from: runId,
          error: err.message
        });
        continue;
      }
      if (runId !== ctx.ledgerId) {
        const start = events.find(event => event?.type === RUN_LOG_EVENTS.RUN_START);
        if (!ctx.refs.chatId || start?.data?.refs?.chatId !== ctx.refs.chatId) continue;
      }
      state.archiveRuns.push(runId);
      for (const event of events) {
        if (event?.type === RUN_LOG_EVENTS.SEGMENT_START) {
          for (const earlier of event.data?.archiveRunIds || []) queue.push(earlier);
          continue;
        }
        const archiveRef =
          event?.type === RUN_LOG_EVENTS.CONTEXT_COMPACTION && event.data?.archiveRef;
        if (!archiveRef) continue;
        try {
          const stored = JSON.parse(await ctx.runLog.readSpill(runId, archiveRef));
          for (const [key, entry] of Object.entries(stored?.refs || {})) {
            if (!state.archive.has(key) && typeof entry?.content === 'string') {
              state.archive.set(key, { ...entry, runId });
            }
          }
        } catch (err) {
          // One unreadable archive leaves the others readable.
          this.logger.warn('Condensed results could not be read back', {
            component: COMPONENT,
            runId: ctx.runId,
            from: runId,
            error: err.message
          });
        }
      }
    }
  }

  /**
   * The ids of the messages a person sent that this run's ledger shows as read
   * (`message/user` with `steerId`): asked when a stored message is claimed by
   * the run without being marked consumed (`steering.takeSteersDurably`).
   *
   * @param {string|null} runId
   * @returns {Promise<Set<string>>}
   */
  async _readSteerIds(runId) {
    const ids = new Set();
    if (!runId || !isValidRunId(runId)) return ids;
    if (typeof this.runLog.flush === 'function') await this.runLog.flush();
    for (const event of await this.runLog.readEvents(runId)) {
      if (event.type === RUN_LOG_EVENTS.MESSAGE_USER && typeof event.data?.steerId === 'string') {
        ids.add(event.data.steerId);
      }
    }
    return ids;
  }

  _ledger(runId, type, data) {
    if (!runId) return;
    try {
      this.runLog.append(runId, type, data);
    } catch (err) {
      this.logger.warn('RunLog append failed', {
        component: COMPONENT,
        runId,
        type,
        error: err.message
      });
    }
  }
}

/**
 * A digest compaction must free at least this share of the prompt, or it is
 * not worth its summary call and the prompt cache it breaks.
 */
const MIN_COMPACTION_PROGRESS = 0.1;

/**
 * Share of the model's context window above which a compaction is urgent: the
 * next model call may be refused as too long (#3819).
 */
const URGENT_WINDOW_SHARE = 0.8;

/** What a call to a tool withdrawn for the rest of the turn gets. */
const DISABLED_RESULT = Object.freeze({
  error: true,
  reason: 'tool_withdrawn',
  message:
    'This tool is withdrawn for the rest of this turn. Do not call it again; continue with what you have.'
});

/**
 * The names of the tools a refusal withdrew for the rest of the turn
 * (`fallback: true`, `seams/passthroughSeam.js`), in the transcript since the
 * turn's question.
 *
 * @param {Array} messages
 * @returns {string[]}
 */
export function withdrawnToolNames(messages) {
  const names = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role === 'user') break;
    if (m?.role !== 'tool' || typeof m.content !== 'string' || !m.content.includes('"fallback"')) {
      continue;
    }
    try {
      if (JSON.parse(m.content)?.fallback === true && m.name) names.push(m.name);
    } catch {
      // not a refusal
    }
  }
  return names;
}

/** What a search or page read gets once the wrap-up has withdrawn it. */
const WITHDRAWN_RESULT = Object.freeze({
  error: true,
  reason: 'tool_withdrawn',
  message:
    'The context is nearly full, so searches and page reads are withdrawn. Answer from the condensed results; say a figure is not available rather than search again.'
});

/** Digest text is dense: about three characters to a token, for sizing it. */
const NOTES_CHARS_PER_TOKEN = 3;

/** How many runs a recall follows back through a chain of paused turns. */
const MAX_ARCHIVE_RUNS = 8;

/**
 * The record of a compaction that collapsed messages to previews (`elide`):
 * the data is gone, so it is `lossy`. Before/after are estimates unless the
 * provider's count of the transcript is known.
 */
/**
 * Whether the current turn of a transcript already wrapped up: the wrap-up
 * nudge comes after its last user message (a turn resumed after a pause). A
 * nudge from an earlier turn does not count.
 */
function wrappedUpIn(messages) {
  if (!Array.isArray(messages)) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== 'user') continue;
    if (message.content === CONTEXT_WRAP_UP_NUDGE) return true;
    // Loop nudges start with "[system]" and mid-run steers with their
    // marker: neither starts a new turn, also when a stored transcript lost
    // the flag.
    const text = String(message.content ?? '');
    const synthetic =
      message._nudge ||
      message._steer ||
      text.startsWith('[system] ') ||
      text.startsWith(STEER_MARKER);
    if (!synthetic) return false;
  }
  return false;
}

/**
 * A tool message with the marker of a person's message neutralised in its
 * text: a tool result, a report or a file the tool read never starts or holds
 * what reads as a message the person sent into the running answer. The same
 * message comes back when there is nothing to change.
 *
 * @param {*} message - a `role: 'tool'` message; anything else is returned as it is
 * @returns {*}
 */
export function withoutSteerMarker(message) {
  if (!message || typeof message !== 'object') return message;
  const { content } = message;
  if (typeof content === 'string') {
    const neutral = neutraliseSteerMarker(content);
    return neutral === content ? message : { ...message, content: neutral };
  }
  if (!Array.isArray(content)) return message;
  let changed = false;
  const parts = content.map(part => {
    if (typeof part?.text !== 'string') return part;
    const neutral = neutraliseSteerMarker(part.text);
    if (neutral === part.text) return part;
    changed = true;
    return { ...part, text: neutral };
  });
  return changed ? { ...message, content: parts } : message;
}

/**
 * Whether a tool gathers more material (a search or a page read) rather than
 * producing. Reading a condensed result back is not gathering: it is how a
 * wrap-up gets an exact figure the notes do not hold.
 */
function gathers(toolDef) {
  if (toolDef?.isCompactionRecall) return false;
  const kind = startedDisplayOf(toolDef).activityKind;
  return kind === 'search' || kind === 'fetch';
}

function elisionInfo(messagesBefore, result, { step, trigger, knownTokens, fallbackReason }) {
  const estimatedBefore = estimateTranscriptTokens(messagesBefore);
  const estimatedAfter = estimateTranscriptTokens(result.messages);
  const tokensBefore =
    Number.isFinite(knownTokens) && knownTokens > 0 ? Math.round(knownTokens) : estimatedBefore;
  return {
    compactionId: `cmp-${crypto.randomUUID().slice(0, 8)}`,
    step,
    trigger,
    strategy: 'elide',
    collapsed: result.collapsed,
    freedChars: result.freedChars,
    lossy: true,
    ...(fallbackReason ? { fallbackReason } : {}),
    tokensBefore,
    tokensAfter: Math.max(0, tokensBefore - Math.max(0, estimatedBefore - estimatedAfter)),
    itemsSummarised: result.collapsed
  };
}

/**
 * What an elision freed per message, as [index, tokens] (signed), for a
 * context figure anchored on a provider count: only what was freed inside
 * that count is subtracted from it (contextTracker.compacted).
 */
function freedByMessageOf(before, after) {
  const freed = [];
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue;
    freed.push([i, estimateTranscriptTokens([before[i]]) - estimateTranscriptTokens([after[i]])]);
  }
  return freed;
}

/** Estimated tokens of the tool definitions sent with a call. */
function toolDefinitionTokens(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  try {
    return estimateTokens(
      JSON.stringify(
        tools.map(tool => ({
          name: tool?.id || tool?.name,
          description: tool?.description,
          parameters: tool?.parameters
        }))
      )
    );
  } catch {
    return 0;
  }
}

/**
 * What names a call in its idempotency key: its id, with `#<n>` behind it when
 * an earlier call of the transcript had the same one. Some models give no id,
 * or count from zero in every answer; without the number, two writes would
 * share a key, and the other system would drop the second. Counted in the
 * transcript, so a run that goes on after a restart gets the same number, and
 * kept with the run, so a shortened transcript does not start over.
 */
function callKeyOf(ctx, callId, iteration) {
  ctx.callKeys ??= new Map();
  const known = ctx.callKeys.get(callId);
  if (known?.iteration === iteration) return known.key;
  const turns = (ctx.messages || []).filter(
    message => message?.role === 'assistant' && message.tool_calls?.length > 0
  );
  const sameId = call => (call?.id || `${call?.index}`) === callId;
  // The last turn is the one the call belongs to.
  const before = turns.slice(0, -1).filter(turn => turn.tool_calls.some(sameId)).length;
  const count = Math.max(before, known ? known.count + 1 : 0);
  const key = count > 0 ? `${callId}#${count}` : callId;
  ctx.callKeys.set(callId, { iteration, count, key });
  return key;
}

function bump(map, key) {
  const m = map || new Map();
  m.set(key, (m.get(key) || 0) + 1);
  return m;
}

function reset(map, key) {
  const m = map || new Map();
  m.set(key, 0);
  return m;
}

const agentLoop = new AgentLoop();
export default agentLoop;

export { usageToBudget } from './llmUsage.js';
