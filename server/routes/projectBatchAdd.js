// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The batch add of project items, shared by the user route (E5
 * `POST /api/projects/{projectId}/items`) and the admin route (E6
 * `POST /api/admin/projects/{id}/items`) when the body is `{ items: [...] }`
 * (plan 4.1–4.4, slice S5 of the iFinder project browser). A body without
 * `items` is a single add and takes the routes' existing path.
 *
 * Two parts:
 *
 *  - {@link batchRequestGuard}: the `Origin` check the iFinder browser routes
 *    use (`middleware/requestOrigin.js`, plan 8.1) and a JSON body. The body
 *    parser reads nested form keys (`items[0][kind]=…`) into an array, so a
 *    plain HTML form could otherwise send a batch; it is refused with 415.
 *  - {@link sendBatchAdd}: runs `ProjectService.addItems`, counts it, writes
 *    one audit entry (counts, kind and project id; no title, no query, no
 *    document id) and answers 201 + `Location` when anything was added, 200
 *    when nothing was new.
 *
 * @module routes/projectBatchAdd
 */
import { createOriginGuard } from '../middleware/requestOrigin.js';
import { logAudit } from '../services/AuditLogService.js';
import { isBatchBody } from '../services/projects/batchAdd.js';
import { countedBatchAdd } from '../services/projects/itemLinkTelemetry.js';
import { getProjectService } from '../services/projects/ProjectService.js';
import { serializeItem } from '../services/projects/projectView.js';
import { sendWithLocation } from '../utils/created.js';
import { requestSignal } from '../utils/requestSignal.js';
import { ServiceError } from '../utils/ServiceError.js';

/** Whether a request carries a batch body (`{ items }`). */
export const isBatchRequest = req => isBatchBody(req.body);

/** The `Content-Type` of a JSON body: `application/json` or a `+json` type. */
const JSON_MEDIA_TYPE = /^application\/([\w.-]+\+)?json\s*(;|$)/i;

/**
 * The `Origin` check of a batch, the shared guard of the iFinder browser
 * routes; only a batch body is checked (a single add and an upload take the
 * route's existing path unchanged).
 */
const batchOriginGuard = createOriginGuard({
  action: 'create',
  resource: 'projectItem',
  resourceIdOf: req => req.params?.projectId ?? req.params?.id,
  summary: 'Refused a batch add of project items from an origin that is not allowed',
  appliesTo: isBatchRequest
});

/**
 * The guard of a batch add, placed after sign-in and before the project is
 * looked up: a batch from an origin that is not allowed is 403 `FORBIDDEN`
 * (security event `cross_origin_refused`, audit entry), whatever the project;
 * a batch that is not a JSON body (a form post) is 415 `JSON_REQUIRED`. A
 * request without `items` passes untouched.
 *
 * A request without `Content-Type` passes the second check: the body parser
 * only fills `req.body` from a typed body, so such a batch comes from a caller
 * inside the server, never from a browser form.
 *
 * @type {import('express').RequestHandler}
 */
export function batchRequestGuard(req, res, next) {
  if (!isBatchRequest(req)) return next();
  batchOriginGuard(req, res, () => {});
  const type = req.headers?.['content-type'];
  if (type && !JSON_MEDIA_TYPE.test(String(type))) {
    throw new ServiceError('JSON_REQUIRED', 'Send the batch as a JSON body');
  }
  return next();
}

/**
 * An AbortSignal that fires when the client goes away, when the response can
 * tell (an Express response); none otherwise.
 */
function clientSignal(res) {
  return typeof res.on === 'function' ? requestSignal(res) : undefined;
}

/**
 * Add a batch of iFinder documents to a project and answer:
 *
 * - 201 + `Location: <items path>` when at least one was added, 200 when
 *   nothing was new; body `{ items, added, alreadyMember, skipped }`
 *   (`added`/`alreadyMember`: document ids; `items`: the serialized items of
 *   both; `skipped`: `[{ documentId, code }]` with `code` ∈ `NOT_FOUND`,
 *   `QUOTA_FILES`, `INTEGRATION_SCOPE_NOT_ALLOWED`);
 * - the refusals of `ProjectService.addItems` (400, 403, 413, a mapped
 *   iFinder failure) through the error middleware;
 * - nothing when the client went away during the existence check.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Object} options
 * @param {Object} options.project - The project the route resolved
 * @param {Function} [options.authorize] - The write check of a user project
 * @param {'batch'|'admin'} options.origin - The route (`ihub.item.origin`)
 * @param {string} options.location - The items path of the project, for `Location`
 * @returns {Promise<void>}
 */
export async function sendBatchAdd(req, res, { project, authorize, origin, location }) {
  const count = Array.isArray(req.body?.items) ? req.body.items.length : 0;
  const signal = clientSignal(res);
  let result;
  try {
    result = await countedBatchAdd({ origin, count }, () =>
      getProjectService().addItems(project.id, req.body, {
        user: req.user,
        authorize,
        origin,
        signal
      })
    );
  } catch (error) {
    // The client left during the iFinder check: nobody reads an answer.
    if (signal?.aborted) return;
    throw error;
  }
  const { added, alreadyMember, skipped } = result;
  if (added.length > 0) {
    // Counts, kind and project id only: no title, no query, no document id
    // (plan 4.8, control C31). The project's name is left out too.
    logAudit({
      req,
      action: 'create',
      resource: 'projectItem',
      resourceId: project.id,
      summary:
        `Linked ${added.length} iFinder document(s) to ${origin === 'admin' ? 'an admin' : 'a'} project` +
        ` in one batch of ${count} (${alreadyMember.length} already linked, ${skipped.length} skipped)`
    });
  }
  sendWithLocation(res, added.length > 0 ? 201 : 200, location, {
    items: result.items.map(item => serializeItem(item, result.project)),
    added,
    alreadyMember,
    skipped
  });
}
