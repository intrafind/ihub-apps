// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Platform → Limits & retention: every installation-wide limit and
 * retention period in one place, described by `services/limits/limitCatalog.js`.
 *
 *   GET   /api/admin/limits  every field with its unit, range, default, saved and effective value
 *   PATCH /api/admin/limits  `{ "retention.keptChats": 30, "storage.maxUserBytes": "none" }`
 *
 * The PATCH body is a JSON Merge Patch keyed by field id: a number sets the
 * limit (in the field's base unit: bytes, tokens, days, hours, minutes),
 * `"none"` writes the field's own "no limit" or "keep forever" value, `null`
 * removes the saved value so the built-in default applies, and a switch takes
 * `true` or `false`. A key left out is unchanged.
 *
 * The values stay where the features read them in `platform.json`; nothing
 * moves, so config-as-code and the older pages keep working. Every editable
 * field is read per use, so a change applies without a restart.
 *
 * Some retention periods have a cleanup switch the sweep checks first. While
 * it is off nothing is deleted, so `effective` says "none" (kept forever) and
 * `cleanupOff` is true. Saving a period for workflow runs turns its switch on,
 * since no other page edits it; the run log's switch stays on Chat History.
 *
 * Optimistic locking as on the other platform writes (`utils/configRevision.js`):
 * both answer the revision of the stored platform.json as `ETag`; a PATCH
 * with an `If-Match` that no longer names it is refused with 412.
 *
 * @module routes/admin/limits
 */
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { logAudit } from '../../services/AuditLogService.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { assertIfMatch, revisionOf, setRevisionHeaders } from '../../utils/configRevision.js';
import configStore from '../../services/config/ConfigStore.js';
import logger from '../../utils/logger.js';
import { updatePlatform } from '../../utils/platformConfigStore.js';
import {
  LIMIT_FIELDS,
  cleanupOff,
  describeValue,
  effectiveValue,
  limitField,
  savedRawValue
} from '../../services/limits/limitCatalog.js';

const PLATFORM_FILE = 'config/platform.json';
const COMPONENT = 'AdminLimits';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The categories a group changes for its members, from its own keys. */
function groupCategories(group) {
  const categories = [];
  const usage = group?.usageLimits;
  if (usage && typeof usage === 'object') {
    const hasEntries = value => value && typeof value === 'object' && Object.keys(value).length > 0;
    if (hasEntries(usage.allModels) || hasEntries(usage.models)) categories.push('usage');
    if (usage.fileStorageBytes !== undefined && usage.fileStorageBytes !== null) {
      categories.push('storage');
    }
  }
  const retention = group?.retention;
  if (retention && typeof retention === 'object' && Object.keys(retention).length > 0) {
    categories.push('retention');
  }
  const runLimits = group?.runLimits;
  if (runLimits && typeof runLimits === 'object' && Object.keys(runLimits).length > 0) {
    categories.push('runs');
  }
  return categories;
}

/** The groups that change one of the categories for their members, by name. */
export function describeGroupOverrides(groups) {
  return Object.entries(groups || {})
    .filter(([id]) => !UNSAFE_KEYS.has(id))
    .map(([id, group]) => ({ id, name: group?.name || id, categories: groupCategories(group) }))
    .filter(group => group.categories.length > 0)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * Every field with its value as saved (in `stored`, the file the admin wrote)
 * and as in force (in `runtime`, the config the features read: env overrides
 * and placeholders resolved).
 *
 * @param {Object} stored - The stored platform.json (or the runtime config when there is none)
 * @param {Object} [runtime=stored]
 * @param {Object} [groups] - `groups.json` → `groups`
 * @returns {{items: Array<Object>, groupOverrides: Array<Object>}}
 */
export function describeLimits(stored, runtime = stored, groups = {}) {
  return {
    items: LIMIT_FIELDS.map(field => describeField(field, stored, runtime)),
    groupOverrides: describeGroupOverrides(groups)
  };
}

function describeField(field, stored, runtime) {
  const off = cleanupOff(field, runtime || {});
  return {
    id: field.id,
    category: field.category,
    block: field.block,
    unit: field.unit,
    default: field.default,
    min: field.min ?? null,
    max: field.max ?? null,
    none: field.none ? field.none.kind : null,
    advanced: field.advanced === true,
    readOnly: field.readOnly === true,
    manageAt: field.manageAt || null,
    restartRequired: field.restartRequired === true,
    cleanupOff: off,
    cleanupAt: field.cleanup?.manageAt || null,
    cleanupTurnsOn: field.cleanup?.turnOnWhenSet === true,
    saved: describeValue(field, savedRawValue(stored || {}, field)),
    effective: off
      ? { mode: 'none', value: null }
      : effectiveValue(field, savedRawValue(runtime || {}, field))
  };
}

function validationError(errors) {
  return new ServiceError(
    'VALIDATION_FAILED',
    `Invalid limits: ${errors.map(e => `${e.field}: ${e.message}`).join('; ')}`,
    { details: errors }
  );
}

/**
 * Check a PATCH body and turn it into the values to write.
 *
 * @param {unknown} body
 * @returns {Array<{field: Object, stored: number|boolean|null}>} `stored: null` removes the key
 * @throws {ServiceError} VALIDATION_FAILED with one entry per wrong field
 */
export function parseLimitsPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError([{ field: 'body', message: 'must be an object' }]);
  }
  const errors = [];
  const changes = [];
  for (const [id, value] of Object.entries(body)) {
    const field = limitField(id);
    if (!field) {
      errors.push({ field: id, message: 'unknown limit' });
      continue;
    }
    if (field.readOnly) {
      errors.push({
        field: id,
        message: field.manageAt ? `is changed on ${field.manageAt}` : 'is set in platform.json'
      });
      continue;
    }
    if (value === null) {
      changes.push({ field, stored: null });
      continue;
    }
    if (field.unit === 'switch') {
      if (typeof value !== 'boolean') errors.push({ field: id, message: 'must be true or false' });
      else changes.push({ field, stored: value });
      continue;
    }
    if (value === 'none') {
      if (!field.none) errors.push({ field: id, message: 'has no "none" value' });
      else changes.push({ field, stored: field.none.stored });
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push({ field: id, message: 'must be a whole number, "none" or null' });
      continue;
    }
    if (value < field.min || value > field.max) {
      errors.push({ field: id, message: `must be from ${field.min} to ${field.max}` });
      continue;
    }
    changes.push({ field, stored: value });
  }
  if (errors.length > 0) throw validationError(errors);
  return changes;
}

/** Write `value` at `path` in `obj`, copying each object on the way; `null` deletes the key. */
function writeAtPath(obj, path, value) {
  const [head, ...rest] = path;
  const current =
    obj[head] && typeof obj[head] === 'object' && !Array.isArray(obj[head]) ? obj[head] : {};
  if (rest.length === 0) {
    if (value === null) delete obj[head];
    else obj[head] = value;
    return;
  }
  const copy = { ...current };
  writeAtPath(copy, rest, value);
  obj[head] = copy;
}

/** How a value reads in the audit entry: `30`, `none`, `default`. */
function auditValue(described) {
  if (described.mode === 'set') return String(described.value);
  return described.mode;
}

async function readStoredPlatform() {
  return configStore.readJsonStrict(PLATFORM_FILE);
}

function groupsMap() {
  return configCache.getGroups?.()?.data?.groups || {};
}

function sendLimits(res, stored) {
  setRevisionHeaders(res, revisionOf(stored));
  const runtime = configCache.getPlatform() || {};
  res.json(describeLimits(stored ?? runtime, runtime, groupsMap()));
}

export default function registerAdminLimitRoutes(app) {
  /**
   * @swagger
   * /api/admin/limits:
   *   get:
   *     summary: Get every installation-wide limit and retention period
   *     description: |
   *       One item per field of Admin → Platform → Limits & retention: `id`,
   *       `category` (usage, storage, retention, runs), `block`, `unit`
   *       (tokens, bytes, count, days, hours, minutes, switch), `default`,
   *       `min`, `max`, `none` (what "no limit" is called for this field:
   *       noLimit, forever, withChat; null when the field has none),
   *       `advanced`, `readOnly` and `manageAt` (fields edited on another
   *       page; a read-only field without one is set in platform.json),
   *       `restartRequired`, `cleanupOff` (the field's cleanup switch is off,
   *       so nothing is deleted), `cleanupAt` (the page with that switch),
   *       `cleanupTurnsOn` (saving a period turns the switch on), `saved` and
   *       `effective` as `{ mode, value }` with mode default, none or set. `groupOverrides` lists the groups that change
   *       a category for their members. The `ETag` header carries the
   *       revision of the stored platform.json.
   *     tags: [Admin - Limits]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: "`{ items, groupOverrides }`"
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/limits'), adminAuth, async (_req, res) => {
    sendLimits(res, await readStoredPlatform());
  });

  /**
   * @swagger
   * /api/admin/limits:
   *   patch:
   *     summary: Change installation-wide limits and retention periods
   *     description: |
   *       A JSON Merge Patch keyed by field id. A whole number in the field's
   *       range sets it (bytes, tokens, days, hours or minutes); `"none"`
   *       sets no limit or keep forever where the field allows it; `null`
   *       restores the built-in default; a switch takes true or false. Keys
   *       left out are unchanged. Applies without a restart.
   *     tags: [Admin - Limits]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - in: header
   *         name: If-Match
   *         required: false
   *         schema: { type: string }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             additionalProperties: {}
   *             example: { "retention.keptChats": 30, "storage.maxUserBytes": "none" }
   *     responses:
   *       200:
   *         description: Saved (or nothing to change); same shape as GET
   *       400:
   *         description: "`VALIDATION_FAILED`: an unknown or read-only id, or a value outside its range; `errors` lists each"
   *       403:
   *         description: Admin access required
   *       412:
   *         description: "`PRECONDITION_FAILED`: platform.json changed since the read `If-Match` names"
   */
  app.patch(buildServerPath('/api/admin/limits'), adminAuth, async (req, res) => {
    const changes = parseLimitsPatch(req.body ?? {});
    if (changes.length === 0) {
      const stored = await readStoredPlatform();
      assertIfMatch(req, stored, 'platform');
      sendLimits(res, stored);
      return;
    }

    let audited = [];
    const { data: saved } = await updatePlatform((stored, { exists = true } = {}) => {
      assertIfMatch(req, exists ? stored : null, 'platform');
      audited = [];
      for (const { field, stored: value } of changes) {
        const before = describeValue(field, savedRawValue(stored, field));
        writeAtPath(stored, field.path, value);
        // A value written at the current path wins over an older one; the old
        // place is dropped so the file does not hold two answers.
        for (const legacy of field.legacyPaths || []) writeAtPath(stored, legacy, null);
        const after = describeValue(field, savedRawValue(stored, field));
        if (auditValue(before) !== auditValue(after)) {
          audited.push(`${field.id}: ${auditValue(before)} → ${auditValue(after)}`);
        }
        // A period set here is meant to delete; a switch only this page owns follows it.
        if (field.cleanup?.turnOnWhenSet && after.mode === 'set' && cleanupOff(field, stored)) {
          writeAtPath(stored, field.cleanup.path, true);
          audited.push(`${field.id} cleanup: off → on`);
        }
      }
    });
    await configCache.refreshCacheEntry(PLATFORM_FILE);

    if (audited.length > 0) {
      logAudit({
        req,
        action: 'update',
        resource: 'platform',
        resourceId: 'limits',
        summary: `Changed limits: ${audited.join(', ')}`
      });
      logger.info('Limits saved', { component: COMPONENT, fields: audited.length });
    }
    sendLimits(res, saved);
  });
}
