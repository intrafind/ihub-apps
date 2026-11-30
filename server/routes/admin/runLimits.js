// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Usage Reports → Limits & quotas → "Run limits": read and change the
 * run limits of `platform.runs` that this version enforces (#3781).
 *
 *   GET /api/admin/run-limits   every editable limit: default, range, saved and effective value
 *   PATCH /api/admin/run-limits `{ interactive: { maxWallClockMinutes: 45 }, unattended: { … } }`
 *
 * The PATCH body is a JSON Merge Patch (RFC 7396) of the editable limits:
 * a key left out is unchanged, `null` removes the saved value, and `{}`
 * changes nothing and answers the unchanged limits.
 *
 * The run service reads the block on every run (`services/run/limits.js`), so
 * a change applies to the next run and needs no restart. The other keys of
 * the block (the internal kill switch, the limits a later version enforces)
 * are not touched here; they are set in platform.json. Group overrides are
 * `runLimits` on a group (Admin → Groups → the group's JSON).
 *
 * @module routes/admin/runLimits
 */
import { z } from 'zod';
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import { updatePlatform } from '../../utils/platformConfigStore.js';
import { RUN_LIMIT_FIELDS } from '../../validators/runLimitsSchema.js';
import { runLimitSettings } from '../../services/run/limits.js';

const PLATFORM_FILE = 'config/platform.json';
const COMPONENT = 'AdminRunLimits';

/** The limits the admin edits on the Run limits card; the others are set in `platform.json`. */
export const EDITABLE_RUN_LIMITS = Object.freeze(
  RUN_LIMIT_FIELDS.filter(field => field.enforced && field.editable && field.type === 'number')
);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sectionsOf(fields) {
  const sections = {};
  for (const field of fields) {
    const [section, name] = field.key.split('.');
    (sections[section] ||= []).push({ ...field, name });
  }
  return sections;
}

const SECTIONS = sectionsOf(EDITABLE_RUN_LIMITS);

/** `null` removes the saved value (the default applies); an absent key is unchanged. */
const updateSchema = z
  .object(
    Object.fromEntries(
      Object.entries(SECTIONS).map(([section, fields]) => [
        section,
        z
          .object(
            Object.fromEntries(
              fields.map(field => [
                field.name,
                z.number().int().min(field.range[0]).max(field.range[1]).nullable().optional()
              ])
            )
          )
          .strict()
          .optional()
      ])
    )
  )
  .strict();

function savedValue(platform, field) {
  const [section, name] = field.key.split('.');
  const holder = platform?.runs?.[section];
  if (!holder || typeof holder !== 'object' || UNSAFE_KEYS.has(name)) return null;
  const value = Object.hasOwn(holder, name) ? holder[name] : undefined;
  return Number.isFinite(value) ? value : null;
}

/**
 * Every editable limit: its key, default and range, what it is counted over,
 * whether a group can lower it, the value platform.json holds (`saved`, null
 * when unset) and the value the next run uses (`effective`).
 *
 * @param {Object} platform - Platform configuration
 * @returns {{limits: Array<Object>}}
 */
export function describeRunLimits(platform) {
  const settings = runLimitSettings(platform || {});
  return {
    limits: EDITABLE_RUN_LIMITS.map(field => {
      const [section, name] = field.key.split('.');
      return {
        key: field.key,
        default: field.default ?? null,
        min: field.range[0],
        max: field.range[1],
        scope: field.scope,
        groupOverride: field.group,
        saved: savedValue(platform, field),
        effective: settings[section]?.[name] ?? null
      };
    })
  };
}

function validationError(error) {
  return new ServiceError(
    'VALIDATION_FAILED',
    `Invalid run limits: ${error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    {
      details: {
        issues: error.issues.map(issue => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message
        }))
      }
    }
  );
}

export default function registerAdminRunLimitRoutes(app) {
  /**
   * @swagger
   * /api/admin/run-limits:
   *   get:
   *     summary: Get the run limits of platform.runs
   *     description: |
   *       Every run limit this version enforces, with `key` (the path below
   *       `platform.runs`), `default`, `min`, `max`, `scope` (installation, user,
   *       run), `groupOverride` (a group can lower it through `runLimits`),
   *       `saved` (the value in platform.json, null when unset) and `effective`
   *       (what the next run uses).
   *     tags: [Admin - Run Limits]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ limits: [{ key, default, min, max, scope, groupOverride, saved, effective }] }`"
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/run-limits'), adminAuth, (req, res) => {
    res.json(describeRunLimits(configCache.getPlatform()));
  });

  /**
   * @swagger
   * /api/admin/run-limits:
   *   patch:
   *     summary: Change the run limits of platform.runs
   *     description: |
   *       A JSON Merge Patch (RFC 7396) of the limits in `platform.runs`, nested
   *       as there (`{ "interactive": { "maxWallClockMinutes": 45 } }`). A whole
   *       number in the limit's range; `null` removes the saved value so the
   *       default applies. Keys left out are unchanged; `{}` changes nothing.
   *       Takes effect on the next run, without a restart.
   *     tags: [Admin - Run Limits]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               interactive:
   *                 type: object
   *                 properties:
   *                   maxWallClockMinutes: { type: integer, nullable: true, minimum: 1, maximum: 120 }
   *                   maxToolRounds: { type: integer, nullable: true, minimum: 1, maximum: 200 }
   *               unattended:
   *                 type: object
   *                 properties:
   *                   maxConcurrent: { type: integer, nullable: true, minimum: 1, maximum: 100 }
   *                   maxConcurrentPerUser: { type: integer, nullable: true, minimum: 1, maximum: 100 }
   *                   maxWallClockMinutes: { type: integer, nullable: true, minimum: 1, maximum: 30 }
   *     responses:
   *       200:
   *         description: Saved (or nothing to change); same shape as GET
   *       400:
   *         description: "`VALIDATION_FAILED`: an unknown key, or a value outside its range"
   *       403:
   *         description: Admin access required
   */
  app.patch(buildServerPath('/api/admin/run-limits'), adminAuth, async (req, res) => {
    const parsed = updateSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw validationError(parsed.error);
    const changes = [];
    for (const [section, values] of Object.entries(parsed.data)) {
      for (const [name, value] of Object.entries(values || {})) {
        if (value !== undefined) changes.push({ section, name, value });
      }
    }
    // An empty merge patch changes nothing: answer the limits as they are.
    if (changes.length === 0) {
      res.json(describeRunLimits(configCache.getPlatform()));
      return;
    }

    // The stored file, not the cache: the cache holds env overrides and
    // decrypted secrets, which must not be written back.
    await updatePlatform(stored => {
      const runs = stored.runs && typeof stored.runs === 'object' ? { ...stored.runs } : {};
      for (const { section, name, value } of changes) {
        const holder =
          runs[section] && typeof runs[section] === 'object' && !Array.isArray(runs[section])
            ? { ...runs[section] }
            : {};
        if (value === null) delete holder[name];
        else holder[name] = value;
        runs[section] = holder;
      }
      stored.runs = runs;
    });
    await configCache.refreshCacheEntry(PLATFORM_FILE);

    const summary = changes
      .map(({ section, name, value }) => `${section}.${name}=${value ?? 'default'}`)
      .join(', ');
    logAudit({
      req,
      action: 'update',
      resource: 'platform',
      resourceId: 'runs',
      summary: `Changed run limits: ${summary}`
    });
    logger.info('Run limits saved', { component: COMPONENT, changes: summary });

    res.json(describeRunLimits(configCache.getPlatform()));
  });
}
