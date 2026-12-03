// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import logger from '../utils/logger.js';
import { toErrorResponse } from '../utils/errorResponse.js';

/** Endpoints that answer in the RFC 6749 shape, with or without a base path. */
const RFC_ERROR_PATH = /(^|\/)(api\/oauth|\.well-known)(\/|$)/;

/** What a log line names a request by when no route matched it. */
export const UNMATCHED_LOG_PATH = '<unmatched>';

/**
 * The path a log line names a request by: the pattern of the route that
 * matched (`/api/integrations/:integration/files/:id/content`), not the
 * concrete path, which can carry a document id or another value of the
 * request (plan 4.8). A request no route matched is named
 * {@link UNMATCHED_LOG_PATH}: it can have been refused by a guard mounted on a
 * pattern (the write guard of `/api/projects/:projectId` refusing a write to a
 * smart collection, `ifc_…`), and its concrete path carries that id.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export function logPathOf(req) {
  const pattern = req.route?.path;
  if (pattern === undefined || pattern === null) return UNMATCHED_LOG_PATH;
  const text = Array.isArray(pattern) ? pattern.map(String).join('|') : String(pattern);
  return `${req.baseUrl || ''}${text}`;
}

/**
 * The global Express error middleware: the one place an error becomes an HTTP
 * response. Register it after every route. Express 5 forwards the rejection of
 * an async handler here, so a handler only needs to throw.
 *
 * @param {unknown} error
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export default function errorHandler(error, req, res, next) {
  // The response has started: all that is left is Express's own handling,
  // which closes the connection.
  if (res.headersSent) return next(error);

  const { status, body, headers } = toErrorResponse(error, {
    rfc: RFC_ERROR_PATH.test(req.path || ''),
    // Set by the request context middleware (`setup.js`); read from the
    // response too, in case the async context did not reach this handler.
    ...(typeof res.locals?.requestId === 'string' ? { requestId: res.locals.requestId } : {})
  });

  if (status >= 500) {
    logger.error('Request failed', {
      component: 'ErrorHandler',
      method: req.method,
      path: logPathOf(req),
      status,
      error
    });
  } else {
    logger.debug('Request rejected', {
      component: 'ErrorHandler',
      method: req.method,
      path: logPathOf(req),
      status,
      code: body.code ?? body.error
    });
  }

  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  return res.status(status).json(body);
}
