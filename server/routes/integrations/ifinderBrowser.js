// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder project browser (plan 4.2, slice S2): the search profiles a user
 * may browse (E1) and the facets and sort orders of one (E2). Both run as the
 * user against iFinder and do not need the projects feature: the browser reads
 * iFinder, it does not write to a project.
 *
 * Every route passes, in this order: sign-in (`authenticatedOnly`, 401), the
 * iFinder gate (`ifinderGate`: a request from an origin the CORS allow-list
 * does not name, or a cross-site one without `Origin`, is 403; then
 * configured, else 404; then the user's groups grant iFinder, else 403), then
 * the per-user limiter (429).
 *
 * Mounted at `/api/integrations/ifinder` (`server/startup/routes.js`), next to
 * the authorization routes of `ifinder.js`.
 *
 * @module routes/integrations/ifinderBrowser
 */
import express from 'express';
import { authenticatedOnly } from '../../middleware/authRequired.js';
import { createIFinderBrowserLimiter } from '../../middleware/rateLimiting.js';
import { ServiceError } from '../../utils/ServiceError.js';
import configCache from '../../configCache.js';
import { logAudit } from '../../services/AuditLogService.js';
import {
  interactiveTimeoutMs,
  isIFinderConfigured
} from '../../services/integrations/ifinderConfig.js';
import {
  IFINDER_NOT_GRANTED_MESSAGE,
  checkIFinderGrant
} from '../../services/integrations/ifinderGrant.js';
import iFinderScopes, {
  SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE
} from '../../services/integrations/scopes/iFinderScopes.js';
import { getProfileConfig } from '../../services/integrations/ifinder/profileConfig.js';
import { recordIFinderBrowserRequest, recordSecurityEvent } from '../../telemetry/metrics.js';
import { isSameOriginRequest } from '../../utils/embedAuth.js';
import { isListedCorsOrigin } from '../../utils/corsOrigins.js';
import { responseEtag, shortHash } from '../../utils/etag.js';
import { parseProfileIdParam } from '../../validators/ifinderProfileSchema.js';
import { runIFinderRequest } from './ifinderRequest.js';

const router = express.Router();

/** The browser's log component. */
const BROWSER_COMPONENT = 'IFinderBrowser';

/** How long a browser may reuse a profile configuration iFinder described. */
const PROFILE_CONFIG_MAX_AGE_SECONDS = 300;

/**
 * The `Cache-Control` of an answer the browser must check again before it
 * reuses it: the profile list, and a profile configuration that is only the
 * fallback (iFinder may answer the next time).
 */
const REVALIDATE = 'private, no-cache';

/**
 * Send the profile list: never reused without asking, since the user's
 * profiles change with their iFinder assignments.
 *
 * @param {import('express').Response} res
 * @param {Object} body
 */
function sendProfiles(res, body) {
  res.setHeader('Cache-Control', REVALIDATE);
  res.json(body);
}

/**
 * The `ihub.ifinder.operation` of a browser route, by the path it is mounted on.
 * The gate and the limiter count their refusals under it.
 */
function browserOperation(req) {
  return req.route?.path === '/profiles/:profileId' ? 'profile_config' : 'profiles';
}

/**
 * The `Sec-Fetch-Site` values of a request another site made: a page of
 * another site (`cross-site`) or of a sibling host (`same-site`).
 */
const FOREIGN_FETCH_SITES = new Set(['cross-site', 'same-site']);

/**
 * Whether a request may come from where it comes from: iHub's own origin, an
 * origin the CORS allow-list names explicitly, or no `Origin` at all (a
 * same-origin navigation, a server-side client) unless the browser's
 * `Sec-Fetch-Site` says another site made it. A wildcard allow-list names
 * none, nor does any allow-list name the opaque origin `null`: the browser
 * routes answer as the user, with the user's cookie, so a page of another
 * site must not be able to read them (plan 8.1, CSRF row).
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isAllowedOrigin(req) {
  const origin = req.get('origin');
  if (!origin) {
    const site = String(req.get('sec-fetch-site') ?? '')
      .trim()
      .toLowerCase();
    return !FOREIGN_FETCH_SITES.has(site);
  }
  if (isSameOriginRequest(req)) return true;
  return isListedCorsOrigin(origin, configCache.getPlatform()?.cors);
}

/**
 * The gate of the iFinder browser routes, after sign-in:
 *
 * 1. the request comes from an allowed origin ({@link isAllowedOrigin}), else
 *    403 `FORBIDDEN` (the security event `cross_origin_refused`, and an audit
 *    entry). First, so a page of another site learns nothing of the
 *    installation or of the user's grant from the answer, and leaves no
 *    `integration_not_granted` entry behind;
 * 2. iFinder is configured, else 404 `INTEGRATION_NOT_CONFIGURED`;
 * 3. the user's groups grant iFinder, else 403 `INTEGRATION_NOT_GRANTED`
 *    (the security event `integration_not_granted`, and an audit entry).
 *
 * Each refusal is counted as an outcome of `ihub.ifinder.browser.requests`
 * (`not_configured`, `not_granted`, `forbidden`).
 *
 * @type {import('express').RequestHandler}
 */
export function ifinderGate(req, _res, next) {
  const operation = browserOperation(req);
  if (!isAllowedOrigin(req)) {
    recordSecurityEvent('cross_origin_refused');
    logAudit({
      req,
      action: 'read',
      resource: 'integration',
      resourceId: 'ifinder',
      result: 'failure',
      summary: 'Refused an iFinder browser request from an origin that is not allowed'
    });
    recordIFinderBrowserRequest({ operation, outcome: 'forbidden' });
    throw new ServiceError('FORBIDDEN', 'Requests from this origin are not allowed');
  }
  if (!isIFinderConfigured()) {
    recordIFinderBrowserRequest({ operation, outcome: 'not_configured' });
    throw new ServiceError('INTEGRATION_NOT_CONFIGURED', 'iFinder is not configured.');
  }
  if (!checkIFinderGrant(req.user)) {
    logAudit({
      req,
      action: 'read',
      resource: 'integration',
      resourceId: 'ifinder',
      result: 'failure',
      summary: 'Refused the iFinder browser: the groups do not grant iFinder'
    });
    recordIFinderBrowserRequest({ operation, outcome: 'not_granted' });
    throw new ServiceError('INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
  }
  next();
}

/** One limiter for every browser route: they spend one budget per user. */
const browserLimiter = createIFinderBrowserLimiter();

/**
 * The browser limiter, counting its refusal (`RATE_LIMITED`) as outcome
 * `rate_limited`. Any other error it passes on (a failing store) is not a
 * refusal and is not counted as one.
 *
 * @type {import('express').RequestHandler}
 */
export function ifinderBrowserLimiter(req, res, next) {
  return browserLimiter(req, res, error => {
    if (error?.code === 'RATE_LIMITED')
      recordIFinderBrowserRequest({ operation: browserOperation(req), outcome: 'rate_limited' });
    next(error);
  });
}

/**
 * Whether an `If-None-Match` header names an ETag (a list, weak tags and `*` included).
 *
 * @param {string|undefined} header
 * @param {string} etag
 * @returns {boolean}
 */
function matchesEtag(header, etag) {
  if (typeof header !== 'string' || !header) return false;
  const strip = tag => tag.trim().replace(/^W\//, '');
  return header.split(',').some(tag => strip(tag) === '*' || strip(tag) === etag);
}

/**
 * Send a profile configuration with its ETag: 304 when the caller holds it
 * already. One iFinder described is kept for
 * {@link PROFILE_CONFIG_MAX_AGE_SECONDS}; a fallback is checked again every
 * time ({@link REVALIDATE}), with the same ETag.
 *
 * @param {import('express').Response} res
 * @param {Object} body
 */
function sendWithEtag(res, body) {
  const etag = responseEtag(`"${shortHash(JSON.stringify(body))}"`);
  res.setHeader('ETag', etag);
  res.setHeader(
    'Cache-Control',
    body.source === 'fallback' ? REVALIDATE : `private, max-age=${PROFILE_CONFIG_MAX_AGE_SECONDS}`
  );
  if (matchesEtag(res.req?.headers?.['if-none-match'], etag)) {
    res.status(304).end();
    return;
  }
  res.json(body);
}

/**
 * @swagger
 * /integrations/ifinder/profiles:
 *   get:
 *     summary: The iFinder search profiles the user may browse
 *     description: |
 *       The search profiles iFinder offers the signed-in user, as the project
 *       browser lists them, with the default one. When iFinder cannot be asked,
 *       the configured default is listed, `source` is `configured-default` and
 *       `hint` says why (`forbidden`, `unavailable`, `no-profiles`); that is not
 *       an error. Rate limited to 120 requests a minute per user, shared with
 *       the other browser routes.
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     parameters:
 *       - in: query
 *         name: lang
 *         schema:
 *           type: string
 *         description: The UI language; accepted for symmetry with the profile configuration
 *     responses:
 *       200:
 *         description: The profiles
 *         headers:
 *           Cache-Control:
 *             schema:
 *               type: string
 *               example: private, no-cache
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [items, defaultProfile, fixed, hint, capabilities, source]
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: string }
 *                       name: { type: string }
 *                       isDefault: { type: boolean }
 *                 defaultProfile: { type: string }
 *                 fixed:
 *                   type: boolean
 *                   description: The installation pins one profile; the user cannot change it
 *                 hint:
 *                   type: string
 *                   nullable: true
 *                   enum: [forbidden, unavailable, no-profiles, null]
 *                 capabilities:
 *                   type: object
 *                   properties:
 *                     tree:
 *                       type: boolean
 *                       description: Whether the browser can show a folder tree
 *                 source:
 *                   type: string
 *                   enum: [ifinder, configured-default]
 *       401:
 *         description: Authentication required (`AUTH_REQUIRED`)
 *       403:
 *         description: The user's groups do not grant iFinder (`INTEGRATION_NOT_GRANTED`), or the request comes from an origin that is not allowed (`FORBIDDEN`)
 *       404:
 *         description: iFinder is not configured (`INTEGRATION_NOT_CONFIGURED`)
 *       429:
 *         description: Too many requests (`RATE_LIMITED`, with `Retry-After`)
 *       504:
 *         description: The request ran past its deadline (`TIMEOUT`)
 */
router.get('/profiles', authenticatedOnly, ifinderGate, ifinderBrowserLimiter, async (req, res) => {
  await runIFinderRequest(
    res,
    'profiles',
    {},
    async signal => {
      const listing = await iFinderScopes.listScopes({ user: req.user, app: null, signal });
      return {
        body: {
          items: listing.scopes,
          defaultProfile: listing.defaultScope,
          fixed: listing.fixed,
          hint: listing.hint ?? null,
          // The folder tree comes with slice S4b; until then the browser shows none.
          capabilities: { tree: false },
          source: listing.source
        },
        outcome: listing.source === 'ifinder' ? 'ok' : 'fallback'
      };
    },
    { component: BROWSER_COMPONENT, send: sendProfiles }
  );
});

/**
 * @swagger
 * /integrations/ifinder/profiles/{profileId}:
 *   get:
 *     summary: The facets and sort orders of one iFinder search profile
 *     description: |
 *       What the project browser shows for one of the user's search profiles:
 *       its facets (kind `terms`, `tree` or `date`, at most ten, labelled in
 *       `lang`) and its sort orders. The facets are the profile's own
 *       (`source: ifinder`); when iFinder does not describe them in a form iHub
 *       can use, a fixed set of common fields is answered instead
 *       (`source: fallback`) and `fallbackReason` says why (`forbidden`,
 *       `unavailable`, `unreadable`, `legacy_facets`). Labels are plain text.
 *       Sent with an `ETag`; `If-None-Match` answers 304. A configuration iFinder
 *       described may be reused for five minutes (`private, max-age=300`); a
 *       fallback is checked again every time (`private, no-cache`).
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     parameters:
 *       - in: path
 *         name: profileId
 *         required: true
 *         schema:
 *           type: string
 *           minLength: 1
 *           maxLength: 200
 *         description: A profile id from `GET /integrations/ifinder/profiles` (no control characters)
 *       - in: query
 *         name: lang
 *         schema:
 *           type: string
 *         description: The language of the labels; the platform's default language when omitted
 *       - in: header
 *         name: If-None-Match
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The profile's configuration
 *         headers:
 *           ETag:
 *             schema:
 *               type: string
 *           Cache-Control:
 *             description: '`private, max-age=300` for `source: ifinder`, `private, no-cache` for `source: fallback`'
 *             schema:
 *               type: string
 *               example: private, max-age=300
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [id, name, source, facets, sortOptions]
 *               properties:
 *                 id: { type: string }
 *                 name: { type: string }
 *                 source:
 *                   type: string
 *                   enum: [ifinder, fallback]
 *                 fallbackReason:
 *                   type: string
 *                   enum: [forbidden, unavailable, unreadable, legacy_facets]
 *                 facets:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, label, kind, expanded]
 *                     properties:
 *                       id: { type: string }
 *                       label: { type: string }
 *                       kind:
 *                         type: string
 *                         enum: [terms, tree, date]
 *                       expanded: { type: boolean }
 *                       presets:
 *                         type: array
 *                         items:
 *                           type: string
 *                           enum: [7d, 30d, 12m]
 *                 sortOptions:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         enum: [relevance, -modificationDate, modificationDate]
 *                       label: { type: string }
 *       304:
 *         description: Not modified
 *       400:
 *         description: The profile id is not one (`VALIDATION_FAILED`, `errors[0].pointer` is `/profileId`)
 *       401:
 *         description: Authentication required (`AUTH_REQUIRED`)
 *       403:
 *         description: The user may not use this profile (`INTEGRATION_SCOPE_NOT_ALLOWED`, `details.available` lists the ones they may use), the groups do not grant iFinder (`INTEGRATION_NOT_GRANTED`), or the origin is not allowed (`FORBIDDEN`)
 *       404:
 *         description: iFinder is not configured (`INTEGRATION_NOT_CONFIGURED`)
 *       429:
 *         description: Too many requests (`RATE_LIMITED`, with `Retry-After`)
 *       504:
 *         description: The request ran past its deadline (`TIMEOUT`). A failing iFinder is not an error here; the fallback is answered
 */
router.get(
  '/profiles/:profileId',
  authenticatedOnly,
  ifinderGate,
  ifinderBrowserLimiter,
  async (req, res) => {
    let profileId;
    try {
      profileId = parseProfileIdParam(req.params);
    } catch (error) {
      recordIFinderBrowserRequest({ operation: 'profile_config', outcome: 'invalid_request' });
      throw error;
    }
    await runIFinderRequest(
      res,
      'profile_config',
      { target: 'profile' },
      async signal => {
        const listing = await iFinderScopes.listScopes({ user: req.user, app: null, signal });
        // Only a profile of the user's own list: unlike a chat search, the
        // browser shows the profile's facets and name, so a profile that could
        // not be checked is not answered either.
        const profile = listing.scopes.find(scope => scope.id === profileId);
        if (!profile) {
          // Not the requested id in the detail (plan 4.8, control C21).
          throw new ServiceError(
            'INTEGRATION_SCOPE_NOT_ALLOWED',
            SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE,
            {
              details: { available: listing.scopes.map(scope => scope.id) }
            }
          );
        }
        const body = await getProfileConfig({
          user: req.user,
          profile,
          listing,
          lang: typeof req.query.lang === 'string' ? req.query.lang : undefined,
          signal,
          timeout: interactiveTimeoutMs()
        });
        return { body, outcome: body.source === 'ifinder' ? 'ok' : 'fallback' };
      },
      { component: BROWSER_COMPONENT, send: sendWithEtag }
    );
  }
);

export default router;
