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
 * model is busy or down (`failover`). Routes, the judge and
 * `manualSelection` follow with later releases; the schema is strict so a
 * misspelt key is refused rather than ignored.
 *
 * @module validators/modelRoutingConfigSchema
 */
import { z } from 'zod';
import { BUILTIN_KINDS } from '../../shared/guardrails/kinds.js';
import { MAX_LEVELS, ROUTING_MODES } from '../../shared/routing/levels.js';

const LEVEL_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RULE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Limits of the policy file. */
export const MODEL_ROUTING_LIMITS = Object.freeze({
  rules: 100,
  keywords: 500,
  keywordChars: 100,
  allowlistValues: 1000,
  allowlistValueChars: 100,
  emailDomains: 200
});

const localized = max =>
  z
    .record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().trim().min(1).max(max))
    .refine(value => typeof value.en === 'string', { message: 'An English text (en) is required' });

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
    level: z.string().regex(LEVEL_ID)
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
    levelDefaults: z.record(z.string().regex(LEVEL_ID), MODEL_ID).optional().prefault({})
  })
  .strict();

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
    known(policy.unsure.startLevel, ['unsure', 'startLevel']);
    known(policy.unsure.detectorError, ['unsure', 'detectorError']);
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
  { prefix: ['router', 'description'], index: 2 }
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
  router: {
    name: { en: 'Automatic', de: 'Automatisch' },
    description: {
      en: 'Picks a suitable approved model for each message.',
      de: 'Wählt für jede Nachricht ein passendes, freigegebenes Modell.'
    },
    candidates: ['*'],
    levelDefaults: {}
  },
  failover: {
    mode: 'ask',
    appModes: {},
    maxWaitSeconds: 20,
    circuit: { failures: 3, windowSeconds: 60, cooldownSeconds: 60 }
  }
});
