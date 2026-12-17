// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * The iFinder search page inside iHub: where the browser loads the iFinder
 * web UI from, and the token it signs in to iFinder with. Only for users whose
 * groups grant the iFinder installation.
 *
 * Mounted at `/api/integrations/ifinder/search-ui`.
 *
 * @module routes/integrations/ifinderSearchUi
 */
import express from 'express';
import { authenticatedOnly } from '../../middleware/authRequired.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { codeOfStatus } from '../../utils/errorResponse.js';
import logger from '../../utils/logger.js';
import { recordAuthEvent } from '../../telemetry/metrics.js';
import {
  getSearchUiSettings,
  issueSearchUiToken,
  mayUseSearchUi
} from '../../services/integrations/iFinderSearchUi.js';

const router = express.Router();

/**
 * The search page settings for this user: 404 while the page is off, 403
 * when their groups do not grant iFinder.
 */
function settingsFor(user) {
  const settings = getSearchUiSettings();
  if (!settings) {
    throw new ServiceError('INTEGRATION_NOT_CONFIGURED', 'The iFinder search page is not set up.');
  }
  if (!mayUseSearchUi(user)) {
    throw new ServiceError('INTEGRATION_NOT_GRANTED', 'Your groups may not use iFinder.');
  }
  return settings;
}

/**
 * @swagger
 * /api/integrations/ifinder/search-ui:
 *   get:
 *     summary: Where the browser loads the iFinder search page from
 *     description: |
 *       Returns the address of the iFinder web UI, the script and configuration
 *       the iFinder search page in iHub loads from it, the admin's complete
 *       configuration if there is one, and the admin's overrides of that
 *       configuration. Signed-in users whose groups
 *       grant the iFinder installation only.
 *     tags:
 *       - Integrations - iFinder
 *     responses:
 *       200:
 *         description: The iFinder web UI addresses
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 url: { type: string }
 *                 scriptUrl: { type: string }
 *                 configUrl:
 *                   type: string
 *                   description: The web UI's config.json, the admin's address or the one under url
 *                 config:
 *                   type: object
 *                   nullable: true
 *                   additionalProperties: true
 *                   description: |
 *                     The admin's complete web UI configuration, used instead of loading
 *                     configUrl. Null when the admin set none.
 *                 customConfig:
 *                   type: object
 *                   additionalProperties: true
 *                   description: |
 *                     The admin's overrides of the web UI's configuration, by dot path
 *                     (for example defaultI18nPath). Empty when the admin set none.
 *                 colors:
 *                   type: string
 *                   enum: [ihub, ifinder]
 *                   description: Whose colours the page shows, iHub's theme or iFinder's own
 *       401:
 *         description: Not signed in (AUTH_REQUIRED)
 *       403:
 *         description: The user's groups do not grant iFinder (INTEGRATION_NOT_GRANTED)
 *       404:
 *         description: The search page is off or iFinder is not set up (INTEGRATION_NOT_CONFIGURED)
 */
router.get('/', authenticatedOnly, (req, res) => {
  const settings = settingsFor(req.user);
  res.set('Cache-Control', 'no-store');
  res.json(settings);
});

/**
 * @swagger
 * /api/integrations/ifinder/search-ui/_token:
 *   post:
 *     summary: A token the iFinder search page signs in to iFinder with
 *     description: |
 *       Returns a token for the signed-in user that iFinder accepts, and when it
 *       expires. A token iHub signs lives up to five minutes; the page asks for a new
 *       one before then. With the OIDC token exchange the provider sets the lifetime.
 *     tags:
 *       - Integrations - iFinder
 *     responses:
 *       200:
 *         description: The token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string }
 *                 expiresAt: { type: string, format: date-time }
 *                 expiresIn:
 *                   type: integer
 *                   description: Seconds the token has left, by the server's clock
 *       401:
 *         description: Not signed in (AUTH_REQUIRED)
 *       403:
 *         description: |
 *           The user's groups do not grant iFinder (INTEGRATION_NOT_GRANTED), or iFinder
 *           needs a sign-in through its OIDC provider first (FORBIDDEN)
 *       404:
 *         description: The search page is off or iFinder is not set up (INTEGRATION_NOT_CONFIGURED)
 */
router.post('/_token', authenticatedOnly, async (req, res) => {
  try {
    settingsFor(req.user);
  } catch (error) {
    // The audit middleware writes the failed request (403) to the audit log.
    if (error.code === 'INTEGRATION_NOT_GRANTED') recordAuthEvent('ifinder', 'token_denied');
    throw error;
  }
  let result;
  try {
    result = await issueSearchUiToken(req.user);
  } catch (error) {
    recordAuthEvent('ifinder', 'token_issue_failed');
    logger.warn('Could not issue an iFinder token for the search page', {
      component: 'IFinderSearchUi',
      code: error?.code
    });
    if (error instanceof ServiceError) throw error;
    const status = Number.isInteger(error?.status) ? error.status : 500;
    throw new ServiceError(codeOfStatus(status), error.message, { status, cause: error });
  }
  recordAuthEvent('ifinder', 'token_issued');
  res.set('Cache-Control', 'no-store');
  res.json(result);
});

export default router;
