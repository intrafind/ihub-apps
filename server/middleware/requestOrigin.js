// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `Origin` check of the routes that answer or write as the user with the
 * user's cookie and that a page of another site must not be able to call
 * (plan 8.1, CSRF row): the iFinder browser routes (`ifinderGate`) and the
 * batch add of project items (E5 `POST /api/projects/{id}/items` and E6
 * `POST /api/admin/projects/{id}/items` with `{ items }`).
 *
 * Why: `authToken` is `SameSite=lax` and most bodies are JSON, but the CORS
 * setup echoes any origin when it is configured as `*` with credentials, so a
 * page of a sibling host (same site, other origin) could send a credentialed
 * JSON request and read the answer. And the body parser also reads
 * `application/x-www-form-urlencoded` with nested keys, so a plain HTML form
 * could send `items[0][kind]=…` as a batch. The check refuses both.
 *
 * One rule, one place: {@link isAllowedOrigin} decides, {@link createOriginGuard}
 * builds the middleware that refuses (403 `FORBIDDEN`, the security event
 * `cross_origin_refused` and an audit entry). Each route adds what it counts
 * besides (`onRefused`).
 *
 * @module middleware/requestOrigin
 */
import configCache from '../configCache.js';
import { logAudit } from '../services/AuditLogService.js';
import { recordSecurityEvent } from '../telemetry/metrics.js';
import { isSameOriginRequest } from '../utils/embedAuth.js';
import { isListedCorsOrigin } from '../utils/corsOrigins.js';
import { ServiceError } from '../utils/ServiceError.js';

/** The security event a refused origin counts as (`SECURITY_EVENTS`). */
export const CROSS_ORIGIN_REFUSED_EVENT = 'cross_origin_refused';

/** What a refused request is told. Names neither the origin nor the route. */
export const CROSS_ORIGIN_REFUSED_MESSAGE = 'Requests from this origin are not allowed';

/**
 * The `Sec-Fetch-Site` values of a request another site made: a page of
 * another site (`cross-site`) or of a sibling host (`same-site`).
 */
const FOREIGN_FETCH_SITES = new Set(['cross-site', 'same-site']);

/**
 * One request header, read through Express's `req.get` when there is one and
 * from `req.headers` otherwise (a request object a test builds by hand).
 *
 * @param {import('express').Request} req
 * @param {string} name - Lower case.
 * @returns {string|undefined}
 */
function headerOf(req, name) {
  if (typeof req.get === 'function') return req.get(name);
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Whether a request may come from where it comes from: iHub's own origin, an
 * origin the CORS allow-list names explicitly, or no `Origin` at all (a
 * same-origin navigation, a server-side client) unless the browser's
 * `Sec-Fetch-Site` says another site made it. A wildcard allow-list names
 * none, nor does any allow-list name the opaque origin `null`.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 *
 * @example
 * if (!isAllowedOrigin(req)) throw new ServiceError('FORBIDDEN', CROSS_ORIGIN_REFUSED_MESSAGE);
 */
export function isAllowedOrigin(req) {
  const origin = headerOf(req, 'origin');
  if (!origin) {
    const site = String(headerOf(req, 'sec-fetch-site') ?? '')
      .trim()
      .toLowerCase();
    return !FOREIGN_FETCH_SITES.has(site);
  }
  if (typeof req.get === 'function' && isSameOriginRequest(req)) return true;
  return isListedCorsOrigin(origin, configCache.getPlatform()?.cors);
}

/**
 * Build the middleware that refuses a request from an origin that is not
 * allowed ({@link isAllowedOrigin}): 403 `FORBIDDEN`, the security event
 * `cross_origin_refused`, an audit entry (`result: failure`) and whatever the
 * route counts in `onRefused`. A request that passes goes on unchanged.
 *
 * @param {Object} options
 * @param {string} options.action - The audit action (`read`, `create`).
 * @param {string} options.resource - The audit resource (`integration`, `projectItem`).
 * @param {(req: import('express').Request) => string|undefined} [options.resourceIdOf] -
 *   The audit resource id; never a value the request names beyond a path id.
 * @param {string} options.summary - The audit summary; fixed text.
 * @param {(req: import('express').Request) => boolean} [options.appliesTo] - Run the
 *   check only for the requests this accepts (the batch body on a route that
 *   also takes single adds); every request when omitted.
 * @param {(req: import('express').Request) => void} [options.onRefused] - What the
 *   route counts besides (a metric outcome).
 * @returns {import('express').RequestHandler}
 *
 * @example
 * const guard = createOriginGuard({ action: 'read', resource: 'integration', summary: '…' });
 * router.get('/profiles', authenticatedOnly, guard, handler);
 */
export function createOriginGuard({
  action,
  resource,
  resourceIdOf = () => undefined,
  summary,
  appliesTo = () => true,
  onRefused = () => {}
}) {
  return function originGuard(req, _res, next) {
    if (!appliesTo(req) || isAllowedOrigin(req)) return next();
    recordSecurityEvent(CROSS_ORIGIN_REFUSED_EVENT);
    logAudit({
      req,
      action,
      resource,
      resourceId: resourceIdOf(req),
      result: 'failure',
      summary
    });
    onRefused(req);
    throw new ServiceError('FORBIDDEN', CROSS_ORIGIN_REFUSED_MESSAGE);
  };
}
