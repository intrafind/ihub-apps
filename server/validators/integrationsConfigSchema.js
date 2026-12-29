// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import { zSafeId } from './common.js';
import { APPROVAL_MODES, CONTENT_TRUST, DATA_FLOWS } from '../../shared/toolApproval.js';
import { FINGERPRINT_PATTERN } from '../utils/actionFingerprint.js';
import { activityDeclarationSchema } from '../services/tools/toolCategory.js';
import {
  AUTH_MODES,
  integrationIdSchema,
  isStrictSemver,
  localizedStringSchema,
  SIDE_EFFECTS
} from './integrationDefinitionSchema.js';

/**
 * `contents/config/integrations.json`: the admin's installed integrations
 * (04-architecture §1.3). One definition can be installed several times, each
 * instance pointing at another endpoint, with its own label, values and action
 * policy. Sensitive values never land here; `auth.credentialRef` points at the
 * credential store. Which groups may use an instance is not stored here but on
 * the groups (`groups.json` → `permissions.integrations`).
 */

const instanceIdSchema = zSafeId.min(1).max(64);

const primitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** A `list` install field stores an array of strings. */
const valueSchema = z.union([primitiveSchema, z.array(z.string())]);

const installedAuthSchema = z.object({
  mode: z.enum(AUTH_MODES).prefault('none'),
  /** Credential-store profile holding the shared secret (service-account mode). */
  credentialRef: z.string().min(1).max(128).optional()
});

/** Most example prompts one action keeps (#2974). */
export const MAX_ACTION_EXAMPLES = 10;
/** Longest model description, guidance or example prompt an admin can store, per language. */
export const MAX_ACTION_TEXT_LENGTH = 4000;

/** A `{ en, de }` text (or one plain string) of bounded length. */
export const boundedLocalizedSchema = z.union([
  z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().max(MAX_ACTION_TEXT_LENGTH)),
  z.string().max(MAX_ACTION_TEXT_LENGTH)
]);

/**
 * The admin's override of one action. `sideEffect` and `dataFlow` are trusted
 * (an admin confirmed them) and win over what the definition or a remote
 * server declares (`utils/toolApproval.js`).
 *
 * The texts (#2974) replace the definition's or the server's own:
 * `description` is the tool description the model reads, `guidance` is added
 * to the system prompt while the integration is active in a chat
 * (`actionGuidance.js`), `examples` are the example prompts shown to admins
 * and users. Absent means the definition's (or the server's) text.
 */
export const actionOverrideSchema = z.object({
  description: boundedLocalizedSchema.optional(),
  guidance: boundedLocalizedSchema.optional(),
  examples: z.array(boundedLocalizedSchema).max(MAX_ACTION_EXAMPLES).optional(),
  sideEffect: z.enum(SIDE_EFFECTS).optional(),
  dataFlow: z.enum(DATA_FLOWS).optional(),
  /** What the tool is and where it looks (`services/tools/toolCategory`): corrects a mislabelled MCP or custom tool. */
  activity: activityDeclarationSchema.optional(),
  /**
   * The action returns content from outside iHub's control (#3785,
   * `utils/toolApproval.js` `resolveUntrustedInput`). An admin can only add
   * the mark: `true` or absent, never `false`, which would read as taking
   * away what the tool's own data flow or kind already says.
   */
  untrustedInput: z.literal(true).optional()
});

const installedActionsSchema = z.object({
  /** Action names, or `["*"]` for every action the definition enables by default. */
  enabled: z.array(z.string().min(1).max(64)).prefault(['*']),
  disabled: z.array(z.string().min(1).max(64)).prefault([]),
  overrides: z.record(z.string(), actionOverrideSchema).prefault({}),
  /**
   * The action fingerprints an admin accepted (#2916), by action name:
   * `sha256:` over name, declared side effect and canonical input schema
   * (`utils/actionFingerprint.js`). Written by the server only (a baseline
   * once, then "Mark reviewed"); an action that is not here, or whose
   * fingerprint differs, is new or changed. Absent: no baseline yet.
   */
  fingerprints: z
    .record(z.string().min(1).max(128), z.string().regex(FINGERPRINT_PATTERN))
    .optional(),
  /** When an admin last marked actions as reviewed (ISO time). */
  reviewedAt: z.string().max(64).optional()
});

/**
 * Tool approval of an installation (#2945): whether a person approves a call
 * before it runs. `default` applies to every action; `actions` sets a mode per
 * action, keyed by the action's own name (the MCP tool's name, never the
 * prefixed tool id). The strictest of platform default, `default`, the
 * action's mode and the app's override wins (`utils/toolApproval.js`). Absent
 * means nothing is asked on account of the installation.
 */
/** A skill name as the Agent Skills spec has it: lowercase letters, digits and single hyphens. */
export const SKILL_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,63}(?<!-)$/;

/**
 * One skill of an MCP server an admin approved (MCP Skills extension): the
 * server's entry as it was approved — `SKILL.md`'s URI, its frontmatter and
 * every file with its SHA-256 digest and size. A file is loaded only when it
 * still matches this entry, so a skill the server changed is not loaded until
 * an admin approves it again (`services/mcp/mcpSkills.js`).
 */
export const skillApprovalSchema = z
  .object({
    uri: z.string().min(1).max(2048),
    frontmatter: z
      .object({ name: z.string().min(1).max(64), description: z.string().max(1024) })
      .loose(),
    resources: z
      .array(
        z
          .object({
            uri: z.string().min(1).max(2048),
            digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
            size: z.number().int().nonnegative()
          })
          .strict()
      )
      .min(1)
      .max(512),
    approvedAt: z.string(),
    approvedBy: z.string().max(200).optional()
  })
  .strict();

export const installedApprovalSchema = z.object({
  default: z.enum(APPROVAL_MODES).optional(),
  actions: z.record(z.string().min(1).max(128), z.enum(APPROVAL_MODES)).optional(),
  /**
   * The mode an action resolves to at least while it is new or changed since
   * the last admin review (#2916). Absent means `always`.
   */
  newOrChanged: z.enum(APPROVAL_MODES).optional(),
  /**
   * Whose content the system holds: `company` is trusted, `outside` makes a run
   * nobody watches ask before it changes something (`utils/toolApproval.js`
   * `resolveUntrustedInput`). Absent: what the definition says.
   */
  content: z.enum(CONTENT_TRUST).optional()
});

/** What iHub may do in one project of a connected system. */
export const PROJECT_ACCESS = Object.freeze(['write', 'read', 'none']);

/** A Jira project key, in upper case. */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,254}$/;

/**
 * Settings per project of the Jira installation (`services/integrations/jiraProjects.js`):
 * `defaultAccess` for every project without an entry (absent: `write`), and per project its
 * access and whose content it holds (absent: what the integration says).
 */
export const projectSettingsSchema = z
  .object({
    defaultAccess: z.enum(PROJECT_ACCESS).optional(),
    projects: z
      .record(
        z.string().regex(PROJECT_KEY_PATTERN),
        z
          .object({
            /** Jira's id of the project: it stays when the key is renamed. */
            id: z
              .string()
              .regex(/^\d{1,19}$/)
              .optional(),
            /** The project's name when it was set, for an admin who cannot see the project. */
            name: z.string().max(255).optional(),
            access: z.enum(PROJECT_ACCESS).optional(),
            content: z.enum(CONTENT_TRUST).optional()
          })
          .strict()
      )
      .refine(projects => Object.keys(projects).length <= 2000, {
        message: 'at most 2000 projects'
      })
      .optional()
  })
  .strict();

const healthSchema = z.object({
  status: z.enum(['ok', 'error', 'unknown']).prefault('unknown'),
  checkedAt: z.string().optional(),
  actionCount: z.number().int().optional(),
  message: z.string().nullable().optional()
});

/**
 * Where an installation stands with its definition's versions (versioning
 * concept §3). Absent is the normal state. `health.status` is a different
 * field (the last health check) and unrelated.
 *
 * - `migrationPending`: the loaded definition is newer than `definitionVersion`
 *   and a migration lies between them (derived at run time; never needs to
 *   be stored, but a stored one is accepted and re-derived).
 * - `migrationFailed`: a migration ran and failed; values and
 *   `definitionVersion` are as before it, the installation offers no tools
 *   until an admin re-runs the migration, restores a backup or uninstalls.
 * - `needsReview`: `definitionVersion` is missing or not a version, or the
 *   definition is older than it (a downgrade without a matching backup);
 *   never migrated automatically.
 */
export const INSTALLATION_STATUSES = Object.freeze([
  'migrationPending',
  'migrationFailed',
  'needsReview'
]);

/** What a migration log entry records as its outcome. */
export const MIGRATION_LOG_RESULTS = Object.freeze([
  'migrated',
  'stamped',
  'failed',
  'rolledBack',
  'restored',
  'adopted',
  'reverted'
]);

/** Entries kept in `migrationLog` (the newest last). */
export const MIGRATION_LOG_LIMIT = 10;

const migrationWarningSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string().max(2000),
  appId: z.string().max(128).optional(),
  key: z.string().max(256).optional(),
  action: z.string().max(128).optional(),
  scope: z.string().max(256).optional()
});

/** One run of the definition migration runner (or a restore or adopt) on an installation. */
export const migrationLogEntrySchema = z.object({
  from: z.string().max(64).nullable(),
  to: z.string().max(64).nullable(),
  at: z.string().max(64),
  /** The admin (or `system` for the startup run). */
  by: z.string().max(256),
  /** What started it: `startup`, `marketplace`, `manual`, `restore`, `adopt`, `recovery`. */
  trigger: z.string().max(32).optional(),
  result: z.enum(MIGRATION_LOG_RESULTS),
  /** The migrations that ran, by id (the version each brings the installation to). */
  migrations: z.array(z.string().max(64)).max(200).prefault([]),
  /** The steps that ran, one readable line each (`1.3.0: renameValue fq → defaultFilter`). */
  steps: z.array(z.string().max(500)).max(500).prefault([]),
  warnings: z.array(migrationWarningSchema).max(200).prefault([]),
  /** What changed: install values, policy actions, app bindings. */
  changes: z
    .object({
      values: z.number().int().min(0),
      actions: z.number().int().min(0),
      apps: z.number().int().min(0)
    })
    .optional(),
  /** Why it failed (`failed`), or what was restored. */
  reason: z.string().max(4000).optional(),
  /** The backup the run made or restored (a folder of `contents/backups/integrations/`). */
  backup: z.string().max(256).optional()
});

/**
 * A stored `definitionVersion` that is not a strict version (hand-edited,
 * or written before versioning) must not make the whole file fail to load:
 * every installation would vanish with it. It is dropped here and the
 * installation is marked `needsReview` with the value in the reason, so the
 * admin sees what was there and decides (restore a backup, adopt the loaded
 * definition's version, or uninstall). Applied to every read of the file.
 *
 * @param {unknown} raw - one entry of `installed[]`, unvalidated
 * @returns {unknown}
 */
export function normalizeStoredInstallation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const stored = raw.definitionVersion;
  if (stored === undefined || stored === null || isStrictSemver(stored)) return raw;
  const rest = { ...raw };
  delete rest.definitionVersion;
  const shown = typeof stored === 'string' ? stored.slice(0, 64) : JSON.stringify(stored);
  return {
    ...rest,
    status: 'needsReview',
    statusReason: `stored definitionVersion ${JSON.stringify(shown)} is not a semantic version (MAJOR.MINOR.PATCH)`
  };
}

const installedIntegrationObjectSchema = z.object({
  id: instanceIdSchema,
  definition: integrationIdSchema,
  /** The definition version the values were last written for (strict semver). */
  definitionVersion: z
    .string()
    .refine(isStrictSemver, { message: 'definitionVersion must be a semantic version' })
    .optional(),
  /**
   * Migration state (see {@link INSTALLATION_STATUSES}); written by the
   * definition migration runner only. A value this server does not know is
   * dropped rather than failing the file.
   */
  status: z.enum(INSTALLATION_STATUSES).optional().catch(undefined),
  statusReason: z.string().max(4000).optional().catch(undefined),
  /** The last {@link MIGRATION_LOG_LIMIT} runs, oldest first; a damaged log is dropped, not fatal. */
  migrationLog: z
    .array(migrationLogEntrySchema)
    .max(MIGRATION_LOG_LIMIT)
    .optional()
    .catch(undefined),
  label: localizedStringSchema.optional(),
  description: localizedStringSchema.optional(),
  /**
   * The admin's integration-level model guidance (#2974): replaces the
   * definition's `instructions` (an MCP server's own `instructions` or the
   * connector's guidance) in the system prompt while the integration is
   * active. Absent: the definition's.
   */
  instructions: boundedLocalizedSchema.optional(),
  enabled: z.boolean().prefault(true),
  /** Non-sensitive install field values (a `list` field holds an array of strings). */
  values: z.record(z.string(), valueSchema).prefault({}),
  auth: installedAuthSchema.prefault({ mode: 'none' }),
  actions: installedActionsSchema.prefault({ enabled: ['*'], disabled: [], overrides: {} }),
  /** Tool approval: `{ default?, actions?, newOrChanged? }` (see {@link installedApprovalSchema}). */
  approval: installedApprovalSchema.optional(),
  /** Jira only: what iHub may do per project (see {@link projectSettingsSchema}). */
  projectSettings: projectSettingsSchema.optional(),
  /**
   * MCP servers only: whether the server may ask the chat user questions
   * mid-call (MCP elicitation). Absent: the definition decides (on unless it
   * says otherwise).
   */
  elicitation: z.object({ enabled: z.boolean() }).strict().optional(),
  /**
   * MCP servers only: whether the server's interactive views (MCP Apps) render
   * in the chat. Absent: the definition decides (on unless it says otherwise).
   */
  apps: z.object({ enabled: z.boolean() }).strict().optional(),
  /**
   * MCP servers only: the server's skills an admin approved, by skill name
   * (`setSkillApproval`). Only these reach a chat, as `<installation>:<name>`.
   */
  skills: z
    .object({ approved: z.record(z.string().regex(SKILL_NAME_PATTERN), skillApprovalSchema) })
    .strict()
    .optional(),
  // No `allowedGroups` (removed in #3093, moved onto the groups by V203): who
  // may use an installation is `groups.json` → `permissions.integrations`.
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  /** Written by health checks, never by admins. */
  health: healthSchema.optional(),
  installedAt: z.string().optional(),
  updatedAt: z.string().optional()
});

export const installedIntegrationSchema = z.preprocess(
  normalizeStoredInstallation,
  installedIntegrationObjectSchema
);

export const integrationsConfigSchema = z
  .object({
    installed: z.array(installedIntegrationSchema).prefault([]),
    security: z
      .object({
        blockPrivateIps: z.boolean().prefault(true),
        allowedHosts: z.array(z.string().min(1)).prefault([])
      })
      .prefault({ blockPrivateIps: true, allowedHosts: [] })
  })
  .superRefine((config, ctx) => {
    const seen = new Set();
    config.installed.forEach((inst, i) => {
      if (seen.has(inst.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['installed', i, 'id'],
          message: `duplicate instance id "${inst.id}"`
        });
      }
      seen.add(inst.id);
    });
  });

/**
 * Validate the whole config file.
 * @param {unknown} data
 * @returns {{ success: true, data: object } | { success: false, errors: Array }}
 */
export function validateIntegrationsConfig(data) {
  const result = integrationsConfigSchema.safeParse(data);
  if (result.success) return { success: true, data: result.data };
  return { success: false, errors: result.error.issues };
}

/**
 * Validate one instance (admin create/update payload).
 * @param {unknown} data
 */
export function validateInstalledIntegration(data) {
  const result = installedIntegrationSchema.safeParse(data);
  if (result.success) return { success: true, data: result.data };
  return { success: false, errors: result.error.issues };
}

export default integrationsConfigSchema;
