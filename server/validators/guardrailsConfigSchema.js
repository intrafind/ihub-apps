// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `contents/config/guardrails.json`: the content guardrails of the
 * installation (concept `concepts/guardrails-and-ai-monitoring/`, #4432).
 *
 * One file of its own, not a block of platform.json (owner decision
 * 2026-12-19), so it reloads without a restart and has its own revision.
 *
 * A guardrail says WHERE it applies (`appliesTo`), WHAT it reads (`stages`,
 * `scope`), HOW it decides (`detectors`) and WHAT it does (`action`). Field
 * rules are in the concept's engineering.md, "Configuration".
 *
 * @module validators/guardrailsConfigSchema
 */
import { z } from 'zod';
import {
  ACTIONS,
  BROWSER_MODES,
  BUILTIN_KINDS,
  ENTITY_KINDS,
  MODEL_CHECK_ACTIONS,
  MODEL_CHECK_STAGES,
  MODEL_CHECK_TIMINGS,
  NON_TEXT_POLICIES,
  NON_TEXT_ANSWER_POLICIES,
  MAX_WEBHOOKS,
  ON_ERROR,
  SCOPES,
  SERVER_ONLY_DETECTORS,
  STAGES,
  TOOL_STAGES,
  UNATTENDED_ACTIONS,
  WARN_CHOICES
} from '../../shared/guardrails/kinds.js';
import {
  MAX_MODEL_CHECK_CATEGORIES,
  MAX_MODEL_CHECK_POLICY,
  MODEL_CHECK_CATEGORY,
  MODEL_CHECK_LIMITS,
  MODEL_CHECK_TEMPLATE_IDS
} from '../../shared/guardrails/modelCheckTemplates.js';
import { validateRegexPattern } from '../utils/safeRegex.js';
import { zSafeId } from './common.js';
import {
  isSecureHookUrl,
  toolConfigProblemText,
  toolPatternIssue
} from '../../shared/toolRules.js';

/** The longest match an output pattern may have: the answer buffer holds at most this much. */
export const MAX_OUTPUT_MATCH_LENGTH = 256;

/** Limits of one guardrail. */
export const GUARDRAIL_LIMITS = Object.freeze({
  messageChars: 500,
  nameChars: 120,
  words: 2000,
  wordChars: 100,
  detectors: 20,
  tools: 200,
  guardrails: 200,
  groups: 100,
  webhooks: MAX_WEBHOOKS
});

/** How long a check service may take by default, and at most (ms). */
export const WEBHOOK_TIMEOUT_MS = Object.freeze({ default: 2000, min: 100, max: 10000 });

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LABEL_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;

const localized = max =>
  z
    .record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().trim().min(1).max(max))
    .refine(value => typeof value.en === 'string', { message: 'An English text (en) is required' });

/**
 * Whether a regular expression can match more than `limit` characters, judged
 * from its source without running it. Conservative: an unbounded quantifier
 * (`*`, `+`, `{n,}`) or a bounded one above the limit counts as too long.
 *
 * @param {string} source
 * @param {number} [limit=MAX_OUTPUT_MATCH_LENGTH]
 * @returns {boolean}
 */
export function regexMayExceed(source, limit = MAX_OUTPUT_MATCH_LENGTH) {
  // Escapes and character classes cannot hold a quantifier.
  const stripped = String(source)
    .replace(/\\./g, 'x')
    // After the first replace no escape is left, so a class ends at its first `]`.
    .replace(/\[[^\]]*\]/g, 'x');
  if (/[*+]/.test(stripped)) return true;
  for (const [, min, comma, max] of stripped.matchAll(/\{(\d+)(,?)(\d*)\}/g)) {
    if (comma && max === '') return true;
    if (Number(max || min) > limit) return true;
  }
  return false;
}

const builtinDetector = z
  .object({
    type: z.literal('builtin'),
    patterns: z.array(z.enum(BUILTIN_KINDS)).min(1)
  })
  .strict();

const regexDetector = z
  .object({
    type: z.literal('regex'),
    label: z.string().regex(LABEL_PATTERN),
    pattern: z
      .string()
      .min(1)
      .max(200)
      .superRefine((pattern, ctx) => {
        const result = validateRegexPattern(pattern);
        if (!result.valid) ctx.addIssue({ code: 'custom', message: result.error });
      }),
    flags: z
      .string()
      .regex(/^[iu]{0,2}$/)
      .refine(flags => new Set(flags).size === flags.length, { message: 'Repeated flag' })
      .optional()
  })
  .strict()
  // Compile with the flags the runner uses: Unicode mode refuses syntax that
  // plain mode accepts, and a pattern that only fails at run time would refuse
  // every message (onError closed) or check nothing (open).
  .superRefine((detector, ctx) => {
    try {
      new RegExp(detector.pattern, `g${detector.flags || ''}`);
    } catch (error) {
      ctx.addIssue({ code: 'custom', path: ['pattern'], message: error.message });
    }
  });

const wordlistDetector = z
  .object({
    type: z.literal('wordlist'),
    label: z.string().regex(LABEL_PATTERN),
    words: z
      .array(z.string().trim().min(1).max(GUARDRAIL_LIMITS.wordChars))
      .min(1)
      .max(GUARDRAIL_LIMITS.words),
    wholeWord: z.boolean().default(true)
  })
  .strict();

const secretsDetector = z.object({ type: z.literal('secrets') }).strict();

/** A credential profile id (Admin → Credentials). */
const credentialRef = zSafeId.min(1).max(64).optional();

/**
 * A check service the installation runs (#4434 slice 3): iHub sends it the
 * texts and it answers whether, and where, it found something.
 */
const webhookDetector = z
  .object({
    type: z.literal('webhook'),
    url: z.string().trim().max(2000).refine(isSecureHookUrl, {
      message: 'Use an https address (http only for localhost)'
    }),
    // Sent as the Authorization header (bearer, basic, secret) or the API key header.
    credentialRef,
    // Its secret signs each request (X-iHub-Signature), as for tool hooks.
    signingCredentialRef: credentialRef,
    timeoutMs: z.number().int().min(WEBHOOK_TIMEOUT_MS.min).max(WEBHOOK_TIMEOUT_MS.max).optional(),
    // The person's id goes with the texts only when this is on.
    includeUser: z.boolean().optional()
  })
  .strict();

/** How long an entity model may take for one text by default, and at most (ms). */
export const ENTITY_DETECTOR_TIMEOUT_MS = Object.freeze({ default: 5000, min: 200, max: 30000 });

/** A model id: a folder under `contents/data/entity-models/`. */
const ENTITY_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/**
 * An entity model on the server (#4434 slice 4): it finds names, addresses,
 * organisations and dates of birth that no pattern can describe.
 */
const entitiesDetector = z
  .object({
    type: z.literal('entities'),
    model: z.string().regex(ENTITY_MODEL_ID, 'Use the id of an installed entity model'),
    // Only these kinds; all the model finds when left out.
    kinds: z.array(z.enum(ENTITY_KINDS)).min(1).max(ENTITY_KINDS.length).optional(),
    // Spans the model is less sure of are left out.
    minScore: z.number().min(0).max(1).optional(),
    timeoutMs: z
      .number()
      .int()
      .min(ENTITY_DETECTOR_TIMEOUT_MS.min)
      .max(ENTITY_DETECTOR_TIMEOUT_MS.max)
      .optional()
  })
  .strict();

const between = ({ min, max }) => z.number().min(min).max(max);

/**
 * A model check (#4435): a language model the admin picked reads the text
 * against a policy in plain words and says whether it breaks it, and which
 * categories. Whether the model exists and can answer in JSON is checked when
 * the guardrail is saved (`routes/admin/guardrails.js`), not here: a model
 * removed later must not invalidate the whole file.
 */
const modelCheckDetector = z
  .object({
    type: z.literal('modelCheck'),
    model: z.string().trim().min(1).max(200),
    // The template it started from; the policy may since have been changed.
    template: z.enum(MODEL_CHECK_TEMPLATE_IDS).optional(),
    policy: z.string().trim().min(1).max(MAX_MODEL_CHECK_POLICY),
    categories: z
      .array(z.string().regex(MODEL_CHECK_CATEGORY, 'Use lower-case letters, digits and _'))
      .min(1)
      .max(MAX_MODEL_CHECK_CATEGORIES)
      .refine(list => new Set(list).size === list.length, { message: 'Repeated category' }),
    // A flag the model is less sure of counts as allow.
    minConfidence: between(MODEL_CHECK_LIMITS.minConfidence).optional(),
    timeoutMs: z
      .number()
      .int()
      .min(MODEL_CHECK_LIMITS.timeoutMs.min)
      .max(MODEL_CHECK_LIMITS.timeoutMs.max)
      .optional(),
    // The share of runs checked: 1 checks every run.
    sampleRate: between(MODEL_CHECK_LIMITS.sampleRate).optional(),
    // Longer texts are cut to their start and end.
    maxInputChars: z
      .number()
      .int()
      .min(MODEL_CHECK_LIMITS.maxInputChars.min)
      .max(MODEL_CHECK_LIMITS.maxInputChars.max)
      .optional(),
    // The app's name and description go with the rule, as the admin's context.
    includeAppContext: z.boolean().optional(),
    // A blocking check: show the answer and withdraw it on a flag, or hold it.
    timing: z.enum(MODEL_CHECK_TIMINGS).optional()
  })
  .strict();

export const detectorSchema = z.discriminatedUnion('type', [
  builtinDetector,
  regexDetector,
  wordlistDetector,
  secretsDetector,
  webhookDetector,
  entitiesDetector,
  modelCheckDetector
]);

/**
 * Tool patterns as tool rules write them (`shared/toolRules.js`):
 * `mcp:crm:*`, `integration:*:send_*`, `tool:webSearch`.
 */
const toolPatterns = z
  .array(
    z
      .string()
      .trim()
      .superRefine((pattern, ctx) => {
        const problem = toolPatternIssue(pattern, '');
        if (problem) {
          ctx.addIssue({
            code: 'custom',
            message: toolConfigProblemText(problem).replace(/^: /, '')
          });
        }
      })
  )
  .max(GUARDRAIL_LIMITS.tools);

const appliesToSchema = z
  .object({
    platform: z.boolean().optional(),
    models: z.array(z.string().min(1).max(200)).max(500).optional(),
    apps: z.array(z.string().min(1).max(200)).max(500).optional(),
    groups: z.array(z.string().min(1).max(200)).max(GUARDRAIL_LIMITS.groups).optional(),
    // Tool stages only: the tools whose calls the guardrail checks.
    tools: toolPatterns.optional()
  })
  .strict()
  .refine(
    value =>
      value.platform === true ||
      (value.models?.length ?? 0) +
        (value.apps?.length ?? 0) +
        (value.groups?.length ?? 0) +
        (value.tools?.length ?? 0) >
        0,
    {
      message:
        'Say where the guardrail applies: the platform, or at least one model, app, group or tool'
    }
  );

/** Whether `appliesTo` names a place besides tools: the platform, a model, an app or a group. */
export function appliesBeyondTools(target = {}) {
  return (
    target.platform === true ||
    (target.models?.length ?? 0) + (target.apps?.length ?? 0) + (target.groups?.length ?? 0) > 0
  );
}

const browserSchema = z
  .object({
    enabled: z.boolean().default(false),
    mode: z.enum(BROWSER_MODES).default('test'),
    // The entity model that runs in the browser also reads the text (#4437).
    model: z.boolean().optional()
  })
  .strict();

const overrideSchema = z
  .object({
    allowed: z.boolean(),
    groups: z.array(z.string().min(1).max(200)).max(GUARDRAIL_LIMITS.groups).optional(),
    reasonRequired: z.boolean().optional()
  })
  .strict();

/**
 * Ids that name an admin page under /admin/guardrails/, so a new guardrail
 * cannot take them. Checked when one is created, not here: a stored file that
 * already has such an id must still load, or every guardrail in it stops.
 */
export const RESERVED_GUARDRAIL_IDS = Object.freeze(['evaluation']);

export const guardrailSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    name: localized(GUARDRAIL_LIMITS.nameChars),
    description: localized(1000).optional(),
    enabled: z.boolean().default(true),
    stages: z.array(z.enum(STAGES)).min(1),
    scope: z.array(z.enum(SCOPES)).min(1).optional(),
    detectors: z.array(detectorSchema).min(1).max(GUARDRAIL_LIMITS.detectors),
    action: z.enum(ACTIONS),
    // `mask` only: give the person the real values back in the answer
    // (pseudonymisation, the default), or leave the placeholders.
    restore: z.boolean().optional(),
    // `mask` only: what happens to images, audio and files, which cannot be masked.
    nonText: z.enum(NON_TEXT_POLICIES).optional(),
    // `output` only: what happens to images in an answer, which no detector can read.
    nonTextAnswers: z.enum(NON_TEXT_ANSWER_POLICIES).optional(),
    // `mask` at `toolArguments` only: external tools that still get the real values.
    restoreFor: toolPatterns.optional(),
    warnChoices: z.array(z.enum(WARN_CHOICES)).min(1).optional(),
    override: overrideSchema.optional(),
    onError: z.enum(ON_ERROR).optional(),
    unattended: z.enum(UNATTENDED_ACTIONS).default('observe'),
    message: localized(GUARDRAIL_LIMITS.messageChars),
    appliesTo: appliesToSchema,
    browser: browserSchema.optional()
  })
  .strict()
  .superRefine((guardrail, ctx) => {
    if (new Set(guardrail.stages).size !== guardrail.stages.length) {
      ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Repeated stage' });
    }
    if (guardrail.warnChoices && guardrail.action !== 'warn' && guardrail.action !== 'observe') {
      // Kept on an observing guardrail for a later switch to warn.
      ctx.addIssue({
        code: 'custom',
        path: ['warnChoices'],
        message: 'Choices belong to a guardrail that warns'
      });
    }
    const toolStages = guardrail.stages.filter(stage => TOOL_STAGES.includes(stage));
    const otherStages = guardrail.stages.filter(stage => !TOOL_STAGES.includes(stage));
    if (otherStages.length > 0 && !appliesBeyondTools(guardrail.appliesTo)) {
      ctx.addIssue({
        code: 'custom',
        path: ['appliesTo'],
        message:
          'Requests and answers are checked by platform, model, app or group: tools narrow only the tool stages'
      });
    }
    if (guardrail.appliesTo?.tools?.length && toolStages.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['appliesTo', 'tools'],
        message: 'Tools narrow the tool stages: add Tool arguments or Tool results'
      });
    }
    // No rule for `browser.enabled` without the stage input: earlier forms
    // could save it, and the browser check only reads guardrails of the stage
    // input (`clientConfig.js`), so it does nothing there.
    if (guardrail.restoreFor !== undefined) {
      if (guardrail.action !== 'mask' || !guardrail.stages.includes('toolArguments')) {
        ctx.addIssue({
          code: 'custom',
          path: ['restoreFor'],
          message: 'Belongs to a guardrail that masks tool arguments'
        });
      }
    }
    if (guardrail.action === 'mask') {
      // Masking changes what is sent; an answer has already been written.
      if (guardrail.stages.includes('output')) {
        ctx.addIssue({
          code: 'custom',
          path: ['stages'],
          message:
            'A guardrail that masks checks what is sent: use the stages input, tool arguments or tool results'
        });
      }
      if (guardrail.browser?.enabled) {
        ctx.addIssue({
          code: 'custom',
          path: ['browser', 'enabled'],
          message: 'Masking happens on the server: the browser check only warns'
        });
      }
    } else {
      for (const key of ['restore', 'nonText']) {
        if (guardrail[key] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Belongs to a guardrail that masks'
          });
        }
      }
    }
    if (guardrail.nonTextAnswers !== undefined && !guardrail.stages.includes('output')) {
      ctx.addIssue({
        code: 'custom',
        path: ['nonTextAnswers'],
        message: 'Belongs to a guardrail that checks answers'
      });
    }
    if (guardrail.stages.includes('output')) {
      guardrail.detectors.forEach((detector, index) => {
        if (detector.type === 'regex' && regexMayExceed(detector.pattern)) {
          ctx.addIssue({
            code: 'custom',
            path: ['detectors', index, 'pattern'],
            message: `A pattern checked on answers must match at most ${MAX_OUTPUT_MATCH_LENGTH} characters: use bounded repeats such as {1,40} instead of * or +`
          });
        }
      });
    }
    const onlySecrets = guardrail.detectors.every(detector => detector.type === 'secrets');
    const onlyServer = guardrail.detectors.every(detector =>
      SERVER_ONLY_DETECTORS.includes(detector.type)
    );
    // An entity model on the server has a counterpart in the browser (#4437).
    const usesBrowserModel =
      guardrail.browser?.model === true &&
      guardrail.detectors.some(detector => detector.type === 'entities');
    if (guardrail.browser?.enabled && onlySecrets) {
      ctx.addIssue({
        code: 'custom',
        path: ['browser', 'enabled'],
        message: 'Secrets of the installation are never sent to a browser'
      });
    } else if (guardrail.browser?.enabled && onlyServer && !usesBrowserModel) {
      ctx.addIssue({
        code: 'custom',
        path: ['browser', 'enabled'],
        message:
          'Check services and model checks run on the server only: add patterns or word lists for the browser, or let the entity model of the browser check too'
      });
    }
    const entityModels = guardrail.detectors.filter(detector => detector.type === 'entities');
    if (entityModels.length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['detectors'],
        message: 'At most one entity model per guardrail'
      });
    }
    // A model needs whole sentences and takes a moment: an answer streams
    // piece by piece and cannot wait for it.
    if (entityModels.length > 0 && guardrail.stages.includes('output')) {
      ctx.addIssue({
        code: 'custom',
        path: ['stages'],
        message:
          'An entity model checks messages, tool arguments and tool results: not answers while they stream'
      });
    }
    const modelChecks = guardrail.detectors.filter(detector => detector.type === 'modelCheck');
    if (modelChecks.length > 0) {
      // A model check runs beside the model call, not in the chain: it is a
      // guardrail of its own, with its own events.
      if (guardrail.detectors.length > 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['detectors'],
          message:
            'A model check stands alone: put patterns and other detectors in a guardrail of their own'
        });
      }
      const otherStages = guardrail.stages.filter(stage => !MODEL_CHECK_STAGES.includes(stage));
      if (otherStages.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['stages'],
          message: 'A model check reads messages, answers and tool results: not tool arguments'
        });
      }
      if (!MODEL_CHECK_ACTIONS.includes(guardrail.action)) {
        ctx.addIssue({
          code: 'custom',
          path: ['action'],
          message:
            'A model check judges a text as a whole: it observes, warns or blocks, never masks'
        });
      }
      modelChecks.forEach(detector => {
        const at = ['detectors', guardrail.detectors.indexOf(detector)];
        if (detector.timing && guardrail.action !== 'block') {
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'timing'],
            message: 'Only a model check that blocks has a timing'
          });
        }
        // An acting check that skips some runs would let those through.
        if (detector.sampleRate !== undefined && detector.sampleRate < 1) {
          if (guardrail.action !== 'observe') {
            ctx.addIssue({
              code: 'custom',
              path: [...at, 'sampleRate'],
              message: 'Only an observing model check may check a share of the chats'
            });
          }
        }
      });
      // Observing refuses nothing, also when the check fails: a closed
      // guardrail would withhold tool results on a timeout.
      if (guardrail.onError === 'closed' && guardrail.action === 'observe') {
        ctx.addIssue({
          code: 'custom',
          path: ['onError'],
          message: 'An observing model check lets the message through when it fails'
        });
      }
    }
    const webhooks = guardrail.detectors.filter(detector => detector.type === 'webhook');
    if (webhooks.length > GUARDRAIL_LIMITS.webhooks) {
      ctx.addIssue({
        code: 'custom',
        path: ['detectors'],
        message: `At most ${GUARDRAIL_LIMITS.webhooks} check services per guardrail`
      });
    }
    if (webhooks.length > 0) {
      // An answer streams while it is written: a check service that answers
      // in seconds cannot hold it back piece by piece (follow-up of #4434).
      if (guardrail.stages.includes('output')) {
        ctx.addIssue({
          code: 'custom',
          path: ['stages'],
          message:
            'A check service checks messages, tool arguments and tool results: not answers while they stream'
        });
      }
      // The service says where it found something, not what to put there: masking
      // with its passages is a follow-up.
      if (guardrail.action === 'mask') {
        ctx.addIssue({
          code: 'custom',
          path: ['action'],
          message: 'A check service can observe, warn or block; it cannot mask yet'
        });
      }
    }
  });

export const guardrailsConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    guardrails: z.array(guardrailSchema).max(GUARDRAIL_LIMITS.guardrails).default([])
  })
  .strict()
  .superRefine((config, ctx) => {
    const seen = new Set();
    config.guardrails.forEach((guardrail, index) => {
      if (seen.has(guardrail.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['guardrails', index, 'id'],
          message: 'Duplicate id'
        });
      }
      seen.add(guardrail.id);
    });
  });

/**
 * The effective `onError` of a guardrail: refuse on failure for block, let
 * through otherwise, unless the admin said.
 *
 * @param {{action: string, onError?: string}} guardrail
 * @returns {'open'|'closed'}
 */
export function effectiveOnError(guardrail) {
  if (guardrail.onError) return guardrail.onError;
  return guardrail.action === 'block' ? 'closed' : 'open';
}

/**
 * The effective override rule of a guardrail (owner decision 2026-12-19): a
 * warning may be overruled when its choices offer "Send anyway"; a block only
 * when the admin allowed it.
 *
 * @param {{action: string, warnChoices?: string[], override?: Object}} guardrail
 * @returns {{allowed: boolean, groups: string[]|null, reasonRequired: boolean}}
 */
export function effectiveOverride(guardrail) {
  const configured = guardrail.override;
  const defaultAllowed =
    guardrail.action === 'warn' && (guardrail.warnChoices || ['sendAnyway']).includes('sendAnyway');
  return {
    allowed: configured ? configured.allowed : defaultAllowed,
    groups: configured?.groups?.length ? [...configured.groups] : null,
    reasonRequired: configured?.reasonRequired === true
  };
}
