// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `contents/config/modelRouting.json`: automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, issue #2900).
 *
 * The levels, the rules that raise a turn's level from the guardrail
 * detectors' findings, the allowlist, minimum levels per app and group, the
 * rollout modes `off`, `observe` and `route`, and the router ("Automatisch")
 * with its candidates and a default model per level, and what happens when a
 * model is busy or down (`failover`), and the routes with the judge that
 * order the cleared models, and in `enforce` what happens to a model picked by
 * hand that is not cleared for the chat (`manualSelection`, `override`). The
 * schema is strict so a misspelt key is refused rather than ignored.
 *
 * @module validators/modelRoutingConfigSchema
 */
import { z } from 'zod';
import { BUILTIN_KINDS } from '../../shared/guardrails/kinds.js';
import { MAX_LEVELS, ROUTING_MODES } from '../../shared/routing/levels.js';
import { validateRegexPattern } from '../utils/safeRegex.js';

const LEVEL_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const GROUP_ID = z.string().min(1).max(200);
const RULE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Limits of the policy file. */
export const MODEL_ROUTING_LIMITS = Object.freeze({
  rules: 100,
  keywords: 500,
  keywordChars: 100,
  allowlistValues: 1000,
  allowlistValueChars: 100,
  emailDomains: 200,
  routes: 30,
  routeModels: 20,
  routeExamples: 20,
  routeExampleChars: 300,
  routePatterns: 20
});

const localized = max =>
  z
    .record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().trim().min(1).max(max))
    .refine(value => typeof value.en === 'string', { message: 'An English text (en) is required' });

/** Who may set a level rule aside: only the override groups, or anyone. */
export const RULE_DISMISS = Object.freeze(['hard', 'soft']);

const levelSchema = z
  .object({
    id: z.string().regex(LEVEL_ID),
    name: localized(60)
  })
  .strict();

const ruleSchema = z
  .object({
    id: z.string().regex(RULE_ID),
    enabled: z.boolean().optional().prefault(true),
    // What the rule counts: findings of built-in detector kinds, or words.
    kinds: z
      .array(z.enum(BUILTIN_KINDS))
      .min(1)
      .max(BUILTIN_KINDS.length)
      .refine(kinds => new Set(kinds).size === kinds.length, {
        message: 'Each kind may appear only once'
      })
      .optional(),
    keywords: z
      .array(z.string().trim().min(1).max(MODEL_ROUTING_LIMITS.keywordChars))
      .min(1)
      .max(MODEL_ROUTING_LIMITS.keywords)
      .optional(),
    // At least this many findings (default 1) ...
    minCount: z.number().int().min(1).max(1000).optional(),
    // ... or at least this many different values (e-mail addresses repeat in signatures).
    minDistinct: z.number().int().min(1).max(1000).optional(),
    level: z.string().regex(LEVEL_ID),
    // Who may set the rule aside when it blocks a model picked by hand: `hard`
    // only the override groups, `soft` anyone, with a reason ("Einstufung falsch").
    dismiss: z.enum(RULE_DISMISS).optional().prefault('hard')
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (Boolean(rule.kinds) === Boolean(rule.keywords)) {
      ctx.addIssue({
        code: 'custom',
        message: 'A rule names either kinds or keywords',
        path: ['kinds']
      });
    }
    if (rule.minCount !== undefined && rule.minDistinct !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'A rule uses minCount or minDistinct, not both',
        path: ['minDistinct']
      });
    }
  });

const levelMap = z.record(z.string().min(1).max(200), z.string().regex(LEVEL_ID));

const MODEL_ID = z.string().trim().min(1).max(200);

/** A pattern of a route: checked for the known catastrophic shapes; it runs time-limited. */
const routePattern = z
  .string()
  .min(1)
  .max(300)
  .superRefine((pattern, ctx) => {
    const checked = validateRegexPattern(pattern);
    if (!checked.valid) ctx.addIssue({ code: 'custom', message: checked.error });
  });

/**
 * A kind of request the router knows (concept, "Configuration"): its name and
 * description (for the judge and the admin), examples, patterns that pick it at
 * once, and the models it prefers, best first.
 */
const routeSchema = z
  .object({
    id: z.string().regex(RULE_ID),
    name: localized(60),
    description: localized(300),
    examples: z
      .array(z.string().trim().min(1).max(MODEL_ROUTING_LIMITS.routeExampleChars))
      .max(MODEL_ROUTING_LIMITS.routeExamples)
      .optional()
      .prefault([]),
    patterns: z.array(routePattern).max(MODEL_ROUTING_LIMITS.routePatterns).optional().prefault([]),
    models: z.array(MODEL_ID).min(1).max(MODEL_ROUTING_LIMITS.routeModels)
  })
  .strict();

/**
 * The judge: a model that reads the message and names the route that fits, or
 * `other`. Off by default; it must be cleared for the highest level.
 */
const judgeSchema = z
  .object({
    enabled: z.boolean().optional().prefault(false),
    modelId: MODEL_ID.nullable().optional().prefault(null),
    timeoutMs: z.number().int().min(100).max(10_000).optional().prefault(800)
  })
  .strict();

/** The router a person or an app picks instead of a model (`auto`). */
const routerSchema = z
  .object({
    name: localized(60).optional().prefault({ en: 'Automatic', de: 'Automatisch' }),
    description: localized(200).optional().prefault({
      en: 'Picks a suitable approved model for each message.',
      de: 'Wählt für jede Nachricht ein passendes, freigegebenes Modell.'
    }),
    // The models the router may pick from (`*`: every model a turn may use).
    candidates: z.array(MODEL_ID).min(1).max(200).optional().prefault(['*']),
    // The model to prefer for a turn of a level (`{ "confidential": "local-mistral" }`).
    levelDefaults: z.record(z.string().regex(LEVEL_ID), MODEL_ID).optional().prefault({}),
    // Kinds of requests and the models they prefer; the first pattern that matches wins,
    // then the judge, then the default route.
    routes: z.array(routeSchema).max(MODEL_ROUTING_LIMITS.routes).optional().prefault([]),
    defaultRoute: z
      .object({
        models: z.array(MODEL_ID).max(MODEL_ROUTING_LIMITS.routeModels).optional().prefault([])
      })
      .strict()
      .optional()
      .prefault({}),
    judge: judgeSchema.optional().prefault({})
  })
  .strict();

/**
 * What `enforce` does with a model picked by hand that is not cleared for the
 * chat's level: refuse the message, let a cleared model answer, or ask the
 * person to confirm (only up to `warnUpToLevel`).
 */
export const MANUAL_SELECTION = Object.freeze(['block', 'reroute', 'warn']);

/** What iHub does when a model is busy or down (#4516). */
export const FAILOVER_MODES = Object.freeze(['off', 'ask', 'auto']);

const failoverSchema = z
  .object({
    // `ask`: the chat offers the other model; `auto`: iHub switches on its own.
    mode: z.enum(FAILOVER_MODES).optional().prefault('ask'),
    // A different mode for single apps (`{ "hr-assistant": "off" }`).
    appModes: z.record(z.string().min(1).max(200), z.enum(FAILOVER_MODES)).optional().prefault({}),
    // A rate limit that asks for a longer wait than this fails over at once.
    maxWaitSeconds: z.number().int().min(0).max(600).optional().prefault(20),
    // A model that failed this often within the window is skipped for the cooldown.
    circuit: z
      .object({
        failures: z.number().int().min(1).max(100).optional().prefault(3),
        windowSeconds: z.number().int().min(1).max(3600).optional().prefault(60),
        cooldownSeconds: z.number().int().min(1).max(3600).optional().prefault(60)
      })
      .strict()
      .optional()
      .prefault({})
  })
  .strict();

export const modelRoutingConfigSchema = z
  .object({
    version: z.literal(1).optional().prefault(1),
    mode: z.enum(ROUTING_MODES).optional().prefault('off'),
    // A different rollout state for single apps (`{ "hr-assistant": "observe" }`).
    appModes: z.record(z.string().min(1).max(200), z.enum(ROUTING_MODES)).optional().prefault({}),
    levels: z.array(levelSchema).min(2).max(MAX_LEVELS),
    unsure: z
      .object({
        // Every turn starts at least here.
        startLevel: z.string().regex(LEVEL_ID).optional(),
        // A detector failed: the turn is treated as this sensitive.
        detectorError: z.string().regex(LEVEL_ID).optional()
      })
      .strict()
      .optional()
      .prefault({}),
    levelRules: z.array(ruleSchema).max(MODEL_ROUTING_LIMITS.rules).optional().prefault([]),
    allowlist: z
      .object({
        // Values that never count: the installation's own IBANs, known test values.
        values: z
          .array(z.string().trim().min(1).max(MODEL_ROUTING_LIMITS.allowlistValueChars))
          .max(MODEL_ROUTING_LIMITS.allowlistValues)
          .optional()
          .prefault([]),
        // E-mail addresses in these domains never count.
        emailDomains: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
          )
          .max(MODEL_ROUTING_LIMITS.emailDomains)
          .optional()
          .prefault([])
      })
      .strict()
      .optional()
      .prefault({}),
    // Minimum levels: every turn of the app, or of a member of the group.
    // Minimum levels per source follow with the routing release.
    floors: z
      .object({
        apps: levelMap.optional().prefault({}),
        groups: levelMap.optional().prefault({})
      })
      .strict()
      .optional()
      .prefault({}),
    // In `enforce`: a model picked by hand that is not cleared for the chat.
    manualSelection: z.enum(MANUAL_SELECTION).optional().prefault('block'),
    // `warn` asks up to this level and blocks above it (default: the second level).
    warnUpToLevel: z.string().regex(LEVEL_ID).optional(),
    // People who may send to a model that is not cleared anyway (experts), stored and audited.
    override: z
      .object({
        groups: z.array(z.string().min(1).max(200)).max(100).optional().prefault([]),
        reasonRequired: z.boolean().optional().prefault(true)
      })
      .strict()
      .optional()
      .prefault({}),
    // A person blocked in `enforce` may ask an admin to approve the model for the chat.
    review: z
      .object({
        enabled: z.boolean().optional().prefault(true),
        // How long an approval lets the chat use the model.
        approvalDays: z.number().int().min(1).max(90).optional().prefault(7),
        // How long the shared copy of the chat is kept after the decision.
        retentionDays: z.number().int().min(1).max(365).optional().prefault(30),
        // Business experts who review the requests in their scope, besides
        // the admins (who review every request). Empty scope lists mean "any".
        reviewers: z
          .array(
            z
              .object({
                name: z.string().max(200).optional(),
                groups: z.array(GROUP_ID).min(1).max(100),
                levels: z.array(z.string().regex(LEVEL_ID)).max(20).optional().prefault([]),
                apps: z.array(z.string().min(1).max(200)).max(500).optional().prefault([]),
                requesterGroups: z.array(GROUP_ID).max(100).optional().prefault([])
              })
              .strict()
          )
          .max(50)
          .optional()
          .prefault([])
      })
      .strict()
      .optional()
      .prefault({}),
    router: routerSchema.optional().prefault({}),
    failover: failoverSchema.optional().prefault({})
  })
  .strict()
  .superRefine((policy, ctx) => {
    const ids = new Set();
    policy.levels.forEach((level, index) => {
      if (ids.has(level.id)) {
        ctx.addIssue({ code: 'custom', message: 'Duplicate level id', path: ['levels', index] });
      }
      ids.add(level.id);
    });
    const known = (value, path) => {
      if (value !== undefined && !ids.has(value)) {
        ctx.addIssue({ code: 'custom', message: 'Unknown level', path });
      }
    };
    (policy.review?.reviewers || []).forEach((entry, index) =>
      entry.levels.forEach((level, at) =>
        known(level, ['review', 'reviewers', index, 'levels', at])
      )
    );
    known(policy.unsure.startLevel, ['unsure', 'startLevel']);
    known(policy.unsure.detectorError, ['unsure', 'detectorError']);
    known(policy.warnUpToLevel, ['warnUpToLevel']);
    const ruleIds = new Set();
    policy.levelRules.forEach((rule, index) => {
      known(rule.level, ['levelRules', index, 'level']);
      if (ruleIds.has(rule.id)) {
        ctx.addIssue({ code: 'custom', message: 'Duplicate rule id', path: ['levelRules', index] });
      }
      ruleIds.add(rule.id);
    });
    for (const scope of ['apps', 'groups']) {
      for (const [key, value] of Object.entries(policy.floors[scope])) {
        known(value, ['floors', scope, key]);
      }
    }
    const routeIds = new Set();
    policy.router.routes.forEach((route, index) => {
      if (route.id === 'other' || routeIds.has(route.id)) {
        ctx.addIssue({
          code: 'custom',
          message: route.id === 'other' ? 'The route id other is reserved' : 'Duplicate route id',
          path: ['router', 'routes', index, 'id']
        });
      }
      routeIds.add(route.id);
    });
    if (policy.router.judge.enabled && !policy.router.judge.modelId) {
      ctx.addIssue({
        code: 'custom',
        message: 'The judge needs a model',
        path: ['router', 'judge', 'modelId']
      });
    }
    for (const level of Object.keys(policy.router.levelDefaults)) {
      if (!ids.has(level)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Unknown level',
          path: ['router', 'levelDefaults']
        });
      }
    }
  });

/** What a missing or unreadable `modelRouting.json` means: routing off. */
/**
 * Where in the file the keys are the admin's own (app ids, group names, languages), not field
 * names. `null` in a prefix stands for any array index.
 */
const RECORD_KEY_POSITIONS = [
  { prefix: ['appModes'], index: 1 },
  { prefix: ['floors', 'apps'], index: 2 },
  { prefix: ['floors', 'groups'], index: 2 },
  { prefix: ['levels', null, 'name'], index: 3 },
  { prefix: ['router', 'name'], index: 2 },
  { prefix: ['router', 'description'], index: 2 },
  { prefix: ['router', 'routes', null, 'name'], index: 4 },
  { prefix: ['router', 'routes', null, 'description'], index: 4 }
];

/**
 * One validation issue for the log: its place, with the admin's own keys shown as `*` (a group
 * key can be an e-mail address), and its code. Messages are left out: Zod's can quote input.
 *
 * @param {{path: Array<string|number>, code: string}} issue
 * @returns {string}
 */
export function describeRoutingIssue(issue) {
  const path = issue.path.map((segment, index) =>
    RECORD_KEY_POSITIONS.some(
      position =>
        position.index === index &&
        position.prefix.every((part, i) => part === null || issue.path[i] === part)
    )
      ? '*'
      : String(segment)
  );
  return `${path.join('.') || '(file)'}: ${issue.code}`;
}

export const MODEL_ROUTING_OFF = Object.freeze({
  version: 1,
  mode: 'off',
  appModes: {},
  levels: [
    { id: 'public', name: { en: 'Public', de: 'Öffentlich' } },
    { id: 'internal', name: { en: 'Internal', de: 'Intern' } },
    { id: 'confidential', name: { en: 'Confidential', de: 'Vertraulich' } },
    { id: 'strictly-confidential', name: { en: 'Strictly confidential', de: 'Streng vertraulich' } }
  ],
  unsure: {},
  levelRules: [],
  allowlist: { values: [], emailDomains: [] },
  floors: { apps: {}, groups: {} },
  manualSelection: 'block',
  override: { groups: [], reasonRequired: true },
  review: { enabled: true, approvalDays: 7, retentionDays: 30, reviewers: [] },
  router: {
    name: { en: 'Automatic', de: 'Automatisch' },
    description: {
      en: 'Picks a suitable approved model for each message.',
      de: 'Wählt für jede Nachricht ein passendes, freigegebenes Modell.'
    },
    candidates: ['*'],
    levelDefaults: {},
    routes: [],
    defaultRoute: { models: [] },
    judge: { enabled: false, modelId: null, timeoutMs: 800 }
  },
  failover: {
    mode: 'ask',
    appModes: {},
    maxWaitSeconds: 20,
    circuit: { failures: 3, windowSeconds: 60, cooldownSeconds: 60 }
  }
});
