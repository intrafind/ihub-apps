// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The disposition types a caller may ask for; anything else is an `attachment`. */
const DISPOSITION_TYPES = new Set(['attachment', 'inline']);

/**
 * Build a safe `Content-Disposition` header value for a user-supplied
 * filename: an `attachment` by default, or `inline` when asked for.
 *
 * The naive form `attachment; filename="${name}"` is vulnerable to
 * header injection when `name` contains `"`, `\`, `\r`, or `\n`, and
 * silently breaks on non-ASCII filenames. This helper emits both an
 * ASCII-safe `filename` (fallback for old clients) and an RFC 5987
 * `filename*=UTF-8''…` (per RFC 6266 §5) so the value can't escape the
 * quoted string and any client can recover the real name.
 *
 * Asking for `inline` does not make content safe to show: whether a type may
 * be shown inline is `isInlineContentType`'s decision
 * (`utils/sendProviderContent.js`), which turns an unsafe one into an attachment.
 *
 * @param {string} name — proposed filename. Falsy values fall back to
 *   `'download'`.
 * @param {Object} [options]
 * @param {'attachment'|'inline'} [options.type='attachment'] — the disposition
 *   type; any other value is `attachment`.
 * @returns {string} a complete header value, ready for `res.setHeader`.
 *
 * @example
 * buildContentDisposition('Größe.png', { type: 'inline' });
 * // inline; filename="Gr__e.png"; filename*=UTF-8''Gr%C3%B6%C3%9Fe.png
 */
export function buildContentDisposition(name, { type = 'attachment' } = {}) {
  const dispositionType = DISPOSITION_TYPES.has(type) ? type : 'attachment';
  const raw = name && typeof name === 'string' ? name : 'download';
  const asciiFallback = raw.replace(/[^\x20-\x7E]/g, '_').replace(/["\\\r\n]/g, '_');
  const utf8Encoded = encodeURIComponent(raw);
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

export default buildContentDisposition;
