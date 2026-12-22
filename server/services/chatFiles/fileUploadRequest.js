// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * HTTP-level helpers shared by every route that ingests a chat or scheduled
 * task file (`POST /api/chats/:chatId/files`,
 * `POST /api/schedules/:taskId/files`): multipart parsing, the request
 * body shapes, and the translation of ingest failures into responses.
 *
 * @module services/chatFiles/fileUploadRequest
 */
import multer from 'multer';
import { ServiceError } from '../../utils/ServiceError.js';
import { ChatFileQuotaError } from './ChatFileRepository.js';
import { ChatFileError, ingestChatFile } from './ChatFileService.js';
import { ingestFromSource } from './fileSources.js';
import { WEB_SOURCE_KINDS } from './webSources.js';

/**
 * Whether `req` is a `multipart/form-data` request.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
export function isMultipartRequest(req) {
  return typeof req.is === 'function'
    ? Boolean(req.is('multipart/form-data'))
    : /^multipart\/form-data/i.test(String(req.headers?.['content-type'] || ''));
}

/**
 * Parse a single file upload from a multipart request into `req.file` and `req.body`.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {number} maxFileBytes
 * @returns {Promise<void>}
 * @throws {ChatFileQuotaError} `QUOTA_FILE_BYTES` (413) when the file is over the limit.
 * @throws {ServiceError} `BAD_REQUEST` for more than one file or an unreadable upload.
 */
export function parseChatFileMultipart(req, res, maxFileBytes) {
  const upload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: {
      fileSize: maxFileBytes > 0 ? maxFileBytes : 25 * 1024 * 1024,
      files: 1,
      fields: 10
    }
  }).single('file');

  return new Promise((resolve, reject) => {
    upload(req, res, error => {
      if (!error) return resolve();
      if (error?.code === 'LIMIT_FILE_SIZE') {
        return reject(
          new ChatFileQuotaError(
            'QUOTA_FILE_BYTES',
            `A file may be at most ${Math.floor(maxFileBytes / (1024 * 1024)) || 1} MB`,
            { limit: maxFileBytes }
          )
        );
      }
      if (error?.code === 'LIMIT_FILE_COUNT' || error?.code === 'LIMIT_UNEXPECTED_FILE') {
        return reject(new ServiceError('BAD_REQUEST', 'Send at most one file in the "file" field'));
      }
      return reject(new ServiceError('BAD_REQUEST', error.message || 'Invalid multipart upload'));
    });
  });
}

/**
 * The name a request gives a file it names by its source: only for a website
 * or an iHub page, whose address or title says little. A file from a connected
 * system keeps its own name (its extension says what it is).
 *
 * @param {Object} body
 * @returns {string|null}
 */
function requestedSourceName(body) {
  if (!WEB_SOURCE_KINDS.includes(body.source.kind) || typeof body.name !== 'string') return null;
  return body.name.trim().slice(0, 200) || null;
}

/**
 * Ingest the file a request carries: a multipart `file`, or a JSON body with
 * `data` (base64), `text` and/or `pageImages`.
 *
 * @param {Object} params
 * @param {import('express').Request} params.req - After {@link parseChatFileMultipart} for multipart requests.
 * @param {{type: 'chat'|'task', id: string}} params.scope
 * @param {string|null} params.ownerId
 * @param {Object|null} [params.appConfig]
 * @param {Object} params.policy
 * @param {Object} params.store - `ChatFileRepository`.
 * @param {Object} [params.user] - The caller; needed for `source` (its stored connector credentials).
 * @param {string} [params.origin='upload']
 * @returns {Promise<Object>} The stored file's descriptor.
 * @throws {ChatFileError} `BAD_REQUEST` (status 400) when the request carries no file.
 */
export async function ingestRequestFile({
  req,
  scope,
  ownerId,
  appConfig = null,
  policy,
  store,
  user = null,
  origin = 'upload',
  countEvidence = false
}) {
  // A file in a connected system (`{ source: { kind, ref, refreshOnRun? } }`):
  // the server fetches the original itself.
  const requestedSource = req.body?.source;
  if (!req.file && requestedSource !== undefined && requestedSource !== null) {
    if (typeof requestedSource !== 'object' || Array.isArray(requestedSource)) {
      throw new ChatFileError('BAD_REQUEST', '"source" must be an object { kind, ref }', 400);
    }
    return ingestFromSource({
      source: requestedSource,
      name: requestedSourceName(req.body),
      user,
      scope,
      ownerId,
      appConfig,
      policy,
      store,
      countEvidence
    });
  }

  if (req.file) {
    return ingestChatFile({
      scope,
      ownerId,
      name: req.file.originalname || req.body?.name || 'document',
      mimeType: req.file.mimetype || req.body?.mimeType || 'application/octet-stream',
      buffer: req.file.buffer,
      text: typeof req.body?.text === 'string' ? req.body.text : null,
      origin,
      appConfig,
      policy,
      store,
      countEvidence
    });
  }

  const body = req.body || {};
  const hasText = typeof body.text === 'string' && body.text.length > 0;
  const hasPages = Array.isArray(body.pageImages) && body.pageImages.length > 0;
  const hasBase64 = typeof body.data === 'string' && body.data.length > 0;
  if (!hasText && !hasPages && !hasBase64) {
    throw new ChatFileError(
      'BAD_REQUEST',
      'Provide a multipart "file" upload, or a JSON body with "text", "data", "pageImages" or "source"',
      400
    );
  }
  return ingestChatFile({
    scope,
    ownerId,
    name: body.name || body.fileName || 'document.txt',
    mimeType: body.mimeType || body.fileType || 'text/plain',
    buffer: hasBase64 ? Buffer.from(body.data, 'base64') : null,
    text: typeof body.text === 'string' ? body.text : '',
    pageImages: Array.isArray(body.pageImages) ? body.pageImages : null,
    pages: body.pages,
    formatLabel: body.formatLabel || null,
    origin,
    appConfig,
    policy,
    store,
    countEvidence
  });
}
