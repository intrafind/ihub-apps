// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * RunLog event contracts — the ledger underneath every chat, workflow, agent
 * and inference run (concept §5.4). One append-only JSONL stream per run.
 *
 * Rule: anything model-visible must be reconstructable from the log, with
 * uploads resolved through their chat file while it exists. The
 * `request/header` event therefore carries the exact call configuration and a
 * hash of the rendered tool schemas / messages, and `tool/call` is logged
 * BEFORE execution so a crash mid-tool is visible.
 *
 * These schemas are the spec. `server/tests/loop/contracts.test.js` snapshots
 * their JSON-schema export so contract drift is a failing test.
 *
 * @module services/loop/contracts/runLogEvents
 */
import { FINDING_KINDS } from '../../../../shared/guardrails/kinds.js';
import { z } from 'zod';
import { provenanceContractSchema } from '../../provenance/provenanceSchema.js';
import {
  ANSWER_BASIS_KINDS,
  LIMIT_REACHED_IN,
  ACTIVITY_ORIGINS,
  RUN_KINDS,
  RUN_STATUSES,
  RUN_LOG_EVENTS,
  LEDGER_IDENTITY_MODES,
  TOOL_ROW_KINDS,
  CHILD_RUN_STATES,
  CHILD_END_STATES,
  CHILD_END_REASONS,
  CHILD_REFUSAL_REASONS
} from '../../../../shared/runEvents.js';
import { interactionSchema, interactionAnswerSchema, humanEventSchema } from './interaction.js';
import { MAX_PLACES, MAX_PLACE_NAME } from '../../../../shared/run/places.js';

export const runKindSchema = z.enum(RUN_KINDS);
export const runStatusSchema = z.enum(RUN_STATUSES);
export const identityModeSchema = z.enum(LEDGER_IDENTITY_MODES);

/** Canonical usage buckets (concept §5.2 "usage normalization"). */
export const usageSchema = z.object({
  promptTokens: z.number().int().nonnegative().prefault(0),
  completionTokens: z.number().int().nonnegative().prefault(0),
  totalTokens: z.number().int().nonnegative().prefault(0),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  /** Provider-run web searches billed for this call (Anthropic `server_tool_use.web_search_requests`). */
  webSearchRequests: z.number().int().nonnegative().optional(),
  /** 'provider' when the numbers came from the provider, 'estimate' when estimated locally. */
  source: z.enum(['provider', 'estimate', 'mixed']).optional()
});

/**
 * The actor recorded on a run. Fields beyond `id` are present only in
 * identity mode `full`; in `pseudonymized` mode `id` is a salted hash.
 */
export const principalSchema = z.object({
  id: z.string().min(1),
  mode: identityModeSchema,
  anonymous: z.boolean().prefault(false),
  isAgent: z.boolean().optional(),
  name: z.string().optional(),
  email: z.string().optional(),
  groups: z.array(z.string()).optional(),
  /** Agent profile id when the principal is an agent run. */
  profileId: z.string().optional()
});

/** A tool call as recorded on the ledger (provider-agnostic). */
export const toolCallRecordSchema = z.object({
  id: z.string().nullable(),
  index: z.number().int().nonnegative().optional(),
  type: z.string().prefault('function'),
  name: z.string(),
  /** Raw JSON string as produced by the model (may be malformed). */
  arguments: z.string().prefault(''),
  /** Provider-specific metadata (e.g. Gemini thoughtSignature). */
  metadata: z.record(z.any()).optional()
});

/** Reference to a spilled (large) payload stored outside the ledger line. */
export const spillRefSchema = z.object({
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().optional(),
  contentType: z.string().optional()
});

const ts = z.string().datetime({ offset: true });

// ── Event payloads ─────────────────────────────────────────────────────────

export const runStartData = z.object({
  kind: runKindSchema,
  parentRunId: z.string().optional(),
  principal: principalSchema,
  trigger: z
    .object({
      type: z.enum(['user', 'api', 'schedule', 'webhook', 'tool', 'system', 'test']),
      source: z.string().optional()
    })
    .prefault({ type: 'user' }),
  /** Surface-specific correlation ids (never PII). */
  refs: z
    .object({
      chatId: z.string().optional(),
      appId: z.string().optional(),
      executionId: z.string().optional(),
      workflowId: z.string().optional(),
      profileId: z.string().optional(),
      nodeId: z.string().optional(),
      requestId: z.string().optional(),
      /** The agent the run belongs to, also for a sub-agent it started. */
      agentId: z.string().optional()
    })
    .prefault({}),
  model: z.string().optional(),
  language: z.string().optional(),
  policies: z.record(z.any()).optional()
});

/**
 * Why a turn was stopped, as recorded on `run/end` and reported on `run/ended`
 * (`services/chat/abortCause.js`).
 */
export const abortCauseSchema = z.object({
  kind: z.string(),
  message: z.string(),
  at: z.string(),
  actor: z.object({
    type: z.enum(['user', 'admin', 'system']),
    id: z.string().optional(),
    /** The stopper is the owner of what was stopped (their id may be a pseudonym). */
    owner: z.boolean().optional()
  }),
  origin: z.object({
    via: z.string(),
    source: z.string().optional(),
    worker: z.string().optional()
  }),
  related: z.record(z.string(), z.string()).optional(),
  /** The limit the stop enforced (`time_limit`): which setting, and its value. */
  limit: z.object({ key: z.string(), value: z.number(), unit: z.string().optional() }).optional()
});

/**
 * What an answer is based on (`run/ended.answerBasis`): one entry per kind of
 * source it used, and one per connected system (named by `label`). `model`
 * stands alone when nothing was used. The server decides it, the chat draws it.
 */
/** Where an answer that hit the output limit ran out (`run/ended.limitReachedIn`). */
export const limitReachedInSchema = z.enum(LIMIT_REACHED_IN);

export const answerBasisSchema = z.array(
  z.object({
    kind: z.enum(ANSWER_BASIS_KINDS),
    label: z.string().optional()
  })
);

/**
 * What a run that ended at a call whose outcome is unknown needs from its
 * owner (`services/run/needsAttention.js`): ids only, never the arguments.
 */
export const attentionData = z.object({
  code: z.string(),
  needs: z.array(
    z.object({
      kind: z.string(),
      callId: z.string().optional(),
      toolId: z.string().optional(),
      action: z.string().optional()
    })
  )
});

export const runEndData = z.object({
  status: runStatusSchema,
  finishReason: z.string().nullable().prefault(null),
  usage: usageSchema.optional(),
  /** The answer's sources as `run/ended` reported them (chat turns). */
  knowledgeSources: z.array(z.string()).optional(),
  /** What the answer is based on, for the footer's basis chip (chat turns). */
  answerBasis: answerBasisSchema.optional(),
  /** Where the answer ran out when it hit the output limit (chat turns). */
  limitReachedIn: limitReachedInSchema.optional(),
  /** Provenance of the answer, so a replay of the ledger keeps it. */
  provenance: provenanceContractSchema.optional(),
  /** The model that answered, when another one took over (#4516). */
  model: z.string().max(200).optional(),
  /** Why another model answered: as `run/ended.failover` reported it. */
  failover: z
    .object({ requested: z.string(), reason: z.string(), mode: z.enum(['auto', 'ask']) })
    .optional(),
  cost: z.number().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /** Set when the run was aborted: who stopped it, from where and when. */
  cause: abortCauseSchema.optional(),
  /** What the run needs from its owner: a call whose outcome is unknown. */
  attention: attentionData.optional(),
  /** Where a workflow run failed: its step and the request that started it, no values. */
  failure: z
    .object({
      stepKind: z.string().max(64).optional(),
      stepId: z.string().max(200).optional(),
      stepTitle: z.record(z.string(), z.string()).optional(),
      requestId: z.string().max(100).optional()
    })
    .optional(),
  /**
   * The answer of a completed run that runs as a job, as the chat stores it:
   * every step's text (with its citation markers), the stored sources and the
   * structured output. The record an answer claim names
   * (`services/chat/chatAnswerClaim.js`).
   */
  answer: z
    .object({
      content: z.string(),
      sources: z.unknown().optional(),
      output: z.unknown().optional()
    })
    .optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      providerCode: z.string().nullable().optional()
    })
    .optional()
});

export const runPausedData = z.object({
  reason: z.enum(['interaction', 'manual', 'system']),
  interactionId: z.string().optional(),
  step: z.number().int().nonnegative().optional(),
  /** Wall-clock at pause so budgets can suspend deadlines. */
  pausedAt: ts.optional()
});

/**
 * A run started by "Run again" (`POST /api/runs/{runId}/_run-again`): the
 * call it repeats under a new id, and the call it repeats.
 */
export const runRerunData = z.object({
  callId: z.string(),
  toolId: z.string().optional(),
  of: z.object({ runId: z.string(), callId: z.string() })
});

export const runResumedData = z.object({
  interactionId: z.string().optional(),
  step: z.number().int().nonnegative().optional(),
  pausedMs: z.number().int().nonnegative().optional(),
  /**
   * A run continued after a restart (`services/run/jobs/resume.js`): the
   * attempt it continues as and why (`pickup`). What the run streamed of the
   * step it was in is discarded; the step is made again.
   */
  attempt: z.number().int().positive().optional(),
  /** `pickup` after a restart; `takeover` from a holder that showed no sign of life. */
  reason: z.enum(['pickup', 'takeover']).optional(),
  /**
   * A sub-agent went on without the person: its card ran out of time
   * (`delegation/childInteractions.js`). The card stays, as expired.
   */
  unanswered: z.literal(true).optional()
});

/**
 * The step of a workflow run an event belongs to (`services/loop/segmentScope.js`):
 * its id and the segment of its model work. Absent on a run that has no steps.
 */
const stepMark = {
  segment: z.string().optional(),
  stepId: z.string().optional()
};

/**
 * A segment groups the calls of one loop invocation or one purpose-tagged
 * auxiliary call (compaction summarizer, title generation, verifier scoring)
 * bound to the same runId (concept §5.1).
 */
export const segmentStartData = z.object({
  ...stepMark,
  segment: z.string(),
  /** The run of its own a step with a fresh context works in. */
  childRunId: z.string().optional(),
  purpose: z.string(),
  parentSegment: z.string().optional(),
  supersedes: z.string().optional(),
  /**
   * Earlier paused runs of the same chat turn this segment continues under a
   * new id (#3819): a later recall follows them to the results they condensed.
   */
  archiveRunIds: z.array(z.string()).max(16).optional()
});

/** The server a call of a model with several `endpoints` went to. */
const modelEndpointData = z.object({
  index: z.number().int().nonnegative(),
  host: z.string().nullable()
});

export const requestHeaderData = z.object({
  step: z.number().int().nonnegative(),
  segment: z.string().optional(),
  purpose: z.string().optional(),
  requestId: z.string(),
  model: z.string(),
  provider: z.string(),
  modelId: z.string().optional(),
  /** Only for a model with several endpoints; a later `request/retry` names a new one. */
  endpoint: modelEndpointData.optional(),
  /** Hash of the exact provider request body (after adapter formatting). */
  requestHash: z.string(),
  /** SHA-256 over the model-visible messages array (pre-adapter). */
  messagesHash: z.string(),
  /**
   * SHA-256 over the same messages without `fileData`, which the ledger copy
   * leaves out: what a resume after a restart checks its rebuilt transcript
   * against. Recorded only when a message carried `fileData` (otherwise it is
   * `messagesHash`).
   */
  contentHash: z.string().optional(),
  messageCount: z.number().int().nonnegative(),
  /**
   * Full messages are recorded on 'initial' and 'change'; 'append' records only
   * the messages added since the previous header (`messagesDelta`); 'same'
   * records neither (hash-dedupe, concept §8.3). Documents and pictures stored
   * as chat files are recorded as references to them (id + SHA-256) and
   * `fileData` is left out (`services/loop/ledgerMessages.js`); `messagesHash`
   * covers the real messages.
   */
  reason: z.enum(['initial', 'change', 'same', 'append']),
  messages: z.array(z.any()).optional(),
  messagesDelta: z.array(z.any()).optional(),
  renderedSystemPrompt: z.string().optional(),
  toolSchemasHash: z.string().nullable(),
  toolSchemas: z.array(z.any()).optional(),
  toolExecution: z.enum(['server', 'caller', 'none']).prefault('none'),
  /** Hash of { modelSnapshot, optionsSnapshot }; the snapshots themselves are recorded on change. */
  configHash: z.string().optional(),
  /** Request-shaping model fields (no secrets) the request was built from. */
  modelSnapshot: z.record(z.any()).optional(),
  /** Adapter options as the adapter saw them (tools / responseSchema recorded separately). */
  optionsSnapshot: z.record(z.any()).optional(),
  callConfig: z
    .object({
      maxTokens: z.number().int().optional(),
      responseFormat: z.string().nullable().optional(),
      responseSchemaHash: z.string().nullable().optional(),
      /** Full schema, recorded when it first appears on the run and whenever its hash changes. */
      responseSchema: z.any().optional(),
      thinking: z.record(z.any()).nullable().optional(),
      nativeWebSearch: z.any().nullable().optional(),
      toolChoice: z.any().optional(),
      stream: z.boolean().prefault(true)
    })
    .prefault({}),
  language: z.string().optional()
});

export const requestRetryData = z.object({
  step: z.number().int().nonnegative(),
  requestId: z.string(),
  attempt: z.number().int().positive(),
  code: z.string(),
  status: z.number().int().nullable().optional(),
  delayMs: z.number().int().nonnegative(),
  /** The call moved to this endpoint of its model. */
  endpoint: modelEndpointData.optional()
});

export const messageUserData = z.object({
  step: z.number().int().nonnegative(),
  messageId: z.string().optional(),
  content: z.string().prefault(''),
  attachments: z
    .array(
      z.object({ type: z.string(), name: z.string().optional(), bytes: z.number().optional() })
    )
    .optional(),
  /** Set when this user message was injected by the system (wrap-up nudge, steer). */
  synthetic: z.enum(['nudge', 'steer', 'system']).optional(),
  /** A message the person sent into the running answer: its id, as the route minted it. */
  steerId: z.string().optional(),
  /** ... what the person wrote (`content` is the message as the model read it). */
  text: z.string().optional(),
  /** ... who sent it, in the run's identity mode. */
  by: z.string().nullable().optional(),
  /** ... when it was sent. */
  at: z.string().optional(),
  /**
   * The content guardrails the person overruled to send it (#4432): id, name,
   * action, kinds with counts, reason, time. Never the text that matched.
   */
  guardrailOverrides: z
    .array(
      z.object({
        guardrailId: z.string(),
        name: z.string(),
        action: z.enum(['warn', 'block']),
        kinds: z.record(z.string(), z.number()),
        reason: z.string().optional(),
        at: z.string()
      })
    )
    .max(20)
    .optional()
});

export const messageAssistantData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative(),
  requestId: z.string().optional(),
  messageId: z.string().optional(),
  content: z.string().prefault(''),
  contentSpill: spillRefSchema.optional(),
  toolCalls: z.array(toolCallRecordSchema).prefault([]),
  thinkingChars: z.number().int().nonnegative().optional(),
  usage: usageSchema.optional(),
  finishReason: z.string().nullable().prefault(null),
  hasImages: z.boolean().optional(),
  groundingMetadata: z.any().optional(),
  // The turn as the provider sent it, where a resume has to send it back unchanged.
  providerContent: z.any().optional()
});

/**
 * A `delegate` call's sub-agent as it starts: the run id the call gives it
 * (`delegation/childRunIds.js`), a short title of its task and its state.
 */
export const childStartedSchema = z.object({
  runId: z.string(),
  title: z.string(),
  state: z.enum(CHILD_RUN_STATES)
});

/**
 * A `delegate` call's sub-agent as it ended (`delegation/childRun.js`).
 * `report` is the stored report, an artifact of the chat; `openQuestions`
 * the items under its "Open questions"; `refusal` the reason a call started
 * no sub-agent, with the title the chat shows for it; `tokens` what all its
 * model calls used.
 */
export const childEndedSchema = z.object({
  runId: z.string(),
  title: z.string(),
  state: z.enum(CHILD_END_STATES),
  /** Why it ended without finishing; a finished or refused one has none. */
  reason: z.enum(CHILD_END_REASONS).optional(),
  report: z.object({ id: z.string(), name: z.string(), mimeType: z.string() }).optional(),
  openQuestions: z.number().int().nonnegative().optional(),
  /** Questions and approvals it went on without, because the person did not answer in time. */
  unanswered: z.number().int().positive().optional(),
  refusal: z
    .object({
      code: z.string(),
      title: z.string(),
      reason: z.enum(CHILD_REFUSAL_REASONS).optional()
    })
    .optional(),
  tokens: z
    .object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative()
    })
    .optional()
});

export const toolCallData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative(),
  callId: z.string(),
  toolId: z.string(),
  name: z.string(),
  /** The action as the user reads it ("Search people"), when the tool names one. */
  title: z.string().optional(),
  /** The integration, MCP server or remote agent the call ran against ("Munich AD"). */
  integration: z.string().optional(),
  /** The row the chat draws (server `utils/toolDisplay`): a search, a page/document read or a plain call. */
  activityKind: z.enum(TOOL_ROW_KINDS).optional(),
  /**
   * Where the call looked, in the footer's vocabulary (server `utils/toolDisplay`:
   * `activityOriginOf`); absent when the server cannot place the call. Never
   * inferred from the tool id by the client.
   */
  activityOrigin: z.enum(ACTIVITY_ORIGINS).optional(),
  /** What the call found is on the open web (a shipped web search engine): a share keeps its hits. */
  publicHits: z.literal(true).optional(),
  args: z.any(),
  argsRepaired: z.boolean().optional(),
  /** A content guardrail put placeholders into `args` (#4434): they are what the tool got. */
  argsMasked: z.literal(true).optional(),
  /** Execution class decided by the segment planner. */
  execution: z.enum(['server', 'caller', 'clarification', 'passthrough']).prefault('server'),
  /** The batch of the step the call ran in (`segmentPlanner`); every call has one. */
  parallelGroup: z.number().int().nonnegative().optional(),
  /**
   * The call's place in the model's order of the step. Only on a call that
   * shared its batch with another one: it is what tells a batch of several
   * calls from a call that ran alone, and what orders their rows.
   */
  callIndex: z.number().int().nonnegative().optional(),
  /**
   * A `delegate` call: the sub-agent it starts. Kept so a chat rebuilt from
   * the run log shows the sub-agent's row as the live stream did.
   */
  child: childStartedSchema.optional()
});

/**
 * One thing a producer found for the user — a web page, a document, a record
 * — as `shared/sources/source.js` normalizes it. See `docs/answer-sources.md`.
 */
/** A place a call looked in: a project or a search profile, by name, with who owns it. */
export const placeSchema = z.object({
  name: z.string().min(1).max(MAX_PLACE_NAME),
  ownership: z.enum(['user', 'admin']).optional()
});

export const sourceSchema = z.object({
  id: z.string(),
  provider: z.string(),
  kind: z.enum(['page', 'document', 'item']),
  title: z.string().optional(),
  url: z.string().optional(),
  site: z.string().optional(),
  favicon: z.string().optional(),
  snippet: z.string().optional(),
  passages: z.array(z.object({ text: z.string(), marker: z.string().optional() })).optional(),
  publishedDate: z.string().optional(),
  fileName: z.string().optional(),
  type: z.string().optional(),
  /** Handle for the provider's content actions (`GET /api/integrations/:integration/files/*`). */
  ref: z.object({ id: z.string(), scope: z.string().optional() }).optional(),
  read: z
    .object({
      ok: z.boolean(),
      words: z.number().int().nonnegative().optional(),
      truncated: z.boolean().optional()
    })
    .optional(),
  /**
   * Display name of `ref.scope` where users pick it ("Contracts" for an iFinder
   * search profile); kept only beside a `ref.scope`.
   */
  scopeName: z.string().optional(),
  /** Where a project document came from: uploaded, picked, linked at its source or written by a run. */
  provenance: z
    .object({
      origin: z.enum(['uploaded', 'picked', 'linked', 'written']),
      kind: z.string().optional(),
      at: z.string().optional()
    })
    .optional(),
  cited: z.boolean().optional(),
  markers: z.array(z.string()).optional(),
  /**
   * Where it was found, in the footer's vocabulary (decided by the server from
   * the call that found it, never from `provider`); only an integration carries a label.
   */
  origin: z.object({ kind: z.enum(ACTIVITY_ORIGINS), label: z.string().optional() }).optional(),
  /** An earlier chat of an agent: the source opens that chat (`shared/sources/chatPath.js`). */
  chat: z.object({ agentId: z.string(), chatId: z.string() }).optional(),
  /** Found with the user's own permissions or network: a share never carries it. */
  private: z.boolean()
});

/**
 * What one producer reported: a tool call (`callId`, `toolId`), a model
 * adapter or provider-run search (`step` only). Frames only ever add — see
 * `shared/sources/sourceSet.js`.
 */
export const sourcesAddedData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative().optional(),
  callId: z.string().optional(),
  toolId: z.string().optional(),
  items: z.array(sourceSchema).prefault([]),
  queries: z.array(z.string()).optional(),
  /** Google Search grounding: the passages each source backs, for citation markers. */
  supports: z.array(z.object({ text: z.string(), urls: z.array(z.string()) })).optional()
});

/**
 * Which projects a turn reached and how (#1036, spec 2 §6): per project,
 * whether its documents were loaded into the prompt in full or left to the
 * knowledge tools, so the client can say which happened.
 */
export const knowledgeScopeData = z.object({
  budgetTokens: z.number().int().nonnegative().optional(),
  projects: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        ownership: z.string().optional(),
        origin: z.string().optional(),
        mode: z.enum(['loaded', 'searched', 'unavailable']),
        documents: z.number().int().nonnegative().optional(),
        tokens: z.number().int().nonnegative().optional(),
        pinned: z.number().int().nonnegative().optional(),
        /** Whether the answer rests on the project: its text went into the prompt or a search returned it. */
        contributed: z.boolean().optional(),
        overBudget: z.boolean().optional(),
        excerpted: z.boolean().optional(),
        cut: z.number().int().nonnegative().optional(),
        unavailable: z.number().int().nonnegative().optional(),
        reason: z.string().optional()
      })
    )
    .prefault([])
});

/**
 * A content guardrail on the answer (#4432): `warning` (the answer is shown
 * with the notice) or `blocked` (the admin's message replaced the answer).
 * Ids and the admin's message only; never the text that matched.
 */
export const guardrailNoticeData = z.object({
  step: z.number().int().nonnegative().optional(),
  /** `masked`: values went to the model as placeholders (#4434). */
  /**
   * `toolBlocked`: a tool call stopped before it ran; `toolWithheld`: a tool
   * result kept from the model (#4434). Neither replaces the answer.
   */
  kind: z.enum(['warning', 'blocked', 'masked', 'toolBlocked', 'toolWithheld']),
  stage: z.enum(['input', 'output', 'toolArguments', 'toolResult']).prefault('output'),
  /** At a tool stage: the call the notice is about. */
  callId: z.string().max(200).optional(),
  guardrailIds: z.array(z.string()).prefault([]),
  /** The guardrails, with their names in the person's language, so the chat can say which. */
  guardrails: z
    .array(z.object({ id: z.string(), name: z.string().max(200) }))
    .max(20)
    .prefault([]),
  /** What they found, as kinds (never the text), so the chat can say why. */
  kinds: z.array(z.enum(FINDING_KINDS)).max(20).prefault([]),
  /** `masked`: how many values of each kind were sent as placeholders. */
  counts: z.partialRecord(z.enum(FINDING_KINDS), z.number().int().nonnegative()).optional(),
  /** `masked`: images, audio and files sent as they are (they cannot be masked). */
  nonText: z.number().int().nonnegative().optional(),
  /** A model check decided (#4435): the chat names its categories instead of kinds. */
  checkedBy: z.enum(['modelCheck']).optional(),
  /** The categories the checking model named: the admin's own words, never the text. */
  categories: z.array(z.string().max(64)).max(10).optional(),
  /** The reader saw part of the answer, and it is taken back. */
  withdrawn: z.boolean().optional(),
  message: z.string().max(2000)
});

export const toolResultData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative(),
  callId: z.string(),
  toolId: z.string(),
  name: z.string(),
  resultPreview: z.any(),
  resultBytes: z.number().int().nonnegative().optional(),
  /** The original result, stored when it exceeded the transcript limit. */
  spillRef: spillRefSchema.optional(),
  /**
   * The tool message's content as the model got it (the bounded wrapper of a
   * spilled result, the full text otherwise), stored when `resultPreview`
   * cuts it; a run continued after a restart hands the model this.
   */
  contentSpill: spillRefSchema.optional(),
  error: z
    .object({
      code: z.string().optional(),
      message: z.string(),
      rateLimited: z.boolean().optional()
    })
    .optional(),
  durationMs: z.number().int().nonnegative(),
  hasImage: z.boolean().optional(),
  knowledgeSource: z.string().optional(),
  /** Origin that only the result tells (the recall of earlier sources). */
  activityOrigin: z.enum(ACTIVITY_ORIGINS).optional(),
  /** Hits a search returned, `0` included; absent when the server does not know. */
  resultCount: z.number().int().nonnegative().optional(),
  /** What a page or document read delivered: `opened` (text) or `empty`. */
  readOutcome: z.enum(['opened', 'empty']).optional(),
  /**
   * The guardrails that mask this result on its way to the model (#4434):
   * a run continued after a restart hands it back masked.
   */
  // Every masking guardrail that may match: the config allows 200.
  guardrailMask: z.array(z.string().max(200)).max(200).optional(),
  /** Where the call looked: the projects or the search profile, by name. */
  places: z.array(placeSchema).max(MAX_PLACES).optional(),
  /** A `delegate` call: how its sub-agent ended (see `toolCallData.child`). */
  child: childEndedSchema.optional()
});

export const toolDisabledData = z.object({
  step: z.number().int().nonnegative(),
  toolId: z.string(),
  reason: z.enum(['rate_limited', 'repeated_failures', 'policy']),
  failures: z.number().int().nonnegative(),
  lastMessage: z.string().optional()
});

export const interactionRaisedData = z.object({
  interaction: interactionSchema
});

export const interactionAnsweredData = z.object({
  interactionId: z.string(),
  kind: z.string(),
  answer: interactionAnswerSchema
});

/** A human→agent event (steer / stop / feedback) recorded on the run. */
export const humanEventData = humanEventSchema.omit({ runId: true });

export const budgetLimitsSchema = z.object({
  maxTokensPerRun: z.number().int().nonnegative().optional(),
  maxToolRounds: z.number().int().nonnegative().optional(),
  maxQuestions: z.number().int().nonnegative().optional()
});

export const budgetCheckpointData = z.object({
  step: z.number().int().nonnegative(),
  usage: usageSchema,
  runUsage: usageSchema,
  limits: budgetLimitsSchema.prefault({})
});

export const budgetExhaustedData = z.object({
  step: z.number().int().nonnegative(),
  reason: z.enum(['tokens', 'rounds', 'tools_dead', 'questions', 'time']),
  runUsage: usageSchema.optional(),
  limits: budgetLimitsSchema.prefault({})
});

/**
 * A goal check of a run that works until done (feature `goalRuns`,
 * `services/agents/goalCheck.js`). `outcome` says what follows: the run goes
 * on (`continue`), or the goal ended met, impossible, not met with the checks
 * used up, without progress, or with a check that failed.
 */
export const goalCheckedData = z.object({
  checkId: z.string().min(1).max(40),
  check: z.number().int().positive(),
  step: z.number().int().nonnegative().prefault(0),
  status: z.enum(['running', 'completed']),
  verdict: z.enum(['not_met', 'met', 'impossible', 'failed']).optional(),
  reason: z.string().max(600).optional(),
  outcome: z.enum(['continue', 'met', 'impossible', 'not_met', 'no_progress', 'failed']).optional(),
  /**
   * How the goal left the run when this check ended it open: kept in the
   * journal so a run whose answer is stored after a restart keeps its end
   * (`goalCheck.restoreGoalEnd`).
   */
  end: z
    .object({
      endState: z.enum(['needs_attention', 'blocked']),
      reason: z.enum([
        'goal_impossible',
        'no_progress',
        'goal_not_met',
        'goal_check_failed',
        'budget_tokens',
        'budget_time',
        'budget_rounds'
      ]),
      result: z.string().max(600),
      open: z.array(z.string().max(600)).max(10).prefault([]),
      continues: z.boolean().optional()
    })
    .optional()
});

/**
 * How a task ended, asked after an answer that did not name it
 * (`services/agents/endQuestion.js`): `endState` is null when the question
 * failed, `usage` is what it cost. `about` is `answer` when the question was
 * whether a text next to `finish_run` is the whole answer: that run named its
 * end itself. Neither the request nor the answer is here.
 */
export const agentEndData = z.object({
  step: z.number().int().nonnegative().prefault(0),
  about: z.enum(['end', 'answer']).prefault('end'),
  endState: z.enum(['done', 'no_change', 'blocked', 'needs_attention']).nullable(),
  usage: usageSchema.optional(),
  durationMs: z.number().int().nonnegative().optional()
});

/**
 * The to-do list an agent set with `todo_write` (`services/agents/todoList.js`):
 * the whole list, as the server checked it, for the call that set it.
 */
export const todoUpdatedData = z.object({
  callId: z.string().min(1).max(200),
  step: z.number().int().nonnegative().prefault(0),
  items: z
    .array(
      z.object({
        text: z.string().min(1).max(200),
        status: z.enum(['pending', 'in_progress', 'done'])
      })
    )
    .max(30)
});

/** Calls a compaction condensed, per activity kind (server `utils/toolDisplay`). */
export const compactionKindsSchema = z.object({
  search: z.number().int().nonnegative().prefault(0),
  fetch: z.number().int().nonnegative().prefault(0),
  tool: z.number().int().nonnegative().prefault(0)
});

export const contextCompactionData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative(),
  trigger: z.enum(['proactive', 'overflow', 'manual', 'retried_call']),
  collapsed: z.number().int().nonnegative(),
  freedChars: z.number().int().nonnegative(),
  shadowedRange: z.tuple([z.number().int(), z.number().int()]).optional(),
  /** The digest as the model reads it, when it is longer than `digest` (spill store). */
  summaryRef: spillRefSchema.optional(),
  /** The condensed results, readable by ref (`recall_tool_result` after a resume). */
  archiveRef: spillRefSchema.optional(),
  compactionId: z.string().optional(),
  /** `digest`: condensed into a findings digest; `elide`: collapsed to previews. */
  strategy: z.enum(['digest', 'elide']).optional(),
  /** Data was dropped rather than condensed (elide, overflow, a failed summary). */
  lossy: z.boolean().optional(),
  /** Why a digest compaction lost data: `summary_failed`, `summary_partial`, `summary_empty`, … */
  fallbackReason: z.string().optional(),
  /** Still near the window after condensing: gathering stopped, the answer is written from the notes. */
  wrapUp: z.boolean().optional(),
  tokensBefore: z.number().int().nonnegative().optional(),
  tokensAfter: z.number().int().nonnegative().optional(),
  itemsSummarised: z.number().int().nonnegative().optional(),
  kinds: compactionKindsSchema.optional(),
  /** The digest, bounded for display. */
  digest: z.string().optional(),
  digestTruncated: z.boolean().optional(),
  facts: z.number().int().nonnegative().optional(),
  droppedFacts: z.number().int().nonnegative().optional(),
  /** The model that wrote the digest. */
  model: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional()
});

export const errorData = z.object({
  ...stepMark,
  step: z.number().int().nonnegative().optional(),
  code: z.string(),
  message: z.string(),
  providerCode: z.string().nullable().optional(),
  status: z.number().int().nullable().optional(),
  recoverable: z.boolean().prefault(false)
});

// ── Envelope + discriminated union ─────────────────────────────────────────

const base = {
  seq: z.number().int().nonnegative(),
  ts,
  runId: z.string().min(1),
  /** The epoch of the job's holder that wrote it (`run/jobs/fencing.js`); absent outside a job. */
  epoch: z.number().int().positive().optional()
};

export const runLogEventSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.RUN_START), data: runStartData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.RUN_END), data: runEndData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.RUN_PAUSED), data: runPausedData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.RUN_RESUMED), data: runResumedData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.RUN_RERUN), data: runRerunData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.SEGMENT_START), data: segmentStartData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.REQUEST_HEADER), data: requestHeaderData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.REQUEST_RETRY), data: requestRetryData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.MESSAGE_USER), data: messageUserData }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.MESSAGE_ASSISTANT),
    data: messageAssistantData
  }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.TOOL_CALL), data: toolCallData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.TOOL_RESULT), data: toolResultData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.TOOL_DISABLED), data: toolDisabledData }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.INTERACTION_RAISED),
    data: interactionRaisedData
  }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.INTERACTION_ANSWERED),
    data: interactionAnsweredData
  }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.BUDGET_CHECKPOINT),
    data: budgetCheckpointData
  }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.BUDGET_EXHAUSTED),
    data: budgetExhaustedData
  }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.CONTEXT_COMPACTION),
    data: contextCompactionData
  }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.GOAL_CHECK), data: goalCheckedData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.AGENT_END), data: agentEndData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.TODO_LIST), data: todoUpdatedData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.HUMAN_EVENT), data: humanEventData }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.SOURCES_ADDED), data: sourcesAddedData }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.KNOWLEDGE_SCOPE),
    data: knowledgeScopeData
  }),
  z.object({
    ...base,
    type: z.literal(RUN_LOG_EVENTS.GUARDRAIL_NOTICE),
    data: guardrailNoticeData
  }),
  z.object({ ...base, type: z.literal(RUN_LOG_EVENTS.ERROR), data: errorData })
]);

/** Map of event type → data schema, for validating a payload before appending. */
export const runLogEventDataSchemas = Object.freeze({
  [RUN_LOG_EVENTS.RUN_START]: runStartData,
  [RUN_LOG_EVENTS.RUN_END]: runEndData,
  [RUN_LOG_EVENTS.RUN_PAUSED]: runPausedData,
  [RUN_LOG_EVENTS.RUN_RESUMED]: runResumedData,
  [RUN_LOG_EVENTS.RUN_RERUN]: runRerunData,
  [RUN_LOG_EVENTS.SEGMENT_START]: segmentStartData,
  [RUN_LOG_EVENTS.REQUEST_HEADER]: requestHeaderData,
  [RUN_LOG_EVENTS.REQUEST_RETRY]: requestRetryData,
  [RUN_LOG_EVENTS.MESSAGE_USER]: messageUserData,
  [RUN_LOG_EVENTS.MESSAGE_ASSISTANT]: messageAssistantData,
  [RUN_LOG_EVENTS.TOOL_CALL]: toolCallData,
  [RUN_LOG_EVENTS.TOOL_RESULT]: toolResultData,
  [RUN_LOG_EVENTS.TOOL_DISABLED]: toolDisabledData,
  [RUN_LOG_EVENTS.INTERACTION_RAISED]: interactionRaisedData,
  [RUN_LOG_EVENTS.INTERACTION_ANSWERED]: interactionAnsweredData,
  [RUN_LOG_EVENTS.BUDGET_CHECKPOINT]: budgetCheckpointData,
  [RUN_LOG_EVENTS.BUDGET_EXHAUSTED]: budgetExhaustedData,
  [RUN_LOG_EVENTS.CONTEXT_COMPACTION]: contextCompactionData,
  [RUN_LOG_EVENTS.GOAL_CHECK]: goalCheckedData,
  [RUN_LOG_EVENTS.AGENT_END]: agentEndData,
  [RUN_LOG_EVENTS.TODO_LIST]: todoUpdatedData,
  [RUN_LOG_EVENTS.HUMAN_EVENT]: humanEventData,
  [RUN_LOG_EVENTS.SOURCES_ADDED]: sourcesAddedData,
  [RUN_LOG_EVENTS.KNOWLEDGE_SCOPE]: knowledgeScopeData,
  [RUN_LOG_EVENTS.GUARDRAIL_NOTICE]: guardrailNoticeData,
  [RUN_LOG_EVENTS.ERROR]: errorData
});

/**
 * Validate an event payload for `type`. Throws a ZodError on mismatch.
 * @param {string} type
 * @param {*} data
 * @returns {*} parsed data (defaults applied)
 */
export function parseRunLogEventData(type, data) {
  const schema = runLogEventDataSchemas[type];
  if (!schema) throw new Error(`Unknown RunLog event type: ${type}`);
  return schema.parse(data);
}
