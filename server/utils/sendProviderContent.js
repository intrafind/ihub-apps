// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Answer a request with what a document provider's `content` returned
 * (`services/sources/providers.js`): the headers, then the stream or body.
 * Used by the integration file routes (`routes/integrations/files.js`).
 *
 * The bytes come from another system (an indexed HTML or SVG file in iFinder,
 * a page in any connected system) and are served from iHub's own origin. The
 * `Content-Type` is read as a browser reads it (WHATWG "extract a MIME type":
 * `text/plain, text/html` is HTML) and goes through `setUserFileContentType`
 * (`nosniff`, and a sandboxing CSP for a document type a browser would run).
 * Only a passive type a browser shows without running anything keeps an
 * `inline` disposition ({@link INLINE_TYPES}); every other type is sent as an
 * `attachment` with the sandboxing CSP, whatever `Content-Disposition` the
 * other system sent, and a script type is sent as `application/octet-stream`.
 *
 * @module utils/sendProviderContent
 */
import { sendErrorResponse } from './responseHelpers.js';
import logger from './logger.js';
import {
  extractMimeEssence,
  isActiveDocumentType,
  servedContentType,
  setUserFileContentType
} from './activeContentHeaders.js';

/** The sandboxing policy of content that may not run in iHub's origin. */
const SANDBOX_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * Script media types (the JavaScript MIME type essences of WHATWG MIME
 * Sniffing), which a page of the origin could load and run.
 */
const SCRIPT_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript'
]);

/**
 * The passive types that may be shown inline: images a browser decodes, PDF,
 * plain text, audio and video. Nothing in them runs in the origin.
 */
const INLINE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain'
]);

/**
 * Whether content of this type may keep an `inline` disposition: one of
 * {@link INLINE_TYPES}, or an `audio/*` or `video/*` type, and never a type
 * that can run script ({@link isActiveContentType}): `audio/example+xml` is
 * parsed as XML like every `+xml` type, so it is no passive audio file.
 *
 * @param {unknown} contentType - A `Content-Type` value, read as a browser reads it.
 * @returns {boolean}
 */
export function isInlineContentType(contentType) {
  const essence = extractMimeEssence(contentType);
  if (!essence || isActiveContentType(contentType)) return false;
  return INLINE_TYPES.has(essence) || /^(audio|video)\//.test(essence);
}

/**
 * Whether content of this type can run script from iHub's origin: a document
 * type a browser runs (HTML, XML, XSL, SVG and every `+xml` type,
 * `multipart/x-mixed-replace`) or a script.
 *
 * @param {unknown} contentType - A `Content-Type` value, parameters allowed.
 * @returns {boolean}
 */
export function isActiveContentType(contentType) {
  if (isActiveDocumentType(contentType)) return true;
  return SCRIPT_TYPES.has(extractMimeEssence(contentType));
}

/** A file name safe inside a quoted header parameter. */
function quotedFileName(fileName) {
  return String(fileName).replace(/["\\\r\n]/g, '_');
}

/**
 * The `Content-Disposition` to answer with. The provider's own value is kept
 * for a type that may be inline; for any other type it is turned into an
 * `attachment` (its parameters, the file name among them, stay).
 *
 * @param {Object} content - What the provider returned.
 * @param {boolean} inline - Whether the type may be shown inline.
 * @returns {string|undefined}
 */
function dispositionOf(content, inline) {
  const given = typeof content.contentDisposition === 'string' ? content.contentDisposition : '';
  if (given) {
    if (inline) return given;
    const semicolon = given.indexOf(';');
    return semicolon === -1 ? 'attachment' : `attachment${given.slice(semicolon)}`;
  }
  if (content.fileName) return `attachment; filename="${quotedFileName(content.fileName)}"`;
  return inline ? undefined : 'attachment';
}

/**
 * Write what a provider's `content` returned: its headers, then its stream or body.
 *
 * @param {import('express').Response} res
 * @param {Object} content - `{ contentType?, contentDisposition?, fileName?, contentLength?,
 *   stream? | body? }`
 */
export function sendProviderContent(res, content) {
  const script = SCRIPT_TYPES.has(extractMimeEssence(content.contentType));
  const contentType = script
    ? 'application/octet-stream'
    : servedContentType(content.contentType || 'application/octet-stream');
  const inline = isInlineContentType(contentType);
  setUserFileContentType(res, contentType);
  // Whatever may not be shown inline gets the sandbox an active document gets.
  if (!inline) res.set('Content-Security-Policy', SANDBOX_POLICY);
  const disposition = dispositionOf(content, inline);
  if (disposition) res.set('Content-Disposition', disposition);
  if (content.contentLength && !content.body)
    res.set('Content-Length', String(content.contentLength));
  if (content.stream && typeof content.stream.pipe === 'function') {
    pipeContent(res, content.stream);
    return;
  }
  res.send(content.body ?? '');
}

/**
 * Stream a provider's content to the client. `pipe` alone neither handles an
 * error of the source (an upstream reset would crash the process, or leave the
 * request hanging) nor stops reading it when the client goes away.
 *
 * @param {import('express').Response} res
 * @param {import('node:stream').Readable} stream
 */
function pipeContent(res, stream) {
  let failed = false;
  stream.on('error', error => {
    if (failed) return;
    failed = true;
    logger.warn('Source content stream failed', { component: 'sources', error: error.message });
    stream.unpipe(res);
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    for (const header of ['Content-Type', 'Content-Disposition', 'Content-Length']) {
      res.removeHeader(header);
    }
    sendErrorResponse(res, 502, 'Source content stream failed');
  });
  res.on('close', () => {
    if (!stream.readableEnded && typeof stream.destroy === 'function') stream.destroy();
  });
  stream.pipe(res);
}
