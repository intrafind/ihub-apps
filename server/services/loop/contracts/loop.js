// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * LoopRequest / LoopResult contracts for `AgentLoop.run()` and the request
 * shape of `LLMClient.execute()` (concept §5.2 / §5.3).
 *
 * @module services/loop/contracts/loop
 */
import { z } from 'zod';
import { RUN_KINDS, RUN_STATUSES } from '../../../../shared/runEvents.js';
import {
  usageSchema,
  principalSchema,
  toolCallRecordSchema,
  sourceSchema
} from './runLogEvents.js';
import { interactionSchema } from './interaction.js';

/** A tool as offered to the model (provider-agnostic generic tool). */
export const toolSpecSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    description: z.string().optional(),
    parameters: z.record(z.any()).optional(),
    /** Passthrough tools stream their own result to the client and end the turn. */
    passthrough: z.boolean().optional(),
    /** Read-only tools may always run in parallel (segment planner). */
    readOnly: z.boolean().optional(),
    /** Tools that raise a `question` interaction instead of executing. */
    interactive: z.boolean().optional()
  })
  .passthrough();

export const budgetPoliciesSchema = z.object({
  /** 0 = unlimited. Run-level token spend across every step/node. */
  maxTokensPerRun: z.number().int().nonnegative().prefault(0),
  /**
   * Tokens the run spent before this invocation: a run continued after an
   * approval counts them against `maxTokensPerRun`.
   */
  spentTokens: z.number().int().nonnegative().prefault(0),
  /** Hard cap on tool rounds per loop invocation. */
  maxToolRounds: z.number().int().positive().prefault(10),
  /** Wall-clock deadline for one invocation, suspended while paused. */
  maxWallClockMs: z.number().int().positive().optional(),
  /**
   * Time after which the next model call is the last, without tools, so that
   * the run ends with an answer before `maxWallClockMs` cuts it off. Checked
   * between tool rounds, and suspended while paused like the deadline.
   */
  wrapUpAfterMs: z.number().int().positive().optional()
});

/** Which calls of one model step may run side by side (`policies.tools.parallelMode`). */
export const PARALLEL_MODES = Object.freeze(['targets', 'readOnly']);

export const toolPoliciesSchema = z.object({
  maxRateLimitFailures: z.number().int().positive().prefault(2),
  maxConsecutiveFailures: z.number().int().positive().prefault(3),
  /** Run independent tool calls of one assistant turn concurrently. */
  parallel: z.boolean().prefault(true),
  /**
   * Which calls may share a batch (`segmentPlanner`): `targets` (read-only
   * calls, and calls whose arguments do not overlap) or `readOnly` (only calls
   * of tools that are trusted reads; one other call makes the round serial).
   */
  parallelMode: z.enum(PARALLEL_MODES).prefault('targets'),
  maxParallel: z.number().int().positive().prefault(4),
  /**
   * Tools whose calls always share batches when a round holds calls of that one
   * tool only, whatever `parallel` says: tool id → calls at once. Sub-agents use
   * it for `delegate` (`segmentPlanner`).
   */
  alwaysParallel: z.record(z.string(), z.number().int().min(2).max(10)).optional(),
  /** Apply schema defaults to omitted arguments. */
  applyDefaults: z.boolean().prefault(true),
  /**
   * `required` makes the first model call of a turn call a tool (provider tool
   * choice where the model allows it, an instruction where it does not); every
   * later call is `auto`, so the model can answer from the tool results.
   * `decide` asks the model before the first step whether to search the web,
   * when a search engine is on offer (`loop/lookupDecision.js`).
   */
  choice: z.enum(['auto', 'required', 'decide']).prefault('auto')
});

export const contextPoliciesSchema = z.object({
  compactThresholdTokens: z.number().int().positive().prefault(16000),
  compactKeepRecent: z.number().int().nonnegative().prefault(6),
  maxReactiveAttempts: z.number().int().nonnegative().prefault(2),
  reactiveKeepRecent: z.number().int().nonnegative().prefault(4),
  /**
   * What the proactive compaction does with old tool results (#3819).
   * `elide` collapses them to short previews (the data is lost); `digest`
   * condenses whole tool batches into a findings digest an LLM extracts and
   * the loop checks, and keeps the originals readable by ref
   * (`recall_tool_result`). See `services/loop/findingsDigest.js`.
   */
  strategy: z.enum(['elide', 'digest']).prefault('elide'),
  /** `digest`: compact down to this share of `compactThresholdTokens` (hysteresis). */
  compactTargetShare: z.number().min(0.1).max(0.95).prefault(0.6),
  /** `digest`: newest tool batches kept verbatim (the newest is never condensed). */
  digestKeepRecentBatches: z.number().int().positive().prefault(2),
  /**
   * `digest`: digests written with the summary model per run; later ones keep
   * the calls and their sources only (`lossy`, `compaction_limit`).
   */
  maxCompactionsPerRun: z.number().int().positive().prefault(12),
  /** `digest`: timeout of one summary call (one chunk). */
  summaryTimeoutMs: z.number().int().positive().prefault(90_000),
  /** `digest`: output tokens of one summary call. */
  summaryMaxTokens: z.number().int().positive().prefault(4096),
  /**
   * `digest`: characters of one digest as the model reads it; at least 2,000
   * (`MIN_DIGEST_CHARS`), which its fixed text and a list of its calls need.
   */
  maxDigestChars: z.number().int().min(2000).prefault(24_000),
  /**
   * `digest`: share of what the model takes as input (its window less the
   * output cap) that all digests of a run may take together. A new digest
   * gets what is left; once it is used up, digests keep calls and sources
   * only and the run wraps up (#3819).
   */
  maxNotesShare: z.number().min(0.05).max(0.8).prefault(0.4),
  /** `digest`: how often a run may read a condensed result again. */
  maxRecallsPerRun: z.number().int().nonnegative().prefault(20),
  /** Bytes above which tool results are spilled to disk and previewed in the transcript. */
  spillThresholdBytes: z
    .number()
    .int()
    .positive()
    .prefault(64 * 1024)
});

export const interactionPoliciesSchema = z.object({
  maxQuestions: z.number().int().nonnegative().prefault(10),
  /** Whether a raised question pauses the run (durable) or ends the turn (legacy chat). */
  pauseOnQuestion: z.boolean().prefault(true),
  questionTimeoutMs: z.number().int().positive().optional(),
  headlessFallback: z.enum(['park', 'deny', 'fail']).prefault('park')
});

export const approvalPoliciesSchema = z.object({
  /** Tool ids requiring an `approval` interaction before execution. */
  requireApprovalFor: z.array(z.string()).prefault([]),
  approverGroups: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  onTimeout: z.enum(['deny', 'fail']).prefault('deny')
});

export const loopPoliciesSchema = z.object({
  budgets: budgetPoliciesSchema.prefault({}),
  tools: toolPoliciesSchema.prefault({}),
  context: contextPoliciesSchema.prefault({}),
  interactions: interactionPoliciesSchema.prefault({}),
  approval: approvalPoliciesSchema.prefault({})
});

/** Provider-facing call options (the allowlist formerly in adapterOptions.js). */
export const llmCallOptionsSchema = z
  .object({
    maxTokens: z.number().int().positive().optional(),
    responseFormat: z.string().nullable().optional(),
    responseSchema: z.record(z.any()).nullable().optional(),
    toolChoice: z.any().optional(),
    thinkingEnabled: z.boolean().optional(),
    thinkingLevel: z
      .enum([
        'minimal',
        'low',
        'medium',
        'high',
        'xhigh',
        'MINIMAL',
        'LOW',
        'MEDIUM',
        'HIGH',
        'XHIGH'
      ])
      .optional(),
    thinkingThoughts: z.boolean().optional(),
    nativeWebSearch: z.any().nullable().optional(),
    imageConfig: z.record(z.any()).nullable().optional(),
    stream: z.boolean().optional()
  })
  .passthrough();

/** Telemetry / ledger binding for one LLMClient call. */
export const llmTelemetrySchema = z.object({
  runId: z.string().optional(),
  kind: z.enum(RUN_KINDS).optional(),
  step: z.number().int().nonnegative().optional(),
  segment: z.string().optional(),
  purpose: z.string().optional(),
  chatId: z.string().optional(),
  appId: z.string().optional(),
  executionId: z.string().optional(),
  userId: z.string().optional(),
  principal: z.any().optional()
});

/** Request accepted by `LLMClient.execute()`. */
export const llmRequestSchema = z.object({
  /** Either a model id (resolved via configCache) or a full model config. */
  model: z.union([z.string().min(1), z.record(z.any())]),
  messages: z.array(z.any()).min(1),
  tools: z.array(toolSpecSchema).optional(),
  apiKey: z.string().nullable().optional(),
  options: llmCallOptionsSchema.prefault({}),
  telemetry: llmTelemetrySchema.prefault({}),
  language: z.string().prefault('en'),
  /** Max transient retries; defaults to the client's configured value. */
  maxRetries: z.number().int().nonnegative().optional()
});

/**
 * What the loop does with a call it finds in `resume.pendingCalls` before its
 * first model call:
 *
 * - `run`: run the call now, through the seams, with its arguments
 *   (`call.function.arguments`): the call a person approved, a call that
 *   stopped on a missing connection.
 * - `result`: run nothing; `result` is the call's result (a refused approval,
 *   a result that is already recorded).
 */
export const RESUME_DISPOSITIONS = Object.freeze(['run', 'result']);

/** One call of a resumed turn that has no result in the transcript yet. */
export const pendingCallSchema = z.object({
  /** The call as the model made it: `{ id, type: 'function', function: { name, arguments } }`. */
  call: z.object({
    id: z.string().min(1),
    type: z.literal('function').prefault('function'),
    function: z.object({ name: z.string().min(1), arguments: z.string().prefault('{}') })
  }),
  disposition: z.enum(RESUME_DISPOSITIONS),
  /** The call's result (disposition `result`): a string, or a value serialised as JSON. */
  result: z.any().optional(),
  /** The guardrails that mask the result on its way to the model (#4434). */
  guardrailMask: z.array(z.string()).optional()
});

/**
 * Continue a turn that stopped (an approval, a connect): the transcript to go
 * on from, and the calls in it that have no result yet, in the order the loop
 * handles them. Its tool message for such a call is a placeholder that the
 * call's result replaces.
 */
export const loopResumeSchema = z.object({
  /** The transcript to continue; the request's own `messages` when absent. */
  messages: z.array(z.any()).optional(),
  pendingCalls: z.array(pendingCallSchema).prefault([])
});

export const loopRequestSchema = z.object({
  runId: z.string().optional(),
  kind: z.enum(RUN_KINDS).prefault('chat'),
  parentRunId: z.string().optional(),
  principal: principalSchema.partial({ mode: true }).optional(),
  model: z.union([z.string().min(1), z.record(z.any())]),
  messages: z.array(z.any()).min(1),
  tools: z.array(toolSpecSchema).prefault([]),
  /** 'server' executes tools; 'caller' terminates with tool_calls and never executes. */
  toolExecution: z.enum(['server', 'caller']).prefault('server'),
  policies: loopPoliciesSchema.prefault({}),
  options: llmCallOptionsSchema.prefault({}),
  language: z.string().prefault('en'),
  /** Free-form correlation refs (chatId, appId, executionId, nodeId, profileId …). */
  refs: z.record(z.any()).prefault({}),
  /** Continue a turn that stopped (see `loopResumeSchema`). */
  resume: loopResumeSchema.optional()
});

export const loopResultSchema = z.object({
  runId: z.string(),
  status: z.enum(RUN_STATUSES),
  content: z.string().prefault(''),
  structured: z.any().optional(),
  finishReason: z.string().nullable().prefault(null),
  usage: usageSchema,
  runUsage: usageSchema.optional(),
  iterations: z.number().int().nonnegative(),
  /**
   * Everything the segment's producers found — tool calls, model adapters,
   * provider-run search — merged (`shared/sources/sourceSet.js`).
   */
  sources: z
    .object({
      items: z.array(sourceSchema).prefault([]),
      queries: z.array(z.string()).prefault([]),
      supports: z.array(z.object({ text: z.string(), urls: z.array(z.string()) })).prefault([])
    })
    .prefault({}),
  /** Present when toolExecution === 'caller' and the model requested tools. */
  toolCalls: z.array(toolCallRecordSchema).optional(),
  thoughtSignatures: z.array(z.any()).optional(),
  pendingInteraction: interactionSchema.optional(),
  disabledTools: z.array(z.string()).prefault([]),
  budgetExhausted: z.boolean().prefault(false),
  /** Final provider-valid transcript (for callers that persist it or continue). */
  messages: z.array(z.any()).prefault([]),
  knowledgeSources: z.array(z.string()).prefault([]),
  /** The connected systems that informed the turn, by name ('' for one without). */
  integrations: z.array(z.string()).prefault([]),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      providerCode: z.string().nullable().optional()
    })
    .optional()
});
