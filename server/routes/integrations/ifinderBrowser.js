// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder project browser (plan 4.2): the search profiles a user may
 * browse (E1) and the facets and sort orders of one (E2, slice S2), the
 * fields a user can add as a filter of one (E8, slice S14), the document
 * search (E3, slice S3b) and the values of one facet (E4, slice S4a). All run as the user against iFinder and do
 * not need the projects feature: the browser reads iFinder, it does not write
 * to a project (E3 only reads one, for its `inProject` marks).
 *
 * Every route passes, in this order: sign-in (`authenticatedOnly`, 401), the
 * iFinder gate (`ifinderGate`: a request from an origin the CORS allow-list
 * does not name, or a cross-site one without `Origin`, is 403; then
 * configured, else 404; then the user's groups grant iFinder, else 403), then
 * the per-user limiter (429). A POST route then takes a JSON body only
 * (`ifinderJsonBody`, 415).
 *
 * Mounted at `/api/integrations/ifinder` (`server/startup/routes.js`), next to
 * the authorization routes of `ifinder.js`.
 *
 * @module routes/integrations/ifinderBrowser
 */
import express from 'express';
import { authenticatedOnly } from '../../middleware/authRequired.js';
import { createIFinderBrowserLimiter } from '../../middleware/rateLimiting.js';
import { createOriginGuard } from '../../middleware/requestOrigin.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import {
  interactiveTimeoutMs,
  isIFinderConfigured
} from '../../services/integrations/ifinderConfig.js';
import {
  IFINDER_NOT_GRANTED_MESSAGE,
  checkIFinderGrant
} from '../../services/integrations/ifinderGrant.js';
import iFinderScopes from '../../services/integrations/scopes/iFinderScopes.js';
import iFinderService from '../../services/integrations/iFinderService.js';
import { isTreeAvailable } from '../../services/integrations/iFinderFacetEntries.js';
import { getProfileConfig } from '../../services/integrations/ifinder/profileConfig.js';
import { getAddableFields } from '../../services/integrations/ifinder/addedFields.js';
import { resolveBrowserProfile } from '../../services/integrations/ifinder/browserProfile.js';
import { searchDocuments } from '../../services/integrations/ifinder/browserSearch.js';
import { listFacetValues } from '../../services/integrations/ifinder/browserFacets.js';
import { recordIFinderBrowserRequest } from '../../telemetry/metrics.js';
import { responseEtag, shortHash } from '../../utils/etag.js';
import {
  facetIdOfParams,
  isRestoreBody,
  parseProfileIdParam
} from '../../validators/ifinderBrowserSchema.js';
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

/** The `ihub.ifinder.operation` of each browser route, by the path it is mounted on. */
const OPERATION_BY_ROUTE = Object.freeze({
  '/profiles': 'profiles',
  '/profiles/:profileId': 'profile_config',
  '/profiles/:profileId/fields': 'fields',
  '/documents/_search': 'search',
  '/facets/:facetId/_search': 'facet_values'
});

/**
 * The `ihub.ifinder.operation` of an E4 request once its facet is known
 * (plan 4.8): `folder_children` for a folder (tree) facet, `facet_values`
 * for any other. Before the facet is known (the gate, the limiter, a facet
 * the profile does not have) E4 counts as `facet_values`.
 *
 * @param {{kind: string}} facet - The profile's facet.
 * @returns {'folder_children'|'facet_values'}
 */
function facetOperationOf(facet) {
  return facet.kind === 'tree' ? 'folder_children' : 'facet_values';
}

/**
 * The `ihub.ifinder.operation` of a browser route, by the path it is mounted on.
 * The gate and the limiter count their refusals under it.
 */
function browserOperation(req) {
  return OPERATION_BY_ROUTE[req.route?.path] ?? 'profiles';
}

/**
 * The `Origin` check of the browser routes: the shared guard of
 * `middleware/requestOrigin.js` (plan 8.1, CSRF row), which the batch add of
 * project items uses too. The browser routes answer as the user, with the
 * user's cookie, so a page of another site must not be able to read them. A
 * refusal is also counted as the outcome `forbidden` of the route's operation.
 */
const browserOriginGuard = createOriginGuard({
  action: 'read',
  resource: 'integration',
  resourceIdOf: () => 'ifinder',
  summary: 'Refused an iFinder browser request from an origin that is not allowed',
  onRefused: req =>
    recordIFinderBrowserRequest({ operation: browserOperation(req), outcome: 'forbidden' })
});

/**
 * The gate of the iFinder browser routes, after sign-in:
 *
 * 1. the request comes from an allowed origin (`isAllowedOrigin` of
 *    `middleware/requestOrigin.js`), else 403 `FORBIDDEN` (the security event
 *    `cross_origin_refused`, and an audit entry). First, so a page of another
 *    site learns nothing of the installation or of the user's grant from the
 *    answer, and leaves no `integration_not_granted` entry behind;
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
  // Throws the refusal; passes on otherwise.
  browserOriginGuard(req, _res, () => {});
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

/**
 * The browser's POST routes take a JSON body only (plan 8.1, CSRF row: "a
 * form-encoded POST is refused"): a request of another type is 415
 * `JSON_REQUIRED` before any iFinder call, counted as outcome
 * `invalid_request`. An HTML form can only send `application/x-www-form-urlencoded`,
 * `multipart/form-data` or `text/plain` without a CORS preflight, and the
 * server's body parsers read the first one too. Mounted after the gate and
 * the limiter on E3 and E4, and meant for every later POST of the browser (E5, E6).
 *
 * @type {import('express').RequestHandler}
 *
 * @example
 * router.post('/documents/_search', authenticatedOnly, ifinderGate, ifinderBrowserLimiter,
 *   ifinderJsonBody, handler);
 */
export function ifinderJsonBody(req, _res, next) {
  if (!req.is('application/json')) {
    recordIFinderBrowserRequest({ operation: browserOperation(req), outcome: 'invalid_request' });
    throw new ServiceError('JSON_REQUIRED', 'Send the request as a JSON body');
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
 * Send an answer with its ETag: 304 when the caller holds it already. An
 * answer iFinder described is kept for {@link PROFILE_CONFIG_MAX_AGE_SECONDS};
 * one iHub had to make do without iFinder is checked again every time
 * ({@link REVALIDATE}), with the same ETag.
 *
 * @param {import('express').Response} res
 * @param {Object} body
 * @param {boolean} revalidate - Whether the answer is a stand-in for iFinder's.
 */
function sendCacheable(res, body, revalidate) {
  const etag = responseEtag(`"${shortHash(JSON.stringify(body))}"`);
  res.setHeader('ETag', etag);
  res.setHeader(
    'Cache-Control',
    revalidate ? REVALIDATE : `private, max-age=${PROFILE_CONFIG_MAX_AGE_SECONDS}`
  );
  if (matchesEtag(res.req?.headers?.['if-none-match'], etag)) {
    res.status(304).end();
    return;
  }
  res.json(body);
}

/**
 * Send a profile configuration (E2) with its ETag; a fallback is checked
 * again every time.
 *
 * @param {import('express').Response} res
 * @param {Object} body
 */
function sendWithEtag(res, body) {
  sendCacheable(res, body, body.source === 'fallback');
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
 *                       description: Whether the browser can show a folder tree; false for ten minutes after iFinder showed that this installation cannot list folders (it does not know the folder call, or answers it in a form iHub cannot read), true otherwise; one user's refusal, a timeout or an iFinder error does not change it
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
          // `false` for ten minutes after iFinder could not list a folder
          // (`iFinderFacetEntries.js`); per installation, never per user.
          capabilities: { tree: isTreeAvailable(iFinderService.getConfig().baseUrl) },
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
        // Only a profile of the user's own list: unlike a chat search, the
        // browser shows the profile's facets and name.
        const { profile, listing } = await resolveBrowserProfile({
          user: req.user,
          requested: profileId,
          signal
        });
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

/**
 * @swagger
 * /integrations/ifinder/profiles/{profileId}/fields:
 *   get:
 *     summary: The fields a user can add as a filter of one iFinder search profile
 *     description: |
 *       The fields of iFinder's field list that the project browser offers
 *       under "+ Add filter" for one of the user's search profiles, beyond the
 *       profile's own facets: a value list (`kind: terms`, `id` is the field's
 *       facet name, such as `creators.keyword`) or a date range (`kind: date`,
 *       presets without counts). Left out are the profile's own facets, access
 *       control, permission and system fields, numbers, folder trees, and
 *       fields a filter cannot name. At most 300 fields, sorted by `label` in
 *       `lang`. Labels are plain text: iFinder's filter label, else iHub's,
 *       else the field without `.keyword`.
 *
 *       `filters` of the document search (`POST /integrations/ifinder/documents/_search`),
 *       the facet values (`POST /integrations/ifinder/facets/{facetId}/_search`) and
 *       a saved search accept a field of this list, at most five of them in
 *       one request (400 `VALIDATION_FAILED`, `TOO_MANY_ADDED_FIELDS`).
 *
 *       When iFinder's field list cannot be read the answer is `items: []`,
 *       not an error; the profile's own filters work as before. Sent with an
 *       `ETag`; `If-None-Match` answers 304. A list iFinder described may be
 *       reused for five minutes (`private, max-age=300`); an empty list because
 *       iFinder could not be read is checked again every time
 *       (`private, no-cache`). Rate limited to 120 requests a minute per user,
 *       shared with the other browser routes.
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
 *         description: The fields that can be added
 *         headers:
 *           ETag:
 *             schema:
 *               type: string
 *           Cache-Control:
 *             description: '`private, max-age=300`, or `private, no-cache` when iFinder''s field list could not be read'
 *             schema:
 *               type: string
 *               example: private, max-age=300
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [items]
 *               properties:
 *                 items:
 *                   type: array
 *                   maxItems: 300
 *                   items:
 *                     type: object
 *                     required: [id, label, kind]
 *                     properties:
 *                       id:
 *                         type: string
 *                         pattern: '^[A-Za-z_][A-Za-z0-9_.]{0,99}$'
 *                       label: { type: string }
 *                       kind:
 *                         type: string
 *                         enum: [terms, date]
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
 *         description: The request ran past its deadline (`TIMEOUT`). A failing iFinder is not an error here; an empty list is answered
 */
router.get(
  '/profiles/:profileId/fields',
  authenticatedOnly,
  ifinderGate,
  ifinderBrowserLimiter,
  async (req, res) => {
    let profileId;
    try {
      profileId = parseProfileIdParam(req.params);
    } catch (error) {
      recordIFinderBrowserRequest({ operation: 'fields', outcome: 'invalid_request' });
      throw error;
    }
    await runIFinderRequest(
      res,
      'fields',
      { target: 'profile' },
      async signal => {
        // Only a profile of the user's own list, as E2.
        const { profile, listing } = await resolveBrowserProfile({
          user: req.user,
          requested: profileId,
          signal
        });
        const { items, catalogKnown } = await getAddableFields({
          user: req.user,
          profile,
          listing,
          lang: typeof req.query.lang === 'string' ? req.query.lang : undefined,
          signal,
          timeout: interactiveTimeoutMs()
        });
        let outcome = 'ok';
        if (!catalogKnown) outcome = 'fallback';
        else if (items.length === 0) outcome = 'empty';
        return { body: { items, catalogKnown }, outcome };
      },
      {
        component: BROWSER_COMPONENT,
        send: (response, { items, catalogKnown }) =>
          sendCacheable(response, { items }, !catalogKnown)
      }
    );
  }
);

/**
 * Where a query iFinder cannot read is pointed at (plan 4.4): `/q`, or
 * `/filters` when the request browses without a query (iFinder then read only
 * the filters, which iHub compiled), or `/documentIds` for a restore (iFinder
 * then read only the `_id:(…)` lookup iHub built from them).
 *
 * @param {unknown} body - The request body.
 * @returns {'/q'|'/filters'|'/documentIds'}
 */
function queryPointerOf(body) {
  if (isRestoreBody(body)) return '/documentIds';
  const q = body && typeof body === 'object' ? body.q : undefined;
  return typeof q === 'string' && q.trim() ? '/q' : '/filters';
}

/**
 * @swagger
 * /integrations/ifinder/documents/_search:
 *   post:
 *     summary: Search the documents of an iFinder search profile
 *     description: |
 *       The project browser's document search, run as the signed-in user in one
 *       of their search profiles (`profileId`, the default profile when it is
 *       left out). An empty `q` browses the profile newest first. `filters`
 *       name facets of the profile (as `GET /integrations/ifinder/profiles/{profileId}`
 *       lists them, fallback set included) or fields of its "+ Add filter" list
 *       (`GET /integrations/ifinder/profiles/{profileId}/fields`, at most five of
 *       them, else `TOO_MANY_ADDED_FIELDS`): a facet's values (`values`, or with
 *       `exclude: true` none of them), a folder (`node`, its levels outermost
 *       first, or with `exclude: true` everything outside it and its
 *       subfolders) or a date range (`range`). Filters combine with AND, the values of
 *       one filter with OR.
 *
 *       A page holds `limit` hits (default 20; more than 50 is cut to 50). The
 *       next page is asked for with the opaque `nextCursor` and the same search;
 *       a cursor of another search or another user is refused
 *       (`INVALID_CURSOR`). Paging stops at 1,000 hits: the page that ends there
 *       has no `nextCursor` and `truncated: true` when iFinder found more.
 *
 *       Facet counts (`facets`) come on the first page only, for the profile's
 *       terms facets, at most ten; `null` with a cursor or `facets: false`.
 *       Snippets are text segments; `match: true` marks the words the search
 *       found. With `projectId`, the hits already in that project carry
 *       `inProject.itemId`; a project the caller may not use answers 404 for the
 *       whole request. The request waits at most 10 seconds for iFinder. Rate
 *       limited to 120 requests a minute per user, shared with the other browser
 *       routes.
 *
 *       With `documentIds` the request restores a stored selection instead: it
 *       looks those documents up as the caller and answers the ones the caller
 *       can open now, in the order sent, with `nextCursor: null`,
 *       `truncated: false`, `facets: null` and `total` the number of items. Ids
 *       that do not come back are left out without a word. A restore takes no
 *       `q` with text, `filters`, `sort` or `cursor` (400 `VALIDATION_FAILED`,
 *       `NOT_WITH_DOCUMENT_IDS` at that member); `limit` and `facets` are
 *       ignored, `projectId` and `lang` apply as for a search.
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               profileId:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 200
 *               q:
 *                 type: string
 *                 maxLength: 1000
 *                 description: The search query; empty browses newest first
 *               filters:
 *                 type: array
 *                 maxItems: 20
 *                 description: At most 8 KiB serialized
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   required: [facet]
 *                   properties:
 *                     facet:
 *                       type: string
 *                       pattern: '^[A-Za-z_][A-Za-z0-9_.]{0,99}$'
 *                     values:
 *                       type: array
 *                       minItems: 1
 *                       maxItems: 50
 *                       items: { type: string, minLength: 1, maxLength: 500 }
 *                     exclude: { type: boolean }
 *                     node:
 *                       type: array
 *                       minItems: 1
 *                       maxItems: 32
 *                       items: { type: string, minLength: 1, maxLength: 500 }
 *                     range:
 *                       type: object
 *                       additionalProperties: false
 *                       properties:
 *                         from: { type: string, format: date }
 *                         to: { type: string, format: date }
 *               sort:
 *                 type: string
 *                 enum: [relevance, -modificationDate, modificationDate]
 *                 description: '`relevance` with a query, `-modificationDate` without one, when left out'
 *               limit:
 *                 type: integer
 *                 minimum: 1
 *                 default: 20
 *                 description: More than 50 is cut to 50
 *               cursor:
 *                 type: string
 *                 maxLength: 200
 *                 nullable: true
 *               facets:
 *                 type: boolean
 *                 default: true
 *                 description: Ignored with a cursor
 *               projectId:
 *                 type: string
 *                 maxLength: 200
 *                 pattern: '^[a-zA-Z0-9._-]+$'
 *                 description: Marks the hits already in this project
 *               lang:
 *                 type: string
 *                 description: The language of the facet labels
 *               documentIds:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 200
 *                 uniqueItems: true
 *                 description: Restores a stored selection; at most 1024 characters an id, without whitespace, quotes, backslashes, parentheses, `|` or control characters
 *                 items: { type: string, minLength: 1, maxLength: 1024 }
 *     responses:
 *       200:
 *         description: One page of hits
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [items, nextCursor, total, truncated, facets, profileId]
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [documentId, title, fileType, creators, path, snippets]
 *                     description: '`title`, `fileName`, `creators`, `source` and the `path` levels are plain text without invisible characters (control, format and bidirectional characters); `title` and `fileName` have at most 1,000 characters, the others at most 500 each'
 *                     properties:
 *                       documentId: { type: string }
 *                       title: { type: string, maxLength: 1000 }
 *                       fileName: { type: string, nullable: true, maxLength: 1000 }
 *                       mediaType: { type: string, nullable: true }
 *                       fileType:
 *                         type: string
 *                         enum: [pdf, word, excel, powerpoint, email, web, image, other]
 *                       sizeBytes: { type: integer, nullable: true }
 *                       modifiedAt: { type: string, format: date-time, nullable: true }
 *                       creators:
 *                         type: array
 *                         items: { type: string }
 *                       source: { type: string, nullable: true }
 *                       path:
 *                         type: array
 *                         items: { type: string }
 *                       deepLink: { type: string, format: uri, nullable: true }
 *                       snippets:
 *                         type: array
 *                         maxItems: 3
 *                         items:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               text: { type: string }
 *                               match: { type: boolean }
 *                       selectable:
 *                         type: boolean
 *                         enum: [false]
 *                         description: Present (and `false`) only on a hit whose `documentId` cannot be restored or added to a project (it holds whitespace, a quote, a backslash, a parenthesis, `|` or a control character, or is longer than 1024 characters); the browser shows it but does not offer it for selection
 *                       inProject:
 *                         type: object
 *                         properties:
 *                           itemId: { type: string }
 *                 nextCursor: { type: string, nullable: true }
 *                 total: { type: integer }
 *                 truncated: { type: boolean }
 *                 facets:
 *                   type: array
 *                   nullable: true
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: string }
 *                       label: { type: string }
 *                       kind:
 *                         type: string
 *                         enum: [terms, tree, date]
 *                       values:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             value: { type: string }
 *                             label: { type: string }
 *                             count: { type: integer }
 *                             selected: { type: boolean }
 *                       hasMore: { type: boolean }
 *                 profileId: { type: string }
 *       400:
 *         description: The body is not valid (`VALIDATION_FAILED`, `errors[]` with `pointer` and `code`, e.g. `UNKNOWN_FACET` at `/filters/1/facet`, `TOO_MANY_ADDED_FIELDS` at the `facet` of a filter on a sixth added field, `QUERY_SYNTAX` at `/q` when iFinder cannot read the query, or `NOT_WITH_DOCUMENT_IDS` at a member a restore does not take), or the cursor belongs to another search (`INVALID_CURSOR`)
 *       401:
 *         description: Authentication required (`AUTH_REQUIRED`)
 *       403:
 *         description: The user may not use this profile (`INTEGRATION_SCOPE_NOT_ALLOWED`, `details.available`), iFinder refused the user (`FORBIDDEN`, `details.reason` `upstream`), the groups do not grant iFinder (`INTEGRATION_NOT_GRANTED`), or the origin is not allowed (`FORBIDDEN`)
 *       404:
 *         description: iFinder is not configured (`INTEGRATION_NOT_CONFIGURED`), or the project does not exist or the user may not use it (`NOT_FOUND`)
 *       409:
 *         description: iHub holds no iFinder sign-in for the user (`INTEGRATION_AUTH_REQUIRED`)
 *       415:
 *         description: The body is not `application/json`, e.g. a form post (`JSON_REQUIRED`); iFinder is not asked
 *       429:
 *         description: Too many requests, here or at iFinder (`RATE_LIMITED`, with `Retry-After`)
 *       502:
 *         description: iFinder failed (`UPSTREAM_ERROR`, `details.reason` `upstream`, `unreachable`, `tls` or `unreadable`)
 *       503:
 *         description: iFinder is not available (`SERVICE_UNAVAILABLE`, with `Retry-After`), also when a filter names a field that is not a profile facet and iFinder's field list cannot be read; or `projectId` names a smart collection and iFinder could not be reached to load it (`IFINDER_UNAVAILABLE`)
 *       504:
 *         description: iFinder did not answer in time (`TIMEOUT`)
 */
router.post(
  '/documents/_search',
  authenticatedOnly,
  ifinderGate,
  ifinderBrowserLimiter,
  ifinderJsonBody,
  async (req, res) => {
    await runIFinderRequest(
      res,
      'search',
      { queryPointer: queryPointerOf(req.body), target: 'profile' },
      signal => searchDocuments({ user: req.user, body: req.body, signal }),
      {
        component: BROWSER_COMPONENT,
        searchKind: isRestoreBody(req.body) ? 'restore' : 'search'
      }
    );
  }
);

/**
 * Where a query iFinder cannot read is pointed at for E4 on a terms facet:
 * `/q`, or `/filters` when the request lists values without a query (iFinder
 * then read only the filters, which iHub compiled). The folder call never
 * reaches it: iFinder answers its unreadable query with an empty level, and
 * any 400 of it is a `ServiceError` already (`iFinderFacetEntries.js`).
 *
 * @param {unknown} body - The request body.
 * @returns {'/q'|'/filters'}
 */
function facetQueryPointerOf(body) {
  const q = body && typeof body === 'object' ? body.q : undefined;
  return typeof q === 'string' && q.trim() ? '/q' : '/filters';
}

/**
 * @swagger
 * /integrations/ifinder/facets/{facetId}/_search:
 *   post:
 *     summary: List the values of one facet of an iFinder search profile
 *     description: |
 *       The values of one terms facet for the project browser's current
 *       search, run as the signed-in user in one of their search profiles
 *       (`profileId`, the default profile when it is left out), with their
 *       counts, most frequent first. `facetId` must be one of the profile's
 *       facets as `GET /integrations/ifinder/profiles/{profileId}` lists them,
 *       or a field of its "+ Add filter" list
 *       (`GET /integrations/ifinder/profiles/{profileId}/fields`); any other id
 *       is 404 `NOT_FOUND`, whether or not iFinder knows the field.
 *
 *       The counts follow `q` and `filters` as E3 runs them, except the
 *       facet's own filters, which are left out: a facet shows what else there
 *       is. `prefix` keeps the values that start with it, ignoring case and
 *       accents ("hu" finds "Hubert" and "Hünig", "strasse" finds
 *       "Straßenbau"); it is applied by iHub and never sent to iFinder. Leading
 *       blanks of `prefix` are ignored, and a blank prefix is no prefix. At
 *       most `limit` values are answered (default 100; more than 1,000 is cut
 *       to 1,000). Without a prefix iFinder is asked for `limit` values; with
 *       one, for its 1,000 most frequent values, of which the matching ones
 *       are answered, at most `limit`: a rarer value is not found by a prefix.
 *       `complete` is true when every value (with a prefix: every matching
 *       value) is in the answer: iFinder had no more, and no match was cut by
 *       `limit`. A value that could not be sent back as a filter (a control,
 *       format or bidirectional character, more than 500 characters) is not
 *       listed.
 *
 *       A folder facet (kind `tree`) answers the children of the folder
 *       `node` (`[]` or absent: the top level), each as one level (`value`;
 *       the child's path is `[...node, value]`), with the documents in it and
 *       below it, most frequent first. A `node` of 32 levels can be opened;
 *       a child 32 levels deep has `hasChildren: false`, because its own
 *       children would be 33 levels deep and cannot be listed. iFinder answers at most the search profile's
 *       `maxcount` children; `complete` is false when a child was left out or
 *       the level holds `limit` children or more. The counts follow `q` and the
 *       filters; a filter iFinder's folder call cannot carry (a date range, a
 *       folder filter, the value `*`) is left out and `filtered` is false. A
 *       level of `node` longer than 500 characters is refused (`too_big`), and
 *       so is a request whose folder path, query and filters would make
 *       iFinder's request longer than 6,656 bytes (`too_big` at `/node`). When
 *       iFinder does not offer the folder call, refuses it or answers
 *       something iHub cannot read, the answer is 502
 *       `IFINDER_FACET_UNAVAILABLE` (`details.reason` `unsupported`,
 *       `forbidden`, `unreadable`) and the browser hides the folder facet.
 *       Only when iFinder does not know the call, or answers JSON iHub cannot
 *       read, does `GET /integrations/ifinder/profiles` report
 *       `capabilities.tree: false`, for ten minutes; a refusal of this user
 *       (`forbidden`), a 404 or a profile that does not list the facet as a
 *       folder facet fail this request only. A redirect or an answer that is
 *       no JSON is 502 `UPSTREAM_ERROR` (`upstream`). A date facet has no values to list (400,
 *       `FACET_KIND_MISMATCH` at `/facetId`). The request waits at most 10
 *       seconds for iFinder. Rate limited to 120 requests a minute per user,
 *       shared with the other browser routes.
 *     tags:
 *       - Integrations
 *     security:
 *       - bearerAuth: []
 *       - sessionAuth: []
 *     parameters:
 *       - in: path
 *         name: facetId
 *         required: true
 *         schema:
 *           type: string
 *           pattern: '^[A-Za-z_][A-Za-z0-9_.]{0,99}$'
 *         description: A facet id of the profile, e.g. `creators.keyword`
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               profileId:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 200
 *               q:
 *                 type: string
 *                 maxLength: 1000
 *                 description: The search query; empty counts over the whole profile
 *               filters:
 *                 type: array
 *                 maxItems: 20
 *                 description: As E3's `filters`; the filters on this facet itself are left out of the counts
 *                 items:
 *                   type: object
 *               prefix:
 *                 type: string
 *                 maxLength: 100
 *                 description: Keeps the values that start with it, ignoring case and accents (leading blanks ignored; blank is no prefix); iFinder is then asked for 1000 values; not with `node`
 *               node:
 *                 type: array
 *                 maxItems: 32
 *                 items: { type: string, minLength: 1, maxLength: 500 }
 *                 description: The folder whose children a folder facet lists, outermost level first (`[]` is the top level); no control characters (`UNSUPPORTED_CHARACTERS`); refused on a terms facet (`FACET_NOT_TREE` at `/node`)
 *               limit:
 *                 type: integer
 *                 minimum: 1
 *                 default: 100
 *                 description: More than 1000 is cut to 1000
 *               lang:
 *                 type: string
 *                 description: The language of the labels
 *     responses:
 *       200:
 *         description: The values of the facet
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [items, nextCursor, complete, filtered]
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [value, label, count]
 *                     properties:
 *                       value:
 *                         type: string
 *                         description: The value as a filter sends it back; for a folder facet one level, the last of the child's path `[...node, value]`
 *                       label:
 *                         type: string
 *                         description: Plain text without invisible characters
 *                       count: { type: integer }
 *                       hasChildren:
 *                         type: boolean
 *                         description: Folder facets only, and only `false`, for a child 32 levels deep. It can be opened (a `node` of 32 levels is taken), but its children would be 33 levels deep and cannot be listed, so the browser does not offer to open it. iFinder does not say whether a folder has children
 *                 nextCursor:
 *                   type: string
 *                   nullable: true
 *                   description: Always null; the values come in one answer
 *                 complete:
 *                   type: boolean
 *                   description: True when every value (with a prefix, every matching value) is in the answer; false when iFinder has more values than it answered or `limit` cut the matches; for a folder facet false when a child was left out or the level holds `limit` children or more
 *                 filtered:
 *                   type: boolean
 *                   description: False when a filter could not be applied to the counts (folder facets only)
 *       400:
 *         description: The body is not valid (`VALIDATION_FAILED`, `errors[]` with `pointer` and `code`, e.g. `UNKNOWN_FACET` at `/filters/0/facet`, `FACET_NOT_TREE` at `/node`, `UNSUPPORTED_CHARACTERS` at `/node/1` or `/filters/0/values/0`, `too_big` at `/node/1` for a level longer than 500 characters, `too_big` at `/node` when a folder facet's path, query and filters together are too long to send, `FACET_KIND_MISMATCH` at `/facetId` for a date facet, `QUERY_SYNTAX` at `/q` when iFinder cannot read the query of a terms facet; for a folder facet iFinder answers such a query with an empty level)
 *       401:
 *         description: Authentication required (`AUTH_REQUIRED`)
 *       403:
 *         description: The user may not use this profile (`INTEGRATION_SCOPE_NOT_ALLOWED`, `details.available`), iFinder refused the user (`FORBIDDEN`, `details.reason` `upstream`), the groups do not grant iFinder (`INTEGRATION_NOT_GRANTED`), or the origin is not allowed (`FORBIDDEN`)
 *       404:
 *         description: iFinder is not configured (`INTEGRATION_NOT_CONFIGURED`), or the profile has no such facet (`NOT_FOUND`)
 *       409:
 *         description: iHub holds no iFinder sign-in for the user (`INTEGRATION_AUTH_REQUIRED`)
 *       415:
 *         description: The body is not `application/json`, e.g. a form post (`JSON_REQUIRED`); iFinder is not asked
 *       429:
 *         description: Too many requests, here or at iFinder (`RATE_LIMITED`, with `Retry-After`)
 *       502:
 *         description: iFinder failed (`UPSTREAM_ERROR`, `details.reason` `upstream`, `unreachable`, `tls` or `unreadable`), or iFinder cannot list the folder (`IFINDER_FACET_UNAVAILABLE`, `details.reason` `unsupported`, `forbidden` or `unreadable`)
 *       503:
 *         description: iFinder is not available (`SERVICE_UNAVAILABLE`, with `Retry-After`), also when the facet or a filter names a field that is not a profile facet and iFinder's field list cannot be read
 *       504:
 *         description: iFinder did not answer in time (`TIMEOUT`)
 */
router.post(
  '/facets/:facetId/_search',
  authenticatedOnly,
  ifinderGate,
  ifinderBrowserLimiter,
  ifinderJsonBody,
  async (req, res) => {
    await runIFinderRequest(
      res,
      'facet_values',
      { queryPointer: facetQueryPointerOf(req.body), target: 'profile' },
      (signal, { setOperation }) =>
        listFacetValues({
          user: req.user,
          facetId: facetIdOfParams(req.params),
          body: req.body,
          signal,
          onFacet: facet => setOperation(facetOperationOf(facet))
        }),
      { component: BROWSER_COMPONENT }
    );
  }
);

export default router;
