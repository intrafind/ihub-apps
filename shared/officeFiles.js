// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Office files iHub shows as PDF when a PDF conversion service is set up:
 * text documents and presentations. Spreadsheets are left out, because their
 * print layout cuts tables into pages.
 *
 * Read by the server (what it converts) and the client (what it offers).
 *
 * @module shared/officeFiles
 */

/** Media type → file extension. */
export const OFFICE_MEDIA_TYPES = Object.freeze({
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/rtf': 'rtf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.oasis.opendocument.presentation': 'odp'
});

const MEDIA_TYPE_BY_EXTENSION = Object.freeze(
  Object.fromEntries(
    Object.entries(OFFICE_MEDIA_TYPES).map(([type, extension]) => [extension, type])
  )
);

/**
 * The media type of an Office file iHub can show as PDF, or null for any other
 * file. A browser that does not know the type sends none, so the name counts too.
 *
 * @param {{mimeType?: string, name?: string}} file
 * @returns {string|null}
 * @example
 * officeMediaTypeOf({ name: 'Report.DOCX' }); // 'application/vnd.openxml…wordprocessingml.document'
 */
export function officeMediaTypeOf(file) {
  const declared = String(file?.mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (Object.hasOwn(OFFICE_MEDIA_TYPES, declared)) return declared;
  if (declared === 'text/rtf') return 'application/rtf';
  if (declared && declared !== 'application/octet-stream') return null;
  const extension = /\.([a-z]+)$/i.exec(String(file?.name || ''))?.[1].toLowerCase();
  return extension && Object.hasOwn(MEDIA_TYPE_BY_EXTENSION, extension)
    ? MEDIA_TYPE_BY_EXTENSION[extension]
    : null;
}
