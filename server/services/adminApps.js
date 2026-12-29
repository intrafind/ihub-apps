// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Creating and removing an app of the admin area, for every caller that makes
 * one: the admin API (`POST /api/admin/apps`) and the switch-over import.
 *
 * @module services/adminApps
 */
import configStore from './config/ConfigStore.js';
import configCache from '../configCache.js';
import { ServiceError } from '../utils/ServiceError.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { appConfigSchema } from '../validators/appConfigSchema.js';
import { describeIssues } from '../validators/userPromptSchema.js';
import { logAudit } from './AuditLogService.js';
import { grantNewContentToCreator } from './contentAdminGrant.js';

/**
 * Validate an app configuration an admin is about to save, and answer 400 when
 * it does not pass the app schema.
 *
 * This is the same schema the apps loader applies. The loader only warns, so
 * an existing file that fails validation still loads; a write through the admin
 * API is held to the schema instead, so an invalid configuration (for example a
 * redirect or iframe URL that is not http(s)) is never stored. The body is
 * validated as sent and stored unchanged — schema defaults are not written into
 * the file.
 *
 * @param {object} appConfig - App configuration from the request body.
 * @throws {ServiceError} `VALIDATION_FAILED` (400) with the failed fields in `details.issues`
 */
export function assertValidAppConfig(appConfig) {
  const result = appConfigSchema.safeParse(appConfig);
  if (result.success) return;
  throw new ServiceError(
    'VALIDATION_FAILED',
    `Invalid app configuration: ${describeIssues(result.error)}`,
    {
      details: {
        issues: result.error.issues.map(issue => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message
        }))
      }
    }
  );
}

/**
 * Store a new app, audit it, and keep it within reach of the content admin
 * who created it.
 *
 * @param {import('express').Request} req - Who creates it
 * @param {object} newApp
 * @param {{details?: object}} [options] - Details of the audit entry
 * @throws {ServiceError} `VALIDATION_FAILED`, or `CONFLICT` when the ID is taken
 */
export async function createAdminApp(req, newApp, { details } = {}) {
  assertValidId(newApp.id, 'app');
  assertValidAppConfig(newApp);

  // Check for duplicate ID via configCache (covers filenames that differ from their ID)
  const { data: existingApps } = configCache.getApps(true);
  if (existingApps.some(a => a.id === newApp.id)) {
    throw new ServiceError('CONFLICT', 'App with this ID already exists');
  }
  try {
    // Create-only: the file-exists check and the write are one step, so two
    // concurrent creates cannot both decide the name is free.
    await configStore.createJson(`apps/${newApp.id}.json`, newApp);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new ServiceError('CONFLICT', 'App with this ID already exists');
  }
  await configCache.refreshAppsCache();
  // No change-history snapshot on create: its rollback would have nothing to go back to.
  // The first edit writes one whose "before" is this app.
  await logAudit({
    req,
    action: 'create',
    resource: 'app',
    resourceId: newApp.id,
    summary: `Created app ${newApp.id}`,
    ...(details ? { details } : {})
  });
  // A content admin keeps the app they created within reach (#4339).
  await grantNewContentToCreator(req, 'apps', newApp.id);
}

/** Take back an app {@link createAdminApp} just made. */
export async function removeCreatedApp(appId) {
  const file = await configStore.resolveIdToPath('apps', appId, { createIfMissing: false });
  if (!file) return;
  await configStore.remove(file);
  await configCache.refreshAppsCache();
}
