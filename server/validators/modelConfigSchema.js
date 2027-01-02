// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import {
  CONTEXT_WINDOW_MIN,
  CONTEXT_WINDOW_MAX,
  MAX_FILE_TOKENS_MIN,
  MAX_OUTPUT_TOKENS_MIN,
  MAX_OUTPUT_TOKENS_MAX,
  MODEL_ID_PATTERN
} from '../../shared/validationPatterns.js';
import { TOOL_SUPPORT, TOOL_SUPPORT_VALUES } from '../../shared/modelCapabilities.js';
import { hasEndpoints, MAX_MODEL_ENDPOINTS } from '../../shared/modelEndpoints.js';
import { MODEL_SUB_AGENT_SETTINGS } from '../../shared/delegationLevels.js';
import { usageLimitBucketSchema } from './common.js';
import {
  ENTITY_MODEL_ID,
  ENTITY_PROVIDERS,
  entityModelSettingsSchema
} from './entityModelSettingsSchema.js';

// Localized string schema - matches client pattern for language codes
const localizedStringSchema = z.record(
  z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Invalid language code format (e.g., "en", "de", "en-US")'),
  z.string().min(1, 'Localized string cannot be empty')
);

// Thinking configuration schema.
//
// Two incompatible Gemini API shapes — schema accepts either:
//   - Gemini 3.x: { enabled, level: "low"|"medium"|"high" }
//   - Gemini 2.5: { enabled, budget: -1|0|N, thoughts: bool }
// Mixing fields is allowed but the adapter uses `level` when present
// (Gemini 3 schema takes precedence). Operators migrating model aliases
// to Gemini 3 should switch to `level` — the legacy fields will yield
// a bare 400 INVALID_ARGUMENT on Gemini 3 endpoints.
const thinkingSchema = z
  .object({
    enabled: z.boolean(),
    // Reasoning effort. Gemini sends it as `thinkingLevel`, OpenAI and vLLM as
    // `reasoning_effort`. Qwen's chat template ignores `reasoning_effort`; on
    // vLLM with `tokenBudget` the level also sets `thinking_token_budget`.
    // The JSON wire format is lowercase (minimal | low | medium | high); the
    // uppercase spellings are the SDK constants, and the adapter normalizes
    // down to lowercase before sending. Schema accepts both cases so legacy /
    // hand-edited configs don't fail validation.
    level: z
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
    // Return the reasoning text to the user (Gemini's `includeThoughts`, vLLM's
    // `include_reasoning`). Defaults to true when thinking is enabled; set false
    // to keep the reasoning hidden. The app/user setting overrides it.
    thoughts: z.boolean().optional(),
    // vLLM (provider: "local", or "openai" pointed at a vLLM server): per-request
    // chat-template knobs that toggle reasoning. Model-specific keys, e.g.
    // { "enable_thinking": false } (Qwen3) or { "thinking": true } (Granite).
    // When omitted, the vLLM adapter defaults to { enable_thinking: <toggle> }.
    chatTemplateKwargs: z.record(z.any()).optional(),
    // vLLM (provider "local") only: send a reasoning token cap,
    // `thinking_token_budget`, taken from `level` (minimal 512, low 2048,
    // medium 8192, high 16384; none: 75% of `max_tokens`). Opt-in because vLLM
    // answers 400 when the server has no reasoning config (a reasoning parser
    // with start/end strings, e.g. qwen3). Other providers ignore it.
    tokenBudget: z.boolean().optional(),
    // vLLM only: the budget as a number, instead of the level's. Setting it
    // turns `tokenBudget` on. Capped at 75% of `max_tokens` either way, so an
    // answer has room.
    budgetTokens: z.number().int().positive().optional(),
    // vLLM (provider "local") only: with thinking off, send
    // `preserve_thinking: true`, so Qwen3.6's chat template writes an earlier
    // answer the way it was generated and vLLM's prefix cache covers it.
    preserveThinking: z.boolean().optional()
  })
  .strict();

// Sampling overrides. This is the only place a temperature (or top_p / top_k)
// ever comes from: apps, prompts, workflows and agents do not set one, so a
// request carries a sampling parameter only when the model config says so.
// Every key is optional and an unset key is left out of the request, which
// leaves the provider's (or, for vLLM, the model's `generation_config.json`)
// own default in force.
const samplingSchema = z
  .object({
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    topK: z.number().int().min(1).optional()
  })
  .strict();

// Image generation configuration schema
// How a model's output is marked as AI generated (EU AI Act Art. 50(2)).
// `by: "ihub"` is iHub's own text watermark for self-hosted vLLM (#3331): iHub
// asks vLLM to watermark, and the vLLM server holds the key (iFinder's if-vllm
// image, or `--watermark-config`). Detection goes to the image's own
// `/watermark/v1/detect`, which `detectorUrl` can override, or, for a model whose
// chat goes through an iFinder Model Gateway, to that gateway; both get the
// model's API key. iHub holds no key.
const detectorUrlSchema = z
  .string()
  .max(500)
  .refine(
    value => {
      try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol);
      } catch {
        return false;
      }
    },
    { message: 'detectorUrl must be an http(s) URL' }
  );

const markingSchema = z
  .object({
    by: z.enum(['ihub', 'provider', 'none']),
    scheme: z.string().max(64).optional(),
    keyId: z.string().max(64).optional(),
    statementRef: z.string().max(500).optional(),
    detectorUrl: detectorUrlSchema.optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.by === 'ihub') {
      if (!value.scheme) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'contentMarking: by "ihub" requires a scheme',
          path: ['scheme']
        });
      } else if (value.scheme !== 'vllm-gumbel') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'contentMarking: by "ihub" supports the scheme "vllm-gumbel" only',
          path: ['scheme']
        });
      }
      if (value.keyId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'contentMarking: keyId is not used with by "ihub" (the vLLM server holds the key)',
          path: ['keyId']
        });
      }
    } else if (value.detectorUrl !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'contentMarking: detectorUrl is only valid with by "ihub"',
        path: ['detectorUrl']
      });
    }
  });

// Image marking (#3328): what the provider embeds, as the operator declares
// it. iHub applies no image mark of its own, so `ihub` is not offered here; `scheme` is free text (e.g. "synthid", "c2pa") and
// `statementRef` points at the operator's written statement (CoP 4.2).
const mediaMarkingSchema = z
  .object({
    by: z.enum(['provider', 'none']),
    scheme: z.string().min(1).max(100).optional(),
    statementRef: z.string().max(2000).optional()
  })
  .strict();

const contentMarkingSchema = z
  .object({
    text: markingSchema.optional(),
    image: mediaMarkingSchema.optional()
  })
  .strict();

const imageGenerationSchema = z
  .object({
    aspectRatio: z
      .enum(['1:1', '16:9', '9:16', '5:4', '4:5', '3:2', '2:3', '3:4', '4:3', '21:9'])
      .optional()
      .prefault('1:1'),
    quality: z.enum(['Low', 'Medium', 'High']).optional().prefault('Medium'),
    maxReferenceImages: z.number().int().min(1).max(14).optional().prefault(14)
  })
  .strict();

// Hint configuration schema for displaying important messages when model is selected
const dataHandlingSchema = z
  .object({
    maxSensitivity: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,40}$/)
      .optional(),
    approvedBy: z.string().trim().max(200).optional(),
    approvedAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}/)
      .optional(),
    reference: z.string().trim().max(500).optional(),
    // Where the model runs: `internal` (our servers or a private cloud we run).
    // Unset counts as external. An internal model only fails over to internal ones.
    hosting: z.enum(['internal', 'external']).optional()
  })
  .strict();

const hintSchema = z
  .object({
    message: localizedStringSchema, // Internationalized hint message
    level: z.enum(['hint', 'info', 'warning', 'alert']), // Severity levels
    dismissible: z.boolean().optional().prefault(true) // Whether user can dismiss (only for hint/info)
  })
  .strict();

// Native (provider-run) web search — see docs/web-tools.md. `enabled: false`
// forces the script-backed braveSearch fallback for this model (an
// Anthropic-compatible gateway without the server tool, an older model).
// `toolVersion` / `dynamicFiltering` only apply to Anthropic models: newer
// tool versions run dynamic filtering through code execution unless told to
// call search directly, which is what the adapter does unless
// `dynamicFiltering` is set. `withTools` only applies to Google models: whether
// the model takes function tools next to Google Search. Unset, Gemini 3 and
// later do.
const nativeWebSearchSchema = z
  .object({
    enabled: z.boolean().optional(),
    toolVersion: z
      .enum(['web_search_20250305', 'web_search_20260209', 'web_search_20260318'])
      .optional(),
    dynamicFiltering: z.boolean().optional(),
    withTools: z.boolean().optional()
  })
  .strict();

// Prompt caching (issue #2508): whether iHub sends cache hints for this model
// — OpenAI's `prompt_cache_key`, Anthropic's `cache_control`, Bedrock's
// `cachePoint`. Unset means the provider default in shared/promptCaching.js.
const promptCachingSchema = z
  .object({
    enabled: z.boolean()
  })
  .strict();

// Text-to-speech settings for a `modelType: "tts"` model. `voice` is the
// provider's voice id — for Mistral a preset slug such as `en_paul_neutral` or
// the id of a voice saved in the Mistral account. Unset uses the provider's
// default voice. `voices` maps a language (`de`, `fr`, …) to the voice that
// reads messages written in it; any other language uses `voice`.
const ttsVoiceIdSchema = z.string().trim().min(1).max(200);
const ttsSchema = z
  .object({
    voice: z.string().trim().max(200).optional(),
    voices: z
      .record(
        z.string().regex(/^[a-z]{2}$/, 'Voice languages are two-letter codes such as "de"'),
        ttsVoiceIdSchema
      )
      .optional()
  })
  .strict();

// One of several servers behind one model (one vLLM per GPU). `modelId` (a server
// may serve the model under another name), `concurrency` and `apiKey` fall back to
// the model's own.
const modelEndpointSchema = z
  .object({
    url: z
      .string()
      .refine(
        val => val.includes('${') || val.startsWith('http://') || val.startsWith('https://'),
        'Endpoint URL must be an http(s) URL or an environment variable reference'
      ),
    modelId: z.string().min(1, 'Model ID cannot be empty').optional(),
    concurrency: z
      .number()
      .int()
      .min(1, 'Concurrency must be at least 1')
      .max(100, 'Concurrency cannot exceed 100')
      .optional(),
    apiKey: z.string().optional() // Encrypted like the model's key
  })
  .strict();

/** The `endpoints` of a model: each address once. Instead of `url`, never beside it. */
export const modelEndpointsSchema = z
  .array(modelEndpointSchema)
  .min(1)
  .max(MAX_MODEL_ENDPOINTS)
  .refine(list => new Set(list.map(({ url }) => url)).size === list.length, {
    message: 'Each endpoint URL can be listed only once'
  });

const baseModelConfigSchema = z
  .object({
    // Required fields
    id: z
      .string()
      .regex(
        MODEL_ID_PATTERN,
        'ID must contain only lowercase letters, numbers, underscores, dots, and hyphens'
      )
      .min(1, 'ID cannot be empty'),
    modelId: z.string().min(1, 'Model ID cannot be empty'),
    name: localizedStringSchema,
    description: localizedStringSchema,
    url: z
      .string()
      .min(1, 'URL cannot be empty')
      .refine(
        val =>
          val.includes('${') ||
          val.startsWith('http://') ||
          val.startsWith('https://') ||
          // WebSocket URLs are used by realtime transcription models (vLLM /v1/realtime).
          val.startsWith('ws://') ||
          val.startsWith('wss://'),
        'URL must be a valid URI format or environment variable reference'
      )
      .optional(),
    // Several servers with the same weights instead of one `url`: iHub spreads the
    // chats over them and keeps each chat on one (services/loop/endpointRoute.js).
    endpoints: modelEndpointsSchema.optional(),
    provider: z.enum(
      [
        'openai',
        'openai-responses',
        'anthropic',
        'google',
        'mistral',
        'local',
        'iassistant-conversation',
        'bedrock',
        // Speech-to-text providers. Only valid for modelType: 'transcription'
        // — see TRANSCRIPTION_ONLY_PROVIDERS below.
        //
        // Realtime speech-to-text via a self-hosted vLLM /v1/realtime endpoint
        // (e.g. Voxtral).
        'vllm-realtime',
        // Google Gemini Live API (wss://…BidiGenerateContent), e.g.
        // gemini-3.5-transcribe-live. Streams audio, streams transcript back.
        'google-live',
        // Google Gemini batch transcription (Files API + /v1beta/interactions),
        // e.g. gemini-3.5-transcribe. One request per recording.
        'google-transcribe',
        // Entity models (guardrails, #4434). Only valid for modelType:
        // 'entities': model files run in iHub, or an NER service.
        ...ENTITY_PROVIDERS
      ],
      {
        error:
          'Provider must be one of: openai, openai-responses, anthropic, google, mistral, local, iassistant-conversation, bedrock, vllm-realtime, google-live, google-transcribe, onnx, ner-service, presidio'
      }
    ),
    // Provider entry (config/providers.json) the API key comes from, when it is
    // not the one named after `provider` — e.g. "llmhub" for a model served by
    // T-Systems LLM Hub through the OpenAI API. `provider` stays the API type
    // and is kept equal to that entry's `apiType`. See services/llmProviders.js.
    providerId: z
      .string()
      .regex(
        /^[a-z0-9._-]+$/,
        'Provider ID must contain only lowercase letters, numbers, underscores, dots, and hyphens'
      )
      .optional(),
    // Distinguishes chat models (routed through the LLM adapter pipeline) from
    // transcription models (routed through the transcription provider registry
    // and the realtime WebSocket proxy) and text-to-speech models (routed
    // through the TTS provider registry in server/tts/ by /api/voice/speech).
    // Existing models default to 'chat', so no migration is needed for the
    // field itself. Entity models ('entities') find names and addresses for
    // guardrails; nobody chats with them.
    modelType: z.enum(['chat', 'transcription', 'tts', 'entities']).optional().prefault('chat'),
    // Total input+output tokens the model supports. Used for fitting documents
    // and showing remaining capacity to the user — NOT sent to the provider.
    contextWindow: z
      .number()
      .int()
      .min(CONTEXT_WINDOW_MIN, `Context window must be at least ${CONTEXT_WINDOW_MIN}`)
      .max(
        CONTEXT_WINDOW_MAX,
        `Context window cannot exceed ${CONTEXT_WINDOW_MAX.toLocaleString()}`
      )
      .nullable()
      .optional(),
    // Provider response cap, sent as max_tokens / maxOutputTokens.
    maxOutputTokens: z
      .number()
      .int()
      .min(MAX_OUTPUT_TOKENS_MIN, `Max output tokens must be at least ${MAX_OUTPUT_TOKENS_MIN}`)
      .max(
        MAX_OUTPUT_TOKENS_MAX,
        `Max output tokens cannot exceed ${MAX_OUTPUT_TOKENS_MAX.toLocaleString()}`
      )
      .nullable()
      .optional(),

    // Optional fields with validation
    default: z.boolean().optional().prefault(false),
    // What the model can do with tools: `none`, `auto` (it decides whether to
    // call one) or `required` (the provider also accepts a forced tool call —
    // Claude Opus 5.5, Sonnet 5.5 and Fable 5.1 reject it with a 400, and a
    // local server may ignore it). With `auto`, an app's `toolChoice:
    // "required"` asks the model in words instead of through the API. A
    // `required` model that does refuse is found out on the first call and
    // asked in words for a while. See shared/modelCapabilities.js.
    supportsTools: z.enum(TOOL_SUPPORT_VALUES).optional().prefault(TOOL_SUPPORT.NONE),
    concurrency: z
      .number()
      .int()
      .min(1, 'Concurrency must be at least 1')
      .max(100, 'Concurrency cannot exceed 100')
      .optional(),
    requestDelayMs: z
      .number()
      .int()
      .min(0, 'Request delay cannot be negative')
      .max(10000, 'Request delay cannot exceed 10 seconds')
      .optional(),
    // Per-model transport ceilings, in milliseconds. Both override the
    // platform-wide `llm` settings (and their env fallbacks) for this model
    // only; 0 disables the ceiling and leaves the call to the whole-call
    // deadline. Use them for an endpoint whose reach or streaming cadence
    // differs from the rest of the catalog — a VPN-only host that needs
    // longer to connect, or a slow local server between chunks.
    connectTimeoutMs: z
      .number()
      .int()
      .min(0, 'Connect timeout cannot be negative')
      .max(300000, 'Connect timeout cannot exceed 5 minutes')
      .optional(),
    streamIdleTimeoutMs: z
      .number()
      .int()
      .min(0, 'Stream idle timeout cannot be negative')
      .max(300000, 'Stream idle timeout cannot exceed 5 minutes')
      .optional(),
    enabled: z.boolean().optional().prefault(true),
    thinking: thinkingSchema.optional(),
    nativeWebSearch: nativeWebSearchSchema.optional(),
    promptCaching: promptCachingSchema.optional(),

    // Additional fields for specific providers
    supportsImages: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    supportsAudio: z.boolean().optional(),
    supportsStructuredOutput: z.boolean().optional(),
    // Optional sampling overrides (temperature, topP, topK) sent with every
    // request to this model. Unset = nothing sent, the provider default applies.
    sampling: samplingSchema.optional(),
    // Whether the provider accepts sampling parameters (`temperature`) for this
    // model. Newer reasoning models reject them outright — Claude Opus 5,
    // Sonnet 5 and Fable 5.x return a 400 for `temperature` — so a model config
    // can opt out and the adapter ignores `sampling` instead of failing every
    // request. Defaults to true (unset) so existing model configs are unchanged.
    supportsTemperature: z.boolean().optional(),
    // Opt-out of the feature `parallelToolCalls`: `false` makes a chat on this
    // model run its tool calls one at a time even when the feature is on (for a
    // model that orders its calls on purpose). Unset or `true` follows the
    // feature. It never turns the feature on.
    parallelToolCalls: z.boolean().optional(),
    // In a chat with web search, ask the model before each answer whether to
    // search (services/loop/lookupDecision.js). Unset: on for provider `local`
    // (shared/modelCapabilities.js, `decidesSearchFirst`).
    decideSearchFirst: z.boolean().optional(),
    // Sub-agents on this model (feature `subAgents`): `normal` lets an app use
    // at most the level Normal, `off` offers none. Unset or `allowed` follows the
    // app's level. It never raises a level (`shared/delegationLevels.js`).
    subAgents: z.enum(MODEL_SUB_AGENT_SETTINGS).optional(),
    supportsUsageTracking: z.boolean().optional(),
    // vLLM (provider "local") only: send a `priority`, so short prompts overtake
    // very long ones while the server is full. Opt-in because vLLM answers 400
    // to it unless it runs with `--scheduling-policy priority`.
    shortPromptsFirst: z.boolean().optional(),
    // Your own model server: a prompt of 40,000 tokens or more waits in iHub until
    // the one before it is answered (services/loop/longPrompts.js).
    oneLongPromptAtATime: z.boolean().optional(),
    // The longest uploaded file the model gets as a whole, in tokens. A longer one is
    // sent in part, and the model reads the rest with a tool
    // (services/chatFiles/longFileLimit.js). Empty: every file is sent whole.
    maxFileTokens: z
      .number()
      .int()
      .min(MAX_FILE_TOKENS_MIN, `Longest file must be at least ${MAX_FILE_TOKENS_MIN} tokens`)
      .nullable()
      .optional(),
    // Per-user token budget of this model per reset window — the ceiling
    // groups and users can only lower (services/quota/limitResolver.js).
    usageLimits: usageLimitBucketSchema.optional(),
    // What the provider or iHub does to mark this model's output as AI generated
    // (EU AI Act Art. 50(2)). `provider` is the operator's written statement that
    // the provider marks the output (`statementRef` is a free reference, never
    // fetched); `none` is the default. `ihub` (iHub's own text watermark) is
    // reserved for the watermarking feature and needs a `scheme`. `image` (#3328)
    // declares what the provider embeds; iHub adds no mark there.
    contentMarking: contentMarkingSchema.optional(),
    supportsImageGeneration: z.boolean().optional().prefault(false),
    imageGeneration: imageGenerationSchema.optional(),
    // Text-to-speech settings (modelType: 'tts' only).
    tts: ttsSchema.optional(),
    // Entity model settings (modelType: 'entities' only).
    entities: entityModelSettingsSchema.optional(),
    config: z.record(z.any()).optional(), // Allow provider-specific configuration

    // Hint configuration - display important messages when model is selected
    hint: hintSchema.optional(),

    // What content the model is cleared for (automatic model routing, #2900):
    // the highest sensitivity level of `modelRouting.json` an admin approved,
    // with who approved it, when and on what basis. Unset means the lowest
    // level. Never derived from the provider or the host.
    dataHandling: dataHandlingSchema.optional(),
    // How the router ("Automatisch", #2900) treats the model: `autoSelectable:
    // false` keeps it out (very expensive models, or one an integration is tied
    // to); `tier` orders the cleared models when nothing else decides.
    routing: z
      .object({
        autoSelectable: z.boolean().optional(),
        tier: z.enum(['small', 'standard', 'frontier']).optional()
      })
      .strict()
      .optional(),
    // When this model is busy or down (#4516): the models to try instead, in
    // this order. Each must be cleared at least as high, and internal when this
    // one is. Not listed: no failover for a model picked by hand.
    failover: z
      .object({
        models: z.array(z.string().trim().min(1).max(200)).max(20).optional()
      })
      .strict()
      .optional(),

    // API Key configuration - stored encrypted on server
    apiKey: z.string().optional(), // Encrypted API key for this model

    // Model auto-discovery - automatically detect model ID from /v1/models endpoint
    // Useful for local LLM providers (vLLM, LM Studio, Jan.ai) where the active model can change
    autoDiscovery: z.boolean().optional().prefault(false)
  })
  .strict(); // Use strict instead of passthrough for better validation

// Providers that only ever back a speech-to-text model. Declaring one on a
// chat model is a config error, not something to silently accept: it would put
// a model into the chat selector that the LLM adapter pipeline cannot route.
export const TRANSCRIPTION_ONLY_PROVIDERS = ['vllm-realtime', 'google-live', 'google-transcribe'];

// Providers with a text-to-speech implementation in server/tts/. A `tts` model
// on any other provider could never be played, so it fails validation.
export const TTS_PROVIDERS = ['mistral', 'google'];

/** Providers that can be a vLLM server: iHub's text watermark is offered for these only. */
export const VLLM_PROVIDERS = ['local', 'openai'];

// Cross-field validation. Kept as a superRefine on top of the base object so
// `knownModelKeys` can still be derived from `baseModelConfigSchema.shape`
// (a ZodEffects wrapper has no `.shape`).
export const modelConfigSchema = baseModelConfigSchema.superRefine((data, ctx) => {
  if (TRANSCRIPTION_ONLY_PROVIDERS.includes(data.provider) && data.modelType !== 'transcription') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Provider "${data.provider}" is only valid for modelType "transcription"`,
      path: ['provider']
    });
  }
  if (data.modelType === 'tts' && !TTS_PROVIDERS.includes(data.provider)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Provider "${data.provider}" does not support modelType "tts" (supported: ${TTS_PROVIDERS.join(', ')})`,
      path: ['provider']
    });
  }
  // iHub's own text watermark is a vLLM feature (`local`, or `openai` pointed at
  // vLLM). The request carries a `watermarking` field a hosted API would reject.
  if (data.contentMarking?.text?.by === 'ihub' && !VLLM_PROVIDERS.includes(data.provider)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `contentMarking: by "ihub" needs a vLLM model (provider ${VLLM_PROVIDERS.join(' or ')}), not "${data.provider}"`,
      path: ['contentMarking', 'text', 'by']
    });
  }
  if (data.tts !== undefined && data.modelType !== 'tts') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'The "tts" settings are only valid for modelType "tts"',
      path: ['tts']
    });
  }
  if (hasEndpoints(data)) {
    const issue = endpointsIssue(data);
    if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue, path: ['endpoints'] });
  }
  refineEntityModel(data, ctx);
});

/**
 * Why a model cannot have the `endpoints` it lists, or null when it can.
 *
 * @param {Object} model - A model with `endpoints`
 * @returns {string|null}
 */
export function endpointsIssue(model) {
  if (model.url) return 'A model has either a "url" or "endpoints", not both';
  if ((model.modelType || 'chat') !== 'chat') return 'Only a chat model can have "endpoints"';
  if (model.provider === 'bedrock') return 'A Bedrock model has no "endpoints"';
  return null;
}

/** An entity model needs an entity provider and its settings; no other model has either. */
function refineEntityModel(data, ctx) {
  const isEntities = data.modelType === 'entities';
  if (ENTITY_PROVIDERS.includes(data.provider) !== isEntities) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: isEntities
        ? `An entity model's provider is ${ENTITY_PROVIDERS.join(' or ')}`
        : `Provider "${data.provider}" is only valid for modelType "entities"`,
      path: ['provider']
    });
  }
  if (!isEntities) {
    if (data.entities !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'The "entities" settings are only valid for modelType "entities"',
        path: ['entities']
      });
    }
    return;
  }
  if (!data.entities) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'An entity model needs its "entities" settings',
      path: ['entities']
    });
  }
  if (!ENTITY_MODEL_ID.test(data.id)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'An entity model ID starts with a letter or digit and has at most 64 characters',
      path: ['id']
    });
  }
  if ((data.provider === 'ner-service' || data.provider === 'presidio') && !data.url) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'An NER service needs its URL',
      path: ['url']
    });
  }
}

export const knownModelKeys = Object.keys(baseModelConfigSchema.shape);
