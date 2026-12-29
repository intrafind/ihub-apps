// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Small helpers for values of a damaged or unknown kind.
 *
 * @module shared/switchover/readers/libreChat/values
 */

export const PRODUCT = 'librechat';

export const isObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const isText = value => typeof value === 'string' && value.trim() !== '';
export const listOf = value => (Array.isArray(value) ? value : []);
export const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);
/** A text, or `''` for anything a damaged export holds in its place. */
export const textOf = value => (isText(value) ? value : '');
export const baseName = path => path.slice(path.lastIndexOf('/') + 1);
export const unescapeKey = text => text.replace(/~1/g, '/').replace(/~0/g, '~');
export const listNames = names => names.filter(isText).join(', ');
