// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Browser Extension Integration Routes
// Serves runtime configuration the extension needs before OAuth can start.

import express from 'express';
import { ServiceError } from '../../utils/ServiceError.js';
import { requireFeature } from '../../featureRegistry.js';
import { buildPublicBaseUrl } from '../../utils/publicBaseUrl.js';
import configCache from '../../configCache.js';
import { resolveLocalizedRefs } from '../../utils/uiTextRefs.js';

const router = express.Router();

// Gate behind the integrations feature flag (consistent with the Office add-in)
router.use(requireFeature('integrations'));

function sanitizeLocalizedObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [lang, val] of Object.entries(value)) {
    if (typeof lang === 'string' && typeof val === 'string') out[lang] = val;
  }
  return out;
}

function sanitizeStarterPrompts(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const title = sanitizeLocalizedObject(item.title);
    const message = sanitizeLocalizedObject(item.message);
    if (Object.keys(title).length === 0 || Object.keys(message).length === 0) continue;
    out.push({ title, message });
  }
  return out;
}

/**
 * @swagger
 * /api/integrations/browser-extension/config:
 *   get:
 *     summary: Get browser extension runtime configuration
 *     description: Returns runtime configuration the browser extension needs before it can authenticate. No authentication required.
 *     tags:
 *       - Integrations - Browser Extension
 *     responses:
 *       200:
 *         description: Runtime configuration object
 *       404:
 *         description: Browser extension integration not enabled
 */
router.get('/config', (req, res) => {
  const platform = configCache.getPlatform();
  const cfg = platform?.browserExtension;

  if (!cfg?.enabled) {
    throw new ServiceError('NOT_FOUND', 'Browser extension integration is not enabled');
  }

  const baseUrl = buildPublicBaseUrl(req);

  res.json({
    baseUrl,
    clientId: cfg.oauthClientId || '',
    displayName: sanitizeLocalizedObject(resolveLocalizedRefs(cfg.displayName)),
    description: sanitizeLocalizedObject(resolveLocalizedRefs(cfg.description)),
    starterPrompts: sanitizeStarterPrompts(cfg.starterPrompts)
  });
});

export default router;
