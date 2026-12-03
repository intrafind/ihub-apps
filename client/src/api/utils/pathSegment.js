// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One id as one segment of a request path.
 *
 * `encodeURIComponent` alone keeps `/`, `?` and `#` inside the segment, but
 * not `.` and `..`: a browser and axios resolve those as "this folder" and
 * "the folder above", so `profiles/..` would reach another route. A missing or
 * non-string id would become the text `undefined`. Both are a caller's bug,
 * so they throw instead of sending a request.
 *
 * @param {unknown} id - A profile, facet or project id.
 * @returns {string} The id, percent-encoded.
 * @throws {TypeError} For a non-string, `''`, `.` or `..`.
 *
 * @example
 * `${PROJECTS_PATH}/${pathSegment('Verträge/2025')}/items`; // → '/projects/Vertr%C3%A4ge%2F2025/items'
 * pathSegment('..'); // throws TypeError
 */
export function pathSegment(id) {
  if (typeof id !== 'string' || id === '' || id === '.' || id === '..') {
    throw new TypeError('A path segment must be a non-empty string other than "." and "..".');
  }
  return encodeURIComponent(id);
}
