// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import configStore from '../../services/config/ConfigStore.js';
import configCache from '../../configCache.js';
import { featureCategories, featureRegistry, resolveAdminFeatures } from '../../featureRegistry.js';
import { featureEnvOverrides } from '../../utils/configOverrides.js';
import logger from '../../utils/logger.js';
import { logAudit } from '../../services/AuditLogService.js';

/**
 * The admin's view of the features: the effective state (features.json with
 * IHUB_FEATURES__* overrides), without internal switches, and `envForced` on a
 * feature the server environment sets, which a save cannot change.
 *
 * @returns {{items: Object[], categories: Object}}
 */
function adminFeatureList() {
  const forced = featureEnvOverrides();
  return {
    items: resolveAdminFeatures(configCache.getFeatures()).map(feature =>
      feature.id in forced ? { ...feature, envForced: true } : feature
    ),
    categories: featureCategories
  };
}

export default function registerAdminFeaturesRoutes(app) {
  /**
   * @swagger
   * /api/admin/features:
   *   get:
   *     summary: Get feature flags with metadata
   *     description: |
   *       Returns the effective feature list (features.json with IHUB_FEATURES__<ID>
   *       environment overrides) with registry metadata and categories. Internal
   *       switches are left out; a feature the environment sets has `envForced: true`.
   *     tags:
   *       - Admin - Features
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Feature list with categories
   *       401:
   *         description: Admin authentication required
   */
  app.get(buildServerPath('/api/admin/features'), adminAuth, (req, res) => {
    res.json(adminFeatureList());
  });

  /**
   * @swagger
   * /api/admin/features:
   *   put:
   *     summary: Update feature flags
   *     description: Updates feature flags in features.json. Only known feature IDs are accepted.
   *     tags:
   *       - Admin - Features
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             additionalProperties:
   *               type: boolean
   *     responses:
   *       200:
   *         description: Features updated successfully
   *       400:
   *         description: Invalid request body
   *       401:
   *         description: Admin authentication required
   *       500:
   *         description: Internal server error
   */
  app.put(buildServerPath('/api/admin/features'), adminAuth, async (req, res) => {
    const updates = req.body;

    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new ServiceError('BAD_REQUEST', 'Request body must be an object of feature flags');
    }

    // Validate that all keys are known feature IDs and values are booleans
    const knownIds = new Set(featureRegistry.filter(f => !f.internal).map(f => f.id));
    for (const [key, value] of Object.entries(updates)) {
      if (!knownIds.has(key)) {
        throw new ServiceError('BAD_REQUEST', `Unknown feature ID: ${key}`);
      }
      if (typeof value !== 'boolean') {
        throw new ServiceError('BAD_REQUEST', `Feature "${key}" must be a boolean value`);
      }
    }

    // features.json is a sparse override map: no file means every flag is at
    // its registry default, so an absent one starts fresh. One that exists but
    // cannot be read makes `updateJson` throw rather than lose every override.
    await configStore.updateJson('config/features.json', current => ({
      ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}),
      ...updates
    }));

    // Refresh cache
    await configCache.refreshCacheEntry('config/features.json');

    logger.info('Feature flags updated', {
      component: 'AdminFeatures',
      updates
    });

    await logAudit({
      req,
      action: 'update',
      resource: 'feature',
      resourceId: Object.keys(updates).join(','),
      summary: `Updated features: ${Object.keys(updates).join(', ')}`
    });
    // The effective state, so a feature the environment forces shows as it is.
    res.json(adminFeatureList());
  });
}
