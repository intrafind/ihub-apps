// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * The iFinder search page inside iHub: where the browser loads the iFinder
 * web UI from, and the token it signs in to iFinder with.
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
  issueSearchUiToken
} from '../../services/integrations/iFinderSearchUi.js';

const router = express.Router();

function notConfigured() {
  return new ServiceError('INTEGRATION_NOT_CONFIGURED', 'The iFinder search page is not set up.');
}

/**
 * @swagger
 * /api/integrations/ifinder/search-ui:
 *   get:
 *     summary: Where the browser loads the iFinder search page from
 *     description: |
 *       Returns the address of the iFinder web UI and the script and configuration
 *       the iFinder search page in iHub loads from it. Signed-in users only.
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
 *                 configUrl: { type: string }
 *       401:
 *         description: Not signed in (AUTH_REQUIRED)
 *       404:
 *         description: The search page is off or iFinder is not set up (INTEGRATION_NOT_CONFIGURED)
 */
router.get('/', authenticatedOnly, (req, res) => {
  const settings = getSearchUiSettings();
  if (!settings) throw notConfigured();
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
 *       expires. A token iHub signs lives five minutes; the page asks for a new one
 *       before then. With the OIDC token exchange the provider sets the lifetime.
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
 *       401:
 *         description: Not signed in (AUTH_REQUIRED)
 *       403:
 *         description: iFinder needs a sign-in through its OIDC provider first (FORBIDDEN)
 *       404:
 *         description: The search page is off or iFinder is not set up (INTEGRATION_NOT_CONFIGURED)
 */
router.post('/_token', authenticatedOnly, async (req, res) => {
  if (!getSearchUiSettings()) throw notConfigured();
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
