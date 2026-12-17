// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The app route of the element's `path` attribute (`/apps/translator`), or
 * null when it has none or one that is not a path of the app.
 *
 * @param {string|null} value
 * @returns {string|null}
 */
export function routeFromPathAttribute(value) {
  const path = value?.trim();
  // A path of the app only: no `//host`, no `http:`, no backslash tricks.
  if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return null;
  }
  return path;
}
