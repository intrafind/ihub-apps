// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Disclaimer popup acceptance, user side (`ui.json → disclaimer`).
 *
 * - `GET  /api/disclaimer/acknowledgements/me`: the current disclaimer version
 *   and whether the caller accepted it.
 * - `POST /api/disclaimer/acknowledgements/me`: accept the current version.
 *
 * A signed-in user's acceptance is kept in their acknowledgement document
 * (`AiAcknowledgementRepository`), so it follows them to every browser and
 * device, and a new disclaimer version asks them again. Anonymous visitors have
 * no identity to keep it with: their browser remembers it, as before.
 */
import { z } from 'zod';
import configCache from '../configCache.js';
import { authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import { sendCreated } from '../utils/created.js';
import validate from '../validators/validate.js';
import { logAudit } from '../services/AuditLogService.js';
import { getAiAcknowledgementRepository } from '../services/aiAcknowledgement/AiAcknowledgementRepository.js';
import { LANGUAGE_CODE_PATTERN } from '../../shared/validationPatterns.js';

const ME_PATH = '/api/disclaimer/acknowledgements/me';

/** What is stored for a disclaimer without a version; the client stores the same. */
export const UNVERSIONED = 'true';

/**
 * The version of the disclaimer the user has to accept, or null when no
 * disclaimer popup is shown.
 *
 * @param {Object} [ui] - `ui.json`
 * @returns {string|null}
 */
export function currentDisclaimerVersion(ui) {
  const disclaimer = ui?.disclaimer;
  if (!disclaimer || typeof disclaimer !== 'object' || disclaimer.enabled === false) return null;
  return String(disclaimer.version ?? '').trim() || UNVERSIONED;
}

const acknowledgeSchema = {
  body: z
    .object({
      version: z.string().min(1).max(100),
      language: z.string().regex(LANGUAGE_CODE_PATTERN).optional()
    })
    .strict()
};

const isSignedIn = user => Boolean(user?.id && user.id !== 'anonymous');

function uiConfig() {
  return configCache.getUI()?.data || {};
}

export default function registerDisclaimerAcknowledgementRoutes(app) {
  /**
   * @swagger
   * /api/disclaimer/acknowledgements/me:
   *   get:
   *     summary: Whether the caller accepted the current disclaimer
   *     tags: [Disclaimer]
   *     responses:
   *       200:
   *         description: >-
   *           enabled, version (the current one), stored (whether the acceptance is kept
   *           with the user; false for anonymous visitors and without storage),
   *           acknowledged and acknowledgedAt.
   */
  app.get(buildServerPath(ME_PATH), authRequired, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const version = currentDisclaimerVersion(uiConfig());
    if (!version) {
      return res.json({ enabled: false, version: null, stored: false, acknowledged: true });
    }
    const repository = getAiAcknowledgementRepository();
    if (!isSignedIn(req.user) || !repository.isAvailable()) {
      return res.json({ enabled: true, version, stored: false, acknowledged: false });
    }
    const accepted = await repository.getDisclaimer(req.user.id);
    return res.json({
      enabled: true,
      version,
      stored: true,
      acknowledged: accepted?.version === version,
      acknowledgedAt: accepted?.version === version ? accepted.acknowledgedAt : null
    });
  });

  /**
   * @swagger
   * /api/disclaimer/acknowledgements/me:
   *   post:
   *     summary: Accept the current disclaimer
   *     tags: [Disclaimer]
   *     responses:
   *       201:
   *         description: Recorded; the body is the stored acceptance
   *       200:
   *         description: This version was already accepted
   *       401:
   *         description: Anonymous visitors cannot store an acceptance (AUTH_REQUIRED)
   *       403:
   *         description: No disclaimer is shown (FEATURE_DISABLED)
   *       409:
   *         description: The disclaimer version changed (CONFLICT, details.version)
   *       503:
   *         description: No storage to keep it in (STORAGE_UNAVAILABLE)
   */
  app.post(
    buildServerPath(ME_PATH),
    authRequired,
    validate(acknowledgeSchema),
    async (req, res) => {
      const version = currentDisclaimerVersion(uiConfig());
      if (!version) throw new ServiceError('FEATURE_DISABLED', 'No disclaimer is shown');
      if (!isSignedIn(req.user)) {
        throw new ServiceError('AUTH_REQUIRED', 'Sign in to keep the acceptance with your account');
      }
      if (req.body.version !== version) {
        throw new ServiceError('CONFLICT', 'The disclaimer changed. Read it again and accept.', {
          details: { version }
        });
      }
      const repository = getAiAcknowledgementRepository();
      if (!repository.isAvailable()) {
        throw new ServiceError('STORAGE_UNAVAILABLE', 'The acceptance cannot be stored');
      }
      const entry = {
        version,
        acknowledgedAt: new Date().toISOString(),
        ...(req.body.language ? { language: req.body.language } : {})
      };
      const { recorded, entry: stored } = await repository.recordDisclaimer(req.user.id, entry);
      if (!recorded) return res.status(200).json(stored);
      logAudit({
        req,
        action: 'create',
        resource: 'disclaimerAcknowledgement',
        resourceId: req.user.id,
        summary: `Disclaimer v${version} accepted`,
        details: { version, ...(entry.language ? { language: entry.language } : {}) }
      });
      return sendCreated(res, ME_PATH, entry);
    }
  );
}
